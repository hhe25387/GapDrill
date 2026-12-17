-- Checkpoint B review fix: a recording made offline for an earlier day's practice must still upload
-- even when that practice has no confirmed take yet (spec §11.5). upload-url looks the session up by id.

create function interview_get(p_session_id uuid) returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare s interview_sessions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from interview_sessions where id = p_session_id and user_id = auth.uid();
  if not found then perform interview_fail('HC404', 'session not found'); end if;
  return jsonb_build_object('session', interview_session_json(s));
end $$;

revoke execute on function interview_get(uuid) from public, anon;
grant execute on function interview_get(uuid) to authenticated;
