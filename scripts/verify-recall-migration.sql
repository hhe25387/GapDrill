-- Run in the Supabase SQL editor after `supabase db push --linked` (Plan 1b, migrations 0007–0008).
-- Read-only. Every "ok" column should be true.
select
  (select count(*) from gre_progress where last_reviewed_on is null) = 0                       as ok_last_reviewed_set,
  (select count(*) from gre_progress where last_reviewed_on > due_on) = 0                      as ok_last_reviewed_before_due,
  (select count(*) from gre_attempts where kind not in ('review','learn','relearn','learn_check','mc_legacy')) = 0 as ok_kinds,
  (select count(*) from gre_attempts where kind <> 'mc_legacy' and created_at < now() - interval '1 hour') = 0 as ok_no_old_non_legacy,
  (select count(*) from daily_log where goal_cards is null and gre_done <> (gre_new_done and gre_quiz_done and gre_review_done)) = 0 as ok_legacy_days_folded,
  (select count(*) from profiles where gre_new_per_day not between 0 and 30) = 0              as ok_new_per_day,
  (select count(*) from gre_progress)                                                          as progress_rows,
  (select count(*) from gre_attempts where kind = 'mc_legacy')                                 as legacy_attempts,
  (select count(*) from gre_words where phonetic is not null)                                  as words_with_phonetic;
