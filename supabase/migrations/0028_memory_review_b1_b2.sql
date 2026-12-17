-- Fixes from docs/reviews/codex/2026-11-19-memory-bias-guards-review (B1, B2).
-- B1: resolving a paused item (plan done, or a conflict) saves the text the user checked and folds the facts it
--     took in (absorbFacts) out of facts, so the old and new versions are never read together again. The sources
--     stay linked in memory_item_sources.
--     A paused item comes back only with its text: the database refuses status active without summary, and an
--     edit that leaves the text alone does not bring it back.
-- B2: an answer fact nobody reviewed stops shaping questions and prep cards 30 days after its source, like an item.

-- The facts of an item a task may use: as in 0026, without unreviewed answer facts older than 30 days.
create or replace function memory_facts_for(p_facts jsonb, p_purpose text) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(p_facts) f
  where memory_usable(coalesce(f->>'status', 'active'), f->>'reason', p_purpose)
    and not (f->>'status' = 'needs_review' and f->>'reason' = 'from_answer'
             and exists (select 1 from memory_sources s where s.id::text = f->>'sourceId' and s.created_at < now() - interval '30 days'))
$$;

-- As in 0026, plus absorbFacts: source ids of facts the new text already contains.
create or replace function memory_item_update(p_item_id uuid, p_patch jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  i memory_items;
  st text := p_patch->>'status';
  kw text[];
  edits text[] := array['title', 'summary', 'kind', 'keywords', 'absorbFacts'];
  paused boolean;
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
         or exists (select 1 from jsonb_array_elements(p_patch->'keywords') k where jsonb_typeof(k) <> 'string' or length(k #>> '{}') > 40)))
     or (p_patch ? 'absorbFacts' and (jsonb_typeof(p_patch->'absorbFacts') <> 'array'
         or exists (select 1 from jsonb_array_elements(p_patch->'absorbFacts') k where jsonb_typeof(k) <> 'string'))) then
    perform interview_fail('HC400', 'invalid memory edit');
  end if;
  -- A plan reported done or a conflict was paused so both versions are never used together: only checked text ends that.
  paused := i.status = 'needs_review' and i.review_reason in ('conflict', 'plan_done') and not p_patch ? 'summary';
  if paused and st = 'active' then perform interview_fail('HC400', 'a paused item needs its corrected text'); end if;
  kw := case
    when p_patch ? 'keywords' then array(select distinct lower(btrim(k)) from jsonb_array_elements_text(p_patch->'keywords') k where btrim(k) <> '')
    when p_patch ?| array['title', 'summary'] then memory_keywords_of(coalesce(btrim(p_patch->>'title'), i.title) || ' ' || coalesce(btrim(p_patch->>'summary'), i.summary))
    else i.keywords end;
  update memory_items set
    title = coalesce(btrim(p_patch->>'title'), title),
    summary = coalesce(btrim(p_patch->>'summary'), summary),
    kind = coalesce(p_patch->>'kind', kind),
    keywords = kw,
    facts = case when p_patch ? 'absorbFacts' then (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(facts) f
        where not (p_patch->'absorbFacts') ? (f->>'sourceId')) else facts end,
    status = case when st is not null then st when p_patch ?| edits and status = 'needs_review' and not paused then 'active' else status end,
    review_reason = case when paused and st is null then review_reason
      when coalesce(st, 'active') = 'active' and (st is not null or p_patch ?| edits) then null else review_reason end,
    replaced_at = case when st = 'active' then null else replaced_at end,
    edited_at = now(), updated_at = now()
  where id = i.id returning * into i;
  return memory_item_json(i);
end $$;
