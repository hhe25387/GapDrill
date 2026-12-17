-- Plan 2b: same-question repeat days (spec §6.1, §6.3).
-- context lists due repeats; create can reuse a due question as a mock-mode repeat; swapping a repeat
-- snoozes it for REPEAT_SNOOZE_DAYS; the session payload carries last time's advice.

create function rules_repeat_snooze_days() returns int language sql immutable as $$ select 1 $$;

-- ---------- context: recent practices say whether they were repeats; due repeats, oldest first ----------
create or replace function interview_context() returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := current_practice_day(uid);
  return jsonb_build_object(
    'recent', coalesce((select jsonb_agg(jsonb_build_object('category', r.category, 'audience', r.audience, 'isRepeat', r.is_repeat)
        order by r.at desc)
      from (select q.category, q.audience, s.is_repeat, s.submitted_at at from interview_sessions s join questions q on q.id = s.question_id
            where s.user_id = uid and s.status = 'submitted' order by s.submitted_at desc limit 20) r), '[]'::jsonb),
    'recentTexts', coalesce((select jsonb_agg(r.text order by r.created_at desc)
      from (select text, created_at from questions where user_id = uid and status <> 'discarded'
            order by created_at desc limit 30) r), '[]'::jsonb),
    'dedupeKeys', coalesce((select jsonb_agg(jsonb_build_object('questionId', q.id, 'category', q.category,
        'competency', q.competency, 'topic', q.topic, 'audience', q.audience) order by q.id)
      from questions q where q.user_id = uid and q.status = 'active'
        and (q.repeat_state = 'scheduled' or exists (select 1 from interview_sessions s where s.question_id = q.id
             and s.status = 'submitted' and s.credited_day >= d - rules_dedupe_window_days()))), '[]'::jsonb),
    'due', coalesce((select jsonb_agg(jsonb_build_object('questionId', q.id, 'dueOn', q.repeat_due_on) order by q.repeat_due_on, q.id)
      from questions q where q.user_id = uid and q.status = 'active' and q.repeat_state = 'scheduled'
        and q.repeat_due_on <= d and (q.repeat_snoozed_until is null or q.repeat_snoozed_until <= d)), '[]'::jsonb),
    'profile', (select jsonb_build_object('resume', p.resume_text, 'background', p.background, 'targetRoles', p.target_roles)
                from profiles p where p.user_id = uid));
end $$;

-- ---------- session payload: repeat-day fields ----------
create or replace function interview_session_json(s interview_sessions) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  with earlier as (
    select x.*, row_number() over (order by x.submitted_at desc) rn
    from interview_sessions x where x.question_id = s.question_id and x.status = 'submitted' and x.id <> s.id
  ), last_valid as (
    select x.credited_day, e.* from earlier x join interview_evaluations e on e.session_id = x.id
    where e.status = 'valid' order by x.submitted_at desc limit 1
  )
  select jsonb_build_object(
    'id', s.id, 'day', s.day, 'mode', s.mode, 'status', s.status, 'swapUsed', s.swap_used,
    'deviceId', s.device_id, 'timeLimitS', s.time_limit_s, 'isRepeat', s.is_repeat, 'prepCard', s.prep_card,
    'selectedTakeNo', s.selected_take_no, 'creditedDay', s.credited_day,
    'question', (select jsonb_build_object('id', q.id, 'category', q.category, 'text', q.text,
                   'competency', q.competency, 'audience', q.audience) from questions q where q.id = s.question_id),
    'takes', coalesce((select jsonb_agg(interview_take_json(t) order by t.take_no) from interview_takes t
                       where t.session_id = s.id and t.deleted_at is null), '[]'::jsonb),
    'evaluationStatus', (select e.status from interview_evaluations e where e.session_id = s.id),
    'evaluationId', (select e.id from interview_evaluations e where e.session_id = s.id),
    -- Consecutive most recent practices of this question that were assisted repeats.
    'assistedRepeatsInARow', case when s.is_repeat then
       (select count(*) from earlier where rn < coalesce((select min(rn) from earlier where not (is_repeat and mode = 'assisted')), 2147483647))
       else 0 end,
    'lastAdvice', case when s.is_repeat then
       (select jsonb_build_object('day', l.credited_day,
          'advice', case when l.coaching_status = 'valid' then l.coaching->'advice' end,
          'scores', jsonb_build_object('relevance', l.score_relevance, 'structure', l.score_structure,
                                       'specificity', l.score_specificity, 'language', l.score_language))
        from last_valid l) end)
$$;

-- ---------- create: a new question, or a due repeat ----------
drop function interview_create(jsonb, jsonb);
create function interview_create(p_question jsonb, p_prep_card jsonb, p_repeat_question_id bigint default null)
returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  d date;
  qid bigint;
  q questions;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := interview_lock_day();
  if exists (select 1 from interview_sessions where user_id = uid and day = d) then return interview_today(); end if;
  if p_repeat_question_id is null then
    qid := interview_insert_question(uid, p_question);
    insert into interview_sessions (user_id, day, question_id, mode, audience, prep_card)
    values (uid, d, qid, 'assisted', nullif(p_question->>'audience', ''), p_prep_card);
  else
    select * into q from questions where id = p_repeat_question_id and user_id = uid for update;
    if not found then perform interview_fail('HC404', 'question not found'); end if;
    if q.status <> 'active' or q.repeat_state <> 'scheduled' or q.repeat_due_on > d
       or (q.repeat_snoozed_until is not null and q.repeat_snoozed_until > d) then
      perform interview_fail('HC409', 'question is not due');
    end if;
    insert into interview_sessions (user_id, day, question_id, mode, audience, is_repeat, practice_index, prep_card)
    values (uid, d, q.id, 'mock', q.audience, true,
            (select count(*) + 1 from interview_sessions where question_id = q.id and status = 'submitted'),
            (select prep_card from interview_sessions where question_id = q.id and prep_card is not null
             order by created_at desc limit 1));
  end if;
  return interview_today();
end $$;

-- ---------- swap: a repeat is snoozed, a new question is discarded ----------
create or replace function interview_swap(p_session_id uuid, p_question jsonb, p_prep_card jsonb) returns jsonb language plpgsql security definer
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
  if s.is_repeat then
    update questions set repeat_snoozed_until = d + rules_repeat_snooze_days() where id = s.question_id;
  else
    update questions set status = 'discarded' where id = s.question_id;
  end if;
  qid := interview_insert_question(uid, p_question);
  update interview_sessions set question_id = qid, prep_card = p_prep_card, swap_used = true, is_repeat = false,
    practice_index = 1, mode = 'assisted', audience = nullif(p_question->>'audience', '')
  where id = s.id returning * into s;
  return jsonb_build_object('session', interview_session_json(s));
end $$;

revoke execute on function rules_repeat_snooze_days() from anon;
revoke execute on function interview_create(jsonb, jsonb, bigint) from public, anon;
grant execute on function interview_create(jsonb, jsonb, bigint) to authenticated;
