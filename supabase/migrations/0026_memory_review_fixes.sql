-- Fixes from docs/reviews/codex/2026-11-18-personal-memory-review (M1, M3–M6).
-- M3: every later fact keeps its own review state, set by the same rule as a new item.
-- M1: memory_for returns, per task, the facts that task may use (memory_usable), so they reach the prompts.
-- M4: a profile describes now: a new profile retires what the previous one gave, unless the user edited it.
-- M6: an edit to the text rebuilds the keywords unless the user gives them.
-- M5: valid advice queues its answer for memory in the same transaction.

alter table memory_items add column replaced_at timestamptz;

-- Facts saved before this migration were all treated as confirmed; say so explicitly.
update memory_items set facts = (select coalesce(jsonb_agg(case when f ? 'status' then f else f || '{"status": "active"}'::jsonb end), '[]'::jsonb)
  from jsonb_array_elements(facts) f) where facts <> '[]'::jsonb;

-- The facts of an item a task may use, by the same rule as items.
create function memory_facts_for(p_facts jsonb, p_purpose text) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(p_facts) f
  where memory_usable(coalesce(f->>'status', 'active'), f->>'reason', p_purpose)
$$;

create or replace function memory_item_json(i memory_items) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object('id', i.id, 'kind', i.kind, 'title', i.title, 'summary', i.summary, 'keywords', to_jsonb(i.keywords),
    'facts', i.facts, 'status', i.status, 'reviewReason', i.review_reason, 'origin', i.origin, 'editedAt', i.edited_at,
    'replacedAt', i.replaced_at, 'createdAt', i.created_at, 'updatedAt', i.updated_at)
$$;

-- Plain English words of a text, for keywords after an edit. Chinese text gives none: the item then
-- still rotates into questions, but is never called "related" on words it no longer has.
create function memory_keywords_of(p_text text) returns text[] language sql immutable as $$
  select coalesce(array(select w from (select distinct on (w) w, ord from regexp_split_to_table(lower(coalesce(p_text, '')), '[^a-z0-9+#]+')
      with ordinality as t(w, ord)
    where length(w) >= 3 and w !~ '^[0-9]+$' and w not in ('the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'had', 'was', 'were',
      'are', 'you', 'your', 'our', 'their', 'they', 'them', 'what', 'when', 'where', 'which', 'who', 'how', 'why', 'about', 'into', 'over',
      'than', 'then', 'there', 'these', 'those', 'been', 'being', 'would', 'could', 'should', 'will', 'just', 'also', 'very', 'much', 'more',
      'most', 'some', 'any', 'actually', 'really', 'did', 'not')
    order by w, ord) x order by ord limit 8), '{}')
$$;

-- ---------- adding sources (M4) ----------

-- A profile snapshot retires what earlier snapshots gave, except items the user edited (theirs now).
-- An empty profile retires them and saves nothing. The same text again is not saved twice, unless it was cleared since.
create or replace function memory_add(p_kind text, p_body text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  s memory_sources;
  b text := btrim(coalesce(p_body, ''));
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_kind is null or p_kind not in ('note', 'profile') or length(b) > 8000 or (p_kind = 'note' and length(b) = 0) then
    perform interview_fail('HC400', 'invalid memory source');
  end if;
  if p_kind = 'profile' then
    select * into s from memory_sources where user_id = uid and kind = 'profile' order by created_at desc limit 1;
    if found and s.body = b and not exists (select 1 from memory_items where origin_source_id = s.id and replaced_at is not null) then
      return memory_source_json(s);
    end if;
    update memory_items set status = 'disabled', replaced_at = now(), updated_at = now()
    where user_id = uid and origin = 'profile' and edited_at is null and replaced_at is null;
    if length(b) = 0 then return null; end if;
  end if;
  insert into memory_sources (user_id, kind, body) values (uid, p_kind, b) returning * into s;
  return memory_source_json(s);
end $$;

-- ---------- processing ----------

-- Extraction sees kind, title and the start of each summary; retired profile items are not offered for matching.
create or replace function memory_claim(p_source_id uuid) returns jsonb language plpgsql security definer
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
    'existing', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'title', i.title, 'summary', left(i.summary, 150))
        order by i.updated_at desc)
      from (select * from memory_items where user_id = uid and replaced_at is null order by updated_at desc limit 40) i), '[]'::jsonb));
end $$;

-- As in 0025, plus (M3) a fact gets the review state a new item would get, and (M1) its keywords join the
-- item's unless the user edited the item.
create or replace function memory_save(p_source_id uuid, p_token uuid, p_items jsonb, p_prompt_version text, p_model_id text)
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
  unsure boolean;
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
    unsure := (x->>'uncertain')::boolean;
    target := null;
    if jsonb_typeof(x->'matchId') = 'string' then
      select id into target from memory_items where id = (x->>'matchId')::uuid and user_id = uid and replaced_at is null;
    end if;
    if target is not null then
      insert into memory_item_sources (item_id, source_id) values (target, s.id) on conflict do nothing;
      update memory_items set
        facts = facts || jsonb_build_array(jsonb_build_object('sourceId', s.id, 'text', x->>'summary',
          'status', case when unsure or s.kind = 'answer' then 'needs_review' else 'active' end,
          'reason', case when unsure then 'uncertain' when s.kind = 'answer' then 'from_answer' end)),
        keywords = case when edited_at is null
          then (select coalesce(array_agg(k), '{}') from (select distinct k from unnest(keywords || array(select jsonb_array_elements_text(x->'keywords'))) k limit 12) z)
          else keywords end,
        updated_at = now()
      where id = target and not facts @> jsonb_build_array(jsonb_build_object('sourceId', s.id));
    else
      insert into memory_items (user_id, kind, title, summary, keywords, status, review_reason, origin, origin_source_id, origin_index)
      values (uid, x->>'kind', x->>'title', x->>'summary',
        array(select jsonb_array_elements_text(x->'keywords')),
        case when unsure or s.kind = 'answer' then 'needs_review' else 'active' end,
        case when unsure then 'uncertain' when s.kind = 'answer' then 'from_answer' end,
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

-- ---------- the user's changes ----------

-- Confirm or remove one later fact. The item's own state is not touched.
create function memory_fact_update(p_item_id uuid, p_source_id uuid, p_action text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare i memory_items;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_action is null or p_action not in ('confirm', 'remove') then perform interview_fail('HC400', 'bad action'); end if;
  select * into i from memory_items where id = p_item_id and user_id = auth.uid() for update;
  if not found then perform interview_fail('HC404', 'item not found'); end if;
  update memory_items set facts = (select coalesce(jsonb_agg(case when f->>'sourceId' = p_source_id::text
        then f || jsonb_build_object('status', 'active', 'reason', null) else f end), '[]'::jsonb)
      from jsonb_array_elements(facts) f where p_action = 'confirm' or f->>'sourceId' is distinct from p_source_id::text),
    edited_at = now(), updated_at = now()
  where id = i.id returning * into i;
  return memory_item_json(i);
end $$;

-- As in 0025, plus keywords (M6): given ones are cleaned and kept; otherwise a change to title or summary rebuilds them.
create or replace function memory_item_update(p_item_id uuid, p_patch jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  i memory_items;
  st text := p_patch->>'status';
  kw text[];
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into i from memory_items where id = p_item_id and user_id = auth.uid() for update;
  if not found then perform interview_fail('HC404', 'item not found'); end if;
  if jsonb_typeof(p_patch) is distinct from 'object'
     or (p_patch ? 'title' and (jsonb_typeof(p_patch->'title') <> 'string' or length(btrim(p_patch->>'title')) not between 1 and 120))
     or (p_patch ? 'summary' and (jsonb_typeof(p_patch->'summary') <> 'string' or length(btrim(p_patch->>'summary')) not between 1 and 1000))
     or (p_patch ? 'kind' and p_patch->>'kind' not in ('background', 'experience', 'idea', 'preference'))
     or (p_patch ? 'status' and st not in ('active', 'disabled'))
     or (p_patch ? 'keywords' and (jsonb_typeof(p_patch->'keywords') <> 'array' or jsonb_array_length(p_patch->'keywords') > 12
         or exists (select 1 from jsonb_array_elements(p_patch->'keywords') k where jsonb_typeof(k) <> 'string' or length(k #>> '{}') > 40))) then
    perform interview_fail('HC400', 'invalid memory edit');
  end if;
  kw := case
    when p_patch ? 'keywords' then array(select distinct lower(btrim(k)) from jsonb_array_elements_text(p_patch->'keywords') k where btrim(k) <> '')
    when p_patch ?| array['title', 'summary'] then memory_keywords_of(coalesce(btrim(p_patch->>'title'), i.title) || ' ' || coalesce(btrim(p_patch->>'summary'), i.summary))
    else i.keywords end;
  update memory_items set
    title = coalesce(btrim(p_patch->>'title'), title),
    summary = coalesce(btrim(p_patch->>'summary'), summary),
    kind = coalesce(p_patch->>'kind', kind),
    keywords = kw,
    status = case when st is not null then st when p_patch ?| array['title', 'summary', 'kind', 'keywords'] and status = 'needs_review' then 'active' else status end,
    review_reason = case when coalesce(st, 'active') = 'active' and (st is not null or p_patch ?| array['title', 'summary', 'kind', 'keywords']) then null else review_reason end,
    replaced_at = case when st = 'active' then null else replaced_at end,
    edited_at = now(), updated_at = now()
  where id = i.id returning * into i;
  return memory_item_json(i);
end $$;

-- ---------- using memory (M1) ----------

create or replace function memory_for(p_purpose text) returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_purpose is null or p_purpose not in ('question', 'prep', 'advice') then perform interview_fail('HC400', 'bad purpose'); end if;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(memory_item_json(i) || jsonb_build_object(
        'facts', memory_facts_for(i.facts, p_purpose),
        'recentUses', (select count(*) from memory_uses u where u.item_id = i.id and u.purpose = 'question' and u.created_at > now() - interval '21 days'))
      order by i.updated_at desc)
      from (select * from memory_items where user_id = auth.uid() and memory_usable(status, review_reason, p_purpose)
            order by updated_at desc limit 200) i), '[]'::jsonb),
    'performance', memory_performance());
end $$;

-- ---------- M5: queue the answer with the advice ----------

-- As in 0024, plus: valid advice queues this answer's transcript for memory in the same transaction.
create or replace function coach_save(p_evaluation_id uuid, p_token uuid, p_status text, p_error_code text, p_advice jsonb,
  p_prompt_version text, p_model_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  e interview_evaluations;
  n int;
  v jsonb := p_advice->'vocabulary';
  v_status text;
  v_count int;
  t text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  e := evaluation_lock(p_evaluation_id);
  if e.coaching_status <> 'processing' or e.coach_claim_token is distinct from p_token then
    perform interview_fail('HC409', 'stale claim');
  end if;
  if p_status is null or p_status not in ('valid', 'invalid', 'error') or length(coalesce(p_error_code, '')) > 40
     or length(coalesce(p_prompt_version, '')) > 40 or length(coalesce(p_model_id, '')) > 100 then
    perform interview_fail('HC400', 'invalid advice status');
  end if;
  if p_status = 'valid' then
    n := case when jsonb_typeof(p_advice->'advice') = 'array' then jsonb_array_length(p_advice->'advice') end;
    if n is null or n not between rules_advice_min() and rules_advice_max()
       or exists (select 1 from jsonb_array_elements(p_advice->'advice') a
                  where jsonb_typeof(a->'quote') is distinct from 'string' or jsonb_typeof(a->'problem') is distinct from 'string'
                     or jsonb_typeof(a->'fix') is distinct from 'string') then
      perform interview_fail('HC400', 'invalid advice');
    end if;
    if p_advice ? 'vocabulary' then
      if jsonb_typeof(v) is distinct from 'object' or jsonb_typeof(v->'status') is distinct from 'string'
         or jsonb_typeof(v->'items') is distinct from 'array' then
        perform interview_fail('HC400', 'invalid vocabulary');
      end if;
      v_status := v->>'status';
      v_count := jsonb_array_length(v->'items');
      if v_count > rules_vocabulary_max() or v_status not in ('complete', 'partial', 'unavailable')
         or (v_status = 'partial' and v_count = 0) or (v_status = 'unavailable' and v_count > 0) then
        perform interview_fail('HC400', 'invalid vocabulary');
      end if;
      if exists (select 1 from jsonb_array_elements(v->'items') x
                 where jsonb_typeof(x->'id') is distinct from 'string' or jsonb_typeof(x->'source') is distinct from 'string'
                    or jsonb_typeof(x->'suggestion') is distinct from 'string' or jsonb_typeof(x->'note') is distinct from 'string'
                    or jsonb_typeof(x->'start') is distinct from 'number' or jsonb_typeof(x->'end') is distinct from 'number') then
        perform interview_fail('HC400', 'invalid vocabulary');
      end if;
    end if;
  end if;
  update interview_evaluations set coaching_status = p_status,
    coaching = case when p_status = 'valid' then jsonb_build_object('advice', p_advice->'advice')
      || case when p_advice ? 'vocabulary' then jsonb_build_object('vocabulary', v) else '{}'::jsonb end
      else coaching end,
    coach_error_kind = case when p_status = 'valid' then null else coalesce(p_error_code, p_status) end,
    coach_lease_until = null, coaching_prompt_version = p_prompt_version, coaching_model_id = p_model_id, updated_at = now()
  where id = e.id returning * into e;
  if p_status = 'valid' then
    select btrim(tk.transcript) into t from interview_sessions ss
      join interview_takes tk on tk.session_id = ss.id and tk.take_no = ss.selected_take_no where ss.id = e.session_id;
    if length(coalesce(t, '')) > 0 then
      insert into memory_sources (user_id, kind, body, evaluation_id) values (e.user_id, 'answer', left(t, 8000), e.id)
      on conflict (evaluation_id) do nothing;
    end if;
  end if;
  return evaluation_json(e);
end $$;

revoke execute on function memory_facts_for(jsonb, text), memory_keywords_of(text) from public, anon, authenticated;
revoke execute on function memory_fact_update(uuid, uuid, text) from public, anon;
grant execute on function memory_fact_update(uuid, uuid, text) to authenticated, service_role;
