-- GRE statistics for the Progress page (spec §8, §9.3). Accuracy uses first attempts only, last 7 practice days.
create function gre_stats() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  d date;
begin
  if uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  d := practice_day(now(), current_tz());
  return jsonb_build_object(
    'learned', (select count(*) from gre_progress where user_id = uid),
    'longTerm', (select count(*) from gre_progress
                 where user_id = uid and (rules_gre_intervals())[step + 1] >= 21),
    'dueToday', (select count(*) from gre_progress where user_id = uid and due_on <= d and introduced_on < d),
    'newQuiz', (select jsonb_build_object('correct', count(*) filter (where correct), 'attempts', count(*))
                from gre_attempts where user_id = uid and kind = 'new_quiz' and is_first_attempt_today
                  and credited_day > d - 7),
    'review', (select jsonb_build_object('correct', count(*) filter (where correct), 'attempts', count(*))
               from gre_attempts where user_id = uid and kind = 'review' and is_first_attempt_today
                 and credited_day > d - 7)
  );
end $$;
revoke execute on function gre_stats() from public, anon;
grant execute on function gre_stats() to authenticated;
