-- Daily goal snapshot (spec §5.2). First call of a practice day creates the row; later calls return it unchanged.
create function open_day() returns daily_log
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  d date;
  due int;
  row daily_log;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := practice_day(now(), current_tz());

  select * into row from daily_log where user_id = uid and day = d;
  if found then return row; end if;

  select count(*) into due from gre_progress where user_id = uid and due_on <= d;
  insert into daily_log (user_id, day, goal_interview, goal_gre_new, goal_gre_review)
    values (uid, d, 1, rules_gre_new_per_day(), least(due, rules_gre_review_cap()))
    on conflict (user_id, day) do nothing;
  select * into row from daily_log where user_id = uid and day = d;
  return row;
end $$;

revoke execute on function open_day() from public, anon;
grant execute on function open_day() to authenticated;
