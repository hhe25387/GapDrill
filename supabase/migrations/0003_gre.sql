-- GRE engine (spec §8): daily queue, learning, answer recording with the fixed review ladder.

-- Recompute today's GRE completion flags. Flags only ever turn on (history is never silently undone).
create function refresh_gre_flags(uid uuid, d date) returns void
language plpgsql security definer set search_path = public as $$
declare
  learned int;
  remaining int;
  quizzed int;
  reviewed int;
  new_done boolean;
begin
  select count(*) into learned from gre_progress where user_id = uid and introduced_on = d;
  select count(*) into remaining from gre_words w
    where not exists (select 1 from gre_progress p where p.user_id = uid and p.word_id = w.id);
  select count(*) into quizzed from gre_attempts a
    join gre_progress p on p.user_id = a.user_id and p.word_id = a.word_id and p.introduced_on = d
    where a.user_id = uid and a.credited_day = d and a.kind = 'new_quiz' and a.is_first_attempt_today;
  select count(*) into reviewed from gre_attempts
    where user_id = uid and credited_day = d and kind = 'review' and is_first_attempt_today;

  update daily_log l set
    gre_new_done = l.gre_new_done or (learned >= l.goal_gre_new or remaining = 0),
    gre_quiz_done = l.gre_quiz_done or ((learned >= l.goal_gre_new or remaining = 0) and quizzed >= learned),
    gre_review_done = l.gre_review_done or reviewed >= l.goal_gre_review
  where l.user_id = uid and l.day = d;
end $$;
revoke execute on function refresh_gre_flags(uuid, date) from public, anon, authenticated;

-- open_day now also settles flags that are already satisfied (e.g. zero reviews due).
create or replace function open_day() returns daily_log
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  d date;
  due int;
  row daily_log;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := practice_day(now(), current_tz());

  if not exists (select 1 from daily_log where user_id = uid and day = d) then
    select count(*) into due from gre_progress where user_id = uid and due_on <= d;
    insert into daily_log (user_id, day, goal_interview, goal_gre_new, goal_gre_review)
      values (uid, d, 1, rules_gre_new_per_day(), least(due, rules_gre_review_cap()))
      on conflict (user_id, day) do nothing;
  end if;
  perform refresh_gre_flags(uid, d);
  select * into row from daily_log where user_id = uid and day = d;
  return row;
end $$;

create function gre_word_json(w gre_words) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', w.id, 'word', w.word, 'pos', w.pos, 'def_en', w.def_en,
    'def_zh', w.def_zh, 'example', w.example, 'roots', w.roots)
$$;

-- Today's queue: capped reviews, remaining new words, and words learned today awaiting their quiz.
create function gre_today() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  reviews_left int;
  new_left int;
begin
  log := open_day();
  select greatest(log.goal_gre_review - count(*), 0) into reviews_left from gre_attempts
    where user_id = uid and credited_day = log.day and kind = 'review' and is_first_attempt_today;
  select greatest(log.goal_gre_new - count(*), 0) into new_left from gre_progress
    where user_id = uid and introduced_on = log.day;

  return jsonb_build_object(
    'day', log.day,
    'reviews', coalesce((select jsonb_agg(gre_word_json(w) order by p.due_on, w.rank) from (
        select p.* from gre_progress p join gre_words w on w.id = p.word_id
        where p.user_id = uid and p.due_on <= log.day and p.introduced_on < log.day
          and not exists (select 1 from gre_attempts a where a.user_id = uid and a.word_id = p.word_id
                          and a.credited_day = log.day and a.kind = 'review' and a.is_first_attempt_today)
        order by p.due_on, w.rank limit reviews_left) p
      join gre_words w on w.id = p.word_id), '[]'),
    'newWords', coalesce((select jsonb_agg(gre_word_json(w) order by w.rank) from (
        select * from gre_words w
        where not exists (select 1 from gre_progress p where p.user_id = uid and p.word_id = w.id)
        order by w.rank limit new_left) w), '[]'),
    'quizWords', coalesce((select jsonb_agg(gre_word_json(w) order by w.rank)
        from gre_progress p join gre_words w on w.id = p.word_id
        where p.user_id = uid and p.introduced_on = log.day
          and not exists (select 1 from gre_attempts a where a.user_id = uid and a.word_id = p.word_id
                          and a.credited_day = log.day and a.kind = 'new_quiz' and a.is_first_attempt_today)), '[]')
  );
end $$;

-- Learn words: step 0, first review tomorrow. Never exceeds today's remaining new-word goal.
create function mark_words_learned(word_ids int[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  new_left int;
begin
  log := open_day();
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

-- Record an answer. Only the first attempt per word/kind/day counts and moves the ladder.
create function record_gre_answer(p_word_id int, p_kind text, p_correct boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  prog gre_progress;
  inserted bigint;
  intervals int[] := rules_gre_intervals();
  new_step int;
begin
  log := open_day();
  select * into prog from gre_progress where user_id = uid and word_id = p_word_id;
  if not found then raise exception 'word not learned' using errcode = '22023'; end if;
  if p_kind not in ('new_quiz', 'review') then raise exception 'bad kind' using errcode = '22023'; end if;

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

revoke execute on function gre_today(), mark_words_learned(int[]), record_gre_answer(int, text, boolean) from public, anon;
grant execute on function gre_today(), mark_words_learned(int[]), record_gre_answer(int, text, boolean) to authenticated;

-- Check-in view with derived GRE activity; security_invoker keeps RLS in force.
create view daily_log_view with (security_invoker = true) as
  select l.*,
    exists (select 1 from gre_attempts a where a.user_id = l.user_id and a.credited_day = l.day)
      or exists (select 1 from gre_progress p where p.user_id = l.user_id and p.introduced_on = l.day)
      as gre_activity
  from daily_log l;
