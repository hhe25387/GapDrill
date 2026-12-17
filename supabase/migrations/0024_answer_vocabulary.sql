-- Answer vocabulary: 0–3 words or phrases to learn, replacing the whole-sentence expressions of 0023, which never went live.
-- coach_save keeps coaching.vocabulary = { status, items } when it was sent, and no longer keeps expressions.
-- No field means an older answer. complete with no items means nothing to suggest; unavailable means none could be used.
-- Any coaching.expressions already stored stays where it is: it is not returned, shown or converted.

create function rules_vocabulary_max() returns int language sql immutable as $$ select 3 $$;
revoke execute on function rules_vocabulary_max() from public, anon;
grant execute on function rules_vocabulary_max() to authenticated, service_role;

create or replace function coach_save(p_evaluation_id uuid, p_token uuid, p_status text, p_error_code text, p_advice jsonb,
  p_prompt_version text, p_model_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  e interview_evaluations;
  n int;
  v jsonb := p_advice->'vocabulary';
  v_status text;
  v_count int;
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
  return evaluation_json(e);
end $$;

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
    'advice', e.coaching->'advice', 'vocabulary', e.coaching->'vocabulary', 'createdAt', e.created_at)
  from interview_sessions s where s.id = e.session_id
$$;

drop function rules_expressions_max();
