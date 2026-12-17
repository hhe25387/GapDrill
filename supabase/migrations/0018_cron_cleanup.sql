-- Plan 2b daily cleanup (spec §10 storage TTLs, §12.2 stuck tasks), run by /api/cron/daily with the service role.
-- Storage objects are removed through the Storage API (server/cron/cleanup.ts); these functions only find
-- rows and mark them. p_users limits a run to some users (tests); null means everyone.

create function rules_unselected_take_ttl_days() returns int language sql immutable as $$ select 7 $$;
create function rules_orphan_file_ttl_hours() returns int language sql immutable as $$ select 24 $$;

-- Expired evaluate / advice leases → error/lease_expired (the same write evaluation_get makes on read).
create function cron_expire_leases(p_users uuid[] default null) returns int language plpgsql security definer
set search_path = public, pg_temp as $$
declare a int; b int;
begin
  update interview_evaluations set status = 'error', error_code = 'lease_expired', last_error_kind = 'lease_expired',
    user_message = '评分中断了，可以重试', lease_until = null, updated_at = now()
  where status = 'processing' and lease_until < now() and (p_users is null or user_id = any (p_users));
  get diagnostics a = row_count;
  update interview_evaluations set coaching_status = 'error', coach_error_kind = 'lease_expired', coach_lease_until = null, updated_at = now()
  where coaching_status = 'processing' and coach_lease_until < now() and (p_users is null or user_id = any (p_users));
  get diagnostics b = row_count;
  return a + b;
end $$;

-- Confirmed takes of submitted practices that were not the submitted one, confirmed before p_before.
create function cron_unselected_takes(p_before timestamptz, p_users uuid[] default null) returns setof text
language sql stable security definer set search_path = public, pg_temp as $$
  select t.storage_path from interview_takes t join interview_sessions s on s.id = t.session_id
  where s.status = 'submitted' and t.take_no is distinct from s.selected_take_no and t.deleted_at is null
    and t.confirmed_at < p_before and (p_users is null or t.user_id = any (p_users))
  order by t.confirmed_at limit 500
$$;

create function cron_mark_takes_deleted(p_paths text[]) returns int language plpgsql security definer
set search_path = public, pg_temp as $$
declare n int;
begin
  -- Never the submitted take, even if a path list is wrong.
  update interview_takes t set deleted_at = now() from interview_sessions s
  where s.id = t.session_id and t.storage_path = any (p_paths) and t.deleted_at is null
    and t.take_no is distinct from s.selected_take_no;
  get diagnostics n = row_count;
  return n;
end $$;

-- Recording objects older than p_before that no take row points at (abandoned or never-confirmed uploads,
-- recordings of a deleted account).
create function cron_orphans(p_before timestamptz, p_users uuid[] default null) returns setof text
language sql stable security definer set search_path = public, storage, pg_temp as $$
  select o.name from storage.objects o
  where o.bucket_id = 'recordings' and o.created_at < p_before
    and not exists (select 1 from public.interview_takes t where t.storage_path = o.name)
    and (p_users is null or (storage.foldername(o.name))[1] = any (array(select u::text from unnest(p_users) u)))
  order by o.created_at limit 500
$$;

revoke execute on function cron_expire_leases(uuid[]), cron_unselected_takes(timestamptz, uuid[]),
  cron_mark_takes_deleted(text[]), cron_orphans(timestamptz, uuid[]) from public, anon, authenticated;
grant execute on function cron_expire_leases(uuid[]), cron_unselected_takes(timestamptz, uuid[]),
  cron_mark_takes_deleted(text[]), cron_orphans(timestamptz, uuid[]) to service_role;
revoke execute on function rules_unselected_take_ttl_days(), rules_orphan_file_ttl_hours() from public, anon;
grant execute on function rules_unselected_take_ttl_days(), rules_orphan_file_ttl_hours() to authenticated, service_role;
