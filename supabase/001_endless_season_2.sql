-- Season 2 of Endless. Run once in the Supabase SQL editor, BEFORE deploying the
-- game version that uses it. Safe to run again. No scores are changed or deleted.

begin;

-- Copy of the current scores. The "backup" schema is not reachable from the game.
create schema if not exists backup;
create table if not exists backup.endless_leaderboard_season_1 as
  select * from public.endless_leaderboard;

-- Existing scores become season 1. So do new ones from players who still have
-- the old version, because that version does not send a season.
alter table public.endless_leaderboard
  add column if not exists season smallint not null default 1;

create index if not exists endless_leaderboard_season_score
  on public.endless_leaderboard (season, score desc, created_at);

commit;

-- Make the new column visible to the API straight away
notify pgrst, 'reload schema';

-- Check: season 1 and the backup should show the same number of scores
select 'season ' || season as scores, count(*) from public.endless_leaderboard group by season
union all
select 'backup', count(*) from backup.endless_leaderboard_season_1;
