-- Checkpoint C review fixes.
-- I1. interview_today carries the latest earlier answer (lastEvaluation), so its result, retry, reselect and
--     regenerate buttons can be shown (e.g. the 2a answer scored after the upgrade).
-- M2. An orphan's age counts from its latest write: a take re-uploaded with upsert keeps the old created_at.
-- M3. Unselected takes are marked deleted (under the session lock, the same lock reselect takes) before their
--     files are removed, so a take reselected in between is never removed.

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
         'coachingStatus', ev.coaching_status, 'questionText', q.text,
         'takeNos', coalesce((select jsonb_agg(t.take_no order by t.take_no) from interview_takes t
                              where t.session_id = x.id and t.deleted_at is null), '[]'::jsonb))
       from interview_sessions x join interview_evaluations ev on ev.session_id = x.id join questions q on q.id = x.question_id
       where x.user_id = uid and x.status = 'submitted' and x.id is distinct from s.id
       order by x.submitted_at desc limit 1));
end $$;

create or replace function cron_orphans(p_before timestamptz, p_users uuid[] default null) returns setof text
language sql stable security definer set search_path = public, storage, pg_temp as $$
  select o.name from storage.objects o
  where o.bucket_id = 'recordings' and greatest(o.created_at, coalesce(o.updated_at, o.created_at)) < p_before
    and not exists (select 1 from public.interview_takes t where t.storage_path = o.name)
    and (p_users is null or (storage.foldername(o.name))[1] = any (array(select u::text from unnest(p_users) u)))
  order by o.created_at limit 500
$$;

-- Marks old unselected takes deleted and returns their paths; the caller then removes the files.
create function cron_take_unselected(p_before timestamptz, p_users uuid[] default null) returns setof text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
  with picked as (
    select t.id from interview_takes t join interview_sessions s on s.id = t.session_id
    where s.status = 'submitted' and t.take_no is distinct from s.selected_take_no and t.deleted_at is null
      and t.confirmed_at < p_before and (p_users is null or t.user_id = any (p_users))
    order by t.confirmed_at limit 500
    for update of s, t
  )
  update interview_takes t set deleted_at = now()
  from picked, interview_sessions s
  where t.id = picked.id and s.id = t.session_id and t.take_no is distinct from s.selected_take_no
  returning t.storage_path;
end $$;

revoke execute on function cron_take_unselected(timestamptz, uuid[]) from public, anon, authenticated;
grant execute on function cron_take_unselected(timestamptz, uuid[]) to service_role;
