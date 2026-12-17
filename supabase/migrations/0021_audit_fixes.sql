-- Fixes from the 2026-11-01 functional audit (docs/reviews/codex/2026-11-01-functional-audit).
-- F5. gre_rate / gre_learn also return the grade the server recorded, so that after a lost response a retry with
--     another grade cannot make the client queue (or skip) a relearn the server's answer does not call for.
-- F3. A repeat switched to assisted cannot go back to mock: its hints were shown, so it must not pass as mock.
--     A new question keeps both ways: its mode does not affect the schedule, and it opens in assisted.

create or replace function gre_replay(a gre_attempts) returns jsonb language sql immutable as $$
  select jsonb_build_object('first', a.is_first_attempt_today, 'step', a.step_after, 'due_on', a.due_on_after, 'grade', a.grade,
    'why', case when a.kind = 'review' and a.is_first_attempt_today then gre_why(a.grade, a.step_after) end)
$$;

create or replace function interview_set_mode(p_session_id uuid, p_mode text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare s interview_sessions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform interview_lock_day();
  s := interview_lock_session(p_session_id);
  if p_mode is null or p_mode not in ('assisted', 'mock') then perform interview_fail('HC400', 'bad mode'); end if;
  if s.status = 'submitted' then perform interview_fail('HC409', 'already submitted'); end if;
  if s.is_repeat and s.mode = 'assisted' and p_mode = 'mock' then perform interview_fail('HC409', 'hints were shown'); end if;
  update interview_sessions set mode = p_mode where id = s.id returning * into s;
  return jsonb_build_object('session', interview_session_json(s));
end $$;
