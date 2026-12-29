-- Counts how many games are started per day and mode. Run once in the Supabase
-- SQL editor; it can run before or after the game version that uses it.
-- Only totals are stored: nothing about who played.
--
-- Anyone could call this to inflate the numbers, so treat them as an estimate.
--
-- To see the counts, run:
--   select * from private.play_counts order by day desc, mode;

begin;

create schema if not exists private;
revoke all on schema private from public;

create table if not exists private.play_counts (
  day date not null,
  mode text not null,
  games int not null default 0,
  primary key (day, mode)
);
alter table private.play_counts enable row level security;
revoke all on private.play_counts from public, anon, authenticated;

create or replace function public.count_play(p_mode text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_mode is null or p_mode not in ('endless', 'time_attack', 'daily', 'daily_practice') then
    raise exception 'Unknown mode';
  end if;
  insert into private.play_counts as c (day, mode, games)
  values ((now() at time zone 'utc')::date, p_mode, 1)
  on conflict (day, mode) do update set games = c.games + 1;
end $$;

revoke all on function public.count_play from public;
grant execute on function public.count_play to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- Check: should say ready
select 'play counts ready' as result from private.play_counts right join (select 1) as one on true limit 1;
