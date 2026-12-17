-- Checkpoint A review fixes for the interview RPCs (0009/0010 are frozen).
-- 1. submit checks the device binding (spec §11.4) after the replay branch.
-- 2. confirmed recordings cannot be overwritten; the object's mime must match.
-- 3. question payloads are validated (HC400) and duplicate_of must be the caller's question.
-- 4. dedupe window mirrors RULES.DEDUPE_WINDOW_DAYS.
-- 5. denormalised user_id is enforced by composite foreign keys.
-- 6. device id and mime have length bounds.

create function rules_dedupe_window_days() returns int language sql immutable as $$ select 45 $$;

-- ---------- 5. user_id must match the parent row ----------
alter table interview_sessions add constraint interview_sessions_id_user unique (id, user_id);
alter table interview_evaluations add constraint interview_evaluations_id_user unique (id, user_id);
alter table interview_takes add constraint interview_takes_session_user
  foreign key (session_id, user_id) references interview_sessions (id, user_id) on delete cascade;
alter table interview_evaluations add constraint interview_evaluations_session_user
  foreign key (session_id, user_id) references interview_sessions (id, user_id) on delete cascade;
alter table evaluation_weaknesses add constraint evaluation_weaknesses_evaluation_user
  foreign key (evaluation_id, user_id) references interview_evaluations (id, user_id) on delete cascade;

-- ---------- 2. no overwriting a confirmed recording ----------
drop policy recordings_update_own on storage.objects;
create policy recordings_update_own on storage.objects for update to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text
         and not exists (select 1 from public.interview_takes t where t.storage_path = name))
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- 3. validated question insert ----------
create or replace function interview_insert_question(uid uuid, p jsonb) returns bigint language plpgsql
set search_path = public, pg_temp as $$
declare
  qid bigint;
  dup bigint;
begin
  if p is null or jsonb_typeof(p) <> 'object'
     or coalesce(p->>'category', '') not in ('behavioral', 'project', 'concept')
     or coalesce(p->>'competency', '') not in ('teamwork', 'conflict', 'leadership', 'ownership', 'failure_learning',
        'strengths_self', 'motivation', 'tradeoff', 'design_rationale', 'tech_explain', 'user_empathy', 'audience_adaptation')
     or length(coalesce(p->>'text', '')) not between 10 and 400
     or length(coalesce(p->>'topic', '')) > 60
     or coalesce(p->>'audience', '') not in ('', 'tech', 'design', 'general')
     or length(coalesce(p->>'promptVersion', '')) > 40 or length(coalesce(p->>'modelId', '')) > 100
     or (p ? 'duplicateOf' and jsonb_typeof(p->'duplicateOf') not in ('number', 'null')) then
    perform interview_fail('HC400', 'invalid question');
  end if;
  dup := (p->>'duplicateOf')::bigint;
  if dup is not null and not exists (select 1 from questions where id = dup and user_id = uid) then
    perform interview_fail('HC400', 'invalid duplicate_of');
  end if;
  insert into questions (user_id, category, text, competency, topic, audience, duplicate_of, prompt_version, model_id)
  values (uid, p->>'category', p->>'text', p->>'competency', coalesce(p->>'topic', ''),
          nullif(p->>'audience', ''), dup, p->>'promptVersion', p->>'modelId')
  returning id into qid;
  return qid;
end $$;

-- ---------- 4. context uses the mirrored dedupe window ----------
create or replace function interview_context() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  return jsonb_build_object(
    'recent', coalesce((select jsonb_agg(jsonb_build_object('category', r.category, 'audience', r.audience) order by r.at desc)
      from (select q.category, q.audience, s.submitted_at at from interview_sessions s join questions q on q.id = s.question_id
            where s.user_id = uid and s.status = 'submitted' order by s.submitted_at desc limit 20) r), '[]'::jsonb),
    'recentTexts', coalesce((select jsonb_agg(r.text order by r.created_at desc)
      from (select text, created_at from questions where user_id = uid and status <> 'discarded'
            order by created_at desc limit 30) r), '[]'::jsonb),
    'dedupeKeys', coalesce((select jsonb_agg(jsonb_build_object('questionId', q.id, 'category', q.category,
        'competency', q.competency, 'topic', q.topic, 'audience', q.audience) order by q.id)
      from questions q where q.user_id = uid and q.status = 'active'
        and (q.repeat_state = 'scheduled' or exists (select 1 from interview_sessions s where s.question_id = q.id
             and s.status = 'submitted' and s.credited_day >= d - rules_dedupe_window_days()))), '[]'::jsonb),
    'profile', (select jsonb_build_object('resume', p.resume_text, 'background', p.background, 'targetRoles', p.target_roles)
                from profiles p where p.user_id = uid));
end $$;

-- ---------- 2 + 6. confirm checks the object's mime and bounds its inputs ----------
create or replace function interview_confirm_take(p_session_id uuid, p_client_take_id uuid, p_device_id text,
  p_duration_s numeric, p_mime text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  s interview_sessions;
  t interview_takes;
  ext text;
  path text;
  n int;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform interview_lock_day();
  s := interview_lock_session(p_session_id);
  select * into t from interview_takes where session_id = s.id and client_take_id = p_client_take_id;
  if found then return interview_take_json(t); end if;

  if s.status = 'submitted' then perform interview_fail('HC409', 'already submitted'); end if;
  if length(coalesce(p_mime, '')) > 100 or length(coalesce(p_device_id, '')) not between 1 and 128 then
    perform interview_fail('HC400', 'invalid input');
  end if;
  ext := interview_ext_for_mime(p_mime);
  if ext is null or p_client_take_id is null then perform interview_fail('HC400', 'unsupported recording type'); end if;
  path := uid::text || '/' || s.id::text || '/' || p_client_take_id::text || '.' || ext;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = path
                 and coalesce((o.metadata->>'size')::bigint, 0) > 0
                 and interview_ext_for_mime(o.metadata->>'mimetype') = ext) then
    perform interview_fail('HC400', 'recording not uploaded');
  end if;
  -- Duration is client-reported in 2a; 2b cross-checks it against the transcription.
  if p_duration_s is null or p_duration_s < rules_min_take_seconds() or p_duration_s > rules_time_limit_s() + 2 then
    perform interview_fail('HC400', 'bad duration');
  end if;
  if s.device_id is not null and s.device_id <> p_device_id then
    perform interview_fail('HC423', 'session is on another device');
  end if;
  select count(*) into n from interview_takes where session_id = s.id;
  if n >= rules_max_takes() then perform interview_fail('HC429', 'take limit reached'); end if;

  insert into interview_takes (user_id, session_id, client_take_id, take_no, storage_path, mime, duration_s)
  values (uid, s.id, p_client_take_id, n + 1, path, p_mime, p_duration_s) returning * into t;
  update interview_sessions set status = 'recording', device_id = p_device_id where id = s.id;
  return interview_take_json(t);
end $$;

create or replace function interview_takeover(p_session_id uuid, p_device_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare s interview_sessions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform interview_lock_day();
  s := interview_lock_session(p_session_id);
  if s.status = 'submitted' then perform interview_fail('HC409', 'already submitted'); end if;
  if length(coalesce(p_device_id, '')) not between 1 and 128 then perform interview_fail('HC400', 'device required'); end if;
  update interview_sessions set device_id = p_device_id where id = s.id returning * into s;
  return jsonb_build_object('session', interview_session_json(s));
end $$;

-- ---------- 1. submit with device check ----------
drop function interview_submit(uuid, int);
create function interview_submit(p_session_id uuid, p_take_no int, p_device_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  s interview_sessions;
  eid uuid;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := interview_lock_day();
  s := interview_lock_session(p_session_id);
  -- Replay first: a lost response retried from any device returns the original result.
  if s.status = 'submitted' then
    if s.selected_take_no is distinct from p_take_no then perform interview_fail('HC409', 'another take was submitted'); end if;
    select id into eid from interview_evaluations where session_id = s.id;
    return jsonb_build_object('evaluationId', eid, 'creditedDay', s.credited_day, 'replay', true);
  end if;
  if s.device_id is not null and s.device_id is distinct from p_device_id then
    perform interview_fail('HC423', 'session is on another device');
  end if;
  if not exists (select 1 from interview_takes where session_id = s.id and take_no = p_take_no and deleted_at is null) then
    perform interview_fail('HC404', 'take not confirmed');
  end if;

  update interview_sessions set selected_take_no = p_take_no, status = 'submitted', submitted_at = now(), credited_day = d
  where id = s.id;
  update questions set last_practiced_on = d where id = s.question_id;
  update daily_log set interview_done = true where user_id = uid and day = d;
  insert into interview_evaluations (user_id, session_id) values (uid, s.id) returning id into eid;
  return jsonb_build_object('evaluationId', eid, 'creditedDay', d, 'replay', false);
end $$;

revoke execute on function interview_submit(uuid, int, text) from public, anon;
grant execute on function interview_submit(uuid, int, text) to authenticated;
revoke execute on function rules_dedupe_window_days() from anon;
