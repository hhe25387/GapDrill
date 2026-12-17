-- Read-only checks after pushing 0013–0022 to the hosted database (Plan 2b runbook).
-- Paste into the Supabase SQL editor. Every ok_* column must be true.
select
  (select count(*) = 7 from information_schema.columns where table_schema = 'public' and table_name = 'interview_evaluations'
     and column_name in ('claim_token', 'claimed_take_no', 'last_error_kind', 'coach_claim_token', 'coach_lease_until',
                         'coach_attempts', 'coach_error_kind')) as ok_task_columns,
  (select count(*) = 17 from pg_proc where pronamespace = 'public'::regnamespace and proname in
     ('evaluation_claim', 'evaluation_save_transcript', 'evaluation_fail', 'finalize_evaluation', 'evaluation_get',
      'evaluation_retry', 'interview_reselect_take', 'coach_claim', 'coach_save', 'coach_retry', 'interview_open_tasks',
      'evaluation_abandon', 'interview_pending_answers', 'cron_expire_leases', 'cron_orphans', 'cron_take_unselected', 'cron_confirm_takes_deleted')) as ok_functions,
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'interview_takes'
     and column_name = 'storage_deleted_at') as ok_two_stage_delete,
  (select count(*) = 1 from pg_proc where proname = 'interview_create' and pronamespace = 'public'::regnamespace
     and pg_get_function_identity_arguments(oid) = 'p_question jsonb, p_prep_card jsonb, p_repeat_question_id bigint') as ok_create_has_repeat,
  (select not bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and (p.proname like 'interview\_%' or p.proname like 'evaluation\_%' or p.proname like 'coach\_%'
            or p.proname like 'cron\_%' or p.proname = 'finalize_evaluation'
            -- the Plan 2b rule mirrors (older rules_* are public constants from Plan 1/2a)
            or p.proname in ('rules_lease_minutes', 'rules_eval_manual_retry_max', 'rules_min_words_for_scoring', 'rules_repeat_intervals',
                             'rules_low_score_retry_days', 'rules_pass_overall_min', 'rules_pass_dimension_min', 'rules_low_overall_max',
                             'rules_advice_min', 'rules_advice_max', 'rules_vocabulary_max', 'rules_repeat_snooze_days'))) as ok_anon_cannot_execute,
  (select not bool_or(has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and (p.proname like 'cron\_%' or p.proname in ('evaluation_lock', 'evaluation_lock_claimed', 'evaluation_expire',
            'evaluation_json', 'interview_next_repeat', 'interview_question_settled'))) as ok_internal_not_callable,
  (select rules_repeat_intervals() = '{7,21,60}' and rules_low_score_retry_days() = 3 and rules_eval_manual_retry_max() = 5 and rules_vocabulary_max() = 3) as ok_rule_mirrors,
  -- Personal memory (0025–0027): tables with RLS on, the user-facing functions callable, the helpers not.
  (select count(*) = 5 from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
     and relname in ('memory_sources', 'memory_items', 'memory_item_sources', 'memory_uses', 'memory_weakness_mutes')) as ok_memory_rls,
  (select bool_and(has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname in ('memory_add', 'memory_claim', 'memory_save', 'memory_for', 'memory_item_update', 'memory_fact_update', 'memory_mute_weakness')) as ok_memory_callable,
  (select not bool_or(has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname in ('memory_usable', 'memory_facts_for', 'memory_keywords_of', 'memory_item_json', 'memory_source_json')) as ok_memory_helpers_hidden,
  -- Right after the push this is 0 (the switch defaults to on); later it counts users who turned memory off.
  (select count(*) from profiles where not use_memory) as memory_switched_off,
  -- Submitted 2a answers wait as pending evaluations; they are scored on the next open of 🎤.
  (select count(*) from interview_evaluations where status = 'pending') as pending_evaluations,
  -- Existing data must be unchanged: compare with the counts noted before the push.
  (select count(*) from daily_log) as daily_log_rows,
  (select count(*) from gre_progress) as progress_rows,
  (select count(*) from gre_attempts) as attempt_rows,
  (select max(version) from supabase_migrations.schema_migrations) as last_migration;
