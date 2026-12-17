-- Plan 2a: counting RPCs for interview practice (spec §6.2–6.5, §11.4, §14).
-- Every write takes today's daily_log row lock first (via open_day()), then the session row,
-- so all of one user's interview writes are serialized. Server time only.
-- Errors: HC400 invalid input, HC404 not found / not yours, HC409 conflict,
--         HC423 bound to another device, HC429 take limit reached.

-- ---------- internal helpers ----------
create function interview_fail(code text, msg text) returns void language plpgsql as $$
begin
  raise exception '%', msg using errcode = code;
end $$;

-- Same table as extForMime() in shared/interview.ts.
create function interview_ext_for_mime(mime text) returns text language sql immutable as $$
  select case lower(trim(split_part(coalesce(mime, ''), ';', 1)))
    when 'audio/webm' then 'webm' when 'audio/mp4' then 'm4a' when 'audio/mpeg' then 'mp3'
    when 'audio/ogg' then 'ogg' when 'audio/wav' then 'wav' end
$$;

create function interview_take_json(t interview_takes) returns jsonb language sql stable as $$
  select jsonb_build_object('takeNo', t.take_no, 'clientTakeId', t.client_take_id, 'durationS', t.duration_s,
    'mime', t.mime, 'storagePath', t.storage_path, 'confirmedAt', t.confirmed_at)
$$;

create function interview_session_json(s interview_sessions) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', s.id, 'day', s.day, 'mode', s.mode, 'status', s.status, 'swapUsed', s.swap_used,
    'deviceId', s.device_id, 'timeLimitS', s.time_limit_s, 'isRepeat', s.is_repeat, 'prepCard', s.prep_card,
    'selectedTakeNo', s.selected_take_no, 'creditedDay', s.credited_day,
    'question', (select jsonb_build_object('id', q.id, 'category', q.category, 'text', q.text,
                   'competency', q.competency, 'audience', q.audience) from questions q where q.id = s.question_id),
    'takes', coalesce((select jsonb_agg(interview_take_json(t) order by t.take_no) from interview_takes t
                       where t.session_id = s.id and t.deleted_at is null), '[]'::jsonb),
    'evaluationStatus', (select e.status from interview_evaluations e where e.session_id = s.id))
$$;

-- Inserts a question row for uid from the API's payload; check constraints guard the enums.
create function interview_insert_question(uid uuid, p jsonb) returns bigint language plpgsql
set search_path = public, pg_temp as $$
declare qid bigint;
begin
  if p is null or coalesce(p->>'text', '') = '' then perform interview_fail('HC400', 'question required'); end if;
  insert into questions (user_id, category, text, competency, topic, audience, duplicate_of, prompt_version, model_id)
  values (uid, p->>'category', p->>'text', p->>'competency', coalesce(p->>'topic', ''),
          nullif(p->>'audience', ''), (p->>'duplicateOf')::bigint, p->>'promptVersion', p->>'modelId')
  returning id into qid;
  return qid;
end $$;

-- Locks today's daily_log row (creating it if needed) and returns the practice day.
create function interview_lock_day() returns date language plpgsql
set search_path = public, pg_temp as $$
declare log daily_log;
begin
  log := open_day();
  perform 1 from daily_log where user_id = log.user_id and day = log.day for update;
  return log.day;
end $$;

-- The caller's session, locked; HC404 when missing or someone else's.
create function interview_lock_session(p_session_id uuid) returns interview_sessions language plpgsql
set search_path = public, pg_temp as $$
declare s interview_sessions;
begin
  select * into s from interview_sessions where id = p_session_id and user_id = auth.uid() for update;
  if not found then perform interview_fail('HC404', 'session not found'); end if;
  return s;
end $$;

-- ---------- reads ----------
create function interview_today() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  s interview_sessions;
  e interview_sessions;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  select * into s from interview_sessions where user_id = uid and day = d;
  select * into e from interview_sessions x where x.user_id = uid and x.day < d and x.status <> 'submitted'
    and exists (select 1 from interview_takes t where t.session_id = x.id and t.deleted_at is null)
    order by x.day desc limit 1;
  return jsonb_build_object(
    'session', case when s.id is null then null else interview_session_json(s) end,
    'pendingEarlier', case when e.id is null then null else interview_session_json(e) end);
end $$;

-- Inputs for server/scheduling (new-question selection and dedupe).
create function interview_context() returns jsonb language plpgsql stable security definer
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
             and s.status = 'submitted' and s.credited_day >= d - 45))), '[]'::jsonb),
    'profile', (select jsonb_build_object('resume', p.resume_text, 'background', p.background, 'targetRoles', p.target_roles)
                from profiles p where p.user_id = uid));
end $$;

-- ---------- writes ----------
-- Today's session, created on first call (idempotent per practice day).
create function interview_create(p_question jsonb, p_prep_card jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  qid bigint;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := interview_lock_day();
  if not exists (select 1 from interview_sessions where user_id = uid and day = d) then
    qid := interview_insert_question(uid, p_question);
    insert into interview_sessions (user_id, day, question_id, mode, audience, prep_card)
    values (uid, d, qid, 'assisted', nullif(p_question->>'audience', ''), p_prep_card);
  end if;
  return interview_today();
end $$;

-- Swap today's question once, before any take is confirmed (spec §2.2.7).
create function interview_swap(p_session_id uuid, p_question jsonb, p_prep_card jsonb) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  s interview_sessions;
  qid bigint;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := interview_lock_day();
  s := interview_lock_session(p_session_id);
  if s.day <> d or s.swap_used or s.status = 'submitted'
     or exists (select 1 from interview_takes where session_id = s.id) then
    perform interview_fail('HC409', 'swap not allowed');
  end if;
  update questions set status = 'discarded' where id = s.question_id;
  qid := interview_insert_question(uid, p_question);
  update interview_sessions set question_id = qid, prep_card = p_prep_card, swap_used = true, is_repeat = false,
    mode = 'assisted', audience = nullif(p_question->>'audience', '')
  where id = s.id returning * into s;
  return jsonb_build_object('session', interview_session_json(s));
end $$;

create function interview_set_mode(p_session_id uuid, p_mode text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare s interview_sessions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform interview_lock_day();
  s := interview_lock_session(p_session_id);
  if p_mode is null or p_mode not in ('assisted', 'mock') then perform interview_fail('HC400', 'bad mode'); end if;
  if s.status = 'submitted' then perform interview_fail('HC409', 'already submitted'); end if;
  update interview_sessions set mode = p_mode where id = s.id returning * into s;
  return jsonb_build_object('session', interview_session_json(s));
end $$;

-- Links an uploaded recording to the session and assigns its take number (idempotent per client_take_id).
create function interview_confirm_take(p_session_id uuid, p_client_take_id uuid, p_device_id text,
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
  ext := interview_ext_for_mime(p_mime);
  if ext is null or p_client_take_id is null then perform interview_fail('HC400', 'unsupported recording type'); end if;
  path := uid::text || '/' || s.id::text || '/' || p_client_take_id::text || '.' || ext;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'recordings' and o.name = path
                 and coalesce((o.metadata->>'size')::bigint, 0) > 0) then
    perform interview_fail('HC400', 'recording not uploaded');
  end if;
  -- Duration is client-reported in 2a; 2b cross-checks it against the transcription.
  if p_duration_s is null or p_duration_s < rules_min_take_seconds() or p_duration_s > rules_time_limit_s() + 2 then
    perform interview_fail('HC400', 'bad duration');
  end if;
  if coalesce(p_device_id, '') = '' then perform interview_fail('HC400', 'device required'); end if;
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

-- Continue this session on the calling device (spec §11.4).
create function interview_takeover(p_session_id uuid, p_device_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare s interview_sessions;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform interview_lock_day();
  s := interview_lock_session(p_session_id);
  if s.status = 'submitted' then perform interview_fail('HC409', 'already submitted'); end if;
  if coalesce(p_device_id, '') = '' then perform interview_fail('HC400', 'device required'); end if;
  update interview_sessions set device_id = p_device_id where id = s.id returning * into s;
  return jsonb_build_object('session', interview_session_json(s));
end $$;

-- Submit one confirmed take: marks today's interview done and creates the pending evaluation (spec §6.5).
create function interview_submit(p_session_id uuid, p_take_no int) returns jsonb language plpgsql security definer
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
  if s.status = 'submitted' then
    if s.selected_take_no is distinct from p_take_no then perform interview_fail('HC409', 'another take was submitted'); end if;
    select id into eid from interview_evaluations where session_id = s.id;
    return jsonb_build_object('evaluationId', eid, 'creditedDay', s.credited_day, 'replay', true);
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

-- ---------- privileges ----------
revoke execute on function interview_fail(text, text), interview_ext_for_mime(text), interview_take_json(interview_takes),
  interview_session_json(interview_sessions), interview_insert_question(uuid, jsonb), interview_lock_day(),
  interview_lock_session(uuid)
  from public, anon, authenticated;
revoke execute on function interview_today(), interview_context(), interview_create(jsonb, jsonb),
  interview_swap(uuid, jsonb, jsonb), interview_set_mode(uuid, text),
  interview_confirm_take(uuid, uuid, text, numeric, text), interview_takeover(uuid, text), interview_submit(uuid, int)
  from public, anon;
grant execute on function interview_today(), interview_context(), interview_create(jsonb, jsonb),
  interview_swap(uuid, jsonb, jsonb), interview_set_mode(uuid, text),
  interview_confirm_take(uuid, uuid, text, numeric, text), interview_takeover(uuid, text), interview_submit(uuid, int)
  to authenticated;
