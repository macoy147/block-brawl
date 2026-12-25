create table if not exists public.leaderboard_runs (
  id bigint generated always as identity primary key,
  match_id text not null,
  player_key text not null,
  nickname text not null check (char_length(nickname) between 1 and 24),
  mode text not null check (mode in ('solo', 'bots', 'multiplayer')),
  map_id text not null check (map_id in ('standard', 'tall', 'wide', 'ultra_tall', 'ultra_wide')),
  difficulty_id text not null check (difficulty_id in ('easy', 'normal', 'hard')),
  attack_mode text not null check (attack_mode in ('everyone', 'target')),
  flow_mode text not null check (flow_mode in ('down', 'up', 'right', 'left', 'chaos')),
  powerups_enabled boolean not null default false,
  bot_count smallint not null default 0 check (bot_count between 0 and 7),
  player_count smallint not null default 1 check (player_count between 1 and 8),
  score integer not null default 0 check (score >= 0),
  lines_cleared integer not null default 0 check (lines_cleared >= 0),
  rows_sent integer not null default 0 check (rows_sent >= 0),
  placement smallint not null default 1 check (placement between 1 and 8),
  won boolean not null default false,
  survival_ms integer not null default 0 check (survival_ms >= 0),
  created_at timestamptz not null default now(),
  constraint uq_leaderboard_runs_match_player unique (match_id, player_key)
);

create index if not exists idx_leaderboard_runs_category_score
  on public.leaderboard_runs (mode, map_id, difficulty_id, flow_mode, powerups_enabled, score desc, lines_cleared desc, created_at asc);

create index if not exists idx_leaderboard_runs_mode_player_score
  on public.leaderboard_runs (mode, player_key, score desc);

create index if not exists idx_leaderboard_runs_wins
  on public.leaderboard_runs (mode, player_key, created_at desc)
  where won = true;

create index if not exists idx_leaderboard_runs_created_at
  on public.leaderboard_runs (created_at desc);

alter table public.leaderboard_runs enable row level security;

revoke all on public.leaderboard_runs from public, anon, authenticated;
grant select, insert, update, delete on public.leaderboard_runs to service_role;
grant usage, select on sequence public.leaderboard_runs_id_seq to service_role;

create or replace function public.get_leaderboard_scores(
  p_mode text,
  p_map_id text default null,
  p_difficulty_id text default null,
  p_flow_mode text default null,
  p_powerups boolean default null,
  p_limit integer default 50
)
returns table (
  player_key text,
  nickname text,
  score integer,
  lines_cleared integer,
  rows_sent integer,
  survival_ms integer,
  placement smallint,
  won boolean,
  map_id text,
  difficulty_id text,
  flow_mode text,
  powerups_enabled boolean,
  bot_count smallint,
  player_count smallint,
  created_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  with best_per_player as (
    select distinct on (r.player_key)
      r.player_key,
      r.nickname,
      r.score,
      r.lines_cleared,
      r.rows_sent,
      r.survival_ms,
      r.placement,
      r.won,
      r.map_id,
      r.difficulty_id,
      r.flow_mode,
      r.powerups_enabled,
      r.bot_count,
      r.player_count,
      r.created_at
    from public.leaderboard_runs as r
    where r.mode = p_mode
      and (p_map_id is null or r.map_id = p_map_id)
      and (p_difficulty_id is null or r.difficulty_id = p_difficulty_id)
      and (p_flow_mode is null or r.flow_mode = p_flow_mode)
      and (p_powerups is null or r.powerups_enabled = p_powerups)
    order by r.player_key, r.score desc, r.lines_cleared desc, r.survival_ms desc, r.created_at asc
  )
  select
    b.player_key,
    b.nickname,
    b.score,
    b.lines_cleared,
    b.rows_sent,
    b.survival_ms,
    b.placement,
    b.won,
    b.map_id,
    b.difficulty_id,
    b.flow_mode,
    b.powerups_enabled,
    b.bot_count,
    b.player_count,
    b.created_at
  from best_per_player as b
  order by b.score desc, b.lines_cleared desc, b.survival_ms desc, b.created_at asc
  limit greatest(1, least(coalesce(p_limit, 50), 500));
$$;

create or replace function public.get_leaderboard_wins(
  p_mode text default 'multiplayer',
  p_map_id text default null,
  p_difficulty_id text default null,
  p_flow_mode text default null,
  p_powerups boolean default null,
  p_limit integer default 50
)
returns table (
  player_key text,
  nickname text,
  wins integer,
  matches_played integer,
  best_score integer,
  total_rows_sent integer,
  total_lines integer,
  last_played_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    r.player_key,
    (array_agg(r.nickname order by r.created_at desc))[1] as nickname,
    (count(*) filter (where r.won))::integer as wins,
    count(*)::integer as matches_played,
    max(r.score)::integer as best_score,
    coalesce(sum(r.rows_sent), 0)::integer as total_rows_sent,
    coalesce(sum(r.lines_cleared), 0)::integer as total_lines,
    max(r.created_at) as last_played_at
  from public.leaderboard_runs as r
  where r.mode = coalesce(p_mode, 'multiplayer')
    and (p_map_id is null or r.map_id = p_map_id)
    and (p_difficulty_id is null or r.difficulty_id = p_difficulty_id)
    and (p_flow_mode is null or r.flow_mode = p_flow_mode)
    and (p_powerups is null or r.powerups_enabled = p_powerups)
  group by r.player_key
  having count(*) filter (where r.won) > 0
  order by wins desc, best_score desc, total_rows_sent desc, last_played_at asc
  limit greatest(1, least(coalesce(p_limit, 50), 500));
$$;

revoke all on function public.get_leaderboard_scores(text, text, text, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.get_leaderboard_scores(text, text, text, text, boolean, integer) to service_role;

revoke all on function public.get_leaderboard_wins(text, text, text, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.get_leaderboard_wins(text, text, text, text, boolean, integer) to service_role;
