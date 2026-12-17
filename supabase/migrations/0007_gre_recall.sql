-- GRE recall redesign (spec §5.2, §8; plan 1b): recall + three-level self-rating in groups of 5.
-- Existing progress is kept as-is; old multiple-choice attempts become kind 'mc_legacy'; old daily flags fold into gre_done.

-- ---------- rule mirrors ----------
drop function if exists rules_gre_review_cap();
drop function if exists rules_gre_new_per_day();
create function rules_gre_group_size() returns int language sql immutable as $$ select 5 $$;
create function rules_gre_lapse_step_back() returns int language sql immutable as $$ select 2 $$;
create function rules_gre_new_default() returns int language sql immutable as $$ select 5 $$;
create function rules_gre_new_max() returns int language sql immutable as $$ select 30 $$;

-- ---------- schema ----------
alter table gre_words add column phonetic text;

alter table profiles add column gre_new_per_day int not null default 5
  check (gre_new_per_day between 0 and 30);

alter table gre_progress add column last_reviewed_on date;
update gre_progress p set last_reviewed_on = coalesce(
  (select max(a.credited_day) from gre_attempts a
    where a.user_id = p.user_id and a.word_id = p.word_id and a.kind = 'review' and a.is_first_attempt_today),
  p.introduced_on);
alter table gre_progress alter column last_reviewed_on set not null;

drop index gre_attempts_first_once;
alter table gre_attempts drop constraint gre_attempts_kind_check;
update gre_attempts set kind = 'mc_legacy';
alter table gre_attempts
  add constraint gre_attempts_kind_check check (kind in ('review', 'learn', 'relearn', 'learn_check', 'mc_legacy')),
  alter column correct drop not null,
  add column grade smallint check (grade between 0 and 2),
  add column client_attempt_id uuid unique,
  add column group_id uuid,
  add column reveal_ms int,
  add column rate_ms int,
  add column step_before int,
  add column due_on_before date,
  add column step_after int,
  add column due_on_after date;
-- Legacy rows may hold two kinds for one word/day, so they're outside the "first attempt once" rule.
create unique index gre_attempts_first_once on gre_attempts (user_id, word_id, kind, credited_day)
  where is_first_attempt_today and kind <> 'mc_legacy';
create index gre_attempts_group on gre_attempts (user_id, group_id);

alter table daily_log
  alter column goal_gre_review drop not null,
  add column goal_cards int,
  add column due_at_open int,
  add column cards_done int not null default 0,
  add column gre_done boolean not null default false;
-- History is not recomputed: the three old flags are only summarised.
update daily_log set gre_done = gre_new_done and gre_quiz_done and gre_review_done;

drop view daily_log_view;
create view daily_log_view with (security_invoker = true) as
  select l.*,
    exists (select 1 from gre_attempts a where a.user_id = l.user_id and a.credited_day = l.day)
      or exists (select 1 from gre_progress p where p.user_id = l.user_id and p.introduced_on = l.day)
      as gre_activity
  from daily_log l;

-- ---------- day snapshot ----------
create or replace function open_day() returns daily_log
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  due int;
  unlearned int;
  new_cap int;
  learned_left int;
  row daily_log;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  select * into row from daily_log where user_id = uid and day = d;
  -- New day, or today's row was created before this migration (no recall snapshot yet). Past days are never touched.
  if not found or row.goal_cards is null then
    select count(*) into due from gre_progress where user_id = uid and due_on <= d and introduced_on < d;
    select count(*) into unlearned from gre_words w
      where not exists (select 1 from gre_progress p where p.user_id = uid and p.word_id = w.id);
    select coalesce(gre_new_per_day, rules_gre_new_default()) into new_cap from profiles where user_id = uid;
    new_cap := coalesce(new_cap, rules_gre_new_default());
    select greatest(new_cap - count(*), 0) into learned_left from gre_progress where user_id = uid and introduced_on = d;
    insert into daily_log (user_id, day, goal_interview, goal_gre_new, due_at_open, goal_cards)
      values (uid, d, 1, new_cap, due, least(rules_gre_group_size(), due + least(learned_left, unlearned)))
      on conflict (user_id, day) do update
        set goal_gre_new = excluded.goal_gre_new, due_at_open = excluded.due_at_open, goal_cards = excluded.goal_cards
        where daily_log.goal_cards is null;
  end if;
  select * into row from daily_log where user_id = uid and day = d;
  return row;
end $$;

drop function gre_today();
drop function mark_words_learned(int[]);
drop function record_gre_answer(int, text, boolean);
drop function refresh_gre_flags(uuid, date);

-- ---------- helpers (internal) ----------
create function gre_word_card(w gre_words) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', w.id, 'word', w.word, 'pos', w.pos, 'phonetic', w.phonetic, 'def_en', w.def_en,
    'def_zh', w.def_zh, 'example', w.example, 'roots', w.roots)
$$;

-- Same wording as schedule().why in shared/greSchedule.ts.
create function gre_why(grade int, step int) returns text language sql immutable as $$
  select case grade
    when 0 then '忘了：退到第 ' || step || ' 级，明天再复习'
    when 1 then '有点费劲：留在第 ' || step || ' 级，' || (rules_gre_intervals())[step + 1] || ' 天后复习'
    else '很顺：升到第 ' || step || ' 级，' || (rules_gre_intervals())[step + 1] || ' 天后复习'
  end
$$;

-- Counts one card toward today's goal (caller holds the day-row lock).
create function gre_count_card(uid uuid, d date) returns void
language sql security definer set search_path = public, pg_temp as $$
  update daily_log set
    cards_done = cards_done + 1,
    gre_done = gre_done or (goal_cards > 0 and cards_done + 1 >= goal_cards)
  where user_id = uid and day = d
$$;

-- Replays a stored attempt for an idempotent resubmission.
create function gre_replay(a gre_attempts) returns jsonb language sql immutable as $$
  select jsonb_build_object('first', a.is_first_attempt_today, 'step', a.step_after, 'due_on', a.due_on_after,
    'why', case when a.kind = 'review' and a.is_first_attempt_today then gre_why(a.grade, a.step_after) end)
$$;

revoke execute on function gre_count_card(uuid, date) from public, anon, authenticated;

-- ---------- next group ----------
-- Due reviews first (lowest step, oldest due, list order); new words only once every due review is in this group.
create function gre_next_group() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  size int := rules_gre_group_size();
  due_total int;
  new_left int;
  reviews jsonb;
  news jsonb := '[]';
begin
  log := open_day();
  select count(*) into due_total from gre_progress p
    where p.user_id = uid and p.due_on <= log.day and p.introduced_on < log.day
      and not exists (select 1 from gre_attempts a where a.user_id = uid and a.word_id = p.word_id
                      and a.credited_day = log.day and a.kind = 'review' and a.is_first_attempt_today);
  select greatest(log.goal_gre_new - count(*), 0) into new_left from gre_progress
    where user_id = uid and introduced_on = log.day;

  select coalesce(jsonb_agg(c order by ord), '[]') into reviews from (
    select jsonb_build_object('type', 'review', 'step', p.step, 'word', gre_word_card(w)) c,
           row_number() over (order by p.step, p.due_on, w.rank) ord
    from gre_progress p join gre_words w on w.id = p.word_id
    where p.user_id = uid and p.due_on <= log.day and p.introduced_on < log.day
      and not exists (select 1 from gre_attempts a where a.user_id = uid and a.word_id = p.word_id
                      and a.credited_day = log.day and a.kind = 'review' and a.is_first_attempt_today)
    order by p.step, p.due_on, w.rank limit size) r;

  if due_total <= size and jsonb_array_length(reviews) < size and new_left > 0 then
    select coalesce(jsonb_agg(jsonb_build_object('type', 'new', 'step', 0, 'word', gre_word_card(w)) order by w.rank), '[]')
      into news from (
        select * from gre_words w
        where not exists (select 1 from gre_progress p where p.user_id = uid and p.word_id = w.id)
        order by w.rank limit least(new_left, size - jsonb_array_length(reviews))) w;
  end if;

  select * into log from daily_log where user_id = uid and day = log.day;
  return jsonb_build_object('day', log.day, 'cards', reviews || news, 'dueRemaining', due_total,
    'newRemaining', new_left, 'cardsDone', log.cards_done, 'goalCards', log.goal_cards);
end $$;

-- ---------- learn ----------
create function gre_learn(p_word_id int, p_client_attempt_id uuid, p_group_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  prior gre_attempts;
  learned_today int;
begin
  log := open_day();
  perform 1 from daily_log where user_id = uid and day = log.day for update; -- serialize per user-day
  select * into prior from gre_attempts where client_attempt_id = p_client_attempt_id and user_id = uid;
  if found then return gre_replay(prior); end if;

  if not exists (select 1 from gre_words where id = p_word_id) then
    raise exception 'unknown word' using errcode = '22023';
  end if;
  if exists (select 1 from gre_progress where user_id = uid and word_id = p_word_id) then
    raise exception 'word already learned' using errcode = '22023';
  end if;
  select count(*) into learned_today from gre_progress where user_id = uid and introduced_on = log.day;
  if learned_today >= log.goal_gre_new then
    raise exception 'new-word allowance for today reached' using errcode = '22023';
  end if;

  insert into gre_progress (user_id, word_id, step, due_on, introduced_on, last_reviewed_on)
    values (uid, p_word_id, 0, log.day + 1, log.day, log.day);
  insert into gre_attempts (user_id, word_id, kind, is_first_attempt_today, credited_day,
                            client_attempt_id, group_id, step_after, due_on_after)
    values (uid, p_word_id, 'learn', true, log.day, p_client_attempt_id, p_group_id, 0, log.day + 1)
    returning * into prior;
  perform gre_count_card(uid, log.day);
  return gre_replay(prior);
end $$;

-- ---------- rate ----------
-- review: the first rating of the day moves the ladder and counts as a card; repeats only log.
-- relearn / learn_check: end-of-group practice, logged only.
create function gre_rate(p_word_id int, p_kind text, p_grade int, p_client_attempt_id uuid, p_group_id uuid,
                         p_reveal_ms int, p_rate_ms int) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  log daily_log;
  prior gre_attempts;
  prog gre_progress;
  intervals int[] := rules_gre_intervals();
  top int := array_length(rules_gre_intervals(), 1) - 1;
  is_first boolean;
  new_step int;
  new_due date;
  earned int;
begin
  if p_kind not in ('review', 'relearn', 'learn_check') then raise exception 'bad kind' using errcode = '22023'; end if;
  if p_grade is null or p_grade not between 0 and 2 then raise exception 'bad grade' using errcode = '22023'; end if;
  log := open_day();
  perform 1 from daily_log where user_id = uid and day = log.day for update; -- serialize per user-day
  select * into prior from gre_attempts where client_attempt_id = p_client_attempt_id and user_id = uid;
  if found then return gre_replay(prior); end if;

  select * into prog from gre_progress where user_id = uid and word_id = p_word_id for update;
  if not found then raise exception 'word not learned' using errcode = '22023'; end if;

  is_first := not exists (select 1 from gre_attempts where user_id = uid and word_id = p_word_id and kind = p_kind
                       and credited_day = log.day and is_first_attempt_today);

  if p_kind = 'learn_check' and prog.introduced_on <> log.day then
    raise exception 'recall check is only for words learned today' using errcode = '22023';
  end if;
  if p_kind = 'relearn' and not exists (select 1 from gre_attempts where user_id = uid and word_id = p_word_id
      and kind = 'review' and credited_day = log.day and is_first_attempt_today and grade = 0) then
    raise exception 'relearn is only for words forgotten today' using errcode = '22023';
  end if;

  if p_kind = 'review' and is_first then
    if not (prog.introduced_on < log.day and prog.due_on <= log.day) then
      raise exception 'word is not due for review' using errcode = '22023';
    end if;
    if p_grade = 0 then
      new_step := case when prog.step <= 1 then 0 else prog.step - rules_gre_lapse_step_back() end;
      new_due := log.day + 1;
    elsif p_grade = 1 then
      new_step := prog.step;
      new_due := log.day + intervals[new_step + 1];
    else
      select coalesce(max(i - 1), -1) into earned from generate_subscripts(intervals, 1) i
        where intervals[i] <= log.day - prog.last_reviewed_on;
      new_step := least(greatest(prog.step + 1, earned), top);
      new_due := log.day + intervals[new_step + 1];
    end if;
    update gre_progress set step = new_step, due_on = new_due, last_reviewed_on = log.day,
      reviews = reviews + 1, lapses = lapses + case when p_grade = 0 then 1 else 0 end
      where user_id = uid and word_id = p_word_id;
    perform gre_count_card(uid, log.day);
  else
    new_step := prog.step;
    new_due := prog.due_on;
  end if;

  insert into gre_attempts (user_id, word_id, kind, grade, correct, is_first_attempt_today, credited_day,
      client_attempt_id, group_id, reveal_ms, rate_ms, step_before, due_on_before, step_after, due_on_after)
    values (uid, p_word_id, p_kind, p_grade, p_grade > 0, is_first, log.day,
      p_client_attempt_id, p_group_id, p_reveal_ms, p_rate_ms, prog.step, prog.due_on, new_step, new_due)
    returning * into prior;
  return gre_replay(prior);
end $$;

-- ---------- statistics (spec §9.3) ----------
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
    'longTerm', (select count(*) from gre_progress where user_id = uid and (rules_gre_intervals())[step + 1] >= 21),
    'dueRemaining', (select count(*) from gre_progress where user_id = uid and due_on <= d and introduced_on < d),
    'backlog', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'dueAtOpen', due_at_open) order by day)
                 from daily_log where user_id = uid and day > d - 14 and due_at_open is not null), '[]'),
    'recallByStep', coalesce((select jsonb_agg(jsonb_build_object('step', step_before,
                       'onTime', jsonb_build_array(on_t[1], on_t[2], on_t[3]),
                       'overdue', jsonb_build_array(over_t[1], over_t[2], over_t[3])) order by step_before)
                 from (select step_before,
                         array[count(*) filter (where grade = 0 and credited_day <= due_on_before),
                               count(*) filter (where grade = 1 and credited_day <= due_on_before),
                               count(*) filter (where grade = 2 and credited_day <= due_on_before)] on_t,
                         array[count(*) filter (where grade = 0 and credited_day > due_on_before),
                               count(*) filter (where grade = 1 and credited_day > due_on_before),
                               count(*) filter (where grade = 2 and credited_day > due_on_before)] over_t
                       from gre_attempts
                       where user_id = uid and kind = 'review' and is_first_attempt_today and grade is not null
                       group by step_before) s), '[]'),
    -- Groups with at least two answers in the last 14 days; first-card time isn't observable.
    'groupMedianSec', (select percentile_cont(0.5) within group (order by secs) from (
                         select extract(epoch from max(created_at) - min(created_at)) secs
                         from gre_attempts where user_id = uid and group_id is not null and credited_day > d - 14
                         group by group_id having count(*) >= 2) g),
    'legacyMc', (select jsonb_build_object('correct', count(*) filter (where correct), 'attempts', count(*))
                 from gre_attempts where user_id = uid and kind = 'mc_legacy' and is_first_attempt_today)
  );
end $$;

-- ---------- grants ----------
revoke execute on function gre_next_group(), gre_learn(int, uuid, uuid),
  gre_rate(int, text, int, uuid, uuid, int, int) from public, anon;
grant execute on function gre_next_group(), gre_learn(int, uuid, uuid),
  gre_rate(int, text, int, uuid, uuid, int, int) to authenticated;
