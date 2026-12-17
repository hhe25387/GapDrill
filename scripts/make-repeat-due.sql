-- Plan 2b release check (Task 13 Step 4): make an isolated TEST account's answered question due today,
-- so the repeat day can be checked on the iPhone without waiting 7 days.
--
-- Paste into Supabase → SQL Editor, put the test account's email on the marked line, and run.
-- Safety: it aborts unless the email contains "repeat-check" and exactly one user has it, so it can never
-- run on a real account. Everything happens in one transaction (a DO block): any error changes nothing.
-- What it does for that one user:
--   1. removes today's unsubmitted practice, if any;
--   2. moves the practice history back so the last answer is 8 days old;
--   3. adds 1 new + 3 repeat submitted placeholder practices (so the "2 new in the last 5" rule allows a repeat);
--   4. makes the last scored question due today.
-- Clean up afterwards by deleting the test user (Authentication → Users → delete): its rows cascade.

do $$
declare
  v_email text := 'REPLACE-WITH-THE-TEST-EMAIL';   -- ← the test account's email, e.g. repeat-check-1@example.com
  uid uuid;
  n int;
  d date;
  qid bigint;
  last_day date;
  shift int;
  base date;
  pq bigint;
begin
  if position('repeat-check' in lower(v_email)) = 0 then
    raise exception 'only for a test account whose email contains repeat-check (got %)', v_email;
  end if;
  select count(*) into n from auth.users where lower(email) = lower(v_email);
  if n <> 1 then raise exception 'exactly one user must have the email % (found %)', v_email, n; end if;
  select id into uid from auth.users where lower(email) = lower(v_email);

  -- The user's practice day, as the app computes it (local time − 4 h, never before the last opened day).
  d := greatest(practice_day(now(), coalesce((select timezone from profiles where user_id = uid), 'UTC')),
                coalesce((select max(day) from daily_log where user_id = uid), '-infinity'::date));

  select s.question_id into qid from interview_sessions s join interview_evaluations e on e.session_id = s.id
  where s.user_id = uid and s.status = 'submitted' and e.status = 'valid' order by s.submitted_at desc limit 1;
  if qid is null then raise exception 'no scored answer yet: answer one question with this account first'; end if;

  -- 1. today's unsubmitted practice goes (its takes and evaluation cascade).
  delete from interview_sessions where user_id = uid and day >= d and status <> 'submitted';

  -- 2. shift the history so the last practice is 8 days old (two steps keep (user_id, day) unique on the way).
  select max(day) into last_day from interview_sessions where user_id = uid;
  shift := greatest(0, last_day - (d - 8));
  if shift > 0 then
    update interview_sessions set day = day - 100000 where user_id = uid;
    update interview_sessions set day = day + 100000 - shift, credited_day = credited_day - shift,
      submitted_at = submitted_at - make_interval(days => shift) where user_id = uid;
    update daily_log set day = day - 100000 where user_id = uid;
    update daily_log set day = day + 100000 - shift where user_id = uid;
    update questions set last_practiced_on = last_practiced_on - shift where user_id = uid and last_practiced_on is not null;
  end if;

  -- 3. placeholders before the oldest practice: one new, then three repeats (hidden: their questions are discarded).
  select min(day) into base from interview_sessions where user_id = uid;
  for i in 1..4 loop
    insert into questions (user_id, category, text, competency, topic, status)
    values (uid, 'behavioral', format('Placeholder practice %s for the repeat check.', i), 'teamwork', 'repeat-check placeholder', 'discarded')
    returning id into pq;
    insert into interview_sessions (user_id, day, question_id, mode, is_repeat, status, submitted_at, credited_day, schedule_applied)
    values (uid, base - i, pq, 'assisted', i > 1, 'submitted', (base - i)::timestamptz + interval '12 hours', base - i, true);
  end loop;

  -- 4. the scored question is due today.
  update questions set repeat_state = 'scheduled', repeat_due_on = d, repeat_snoozed_until = null where id = qid;
  raise notice 'question % is due on % for %', qid, d, v_email;
end $$;
