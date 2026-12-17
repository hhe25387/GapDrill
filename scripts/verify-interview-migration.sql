-- Read-only checks after pushing 0009–0012 to the hosted database (Plan 2a runbook).
-- Paste into the Supabase SQL editor. Every ok_* column must be true.
select
  (select not public from storage.buckets where id = 'recordings') as ok_bucket_private,
  (select count(*) = 11 from weakness_tags) as ok_weakness_tags,
  (select bool_and(relrowsecurity) from pg_class
     where relname in ('questions', 'interview_sessions', 'interview_takes', 'interview_evaluations', 'evaluation_weaknesses', 'weakness_tags')
       and relnamespace = 'public'::regnamespace) as ok_rls_on,
  (select count(*) = 3 from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname in ('recordings_read_own', 'recordings_insert_own', 'recordings_update_own')) as ok_storage_policies_present,
  (select count(*) = 0 from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and policyname like 'recordings_%' and cmd = 'DELETE') as ok_no_client_delete,
  (select not bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname like 'interview\_%') as ok_anon_cannot_execute,
  (select count(*) = 1 from pg_proc where proname = 'interview_submit' and pronamespace = 'public'::regnamespace
     and pg_get_function_identity_arguments(oid) = 'p_session_id uuid, p_take_no integer, p_device_id text') as ok_submit_has_device,
  -- Existing data must be unchanged: compare with the counts noted before the push.
  (select count(*) from daily_log) as daily_log_rows,
  (select count(*) from gre_progress) as progress_rows,
  (select count(*) from gre_attempts) as attempt_rows,
  (select max(version) from supabase_migrations.schema_migrations) as last_migration;
