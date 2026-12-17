-- Personal memory, first version (docs/superpowers/specs/2026-11-18-personal-memory-design.md).
-- memory_sources keeps what the user wrote or said, word for word: AI processing never changes body.
-- memory_items are what the AI extracted, each tied to its sources. A later source on the same experience
-- adds a fact; it never rewrites a title or summary, so the user's edits are never overwritten.
-- memory_uses records each time an item was given to question writing, the prep card or the advice, so
-- every "参考了…" note on screen comes from this table, not from AI text.
-- Scoring never reads any of it.

create table memory_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('note', 'profile', 'answer')),
  body text not null check (length(body) between 1 and 8000),
  evaluation_id uuid unique references interview_evaluations(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'done', 'error')),
  attempts int not null default 0,
  claim_token uuid,
  lease_until timestamptz,
  error_code text check (length(error_code) <= 40),
  items_added int not null default 0,
  prompt_version text,
  model_id text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index memory_sources_user on memory_sources (user_id, created_at desc);

create table memory_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('background', 'experience', 'idea', 'preference')),
  title text not null check (length(title) between 1 and 120),
  summary text not null check (length(summary) between 1 and 1000),
  keywords text[] not null default '{}',
  -- Later sources on the same item: [{ sourceId, text }]. Added by the AI, shown apart, never merged into summary.
  facts jsonb not null default '[]'::jsonb check (jsonb_typeof(facts) = 'array'),
  status text not null check (status in ('active', 'needs_review', 'disabled')),
  -- Why it waits: said in a practice answer (transcription may be wrong), or the AI was unsure / found a conflict.
  review_reason text check (review_reason in ('from_answer', 'uncertain')),
  origin text not null check (origin in ('note', 'profile', 'answer')),
  origin_source_id uuid references memory_sources(id) on delete set null,
  origin_index int,
  edited_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (origin_source_id, origin_index)
);
create index memory_items_user on memory_items (user_id, updated_at desc);

create table memory_item_sources (
  item_id uuid not null references memory_items(id) on delete cascade,
  source_id uuid not null references memory_sources(id) on delete cascade,
  primary key (item_id, source_id)
);

create table memory_uses (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id uuid references memory_items(id) on delete set null,
  title text not null,
  kind text not null,
  purpose text not null check (purpose in ('question', 'prep', 'advice')),
  session_id uuid references interview_sessions(id) on delete cascade,
  evaluation_id uuid references interview_evaluations(id) on delete cascade,
  created_at timestamptz not null default now()
);
create unique index memory_uses_once on memory_uses (item_id, purpose, coalesce(session_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(evaluation_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index memory_uses_user on memory_uses (user_id, created_at desc);

-- Reads go through RLS; every write goes through the functions below.
alter table memory_sources enable row level security;
alter table memory_items enable row level security;
alter table memory_item_sources enable row level security;
alter table memory_uses enable row level security;
create policy memory_sources_own on memory_sources for select using (user_id = auth.uid());
create policy memory_items_own on memory_items for select using (user_id = auth.uid());
create policy memory_item_sources_own on memory_item_sources for select
  using (exists (select 1 from memory_items i where i.id = item_id and i.user_id = auth.uid()));
create policy memory_uses_own on memory_uses for select using (user_id = auth.uid());
revoke insert, update, delete on memory_sources, memory_items, memory_item_sources, memory_uses from anon, authenticated;
grant select on memory_sources, memory_items, memory_item_sources, memory_uses to authenticated;

-- Which items a task may use. One place, so the rule cannot drift between callers:
--   active: everything.
--   needs_review because it came from an answer: question writing and the prep card (shown as 待核对), not the advice.
--   needs_review because the AI was unsure, or disabled: nothing.
create function memory_usable(p_status text, p_reason text, p_purpose text) returns boolean language sql immutable as $$
  select p_status = 'active' or (p_status = 'needs_review' and p_reason = 'from_answer' and p_purpose in ('question', 'prep'))
$$;

create function memory_source_json(s memory_sources) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object('id', s.id, 'kind', s.kind, 'body', s.body, 'evaluationId', s.evaluation_id, 'status', s.status,
    'attempts', s.attempts, 'errorCode', s.error_code, 'itemsAdded', s.items_added, 'createdAt', s.created_at, 'processedAt', s.processed_at)
$$;

create function memory_item_json(i memory_items) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object('id', i.id, 'kind', i.kind, 'title', i.title, 'summary', i.summary, 'keywords', to_jsonb(i.keywords),
    'facts', i.facts, 'status', i.status, 'reviewReason', i.review_reason, 'origin', i.origin, 'editedAt', i.edited_at,
    'createdAt', i.created_at, 'updatedAt', i.updated_at)
$$;

-- ---------- adding sources ----------

-- A note or a profile snapshot, saved as written. The same profile text twice in a row is not saved again.
create function memory_add(p_kind text, p_body text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  s memory_sources;
  b text := btrim(coalesce(p_body, ''));
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_kind is null or p_kind not in ('note', 'profile') or length(b) = 0 or length(b) > 8000 then
    perform interview_fail('HC400', 'invalid memory source');
  end if;
  if p_kind = 'profile' then
    select * into s from memory_sources where user_id = uid and kind = 'profile' order by created_at desc limit 1;
    if found and s.body = b then return memory_source_json(s); end if;
  end if;
  insert into memory_sources (user_id, kind, body) values (uid, p_kind, b) returning * into s;
  return memory_source_json(s);
end $$;

-- A scored answer's transcript, once per evaluation. Returns null when there is nothing to learn from.
create function memory_enqueue_answer(p_evaluation_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  t text;
  s memory_sources;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select btrim(tk.transcript) into t from interview_evaluations e
    join interview_sessions ss on ss.id = e.session_id
    join interview_takes tk on tk.session_id = ss.id and tk.take_no = ss.selected_take_no
  where e.id = p_evaluation_id and e.user_id = uid and e.status = 'valid';
  if t is null or length(t) = 0 then return null; end if;
  insert into memory_sources (user_id, kind, body, evaluation_id) values (uid, 'answer', left(t, 8000), p_evaluation_id)
  on conflict (evaluation_id) do nothing;
  select * into s from memory_sources where evaluation_id = p_evaluation_id and user_id = uid;
  return memory_source_json(s);
end $$;

-- ---------- processing (api/interview/coach.ts, action memory) ----------

-- Sources that may be claimed now: pending, failed with attempts left, or a lease that ran out.
create function memory_pending() returns jsonb language sql stable security definer
set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(s.id order by s.created_at), '[]'::jsonb) from (
    select id, created_at from memory_sources where user_id = auth.uid()
      and (status = 'pending' or (status = 'error' and attempts < 3) or (status = 'processing' and lease_until < now()))
    order by created_at limit 5) s
$$;

create function memory_claim(p_source_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  s memory_sources;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from memory_sources where id = p_source_id and user_id = uid for update;
  if not found then perform interview_fail('HC404', 'source not found'); end if;
  if s.status = 'done' then return jsonb_build_object('claimed', false, 'reason', 'final', 'source', memory_source_json(s)); end if;
  if s.status = 'processing' and s.lease_until >= now() then
    return jsonb_build_object('claimed', false, 'reason', 'held', 'source', memory_source_json(s));
  end if;
  if s.status = 'error' and s.attempts >= 3 then
    return jsonb_build_object('claimed', false, 'reason', 'budget', 'source', memory_source_json(s));
  end if;
  update memory_sources set status = 'processing', attempts = attempts + 1, claim_token = gen_random_uuid(),
    lease_until = now() + interval '3 minutes', error_code = null
  where id = s.id returning * into s;
  return jsonb_build_object('claimed', true, 'token', s.claim_token, 'source', memory_source_json(s),
    'existing', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'title', i.title) order by i.updated_at desc)
      from (select * from memory_items where user_id = uid order by updated_at desc limit 40) i), '[]'::jsonb));
end $$;

-- Saves what the AI extracted, once. A retry with the same source cannot add a second copy: new items are
-- unique per (source, index), links per (item, source), and a fact from this source is added only once.
create function memory_save(p_source_id uuid, p_token uuid, p_items jsonb, p_prompt_version text, p_model_id text)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  s memory_sources;
  x jsonb;
  idx int := 0;
  target uuid;
  added int := 0;
  new_id uuid;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from memory_sources where id = p_source_id and user_id = uid for update;
  if not found then perform interview_fail('HC404', 'source not found'); end if;
  if s.status <> 'processing' or s.claim_token is distinct from p_token then perform interview_fail('HC409', 'stale claim'); end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 5
     or length(coalesce(p_prompt_version, '')) > 40 or length(coalesce(p_model_id, '')) > 100 then
    perform interview_fail('HC400', 'invalid memory items');
  end if;
  for x in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(x->'kind') is distinct from 'string' or jsonb_typeof(x->'title') is distinct from 'string'
       or jsonb_typeof(x->'summary') is distinct from 'string' or jsonb_typeof(x->'keywords') is distinct from 'array'
       or jsonb_typeof(x->'uncertain') is distinct from 'boolean'
       or (s.kind = 'answer' and x->>'kind' not in ('experience', 'idea')) then
      perform interview_fail('HC400', 'invalid memory items');
    end if;
    target := null;
    if jsonb_typeof(x->'matchId') = 'string' then
      select id into target from memory_items where id = (x->>'matchId')::uuid and user_id = uid;
    end if;
    if target is not null then
      insert into memory_item_sources (item_id, source_id) values (target, s.id) on conflict do nothing;
      update memory_items set facts = facts || jsonb_build_array(jsonb_build_object('sourceId', s.id, 'text', x->>'summary')),
        updated_at = now()
      where id = target and not facts @> jsonb_build_array(jsonb_build_object('sourceId', s.id));
    else
      insert into memory_items (user_id, kind, title, summary, keywords, status, review_reason, origin, origin_source_id, origin_index)
      values (uid, x->>'kind', x->>'title', x->>'summary',
        array(select jsonb_array_elements_text(x->'keywords')),
        case when (x->>'uncertain')::boolean or s.kind = 'answer' then 'needs_review' else 'active' end,
        case when (x->>'uncertain')::boolean then 'uncertain' when s.kind = 'answer' then 'from_answer' end,
        s.kind, s.id, idx)
      on conflict (origin_source_id, origin_index) do nothing
      returning id into new_id;
      if new_id is not null then
        insert into memory_item_sources (item_id, source_id) values (new_id, s.id) on conflict do nothing;
        added := added + 1;
      end if;
      new_id := null;
    end if;
    idx := idx + 1;
  end loop;
  update memory_sources set status = 'done', claim_token = null, lease_until = null, error_code = null, items_added = added,
    processed_at = now(), prompt_version = p_prompt_version, model_id = p_model_id
  where id = s.id returning * into s;
  return memory_source_json(s);
end $$;

create function memory_fail(p_source_id uuid, p_token uuid, p_code text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare s memory_sources;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  update memory_sources set status = 'error', error_code = left(coalesce(p_code, 'internal'), 40), claim_token = null, lease_until = null
  where id = p_source_id and user_id = auth.uid() and status = 'processing' and claim_token = p_token returning * into s;
  if not found then select * into s from memory_sources where id = p_source_id and user_id = auth.uid(); end if;
  if not found then perform interview_fail('HC404', 'source not found'); end if;
  return memory_source_json(s);
end $$;

-- The user's retry button: a failed source gets a fresh set of attempts. Nothing to retype.
create function memory_retry(p_source_id uuid) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare s memory_sources;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  update memory_sources set status = 'pending', attempts = 0, error_code = null
  where id = p_source_id and user_id = auth.uid() and status = 'error' returning * into s;
  if not found then select * into s from memory_sources where id = p_source_id and user_id = auth.uid(); end if;
  if not found then perform interview_fail('HC404', 'source not found'); end if;
  return memory_source_json(s);
end $$;

-- ---------- the user's changes ----------

-- Edit, confirm, disable or enable. Any edit or confirmation by the user makes the item active and theirs:
-- a later AI pass only adds facts, so it cannot undo this.
create function memory_item_update(p_item_id uuid, p_patch jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  i memory_items;
  st text := p_patch->>'status';
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into i from memory_items where id = p_item_id and user_id = auth.uid() for update;
  if not found then perform interview_fail('HC404', 'item not found'); end if;
  if jsonb_typeof(p_patch) is distinct from 'object'
     or (p_patch ? 'title' and (jsonb_typeof(p_patch->'title') <> 'string' or length(btrim(p_patch->>'title')) not between 1 and 120))
     or (p_patch ? 'summary' and (jsonb_typeof(p_patch->'summary') <> 'string' or length(btrim(p_patch->>'summary')) not between 1 and 1000))
     or (p_patch ? 'kind' and p_patch->>'kind' not in ('background', 'experience', 'idea', 'preference'))
     or (p_patch ? 'status' and st not in ('active', 'disabled')) then
    perform interview_fail('HC400', 'invalid memory edit');
  end if;
  update memory_items set
    title = coalesce(btrim(p_patch->>'title'), title),
    summary = coalesce(btrim(p_patch->>'summary'), summary),
    kind = coalesce(p_patch->>'kind', kind),
    status = case when st is not null then st when p_patch ?| array['title', 'summary', 'kind'] and status = 'needs_review' then 'active' else status end,
    review_reason = case when coalesce(st, 'active') = 'active' and (st is not null or p_patch ?| array['title', 'summary', 'kind']) then null else review_reason end,
    edited_at = now(), updated_at = now()
  where id = i.id returning * into i;
  return memory_item_json(i);
end $$;

create function memory_item_delete(p_item_id uuid) returns void language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  delete from memory_items where id = p_item_id and user_id = auth.uid();
end $$;

-- ---------- using memory ----------

-- Recurring weaknesses in the last 5 scored answers: a tag seen in at least 2 of them.
create function memory_performance() returns jsonb language sql stable security definer
set search_path = public, pg_temp as $$
  with recent as (
    select id from interview_evaluations where user_id = auth.uid() and status = 'valid' order by created_at desc limit 5
  )
  select jsonb_build_object('window', (select count(*) from recent),
    'weaknesses', coalesce((select jsonb_agg(jsonb_build_object('tag', w.tag, 'nameZh', t.name_zh, 'count', w.n) order by w.n desc, t.sort)
      from (select tag, count(distinct evaluation_id) n from evaluation_weaknesses
            where evaluation_id in (select id from recent) and state = 'present' group by tag having count(distinct evaluation_id) >= 2) w
      join weakness_tags t on t.code = w.tag), '[]'::jsonb))
$$;

-- Items a task may use (memory_usable), with how often each was used to write a question lately, so
-- question writing can rotate instead of circling one familiar project.
create function memory_for(p_purpose text) returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_purpose is null or p_purpose not in ('question', 'prep', 'advice') then perform interview_fail('HC400', 'bad purpose'); end if;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(memory_item_json(i) || jsonb_build_object('recentUses',
        (select count(*) from memory_uses u where u.item_id = i.id and u.purpose = 'question' and u.created_at > now() - interval '21 days'))
      order by i.updated_at desc)
      from (select * from memory_items where user_id = auth.uid() and memory_usable(status, review_reason, p_purpose)
            order by updated_at desc limit 200) i), '[]'::jsonb),
    'performance', memory_performance());
end $$;

-- Records what was actually given to a task. Only usable items of this user count; title and kind are kept
-- as they were, so the note under an old card does not change when the item is edited later.
create function memory_record_use(p_item_ids uuid[], p_purpose text, p_session_id uuid, p_evaluation_id uuid) returns int
language plpgsql security definer
set search_path = public, pg_temp as $$
declare n int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_purpose is null or p_purpose not in ('question', 'prep', 'advice') then perform interview_fail('HC400', 'bad purpose'); end if;
  if p_session_id is not null and not exists (select 1 from interview_sessions where id = p_session_id and user_id = auth.uid()) then
    perform interview_fail('HC404', 'session not found');
  end if;
  if p_evaluation_id is not null and not exists (select 1 from interview_evaluations where id = p_evaluation_id and user_id = auth.uid()) then
    perform interview_fail('HC404', 'evaluation not found');
  end if;
  insert into memory_uses (user_id, item_id, title, kind, purpose, session_id, evaluation_id)
  select auth.uid(), i.id, i.title, i.kind, p_purpose, p_session_id, p_evaluation_id from memory_items i
  where i.id = any(coalesce(p_item_ids, '{}')) and i.user_id = auth.uid() and memory_usable(i.status, i.review_reason, p_purpose)
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- evaluation_json (0024) plus memoryUsed: the items the advice for this answer actually used, as recorded.
create or replace function evaluation_json(e interview_evaluations) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', e.id, 'sessionId', e.session_id, 'status', e.status, 'errorCode', e.error_code, 'userMessage', e.user_message,
    'attempts', e.attempts, 'manualRetries', e.manual_retries,
    'scores', case when e.status = 'valid' then jsonb_build_object('relevance', e.score_relevance, 'structure', e.score_structure,
                'specificity', e.score_specificity, 'language', e.score_language) end,
    'overall', e.overall, 'quotes', e.quotes,
    'weaknesses', coalesce((select jsonb_agg(jsonb_build_object('tag', w.tag, 'nameZh', t.name_zh, 'evidence', w.evidence_quote) order by t.sort)
       from evaluation_weaknesses w join weakness_tags t on t.code = w.tag
       where w.evaluation_id = e.id and w.state = 'present'), '[]'::jsonb),
    'takeNo', s.selected_take_no,
    'transcript', (select tk.transcript from interview_takes tk where tk.session_id = e.session_id and tk.take_no = s.selected_take_no),
    'coachingStatus', e.coaching_status, 'coachErrorCode', e.coach_error_kind, 'coachAttempts', e.coach_attempts,
    'advice', e.coaching->'advice', 'vocabulary', e.coaching->'vocabulary',
    'memoryUsed', coalesce((select jsonb_agg(jsonb_build_object('title', u.title, 'kind', u.kind) order by u.id)
       from memory_uses u where u.evaluation_id = e.id and u.purpose = 'advice'), '[]'::jsonb),
    'createdAt', e.created_at)
  from interview_sessions s where s.id = e.session_id
$$;

-- ---------- privileges ----------
revoke execute on function memory_usable(text, text, text), memory_source_json(memory_sources), memory_item_json(memory_items)
  from public, anon, authenticated;
revoke execute on function memory_add(text, text), memory_enqueue_answer(uuid), memory_pending(), memory_claim(uuid),
  memory_save(uuid, uuid, jsonb, text, text), memory_fail(uuid, uuid, text), memory_retry(uuid), memory_item_update(uuid, jsonb),
  memory_item_delete(uuid), memory_performance(), memory_for(text), memory_record_use(uuid[], text, uuid, uuid) from public, anon;
grant execute on function memory_add(text, text), memory_enqueue_answer(uuid), memory_pending(), memory_claim(uuid),
  memory_save(uuid, uuid, jsonb, text, text), memory_fail(uuid, uuid, text), memory_retry(uuid), memory_item_update(uuid, jsonb),
  memory_item_delete(uuid), memory_performance(), memory_for(text), memory_record_use(uuid[], text, uuid, uuid) to authenticated, service_role;
