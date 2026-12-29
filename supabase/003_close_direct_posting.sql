-- Makes submit_score() the only way to post a score. Run in the Supabase SQL
-- editor a few days AFTER deploying the version that uses 002_score_checks.sql:
-- players still on an older version cannot post once this has run.
-- Reading the leaderboards is not affected. No scores are changed or deleted.

revoke insert, update, delete, truncate
  on public.endless_leaderboard, public.timetrial_leaderboard
  from public, anon, authenticated;

-- To undo:
--   grant insert on public.endless_leaderboard, public.timetrial_leaderboard to anon;

-- Check: both answers should be false
select
  has_table_privilege('anon', 'public.endless_leaderboard', 'insert') as endless_open,
  has_table_privilege('anon', 'public.timetrial_leaderboard', 'insert') as time_attack_open;
