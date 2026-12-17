-- Checkpoint 1 review fixes:
--  I1 serialize counting RPCs per user-day; I2 answers must belong to today's queue;
--  I3 practice day never moves backwards + timezone validated on write;
--  I4 GRE is not "done" without anything scheduled; M1 search_path hardening; M2 row lock on progress.

-- ---------- timezone validation (I3, M3) ----------
-- Normalize to the canonical IANA name (case-insensitive); reject anything Postgres doesn't know.
create function normalize_profile_tz() returns trigger language plpgsql set search_path = public, pg_temp as $$
declare canonical text;
begin
  select name into canonical from pg_timezone_names where lower(name) = lower(new.timezone) limit 1;
  if canonical is null then raise exception 'invalid timezone: %', new.timezone using errcode = '22023'; end if;
  new.timezone := canonical;
  return new;
end $$;
create trigger profiles_tz_valid before insert or update of timezone on profiles
  for each row execute function normalize_profile_tz();

-- ---------- non-decreasing practice day (I3) ----------
-- A timezone change can move the wall-clock day backwards; history must not be reopened.
create function current_practice_day(uid uuid) returns date language sql stable set search_path = public, pg_temp as $$
  select greatest(practice_day(now(), current_tz()),
                  coalesce((select max(day) from daily_log where user_id = uid), '-infinity'::date))
$$;

-- ---------- flags (I1, I4) ----------
create or replace function refresh_gre_flags(uid uuid, d date) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  log daily_log;
  learned int;
  quizzed int;
  reviewed int;
begin
  select * into log from daily_log where user_id = uid and day = d for update;
  if not found then return; end if;
  -- Nothing scheduled at all (empty or exhausted list, no reviews due): opening the app isn't GRE activity.
  if log.goal_gre_new + log.goal_gre_review = 0 then return; end if;

  select count(*) into learned from gre_progress where user_id = uid and introduced_on = d;
  select count(*) into quizzed from gre_attempts a
    join gre_progress p on p.user_id = a.user_id and p.word_id = a.word_id and p.introduced_on = d
    where a.user_id = uid and a.credited_day = d and a.kind = 'new_quiz' and a.is_first_attempt_today;
  select count(*) into reviewed from gre_attempts
    where user_id = uid and credited_day = d and kind = 'review' and is_first_attempt_today;

  update daily_log set
    gre_new_done = gre_new_done or learned >= goal_gre_new,
    gre_quiz_done = gre_quiz_done or (learned >= goal_gre_new and quizzed >= learned),
    gre_review_done = gre_review_done or reviewed >= goal_gre_review
  where user_id = uid and day = d;
end $$;
revoke execute on function refresh_gre_flags(uuid, date) from public, anon, authenticated;

-- New-word goal is snapshotted as min(10, unlearned words left) so an exhausted list doesn't block the goal.
create or replace function open_day() returns daily_log
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  due int;
  unlearned int;
  row daily_log;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);

  if not exists (select 1 from daily_log where user_id = uid and day = d) then
    select count(*) into due from gre_progress where user_id = uid and due_on <= d;
    select count(*) into unlearned from gre_words w
      where not exists (select 1 from gre_progress p where p.user_id = uid and p.word_id = w.id);
    insert into daily_log (user_id, day, goal_interview, goal_gre_new, goal_gre_review)
      values (uid, d, 1, least(rules_gre_new_per_day(), unlearned), least(due, rules_gre_review_cap()))
      on conflict (user_id, day) do nothing;
  end if;
  perform refresh_gre_flags(uid, d);
  select * into row from daily_log where user_id = uid and day = d;
  return row;
end $$;

-- ---------- learning (I1) ----------
create or replace function mark_words_learned(word_ids int[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  new_left int;
begin
  log := open_day();
  perform 1 from daily_log where user_id = uid and day = log.day for update; -- serialize the cap
  select greatest(log.goal_gre_new - count(*), 0) into new_left from gre_progress
    where user_id = uid and introduced_on = log.day;
  insert into gre_progress (user_id, word_id, step, due_on, introduced_on)
    select uid, w.id, 0, log.day + 1, log.day from gre_words w
    where w.id = any(word_ids)
      and not exists (select 1 from gre_progress p where p.user_id = uid and p.word_id = w.id)
    order by w.rank limit new_left
    on conflict do nothing;
  perform refresh_gre_flags(uid, log.day);
end $$;

-- ---------- answers (I1, I2, M2) ----------
create or replace function record_gre_answer(p_word_id int, p_kind text, p_correct boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  prog gre_progress;
  inserted bigint;
  intervals int[] := rules_gre_intervals();
  new_step int;
  reviewed int;
begin
  if p_kind not in ('new_quiz', 'review') then raise exception 'bad kind' using errcode = '22023'; end if;
  log := open_day();
  perform 1 from daily_log where user_id = uid and day = log.day for update; -- serialize counting
  select * into prog from gre_progress where user_id = uid and word_id = p_word_id for update;
  if not found then raise exception 'word not learned' using errcode = '22023'; end if;

  -- Repeats of an already-answered word go straight to the non-first path.
  if not exists (select 1 from gre_attempts where user_id = uid and word_id = p_word_id and kind = p_kind
                 and credited_day = log.day and is_first_attempt_today) then
    if p_kind = 'new_quiz' and prog.introduced_on <> log.day then
      raise exception 'quiz is only for words learned today' using errcode = '22023';
    end if;
    if p_kind = 'review' then
      if not (prog.introduced_on < log.day and prog.due_on <= log.day) then
        raise exception 'word is not due for review' using errcode = '22023';
      end if;
      select count(*) into reviewed from gre_attempts
        where user_id = uid and credited_day = log.day and kind = 'review' and is_first_attempt_today;
      if reviewed >= log.goal_gre_review then
        raise exception 'review goal already reached' using errcode = '22023';
      end if;
    end if;
  end if;

  insert into gre_attempts (user_id, word_id, kind, correct, is_first_attempt_today, credited_day)
    values (uid, p_word_id, p_kind, p_correct, true, log.day)
    on conflict (user_id, word_id, kind, credited_day) where is_first_attempt_today do nothing
    returning id into inserted;

  if inserted is null then
    insert into gre_attempts (user_id, word_id, kind, correct, is_first_attempt_today, credited_day)
      values (uid, p_word_id, p_kind, p_correct, false, log.day);
    return jsonb_build_object('first', false, 'step', prog.step, 'due_on', prog.due_on);
  end if;

  if p_kind = 'review' then
    new_step := case when p_correct then least(prog.step + 1, array_length(intervals, 1) - 1) else 0 end;
    update gre_progress set
      step = new_step,
      due_on = log.day + intervals[new_step + 1],
      reviews = reviews + 1,
      lapses = lapses + case when p_correct then 0 else 1 end
    where user_id = uid and word_id = p_word_id
    returning * into prog;
  end if;

  perform refresh_gre_flags(uid, log.day);
  return jsonb_build_object('first', true, 'step', prog.step, 'due_on', prog.due_on);
end $$;

-- gre_today / gre_stats: same logic, hardened search_path and the non-decreasing day.
alter function gre_today() set search_path = public, pg_temp;
alter function handle_new_user() set search_path = public, pg_temp;
revoke execute on function handle_new_user() from public, anon, authenticated;

create or replace function gre_stats() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  return jsonb_build_object(
    'learned', (select count(*) from gre_progress where user_id = uid),
    'longTerm', (select count(*) from gre_progress
                 where user_id = uid and (rules_gre_intervals())[step + 1] >= 21),
    'dueToday', (select count(*) from gre_progress where user_id = uid and due_on <= d and introduced_on < d),
    'newQuiz', (select jsonb_build_object('correct', count(*) filter (where correct), 'attempts', count(*))
                from gre_attempts where user_id = uid and kind = 'new_quiz' and is_first_attempt_today
                  and credited_day > d - 7),
    'review', (select jsonb_build_object('correct', count(*) filter (where correct), 'attempts', count(*))
               from gre_attempts where user_id = uid and kind = 'review' and is_first_attempt_today
                 and credited_day > d - 7)
  );
end $$;
