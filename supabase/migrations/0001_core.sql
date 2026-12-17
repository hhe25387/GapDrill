-- Core schema for Plan 1: profiles, daily check-in log, GRE (spec §10).
-- Rule constants mirrored from shared/rules.ts; tests/int/parity.test.ts pins them equal.

-- ---------- rule mirrors ----------
create function rules_gre_intervals() returns int[] language sql immutable
  as $$ select array[1, 3, 7, 21, 45, 90] $$;
create function rules_gre_review_cap() returns int language sql immutable as $$ select 50 $$;
create function rules_gre_new_per_day() returns int language sql immutable as $$ select 10 $$;
create function rules_day_boundary_hour() returns int language sql immutable as $$ select 4 $$;

-- Practice day: local wall-clock minus the boundary hour; invalid/null tz falls back to UTC.
create function practice_day(ts timestamptz, tz text) returns date language sql stable as $$
  select ((ts at time zone coalesce(
            (select name from pg_timezone_names where name = tz limit 1), 'UTC'))
          - make_interval(hours => rules_day_boundary_hour()))::date
$$;

-- ---------- profiles ----------
create table profiles (
  user_id uuid primary key references auth.users on delete cascade,
  resume_text text not null default '',
  background text not null default '',
  target_roles text not null default '',
  ui_lang text not null default 'en' check (ui_lang in ('en', 'zh')),
  feedback_lang text not null default 'zh' check (feedback_lang in ('en', 'zh')),
  timezone text not null default 'UTC',
  category_weights jsonb not null default '{"project":0.4,"behavioral":0.35,"concept":0.25}',
  updated_at timestamptz not null default now()
);

create function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id) values (new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- Profile timezone for the current user (UTC when missing).
create function current_tz() returns text language sql stable as $$
  select coalesce((select timezone from profiles where user_id = auth.uid()), 'UTC')
$$;

-- ---------- daily_log ----------
create table daily_log (
  user_id uuid not null references auth.users on delete cascade default auth.uid(),
  day date not null,
  goal_interview int not null,
  goal_gre_new int not null,
  goal_gre_review int not null,
  interview_done boolean not null default false,
  gre_new_done boolean not null default false,
  gre_quiz_done boolean not null default false,
  gre_review_done boolean not null default false,
  material_activity boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);

-- ---------- GRE ----------
create table gre_words (
  id serial primary key,
  word text not null unique,
  pos text not null,
  def_en text not null,
  def_zh text,
  example text,
  roots text,
  rank int not null
);

create table gre_progress (
  user_id uuid not null references auth.users on delete cascade default auth.uid(),
  word_id int not null references gre_words on delete cascade,
  step int not null default 0,
  due_on date not null,
  introduced_on date not null,
  reviews int not null default 0,
  lapses int not null default 0,
  primary key (user_id, word_id)
);
create index gre_progress_due on gre_progress (user_id, due_on);

create table gre_attempts (
  id bigserial primary key,
  user_id uuid not null references auth.users on delete cascade default auth.uid(),
  word_id int not null references gre_words on delete cascade,
  kind text not null check (kind in ('new_quiz', 'review')),
  correct boolean not null,
  is_first_attempt_today boolean not null,
  credited_day date not null,
  created_at timestamptz not null default now()
);
-- At most one first attempt per word/kind/day: makes concurrent double-taps safe.
create unique index gre_attempts_first_once on gre_attempts (user_id, word_id, kind, credited_day)
  where is_first_attempt_today;
create index gre_attempts_day on gre_attempts (user_id, credited_day);

-- ---------- RLS ----------
alter table profiles enable row level security;
alter table daily_log enable row level security;
alter table gre_words enable row level security;
alter table gre_progress enable row level security;
alter table gre_attempts enable row level security;

create policy own_profile on profiles for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy read_words on gre_words for select to authenticated using (true);
-- Counting tables are read-only to clients; writes go through security-definer RPCs.
create policy own_daily_log on daily_log for select using (user_id = auth.uid());
create policy own_progress on gre_progress for select using (user_id = auth.uid());
create policy own_attempts on gre_attempts for select using (user_id = auth.uid());
