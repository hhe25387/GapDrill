-- Owner's review of Plan 2b before release:
-- 1. A failed evaluation can be ended (status 'abandoned', also per advice step). It stores no scores, does not
--    move the schedule and keeps the check-in. Ended or out of attempts, it no longer keeps its question out of repeats.
-- 2. interview_pending_answers: every unfinished earlier answer, not only the latest.
-- 3. Take deletion has two stages: deleted_at = pending (hidden from the app), storage_deleted_at = the file is
--    really gone. A failed Storage removal stays pending and is retried on the next run.

-- ---------- 1. ended evaluations ----------
alter table interview_evaluations drop constraint interview_evaluations_status_check;
alter table interview_evaluations add constraint interview_evaluations_status_check
  check (status in ('pending', 'processing', 'valid', 'invalid', 'error', 'insufficient', 'abandoned'));
alter table interview_evaluations drop constraint interview_evaluations_coaching_status_check;
alter table interview_evaluations add constraint interview_evaluations_coaching_status_check
  check (coaching_status in ('pending', 'processing', 'valid', 'invalid', 'error', 'abandoned'));

create or replace function evaluation_claim(p_evaluation_id uuid, p_auto boolean) returns jsonb language plpgsql security definer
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
  if e.status in ('valid', 'insufficient', 'abandoned') then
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

create or replace function coach_claim(p_evaluation_id uuid, p_auto boolean) returns jsonb language plpgsql security definer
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
  if e.coaching_status in ('valid', 'abandoned') then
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

create or replace function evaluation_retry(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock(p_evaluation_id);
  if e.status in ('valid', 'insufficient', 'abandoned') then perform interview_fail('HC410', 'already final'); end if;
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
  if e.coaching_status in ('valid', 'abandoned') then perform interview_fail('HC410', 'already final'); end if;
  if e.coaching_status in ('error', 'invalid') then
    if e.coach_attempts >= evaluation_max_attempts() then perform interview_fail('HC409', 'retry limit reached'); end if;
    update interview_evaluations set coaching_status = 'pending', coach_error_kind = null, updated_at = now()
    where id = e.id returning * into e;
  end if;
  return evaluation_json(e);
end $$;

-- The user's "结束这次评价" for one step: allowed from error or invalid, whatever the attempts used.
create function evaluation_abandon(p_evaluation_id uuid, p_step text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare e interview_evaluations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_step is null or p_step not in ('evaluate', 'coach') then perform interview_fail('HC400', 'bad step'); end if;
  e := evaluation_lock(p_evaluation_id);
  if p_step = 'evaluate' then
    if e.status = 'abandoned' then return evaluation_json(e); end if;
    if e.status not in ('error', 'invalid') then perform interview_fail('HC409', 'nothing to end'); end if;
    update interview_evaluations set status = 'abandoned', user_message = '这次评价已结束，不计分。打卡不受影响。',
      claim_token = null, lease_until = null, updated_at = now()
    where id = e.id returning * into e;
  else
    if e.coaching_status = 'abandoned' then return evaluation_json(e); end if;
    if e.status <> 'valid' or e.coaching_status not in ('error', 'invalid') then perform interview_fail('HC409', 'nothing to end'); end if;
    update interview_evaluations set coaching_status = 'abandoned', coach_claim_token = null, coach_lease_until = null, updated_at = now()
    where id = e.id returning * into e;
  end if;
  return evaluation_json(e);
end $$;

-- Only an evaluation that can still finish holds its question back (it would move the schedule a second time).
create or replace function interview_question_settled(p_question_id bigint) returns boolean language sql stable
set search_path = public, pg_temp as $$
  select not exists (select 1 from interview_sessions s join interview_evaluations e on e.session_id = s.id
                     where s.question_id = p_question_id
                       and (e.status in ('pending', 'processing')
                            or (e.status in ('error', 'invalid') and e.attempts < evaluation_max_attempts())))
$$;

-- ---------- 2. pending list ----------
create function interview_pending_answers() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  return coalesce((select jsonb_agg(jsonb_build_object('evaluationId', r.id, 'sessionId', r.session_id, 'day', r.credited_day,
      'status', r.status, 'coachingStatus', r.coaching_status, 'errorCode', r.error_code, 'coachErrorCode', r.coach_error_kind,
      'userMessage', r.user_message, 'attempts', r.attempts, 'coachAttempts', r.coach_attempts, 'questionText', r.text,
      'takeNos', coalesce((select jsonb_agg(t.take_no order by t.take_no) from interview_takes t
                           where t.session_id = r.session_id and t.deleted_at is null), '[]'::jsonb))
      order by r.submitted_at desc)
    from (select e.*, s.credited_day, s.submitted_at, q.text
          from interview_evaluations e join interview_sessions s on s.id = e.session_id join questions q on q.id = s.question_id
          where e.user_id = uid and s.day <> d
            and (e.status in ('pending', 'processing', 'error', 'invalid')
                 or (e.status = 'valid' and e.coaching_status in ('pending', 'processing', 'error', 'invalid')))
          order by s.submitted_at desc limit 50) r), '[]'::jsonb);
end $$;

-- ---------- 3. two-stage take deletion ----------
alter table interview_takes add column storage_deleted_at timestamptz;
update interview_takes t set storage_deleted_at = t.deleted_at
where t.deleted_at is not null and not exists
  (select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = t.storage_path);

drop function cron_unselected_takes(timestamptz, uuid[]);
drop function cron_mark_takes_deleted(text[]);
drop function cron_take_unselected(timestamptz, uuid[]);

-- Marks old unselected takes pending (under the session lock reselect takes), then returns everything pending,
-- including removals that failed on an earlier run.
create function cron_take_unselected(p_before timestamptz, p_users uuid[] default null) returns setof text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  with picked as (
    select t.id from interview_takes t join interview_sessions s on s.id = t.session_id
    where s.status = 'submitted' and t.take_no is distinct from s.selected_take_no and t.deleted_at is null
      and t.confirmed_at < p_before and (p_users is null or t.user_id = any (p_users))
    order by t.confirmed_at limit 500
    for update of s, t
  )
  update interview_takes t set deleted_at = now() from picked where t.id = picked.id;
  return query
    select t.storage_path from interview_takes t
    where t.deleted_at is not null and t.storage_deleted_at is null and (p_users is null or t.user_id = any (p_users))
    order by t.deleted_at limit 500;
end $$;

-- Completes only the takes whose file is really gone; returns how many.
create function cron_confirm_takes_deleted(p_paths text[]) returns int language plpgsql security definer
set search_path = public, pg_temp as $$
declare n int;
begin
  update interview_takes t set storage_deleted_at = now()
  where t.storage_path = any (p_paths) and t.deleted_at is not null and t.storage_deleted_at is null
    and not exists (select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = t.storage_path);
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- privileges ----------
revoke execute on function evaluation_abandon(uuid, text), interview_pending_answers() from public, anon;
grant execute on function evaluation_abandon(uuid, text), interview_pending_answers() to authenticated;
revoke execute on function cron_take_unselected(timestamptz, uuid[]), cron_confirm_takes_deleted(text[]) from public, anon, authenticated;
grant execute on function cron_take_unselected(timestamptz, uuid[]), cron_confirm_takes_deleted(text[]) to service_role;
