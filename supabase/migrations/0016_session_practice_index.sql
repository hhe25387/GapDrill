-- The repeat-day card shows "复练 · 第 N 次": the session payload carries practice_index.

create or replace function interview_session_json(s interview_sessions) returns jsonb language sql stable
set search_path = public, pg_temp as $$
  with earlier as (
    select x.*, row_number() over (order by x.submitted_at desc) rn
    from interview_sessions x where x.question_id = s.question_id and x.status = 'submitted' and x.id <> s.id
      and x.submitted_at < coalesce(s.submitted_at, 'infinity')
  ), last_valid as (
    select x.credited_day, e.* from earlier x join interview_evaluations e on e.session_id = x.id
    where e.status = 'valid' order by x.submitted_at desc limit 1
  )
  select jsonb_build_object(
    'id', s.id, 'day', s.day, 'mode', s.mode, 'status', s.status, 'swapUsed', s.swap_used,
    'deviceId', s.device_id, 'timeLimitS', s.time_limit_s, 'isRepeat', s.is_repeat, 'practiceIndex', s.practice_index, 'prepCard', s.prep_card,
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
