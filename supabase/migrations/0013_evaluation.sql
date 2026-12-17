-- Plan 2b: evaluation and advice steps (spec §6.3, §6.6, §6.7 advice subset, §12.2).
-- Each step is claimed under a lease with a fresh claim_token; every result write presents the token
-- and, for evaluate, the claimed take must still be the selected one. One attempt budget per step:
-- 1 + EVAL_MANUAL_RETRY_MAX claims, whether automatic or manual.
-- Lock order: session row, then evaluation row (the same order as submit).
-- Errors: HC400 invalid input, HC404 not found / not yours, HC409 conflict or stale claim,
--         HC410 nothing to do (already final).

-- ---------- rule mirrors (pinned by tests/int/parity.test.ts) ----------
create function rules_lease_minutes() returns int language sql immutable as $$ select 5 $$;
create function rules_eval_manual_retry_max() returns int language sql immutable as $$ select 5 $$;
create function rules_min_words_for_scoring() returns int language sql immutable as $$ select 30 $$;
create function rules_repeat_intervals() returns int[] language sql immutable as $$ select '{7,21,60}'::int[] $$;
create function rules_low_score_retry_days() returns int language sql immutable as $$ select 3 $$;
create function rules_pass_overall_min() returns numeric language sql immutable as $$ select 3.5 $$;
create function rules_pass_dimension_min() returns int language sql immutable as $$ select 3 $$;
create function rules_low_overall_max() returns numeric language sql immutable as $$ select 2.5 $$;
create function rules_advice_min() returns int language sql immutable as $$ select 1 $$;
create function rules_advice_max() returns int language sql immutable as $$ select 2 $$;

-- ---------- task columns ----------
alter table interview_evaluations
  add column claim_token uuid,
  add column claimed_take_no int,
  add column last_error_kind text check (length(last_error_kind) <= 40),
  add column coach_claim_token uuid,
  add column coach_lease_until timestamptz,
  add column coach_attempts int not null default 0,
  add column coach_error_kind text check (length(coach_error_kind) <= 40);

-- ---------- helpers ----------
-- Same rules as nextRepeat() in shared/repeatSchedule.ts; pinned to REPEAT_CASES by tests/int/evaluationRpc.test.ts.
create function interview_next_repeat(p_state text, p_stage int, p_is_repeat boolean, p_mode text, p_scores int[],
  p_completed_on date, out state text, out stage int, out due_on date) language plpgsql immutable
set search_path = public, pg_temp as $$
declare
  ladder int[] := rules_repeat_intervals();
  overall numeric := round((p_scores[1] + p_scores[2] + p_scores[3] + p_scores[4]) / 4.0, 1);
  last_stage int := array_length(ladder, 1) - 1;
begin
  if not p_is_repeat then
    state := 'scheduled'; stage := 0; due_on := p_completed_on + ladder[1];
  elsif p_mode = 'mock' and overall >= rules_pass_overall_min()
        and rules_pass_dimension_min() <= all (p_scores) then
    stage := p_stage + 1;
    if stage > last_stage then state := 'graduated'; due_on := null;
    else state := 'scheduled'; due_on := p_completed_on + ladder[stage + 1];
    end if;
  elsif overall < rules_low_overall_max() or 1 = any (p_scores) then
    state := 'scheduled'; stage := p_stage; due_on := p_completed_on + rules_low_score_retry_days();
  else
    state := 'scheduled'; stage := p_stage; due_on := p_completed_on + ladder[p_stage + 1];
  end if;
end $$;

create function evaluation_max_attempts() returns int language sql immutable as $$ select 1 + rules_eval_manual_retry_max() $$;

-- A temporary failure that the app may resume by itself on open.
create function evaluation_auto_resumable(kind text) returns boolean language sql immutable as $$
  select coalesce(kind in ('transient', 'rate_limited', 'lease_expired', 'internal'), false)
$$;

-- Locks the caller's session, then the evaluation, and returns the evaluation; HC404 when missing or someone else's.
create function evaluation_lock(p_evaluation_id uuid) returns interview_evaluations language plpgsql
set search_path = public, pg_temp as $$
declare
  sid uuid;
  e interview_evaluations;
begin
  select session_id into sid from interview_evaluations where id = p_evaluation_id and user_id = auth.uid();
  if not found then perform interview_fail('HC404', 'evaluation not found'); end if;
  perform 1 from interview_sessions where id = sid for update;
  select * into e from interview_evaluations where id = p_evaluation_id for update;
  return e;
end $$;

-- The evaluation, locked, if p_token is its current claim on the still-selected take; HC409 otherwise.
create function evaluation_lock_claimed(p_evaluation_id uuid, p_token uuid) returns interview_evaluations language plpgsql
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  e := evaluation_lock(p_evaluation_id);
  if e.status <> 'processing' or e.claim_token is distinct from p_token
     or e.claimed_take_no is distinct from (select selected_take_no from interview_sessions where id = e.session_id) then
    perform interview_fail('HC409', 'stale claim');
  end if;
  return e;
end $$;

-- Ends an expired evaluate or advice lease as a temporary error (the only write a read makes).
create function evaluation_expire(p_evaluation_id uuid) returns void language sql
set search_path = public, pg_temp as $$
  update interview_evaluations set status = 'error', error_code = 'lease_expired', last_error_kind = 'lease_expired',
    user_message = '评分中断了，可以重试', lease_until = null, updated_at = now()
  where id = p_evaluation_id and user_id = auth.uid() and status = 'processing' and lease_until < now();
  update interview_evaluations set coaching_status = 'error', coach_error_kind = 'lease_expired',
    coach_lease_until = null, updated_at = now()
  where id = p_evaluation_id and user_id = auth.uid() and coaching_status = 'processing' and coach_lease_until < now();
$$;

create function evaluation_json(e interview_evaluations) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', e.id, 'sessionId', e.session_id, 'status', e.status, 'errorCode', e.error_code, 'userMessage', e.user_message,
    'attempts', e.attempts, 'manualRetries', e.manual_retries,
    'scores', case when e.status = 'valid' then jsonb_build_object('relevance', e.score_relevance, 'structure', e.score_structure,
                'specificity', e.score_specificity, 'language', e.score_language) end,
    'overall', e.overall, 'quotes', e.quotes,
    'weaknesses', coalesce((select jsonb_agg(jsonb_build_object('tag', w.tag, 'nameZh', t.name_zh, 'evidence', w.evidence_quote) order by t.sort)
       from evaluation_weaknesses w join weakness_tags t on t.code = w.tag
       where w.evaluation_id = e.id and w.state = 'present'), '[]'::jsonb),
    'takeNo', s.selected_take_no,
    'transcript', (select tk.transcript from interview_takes tk where tk.session_id = e.session_id and tk.take_no = s.selected_take_no),
    'coachingStatus', e.coaching_status, 'coachErrorCode', e.coach_error_kind, 'coachAttempts', e.coach_attempts,
    'advice', e.coaching->'advice', 'createdAt', e.created_at)
  from interview_sessions s where s.id = e.session_id
$$;

-- Today's session payload also carries its evaluation id.
create or replace function interview_session_json(s interview_sessions) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', s.id, 'day', s.day, 'mode', s.mode, 'status', s.status, 'swapUsed', s.swap_used,
    'deviceId', s.device_id, 'timeLimitS', s.time_limit_s, 'isRepeat', s.is_repeat, 'prepCard', s.prep_card,
    'selectedTakeNo', s.selected_take_no, 'creditedDay', s.credited_day,
    'question', (select jsonb_build_object('id', q.id, 'category', q.category, 'text', q.text,
                   'competency', q.competency, 'audience', q.audience) from questions q where q.id = s.question_id),
    'takes', coalesce((select jsonb_agg(interview_take_json(t) order by t.take_no) from interview_takes t
                       where t.session_id = s.id and t.deleted_at is null), '[]'::jsonb),
    'evaluationStatus', (select e.status from interview_evaluations e where e.session_id = s.id),
    'evaluationId', (select e.id from interview_evaluations e where e.session_id = s.id))
$$;

-- ---------- evaluate step ----------
create function evaluation_claim(p_evaluation_id uuid, p_auto boolean) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  s interview_sessions;
  e interview_evaluations;
  t interview_takes;
  q questions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock(p_evaluation_id);
  select * into s from interview_sessions where id = e.session_id;
  if e.status in ('valid', 'insufficient') then
    return jsonb_build_object('claimed', false, 'status', e.status, 'reason', 'final');
  end if;
  if e.status = 'processing' and e.lease_until >= now() then
    return jsonb_build_object('claimed', false, 'status', e.status, 'reason', 'held');
  end if;
  if e.attempts >= evaluation_max_attempts() then
    return jsonb_build_object('claimed', false, 'status', e.status, 'reason', 'budget');
  end if;
  -- invalid waits for the user's retry; an error waits unless its cause was temporary.
  if e.status = 'invalid' or (coalesce(p_auto, true) and e.status = 'error' and not evaluation_auto_resumable(e.last_error_kind)) then
    return jsonb_build_object('claimed', false, 'status', e.status, 'reason', 'needs_user');
  end if;

  update interview_evaluations set status = 'processing', lease_until = now() + make_interval(mins => rules_lease_minutes()),
    attempts = attempts + 1, claim_token = gen_random_uuid(), claimed_take_no = s.selected_take_no, updated_at = now()
  where id = e.id returning * into e;
  select * into t from interview_takes where session_id = e.session_id and take_no = e.claimed_take_no;
  select * into q from questions where id = s.question_id;
  return jsonb_build_object('claimed', true, 'token', e.claim_token, 'job', jsonb_build_object(
    'evaluationId', e.id, 'sessionId', e.session_id, 'mode', s.mode, 'timeLimitS', s.time_limit_s,
    'take', jsonb_build_object('takeNo', t.take_no, 'storagePath', t.storage_path, 'mime', t.mime, 'durationS', t.duration_s,
      'transcript', t.transcript, 'words', t.words, 'asrQuality', t.asr_quality),
    'question', jsonb_build_object('text', q.text, 'category', q.category, 'audience', q.audience),
    'applicableTags', (select jsonb_agg(w.code order by w.sort) from weakness_tags w where q.category = any (w.applies_to))));
end $$;

create function evaluation_save_transcript(p_evaluation_id uuid, p_token uuid, p_transcript text, p_words jsonb,
  p_asr_quality jsonb, p_transcriber_id text) returns void language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock_claimed(p_evaluation_id, p_token);
  if p_transcript is null or length(p_transcript) > 20000 or length(coalesce(p_transcriber_id, '')) not between 1 and 100 then
    perform interview_fail('HC400', 'invalid transcript');
  end if;
  update interview_takes set transcript = p_transcript, words = p_words, asr_quality = p_asr_quality, transcriber_id = p_transcriber_id
  where session_id = e.session_id and take_no = e.claimed_take_no;
end $$;

create function evaluation_fail(p_evaluation_id uuid, p_token uuid, p_status text, p_error_code text,
  p_user_message text, p_raw_output jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock_claimed(p_evaluation_id, p_token);
  if p_status is null or p_status not in ('invalid', 'insufficient', 'error')
     or length(coalesce(p_error_code, '')) not between 1 and 40 or length(coalesce(p_user_message, '')) > 300 then
    perform interview_fail('HC400', 'invalid failure');
  end if;
  update interview_evaluations set status = p_status, error_code = p_error_code, last_error_kind = p_error_code,
    user_message = p_user_message, raw_output = p_raw_output, lease_until = null, updated_at = now()
  where id = e.id returning * into e;
  return evaluation_json(e);
end $$;

create function finalize_evaluation(p_evaluation_id uuid, p_token uuid, p_payload jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  e interview_evaluations;
  s interview_sessions;
  q questions;
  sc int[];
  applicable text[];
  w jsonb;
  r record;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock_claimed(p_evaluation_id, p_token);
  select * into s from interview_sessions where id = e.session_id;
  select * into q from questions where id = s.question_id for update;

  -- Validate everything before writing anything.
  if p_payload is null or jsonb_typeof(p_payload->'scores') is distinct from 'object'
     or jsonb_typeof(p_payload->'quotes') is distinct from 'object'
     or jsonb_typeof(p_payload->'weaknesses') is distinct from 'array'
     or length(coalesce(p_payload->>'rubricVersion', '')) not between 1 and 20
     or length(coalesce(p_payload->>'promptVersion', '')) not between 1 and 40
     or length(coalesce(p_payload->>'modelId', '')) not between 1 and 100 then
    perform interview_fail('HC400', 'invalid payload');
  end if;
  if exists (select 1 from unnest(array['relevance', 'structure', 'specificity', 'language']) d
             where coalesce(p_payload->'scores'->>d, '') !~ '^[1-5]$'
                or jsonb_typeof(p_payload->'quotes'->d->'text') is distinct from 'string') then
    perform interview_fail('HC400', 'invalid scores');
  end if;
  sc := array[(p_payload->'scores'->>'relevance')::int, (p_payload->'scores'->>'structure')::int,
              (p_payload->'scores'->>'specificity')::int, (p_payload->'scores'->>'language')::int];
  select array_agg(code order by code) into applicable from weakness_tags where q.category = any (applies_to);
  if (select coalesce(array_agg(x->>'tag' order by x->>'tag'), '{}') from jsonb_array_elements(p_payload->'weaknesses') x)
       is distinct from applicable then
    perform interview_fail('HC400', 'every applicable tag needs exactly one state');
  end if;
  for w in select * from jsonb_array_elements(p_payload->'weaknesses') loop
    if coalesce(w->>'state', '') not in ('present', 'not_found', 'unable')
       or (w->>'state' = 'present' and length(trim(coalesce(w->>'evidence', ''))) = 0) then
      perform interview_fail('HC400', 'invalid weakness state');
    end if;
  end loop;

  insert into evaluation_weaknesses (user_id, evaluation_id, tag, state, evidence_quote, evidence_offsets)
  select e.user_id, e.id, t.code, coalesce(x->>'state', 'not_applicable'),
         case when x->>'state' = 'present' then x->>'evidence' end,
         case when x->>'state' = 'present' and jsonb_typeof(x->'offsets') = 'array'
              then array(select jsonb_array_elements_text(x->'offsets')::int) end
  from weakness_tags t
  left join jsonb_array_elements(p_payload->'weaknesses') x on x->>'tag' = t.code;

  update interview_evaluations set status = 'valid', score_relevance = sc[1], score_structure = sc[2],
    score_specificity = sc[3], score_language = sc[4], overall = round((sc[1] + sc[2] + sc[3] + sc[4]) / 4.0, 1),
    quotes = p_payload->'quotes', rubric_version = p_payload->>'rubricVersion',
    scoring_prompt_version = p_payload->>'promptVersion', model_id = p_payload->>'modelId',
    error_code = null, user_message = null, last_error_kind = null, lease_until = null, raw_output = null, updated_at = now()
  where id = e.id returning * into e;

  -- The repeat schedule moves once per practice (spec §6.3).
  if not s.schedule_applied then
    select * into r from interview_next_repeat(q.repeat_state, q.repeat_stage, s.is_repeat, s.mode, sc, s.credited_day);
    update questions set repeat_state = r.state, repeat_stage = r.stage, repeat_due_on = r.due_on, repeat_snoozed_until = null
    where id = q.id;
    update interview_sessions set schedule_applied = true where id = s.id;
  end if;
  return evaluation_json(e);
end $$;

create function evaluation_get(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform evaluation_expire(p_evaluation_id);
  select * into e from interview_evaluations where id = p_evaluation_id and user_id = auth.uid();
  if not found then perform interview_fail('HC404', 'evaluation not found'); end if;
  return evaluation_json(e);
end $$;

-- The user's retry button: back to pending within the attempt budget (a repeat click is a no-op).
create function evaluation_retry(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform evaluation_expire(p_evaluation_id);
  e := evaluation_lock(p_evaluation_id);
  if e.status in ('valid', 'insufficient') then perform interview_fail('HC410', 'already final'); end if;
  if e.status in ('error', 'invalid') then
    if e.attempts >= evaluation_max_attempts() then perform interview_fail('HC409', 'retry limit reached'); end if;
    update interview_evaluations set status = 'pending', manual_retries = manual_retries + 1,
      error_code = null, user_message = null, updated_at = now()
    where id = e.id returning * into e;
  end if;
  return evaluation_json(e);
end $$;

-- After "这段录音无法识别", evaluate another confirmed take of the same practice. No second check-in.
create function interview_reselect_take(p_session_id uuid, p_take_no int) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  s interview_sessions;
  e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  s := interview_lock_session(p_session_id);
  select * into e from interview_evaluations where session_id = s.id for update;
  if not found or e.status <> 'error' or e.error_code is distinct from 'invalid_input' then
    perform interview_fail('HC409', 'reselect not allowed');
  end if;
  if not exists (select 1 from interview_takes where session_id = s.id and take_no = p_take_no and deleted_at is null) then
    perform interview_fail('HC404', 'take not confirmed');
  end if;
  if p_take_no = s.selected_take_no then perform interview_fail('HC409', 'take already selected'); end if;
  update interview_sessions set selected_take_no = p_take_no where id = s.id;
  update interview_evaluations set status = 'pending', claim_token = null, claimed_take_no = null,
    error_code = null, user_message = null, last_error_kind = null, updated_at = now()
  where id = e.id returning * into e;
  return evaluation_json(e);
end $$;

-- ---------- advice step (writes coaching only; never scores, status or schedule) ----------
create function coach_claim(p_evaluation_id uuid, p_auto boolean) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  s interview_sessions;
  e interview_evaluations;
  q questions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock(p_evaluation_id);
  select * into s from interview_sessions where id = e.session_id;
  if e.status <> 'valid' then perform interview_fail('HC409', 'evaluation is not valid'); end if;
  if e.coaching_status = 'valid' then
    return jsonb_build_object('claimed', false, 'status', e.coaching_status, 'reason', 'final');
  end if;
  if e.coaching_status = 'processing' and e.coach_lease_until >= now() then
    return jsonb_build_object('claimed', false, 'status', e.coaching_status, 'reason', 'held');
  end if;
  if e.coach_attempts >= evaluation_max_attempts() then
    return jsonb_build_object('claimed', false, 'status', e.coaching_status, 'reason', 'budget');
  end if;
  if e.coaching_status = 'invalid'
     or (coalesce(p_auto, true) and e.coaching_status = 'error' and not evaluation_auto_resumable(e.coach_error_kind)) then
    return jsonb_build_object('claimed', false, 'status', e.coaching_status, 'reason', 'needs_user');
  end if;

  update interview_evaluations set coaching_status = 'processing',
    coach_lease_until = now() + make_interval(mins => rules_lease_minutes()),
    coach_attempts = coach_attempts + 1, coach_claim_token = gen_random_uuid(), updated_at = now()
  where id = e.id returning * into e;
  select * into q from questions where id = s.question_id;
  return jsonb_build_object('claimed', true, 'token', e.coach_claim_token, 'job', jsonb_build_object(
    'evaluationId', e.id, 'mode', s.mode,
    'transcript', (select tk.transcript from interview_takes tk where tk.session_id = e.session_id and tk.take_no = s.selected_take_no),
    'question', jsonb_build_object('text', q.text, 'category', q.category, 'audience', q.audience),
    'scores', jsonb_build_object('relevance', e.score_relevance, 'structure', e.score_structure,
      'specificity', e.score_specificity, 'language', e.score_language),
    'quotes', e.quotes,
    'weaknesses', evaluation_json(e)->'weaknesses'));
end $$;

create function coach_save(p_evaluation_id uuid, p_token uuid, p_status text, p_error_code text, p_advice jsonb,
  p_prompt_version text, p_model_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  e interview_evaluations;
  n int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock(p_evaluation_id);
  if e.coaching_status <> 'processing' or e.coach_claim_token is distinct from p_token then
    perform interview_fail('HC409', 'stale claim');
  end if;
  if p_status is null or p_status not in ('valid', 'invalid', 'error') or length(coalesce(p_error_code, '')) > 40
     or length(coalesce(p_prompt_version, '')) > 40 or length(coalesce(p_model_id, '')) > 100 then
    perform interview_fail('HC400', 'invalid advice status');
  end if;
  if p_status = 'valid' then
    n := case when jsonb_typeof(p_advice->'advice') = 'array' then jsonb_array_length(p_advice->'advice') end;
    if n is null or n not between rules_advice_min() and rules_advice_max()
       or exists (select 1 from jsonb_array_elements(p_advice->'advice') a
                  where jsonb_typeof(a->'quote') is distinct from 'string' or jsonb_typeof(a->'problem') is distinct from 'string'
                     or jsonb_typeof(a->'fix') is distinct from 'string') then
      perform interview_fail('HC400', 'invalid advice');
    end if;
  end if;
  update interview_evaluations set coaching_status = p_status,
    coaching = case when p_status = 'valid' then jsonb_build_object('advice', p_advice->'advice') else coaching end,
    coach_error_kind = case when p_status = 'valid' then null else coalesce(p_error_code, p_status) end,
    coach_lease_until = null, coaching_prompt_version = p_prompt_version, coaching_model_id = p_model_id, updated_at = now()
  where id = e.id returning * into e;
  return evaluation_json(e);
end $$;

create function coach_retry(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform evaluation_expire(p_evaluation_id);
  e := evaluation_lock(p_evaluation_id);
  if e.status <> 'valid' then perform interview_fail('HC409', 'evaluation is not valid'); end if;
  if e.coaching_status = 'valid' then perform interview_fail('HC410', 'already final'); end if;
  if e.coaching_status in ('error', 'invalid') then
    if e.coach_attempts >= evaluation_max_attempts() then perform interview_fail('HC409', 'retry limit reached'); end if;
    update interview_evaluations set coaching_status = 'pending', coach_error_kind = null, updated_at = now()
    where id = e.id returning * into e;
  end if;
  return evaluation_json(e);
end $$;

-- Evaluations that may still need a step, for resume on app open (newest first).
create function interview_open_tasks() returns jsonb language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('evaluationId', e.id, 'sessionId', e.session_id, 'status', e.status,
           'coachingStatus', e.coaching_status, 'lastErrorKind', e.last_error_kind, 'coachErrorKind', e.coach_error_kind,
           'attempts', e.attempts, 'coachAttempts', e.coach_attempts) order by e.created_at desc), '[]'::jsonb)
  from (select * from interview_evaluations x where x.user_id = auth.uid()
          and (x.status in ('pending', 'processing', 'error')
               or (x.status = 'valid' and x.coaching_status in ('pending', 'processing', 'error')))
        order by x.created_at desc limit 5) e
$$;

-- ---------- privileges ----------
revoke execute on function interview_next_repeat(text, int, boolean, text, int[], date), evaluation_max_attempts(),
  evaluation_auto_resumable(text), evaluation_lock(uuid), evaluation_lock_claimed(uuid, uuid), evaluation_expire(uuid),
  evaluation_json(interview_evaluations)
  from public, anon, authenticated;
revoke execute on function rules_lease_minutes(), rules_eval_manual_retry_max(), rules_min_words_for_scoring(),
  rules_repeat_intervals(), rules_low_score_retry_days(), rules_pass_overall_min(), rules_pass_dimension_min(),
  rules_low_overall_max(), rules_advice_min(), rules_advice_max()
  from anon;
revoke execute on function evaluation_claim(uuid, boolean), evaluation_save_transcript(uuid, uuid, text, jsonb, jsonb, text),
  evaluation_fail(uuid, uuid, text, text, text, jsonb), finalize_evaluation(uuid, uuid, jsonb), evaluation_get(uuid),
  evaluation_retry(uuid), interview_reselect_take(uuid, int), coach_claim(uuid, boolean),
  coach_save(uuid, uuid, text, text, jsonb, text, text), coach_retry(uuid), interview_open_tasks()
  from public, anon;
grant execute on function evaluation_claim(uuid, boolean), evaluation_save_transcript(uuid, uuid, text, jsonb, jsonb, text),
  evaluation_fail(uuid, uuid, text, text, text, jsonb), finalize_evaluation(uuid, uuid, jsonb), evaluation_get(uuid),
  evaluation_retry(uuid), interview_reselect_take(uuid, int), coach_claim(uuid, boolean),
  coach_save(uuid, uuid, text, text, jsonb, text, text), coach_retry(uuid), interview_open_tasks()
  to authenticated;
