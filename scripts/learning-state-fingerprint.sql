-- Read-only fingerprint of the existing learning state (GRE progress, GRE answers, daily check-ins, settings).
-- Run it in the Supabase SQL editor BEFORE `db push` and again AFTER; every column must be identical.
-- Do not open the app in between: opening it writes today's daily_log row and changes the fingerprint.
select
  (select count(*) from gre_progress) as progress_rows,
  (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s', user_id, word_id, step, due_on, introduced_on,
      last_reviewed_on, reviews, lapses), ';' order by user_id, word_id), '')) from gre_progress) as progress_md5,
  (select count(*) from gre_attempts) as attempt_rows,
  (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s', id, user_id, word_id, kind, grade, correct,
      is_first_attempt_today, credited_day, step_after, due_on_after), ';' order by id), '')) from gre_attempts) as attempts_md5,
  (select count(*) from daily_log) as daily_log_rows,
  (select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s|%s', user_id, day, goal_gre_new, goal_cards, due_at_open,
      cards_done, gre_done, interview_done, material_activity), ';' order by user_id, day), '')) from daily_log) as daily_log_md5,
  (select md5(coalesce(string_agg(format('%s|%s|%s|%s', user_id, timezone, gre_new_per_day, length(resume_text)), ';' order by user_id), ''))
     from profiles) as profiles_md5,
  (select count(*) from gre_words) as word_rows;
