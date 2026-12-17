-- Checkpoint A review fixes for 0013/0014 (frozen).
-- I1. Lock order: evaluation_lock ends an expired lease itself, after taking the session then evaluation
--     locks; retry no longer updates the evaluation row before locking the session (deadlock).
-- I2. Reselecting a take is refused once the attempt budget is used up (it would stay pending forever).
-- M1. Rule mirrors are not executable by anon (revoke the default PUBLIC grant too).
-- M2. Malformed weakness offsets are HC400, not a cast error.
-- M3. A past session's lastAdvice / assistedRepeatsInARow only look at practices before it.
-- M4. A question whose last practice is still being evaluated is not offered as a repeat again.
-- M5. Claim reports an expired lease as error (follows from I1).


-- ---------- I1 + M5 ----------
create or replace function evaluation_lock(p_evaluation_id uuid) returns interview_evaluations language plpgsql
set search_path = public, pg_temp as $$
declare
  sid uuid;
  e interview_evaluations;
begin
  select session_id into sid from interview_evaluations where id = p_evaluation_id and user_id = auth.uid();
  if not found then perform interview_fail('HC404', 'evaluation not found'); end if;
  perform 1 from interview_sessions where id = sid for update;
  perform 1 from interview_evaluations where id = p_evaluation_id for update;
  perform evaluation_expire(p_evaluation_id);
  select * into e from interview_evaluations where id = p_evaluation_id;
  return e;
end $$;

create or replace function evaluation_retry(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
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

create or replace function coach_retry(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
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

-- ---------- I2 ----------
create or replace function interview_reselect_take(p_session_id uuid, p_take_no int) returns jsonb language plpgsql security definer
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
  if e.attempts >= evaluation_max_attempts() then perform interview_fail('HC409', 'retry limit reached'); end if;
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

-- ---------- M2 ----------
create or replace function finalize_evaluation(p_evaluation_id uuid, p_token uuid, p_payload jsonb) returns jsonb language plpgsql security definer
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
       or (w->>'state' = 'present' and length(trim(coalesce(w->>'evidence', ''))) = 0)
       or (w ? 'offsets' and jsonb_typeof(w->'offsets') <> 'null' and (jsonb_typeof(w->'offsets') <> 'array'
           or jsonb_array_length(w->'offsets') <> 2
           or exists (select 1 from jsonb_array_elements(w->'offsets') o where o::text !~ '^[0-9]{1,7}$'))) then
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

-- ---------- M3 ----------
create or replace function interview_session_json(s interview_sessions) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  with earlier as (
    select x.*, row_number() over (order by x.submitted_at desc) rn
    from interview_sessions x where x.question_id = s.question_id and x.status = 'submitted' and x.id <> s.id
      and x.submitted_at < coalesce(s.submitted_at, 'infinity')
  ), last_valid as (
    select x.credited_day, e.* from earlier x join interview_evaluations e on e.session_id = x.id
    where e.status = 'valid' order by x.submitted_at desc limit 1
  )
  select jsonb_build_object(
    'id', s.id, 'day', s.day, 'mode', s.mode, 'status', s.status, 'swapUsed', s.swap_used,
    'deviceId', s.device_id, 'timeLimitS', s.time_limit_s, 'isRepeat', s.is_repeat, 'prepCard', s.prep_card,
    'selectedTakeNo', s.selected_take_no, 'creditedDay', s.credited_day,
    'question', (select jsonb_build_object('id', q.id, 'category', q.category, 'text', q.text,
                   'competency', q.competency, 'audience', q.audience) from questions q where q.id = s.question_id),
    'takes', coalesce((select jsonb_agg(interview_take_json(t) order by t.take_no) from interview_takes t
                       where t.session_id = s.id and t.deleted_at is null), '[]'::jsonb),
    'evaluationStatus', (select e.status from interview_evaluations e where e.session_id = s.id),
    'evaluationId', (select e.id from interview_evaluations e where e.session_id = s.id),
    -- Consecutive most recent practices of this question that were assisted repeats.
    'assistedRepeatsInARow', case when s.is_repeat then
       (select count(*) from earlier where rn < coalesce((select min(rn) from earlier where not (is_repeat and mode = 'assisted')), 2147483647))
       else 0 end,
    'lastAdvice', case when s.is_repeat then
       (select jsonb_build_object('day', l.credited_day,
          'advice', case when l.coaching_status = 'valid' then l.coaching->'advice' end,
          'scores', jsonb_build_object('relevance', l.score_relevance, 'structure', l.score_structure,
                                       'specificity', l.score_specificity, 'language', l.score_language))
        from last_valid l) end)
$$;

-- ---------- M4 ----------
create or replace function interview_question_settled(p_question_id bigint) returns boolean language sql stable
set search_path = public, pg_temp as $$
  select not exists (select 1 from interview_sessions s join interview_evaluations e on e.session_id = s.id
                     where s.question_id = p_question_id and e.status in ('pending', 'processing', 'error', 'invalid'))
$$;

create or replace function interview_context() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  return jsonb_build_object(
    'recent', coalesce((select jsonb_agg(jsonb_build_object('category', r.category, 'audience', r.audience, 'isRepeat', r.is_repeat)
        order by r.at desc)
      from (select q.category, q.audience, s.is_repeat, s.submitted_at at from interview_sessions s join questions q on q.id = s.question_id
            where s.user_id = uid and s.status = 'submitted' order by s.submitted_at desc limit 20) r), '[]'::jsonb),
    'recentTexts', coalesce((select jsonb_agg(r.text order by r.created_at desc)
      from (select text, created_at from questions where user_id = uid and status <> 'discarded'
            order by created_at desc limit 30) r), '[]'::jsonb),
    'dedupeKeys', coalesce((select jsonb_agg(jsonb_build_object('questionId', q.id, 'category', q.category,
        'competency', q.competency, 'topic', q.topic, 'audience', q.audience) order by q.id)
      from questions q where q.user_id = uid and q.status = 'active'
        and (q.repeat_state = 'scheduled' or exists (select 1 from interview_sessions s where s.question_id = q.id
             and s.status = 'submitted' and s.credited_day >= d - rules_dedupe_window_days()))), '[]'::jsonb),
    'due', coalesce((select jsonb_agg(jsonb_build_object('questionId', q.id, 'dueOn', q.repeat_due_on) order by q.repeat_due_on, q.id)
      from questions q where q.user_id = uid and q.status = 'active' and q.repeat_state = 'scheduled'
        and q.repeat_due_on <= d and (q.repeat_snoozed_until is null or q.repeat_snoozed_until <= d)
        and interview_question_settled(q.id)), '[]'::jsonb),
    'profile', (select jsonb_build_object('resume', p.resume_text, 'background', p.background, 'targetRoles', p.target_roles)
                from profiles p where p.user_id = uid));
end $$;

create or replace function interview_create(p_question jsonb, p_prep_card jsonb, p_repeat_question_id bigint default null)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  qid bigint;
  q questions;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := interview_lock_day();
  if exists (select 1 from interview_sessions where user_id = uid and day = d) then return interview_today(); end if;
  if p_repeat_question_id is null then
    qid := interview_insert_question(uid, p_question);
    insert into interview_sessions (user_id, day, question_id, mode, audience, prep_card)
    values (uid, d, qid, 'assisted', nullif(p_question->>'audience', ''), p_prep_card);
  else
    select * into q from questions where id = p_repeat_question_id and user_id = uid for update;
    if not found then perform interview_fail('HC404', 'question not found'); end if;
    if q.status <> 'active' or q.repeat_state <> 'scheduled' or q.repeat_due_on > d
       or (q.repeat_snoozed_until is not null and q.repeat_snoozed_until > d) or not interview_question_settled(q.id) then
      perform interview_fail('HC409', 'question is not due');
    end if;
    insert into interview_sessions (user_id, day, question_id, mode, audience, is_repeat, practice_index, prep_card)
    values (uid, d, q.id, 'mock', q.audience, true,
            (select count(*) + 1 from interview_sessions where question_id = q.id and status = 'submitted'),
            (select prep_card from interview_sessions where question_id = q.id and prep_card is not null
             order by created_at desc limit 1));
  end if;
  return interview_today();
end $$;

-- ---------- privileges ----------
revoke execute on function interview_question_settled(bigint) from public, anon, authenticated;
revoke execute on function rules_lease_minutes(), rules_eval_manual_retry_max(), rules_min_words_for_scoring(),
  rules_repeat_intervals(), rules_low_score_retry_days(), rules_pass_overall_min(), rules_pass_dimension_min(),
  rules_low_overall_max(), rules_advice_min(), rules_advice_max(), rules_repeat_snooze_days(), rules_dedupe_window_days()
  from public, anon;
grant execute on function rules_lease_minutes(), rules_eval_manual_retry_max(), rules_min_words_for_scoring(),
  rules_repeat_intervals(), rules_low_score_retry_days(), rules_pass_overall_min(), rules_pass_dimension_min(),
  rules_low_overall_max(), rules_advice_min(), rules_advice_max(), rules_repeat_snooze_days(), rules_dedupe_window_days()
  to authenticated, service_role;
