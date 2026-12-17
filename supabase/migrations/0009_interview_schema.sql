-- Plan 2a: interview tables, RLS and the private recordings bucket (spec §10).
-- Counting writes go through SECURITY DEFINER RPCs (0010); clients only read their own rows.
-- 2b columns (scores, metrics, coaching, repeat schedule) are created now so 2b needs no table rewrites.

-- ---------- rule mirrors (pinned by tests/int/interviewSchema.test.ts) ----------
create function rules_max_takes() returns int language sql immutable as $$ select 3 $$;
create function rules_min_take_seconds() returns int language sql immutable as $$ select 5 $$;
create function rules_time_limit_s() returns int language sql immutable as $$ select 180 $$;

-- ---------- weakness tags (same rows as shared/interview.ts WEAKNESS_TAGS) ----------
create table weakness_tags (
  code text primary key,
  sort int not null unique,
  name_zh text not null,
  name_en text not null,
  description text not null default '',
  applies_to text[] not null
);
insert into weakness_tags (code, sort, name_zh, name_en, applies_to) values
  ('no_conclusion_first', 1, '没有结论先行', 'No conclusion first', '{behavioral,project,concept}'),
  ('off_topic', 2, '偏离问题', 'Off topic', '{behavioral,project,concept}'),
  ('weak_structure', 3, '结构混乱（跳跃、重复）', 'Weak structure', '{behavioral,project,concept}'),
  ('no_closing', 4, '结尾没有收束', 'No closing', '{behavioral,project,concept}'),
  ('limited_vocabulary', 5, '用词单一或不准确', 'Limited vocabulary', '{behavioral,project,concept}'),
  ('vague_no_example', 6, '缺少具体例子', 'Vague, no example', '{behavioral,project}'),
  ('unclear_ownership', 7, '个人贡献不清楚', 'Unclear ownership', '{behavioral,project}'),
  ('missing_result', 8, '缺少结果或收获', 'Missing result', '{behavioral,project}'),
  ('jargon_mismatch', 9, '术语和听众不匹配', 'Jargon mismatch', '{project,concept}'),
  ('shallow_explanation', 10, '解释停留在表面', 'Shallow explanation', '{project,concept}'),
  ('missing_tradeoff', 11, '没有说明取舍', 'Missing trade-off', '{project,concept}');

-- ---------- questions ----------
create table questions (
  id bigserial primary key,
  user_id uuid not null references auth.users on delete cascade,
  category text not null check (category in ('behavioral', 'project', 'concept')),
  text text not null,
  competency text not null check (competency in ('teamwork', 'conflict', 'leadership', 'ownership',
    'failure_learning', 'strengths_self', 'motivation', 'tradeoff', 'design_rationale', 'tech_explain',
    'user_empathy', 'audience_adaptation')),
  topic text not null,
  audience text check (audience in ('tech', 'design', 'general')),
  duplicate_of bigint references questions on delete set null,
  status text not null default 'active' check (status in ('active', 'discarded')),
  repeat_state text not null default 'none' check (repeat_state in ('none', 'scheduled', 'graduated')),
  repeat_stage int not null default 0,
  repeat_due_on date,
  repeat_snoozed_until date,
  last_practiced_on date,
  prompt_version text,
  model_id text,
  created_at timestamptz not null default now()
);
create index questions_user on questions (user_id, created_at desc);

-- ---------- sessions (one practice per user per practice day) ----------
create table interview_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  day date not null,
  question_id bigint not null references questions,
  mode text not null check (mode in ('assisted', 'mock')),
  audience text check (audience in ('tech', 'design', 'general')),
  time_limit_s int not null default rules_time_limit_s(),
  is_repeat boolean not null default false,
  practice_index int not null default 1,
  prep_card jsonb,
  swap_used boolean not null default false,
  status text not null default 'draft' check (status in ('draft', 'recording', 'submitted')),
  device_id text,
  selected_take_no int,
  submitted_at timestamptz,
  credited_day date,
  schedule_applied boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, day)
);
create index interview_sessions_question on interview_sessions (question_id);

-- ---------- takes ----------
create table interview_takes (
  id bigserial primary key,
  user_id uuid not null references auth.users on delete cascade,
  session_id uuid not null references interview_sessions on delete cascade,
  client_take_id uuid not null,
  take_no int not null check (take_no between 1 and 3),
  storage_path text not null unique,
  mime text not null,
  status text not null default 'confirmed' check (status in ('confirmed')),
  duration_s numeric not null,
  vad_segments jsonb,
  recorded_at_client timestamptz,
  confirmed_at timestamptz not null default now(),
  deleted_at timestamptz,
  transcript text,
  words jsonb,
  asr_quality jsonb,
  transcriber_id text,
  unique (session_id, take_no),
  unique (session_id, client_take_id)
);

-- ---------- evaluations (task rows; 2a creates them pending on submit) ----------
create table interview_evaluations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  session_id uuid not null unique references interview_sessions on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'valid', 'invalid', 'error', 'insufficient')),
  error_code text,
  user_message text,
  attempts int not null default 0,
  manual_retries int not null default 0,
  lease_until timestamptz,
  raw_output jsonb,
  score_relevance int check (score_relevance between 1 and 5),
  score_structure int check (score_structure between 1 and 5),
  score_specificity int check (score_specificity between 1 and 5),
  score_language int check (score_language between 1 and 5),
  overall numeric(2, 1),
  quotes jsonb,
  metrics jsonb,
  metrics_version text,
  rubric_version text,
  scoring_prompt_version text,
  model_id text,
  coaching_status text not null default 'pending'
    check (coaching_status in ('pending', 'processing', 'valid', 'invalid', 'error')),
  coaching jsonb,
  comparison jsonb,
  coaching_prompt_version text,
  coaching_model_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table evaluation_weaknesses (
  user_id uuid not null references auth.users on delete cascade,
  evaluation_id uuid not null references interview_evaluations on delete cascade,
  tag text not null references weakness_tags,
  state text not null check (state in ('present', 'not_found', 'unable', 'not_applicable')),
  evidence_quote text,
  evidence_offsets int[],
  primary key (evaluation_id, tag)
);

-- ---------- RLS: read own rows only; no client writes ----------
alter table weakness_tags enable row level security;
alter table questions enable row level security;
alter table interview_sessions enable row level security;
alter table interview_takes enable row level security;
alter table interview_evaluations enable row level security;
alter table evaluation_weaknesses enable row level security;

create policy read_tags on weakness_tags for select to authenticated using (true);
create policy own_questions on questions for select using (user_id = auth.uid());
create policy own_sessions on interview_sessions for select using (user_id = auth.uid());
create policy own_takes on interview_takes for select using (user_id = auth.uid());
create policy own_evaluations on interview_evaluations for select using (user_id = auth.uid());
create policy own_weaknesses on evaluation_weaknesses for select using (user_id = auth.uid());

-- ---------- recordings bucket: private, owner folder = first path segment ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 20971520,
        array['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav']);

create policy recordings_read_own on storage.objects for select to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
create policy recordings_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
-- upsert (retrying an upload of the same take) needs update on the owner's own objects.
create policy recordings_update_own on storage.objects for update to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
