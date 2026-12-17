-- Review of the audit fixes.
-- I1. lastEvaluation and pending rows carry the question id: on a repeat, the same question's last result stays
--     hidden until this answer is submitted.
-- M8. A running evaluation on its last attempt with an expired lease can never finish: it stops holding its question back.
-- M9. Unselected takes are kept while the evaluation can still finish, so "改选" cannot lose them.

create or replace function interview_today() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  s interview_sessions;
  e interview_sessions;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  select * into s from interview_sessions where user_id = uid and day = d;
  select * into e from interview_sessions x where x.user_id = uid and x.day < d and x.status <> 'submitted'
    and exists (select 1 from interview_takes t where t.session_id = x.id and t.deleted_at is null)
    order by x.day desc limit 1;
  return jsonb_build_object(
    'session', case when s.id is null then null else interview_session_json(s) end,
    'pendingEarlier', case when e.id is null then null else interview_session_json(e) end,
    'lastEvaluation', (select jsonb_build_object('id', ev.id, 'sessionId', x.id, 'day', x.credited_day, 'status', ev.status,
         'coachingStatus', ev.coaching_status, 'questionText', q.text, 'questionId', q.id,
         'takeNos', coalesce((select jsonb_agg(t.take_no order by t.take_no) from interview_takes t
                              where t.session_id = x.id and t.deleted_at is null), '[]'::jsonb))
       from interview_sessions x join interview_evaluations ev on ev.session_id = x.id join questions q on q.id = x.question_id
       where x.user_id = uid and x.status = 'submitted' and x.id is distinct from s.id
       order by x.submitted_at desc limit 1));
end $$;

create or replace function interview_pending_answers() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  return coalesce((select jsonb_agg(jsonb_build_object('evaluationId', r.id, 'sessionId', r.session_id, 'day', r.credited_day,
      'status', r.status, 'coachingStatus', r.coaching_status, 'errorCode', r.error_code, 'coachErrorCode', r.coach_error_kind,
      'userMessage', r.user_message, 'attempts', r.attempts, 'coachAttempts', r.coach_attempts, 'questionText', r.text, 'questionId', r.question_id,
      'takeNos', coalesce((select jsonb_agg(t.take_no order by t.take_no) from interview_takes t
                           where t.session_id = r.session_id and t.deleted_at is null), '[]'::jsonb))
      order by r.submitted_at desc)
    from (select e.*, s.credited_day, s.submitted_at, s.question_id, q.text
          from interview_evaluations e join interview_sessions s on s.id = e.session_id join questions q on q.id = s.question_id
          where e.user_id = uid and s.day <> d
            and (e.status in ('pending', 'processing', 'error', 'invalid')
                 or (e.status = 'valid' and e.coaching_status in ('pending', 'processing', 'error', 'invalid')))
          order by s.submitted_at desc limit 50) r), '[]'::jsonb);
end $$;

create or replace function interview_question_settled(p_question_id bigint) returns boolean language sql stable
set search_path = public, pg_temp as $$
  select not exists (select 1 from interview_sessions s join interview_evaluations e on e.session_id = s.id
                     where s.question_id = p_question_id
                       and (e.status = 'pending'
                            or (e.status = 'processing' and (e.lease_until >= now() or e.attempts < evaluation_max_attempts()))
                            or (e.status in ('error', 'invalid') and e.attempts < evaluation_max_attempts())))
$$;

create or replace function cron_take_unselected(p_before timestamptz, p_users uuid[] default null) returns setof text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  with picked as (
    select t.id from interview_takes t join interview_sessions s on s.id = t.session_id
    where s.status = 'submitted' and t.take_no is distinct from s.selected_take_no and t.deleted_at is null
      and t.confirmed_at < p_before and (p_users is null or t.user_id = any (p_users))
      -- Another take may still be chosen ("改选") while the evaluation can finish.
      and not exists (select 1 from interview_evaluations e where e.session_id = s.id
                      and (e.status in ('pending', 'processing')
                           or (e.status in ('error', 'invalid') and e.attempts < evaluation_max_attempts())))
    order by t.confirmed_at limit 500
    for update of s, t
  )
  update interview_takes t set deleted_at = now() from picked where t.id = picked.id;
  return query
    select t.storage_path from interview_takes t
    where t.deleted_at is not null and t.storage_deleted_at is null and (p_users is null or t.user_id = any (p_users))
    order by t.deleted_at limit 500;
end $$;
