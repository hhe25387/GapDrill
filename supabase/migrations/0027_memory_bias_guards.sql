-- Guards so the memory loop cannot slowly drift (docs/superpowers/specs/2026-11-18-personal-memory-design.md, "防偏差").
-- 1. A later source that conflicts with an item, or says a plan was done, pauses that item until the user reviews it.
-- 2. Items from answers that nobody reviewed for 30 days stop shaping questions.
-- 3. memory_for says when each item last shaped a question, and how many new practices came before today,
--    so question writing can avoid the same story twice in a row and keep every 4th new question plain.
-- 4. Recent weaknesses count each question once (repeats of one question are not new evidence), and the user can
--    mute one for 14 days ("这条判断不准").
-- 5. profiles.use_memory: one switch for whether questions and advice read memory at all.

alter table memory_items drop constraint memory_items_review_reason_check;
alter table memory_items add constraint memory_items_review_reason_check
  check (review_reason in ('from_answer', 'uncertain', 'conflict', 'plan_done'));

alter table profiles add column use_memory boolean not null default true;

create table memory_weakness_mutes (
  user_id uuid not null references auth.users(id) on delete cascade,
  tag text not null references weakness_tags(code),
  until timestamptz not null,
  primary key (user_id, tag)
);
alter table memory_weakness_mutes enable row level security;
create policy memory_weakness_mutes_own on memory_weakness_mutes for select using (user_id = auth.uid());
revoke insert, update, delete on memory_weakness_mutes from anon, authenticated;
grant select on memory_weakness_mutes to authenticated;

-- As in 0026, plus (1): a matched fact the AI is unsure of, or one that says a plan is done, pauses the item.
create or replace function memory_save(p_source_id uuid, p_token uuid, p_items jsonb, p_prompt_version text, p_model_id text)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  s memory_sources;
  x jsonb;
  idx int := 0;
  target memory_items;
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
      select * into target from memory_items where id = (x->>'matchId')::uuid and user_id = uid and replaced_at is null for update;
    end if;
    if target.id is not null then
      insert into memory_item_sources (item_id, source_id) values (target.id, s.id) on conflict do nothing;
      update memory_items set
        facts = facts || jsonb_build_array(jsonb_build_object('sourceId', s.id, 'text', x->>'summary',
          'status', case when unsure or s.kind = 'answer' then 'needs_review' else 'active' end,
          'reason', case when unsure then 'uncertain' when s.kind = 'answer' then 'from_answer' end)),
        keywords = case when edited_at is null
          then (select coalesce(array_agg(k), '{}') from (select distinct k from unnest(keywords || array(select jsonb_array_elements_text(x->'keywords'))) k limit 12) z)
          else keywords end,
        -- A conflict, or a plan reported done, pauses the whole item until the user looks (memory_usable lets neither through).
        status = case when status <> 'disabled' and (unsure or (target.kind = 'idea' and x->>'kind' = 'experience')) then 'needs_review' else status end,
        review_reason = case when status = 'disabled' then review_reason
          when unsure then 'conflict' when target.kind = 'idea' and x->>'kind' = 'experience' then 'plan_done' else review_reason end,
        updated_at = now()
      where id = target.id and not facts @> jsonb_build_array(jsonb_build_object('sourceId', s.id));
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

-- (4) Each question counts once; muted tags are left out until their mute ends.
create or replace function memory_performance() returns jsonb language sql stable security definer
set search_path = public, pg_temp as $$
  with recent as (
    select e.id, s.question_id from interview_evaluations e join interview_sessions s on s.id = e.session_id
    where e.user_id = auth.uid() and e.status = 'valid' order by e.created_at desc limit 5
  )
  select jsonb_build_object('window', (select count(*) from recent),
    'weaknesses', coalesce((select jsonb_agg(jsonb_build_object('tag', w.tag, 'nameZh', t.name_zh, 'count', w.n) order by w.n desc, t.sort)
      from (select w.tag, count(distinct r.question_id) n from evaluation_weaknesses w join recent r on r.id = w.evaluation_id
            where w.state = 'present'
              and not exists (select 1 from memory_weakness_mutes m where m.user_id = auth.uid() and m.tag = w.tag and m.until > now())
            group by w.tag having count(distinct r.question_id) >= 2) w
      join weakness_tags t on t.code = w.tag), '[]'::jsonb),
    'muted', coalesce((select jsonb_agg(jsonb_build_object('tag', m.tag, 'nameZh', t.name_zh, 'until', m.until) order by m.until)
      from memory_weakness_mutes m join weakness_tags t on t.code = m.tag where m.user_id = auth.uid() and m.until > now()), '[]'::jsonb))
$$;

create function memory_mute_weakness(p_tag text, p_mute boolean) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from weakness_tags where code = p_tag) then perform interview_fail('HC400', 'unknown tag'); end if;
  if coalesce(p_mute, true) then
    insert into memory_weakness_mutes (user_id, tag, until) values (auth.uid(), p_tag, now() + interval '14 days')
    on conflict (user_id, tag) do update set until = excluded.until;
  else
    delete from memory_weakness_mutes where user_id = auth.uid() and tag = p_tag;
  end if;
  return memory_performance();
end $$;

-- As in 0026, plus (2) the 30-day limit, (3) lastQuestionAt and newPracticesBefore, and (5) the switch.
create or replace function memory_for(p_purpose text) returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_purpose is null or p_purpose not in ('question', 'prep', 'advice') then perform interview_fail('HC400', 'bad purpose'); end if;
  if not coalesce((select use_memory from profiles where user_id = uid), true) then
    return jsonb_build_object('enabled', false, 'items', '[]'::jsonb, 'performance', jsonb_build_object('window', 0, 'weaknesses', '[]'::jsonb, 'muted', '[]'::jsonb),
      'newPracticesBefore', 0);
  end if;
  return jsonb_build_object(
    'enabled', true,
    'items', coalesce((select jsonb_agg(memory_item_json(i) || jsonb_build_object(
        'facts', memory_facts_for(i.facts, p_purpose),
        'recentUses', (select count(*) from memory_uses u where u.item_id = i.id and u.purpose = 'question' and u.created_at > now() - interval '21 days'),
        'lastQuestionAt', (select max(u.created_at) from memory_uses u where u.item_id = i.id and u.purpose = 'question'))
      order by i.updated_at desc)
      from (select * from memory_items where user_id = uid and memory_usable(status, review_reason, p_purpose)
              and not (status = 'needs_review' and review_reason = 'from_answer' and created_at < now() - interval '30 days')
            order by updated_at desc limit 200) i), '[]'::jsonb),
    'performance', memory_performance(),
    'newPracticesBefore', (select count(*) from interview_sessions where user_id = uid and not is_repeat and day < current_practice_day(uid)));
end $$;

revoke execute on function memory_mute_weakness(text, boolean) from public, anon;
grant execute on function memory_mute_weakness(text, boolean) to authenticated, service_role;
