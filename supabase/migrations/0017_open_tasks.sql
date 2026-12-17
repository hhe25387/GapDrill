-- Checkpoint B review fix (M9): open tasks list only what the app may resume by itself — pending, processing,
-- or an error with a temporary cause — within the attempt budget. Rows waiting for the user (quota, auth,
-- config, invalid input, budget used up) no longer fill the 5 slots and hide an older resumable one.

create or replace function interview_open_tasks() returns jsonb language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('evaluationId', e.id, 'sessionId', e.session_id, 'status', e.status,
           'coachingStatus', e.coaching_status, 'lastErrorKind', e.last_error_kind, 'coachErrorKind', e.coach_error_kind,
           'attempts', e.attempts, 'coachAttempts', e.coach_attempts) order by e.created_at desc), '[]'::jsonb)
  from (select * from interview_evaluations x where x.user_id = auth.uid()
          and ((x.attempts < evaluation_max_attempts()
                and (x.status in ('pending', 'processing') or (x.status = 'error' and evaluation_auto_resumable(x.last_error_kind))))
               or (x.status = 'valid' and x.coach_attempts < evaluation_max_attempts()
                   and (x.coaching_status in ('pending', 'processing')
                        or (x.coaching_status = 'error' and evaluation_auto_resumable(x.coach_error_kind)))))
        order by x.created_at desc limit 5) e
$$;
