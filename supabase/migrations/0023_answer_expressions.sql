-- Answer expressions (2c stage 2): 0–3 better wordings saved beside the advice.
-- coach_save keeps coaching.expressions only when it was sent, so "absent" means an older answer or none survived
-- the checks, and [] means nothing needed changing. evaluation_json returns the field. Nothing else changes.

create function rules_expressions_max() returns int language sql immutable as $$ select 3 $$;
revoke execute on function rules_expressions_max() from public, anon;
grant execute on function rules_expressions_max() to authenticated, service_role;

create or replace function coach_save(p_evaluation_id uuid, p_token uuid, p_status text, p_error_code text, p_advice jsonb,
  p_prompt_version text, p_model_id text) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  e interview_evaluations;
  n int;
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
    if p_advice ? 'expressions' then
      if jsonb_typeof(p_advice->'expressions') is distinct from 'array'
         or jsonb_array_length(p_advice->'expressions') > rules_expressions_max() then
        perform interview_fail('HC400', 'invalid expressions');
      end if;
      if exists (select 1 from jsonb_array_elements(p_advice->'expressions') x
                 where jsonb_typeof(x->'id') is distinct from 'string' or jsonb_typeof(x->'quote') is distinct from 'string'
                    or jsonb_typeof(x->'better') is distinct from 'string' or jsonb_typeof(x->'sentence') is distinct from 'string'
                    or jsonb_typeof(x->'why') is distinct from 'string' or jsonb_typeof(x->'start') is distinct from 'number'
                    or jsonb_typeof(x->'end') is distinct from 'number') then
        perform interview_fail('HC400', 'invalid expressions');
      end if;
    end if;
  end if;
  update interview_evaluations set coaching_status = p_status,
    coaching = case when p_status = 'valid' then jsonb_build_object('advice', p_advice->'advice')
      || case when p_advice ? 'expressions' then jsonb_build_object('expressions', p_advice->'expressions') else '{}'::jsonb end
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
    'advice', e.coaching->'advice', 'expressions', e.coaching->'expressions', 'createdAt', e.created_at)
  from interview_sessions s where s.id = e.session_id
$$;
