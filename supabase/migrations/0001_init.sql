-- RicoCraft migration 0001 - Phase 1 schema (Developer Book, Chapter 10).
-- Run this in the Supabase dashboard: SQL Editor -> paste -> Run.
-- After it runs, the studio flips from "local save" to "cloud save" on its own.

-- projects: one row per cartoon project
create table projects (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  settings jsonb not null default '{"fps":24,"hold":2,"width":1920,"height":1080}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table scenes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name text not null default 'Scene 1',
  frame_count int not null default 240,
  position int not null default 1
);

create table layers (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references scenes(id) on delete cascade,
  name text not null default 'Layer',
  z_index int not null default 0,
  visible boolean not null default true,
  kind text not null default 'drawing'   -- drawing | reference | rig
);

create table strokes (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references scenes(id) on delete cascade,
  layer_id uuid not null references layers(id) on delete cascade,
  frame_index int not null,
  tool text not null default 'brush',    -- brush | eraser | shape
  style jsonb not null,                  -- {color,size,opacity}
  points jsonb not null,                 -- normalized 0..1 [{x,y},...]
  client_token text,                     -- MCP idempotency key
  created_at timestamptz not null default now(),
  unique (client_token, layer_id, frame_index)
);

create index strokes_lookup on strokes (scene_id, layer_id, frame_index);

create table audio_tracks (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references scenes(id) on delete cascade,
  storage_path text not null,            -- Supabase Storage object
  kind text not null default 'voice',    -- voice | music | sfx
  offset_seconds float not null default 0,
  gain float not null default 1.0,
  duration float not null,
  peaks jsonb                            -- ~10ms amplitude buckets
);

create table viseme_timelines (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references audio_tracks(id) on delete cascade,
  rig_id uuid references rigs(id) on delete set null,
  generator text not null,
  cues jsonb not null,                   -- [{start,end,value},...]
  frozen boolean not null default false  -- manual edit lock
);

create table rigs (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references scenes(id) on delete cascade,
  layer_id uuid not null references layers(id) on delete cascade,
  mouths jsonb not null,                 -- {A:[strokes],B:[...],...,X:[...]}
  anchor jsonb not null                  -- {x,y,scale} normalized
);

create table exports (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references scenes(id) on delete cascade,
  format text not null check (format in ('mp4','webm','gif','png_seq')),
  status text not null default 'queued', -- queued|running|done|error
  progress smallint not null default 0,
  result_path text,                      -- Storage object when done
  error text,
  created_at timestamptz not null default now()
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  name text not null,
  key_hash text not null,                -- sha256(salt || raw key)
  prefix text not null,                  -- rc_live_abcd (display only)
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

-- =========================================================================
-- Row Level Security: one policy per table on owner-through-join.
-- =========================================================================
alter table projects enable row level security;
alter table scenes enable row level security;
alter table layers enable row level security;
alter table strokes enable row level security;
alter table audio_tracks enable row level security;
alter table viseme_timelines enable row level security;
alter table rigs enable row level security;
alter table exports enable row level security;
alter table api_keys enable row level security;

create policy "own projects all"
  on projects for all
  using (owner = auth.uid())
  with check (owner = auth.uid());

create policy "own scene writes" on scenes for all
  using (exists (select 1 from projects p
                 where p.id = project_id and p.owner = auth.uid()))
  with check (exists (select 1 from projects p
                 where p.id = project_id and p.owner = auth.uid()));

create policy "own layer writes" on layers for all
  using (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()));

create policy "own stroke writes" on strokes for all
  using (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()));

create policy "own track writes" on audio_tracks for all
  using (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()));

create policy "own timeline writes" on viseme_timelines for all
  using (exists (select 1 from audio_tracks t
                 join scenes s on s.id = t.scene_id
                 join projects p on p.id = s.project_id
                 where t.id = track_id and p.owner = auth.uid()))
  with check (exists (select 1 from audio_tracks t
                 join scenes s on s.id = t.scene_id
                 join projects p on p.id = s.project_id
                 where t.id = track_id and p.owner = auth.uid()));

create policy "own rig writes" on rigs for all
  using (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()));

create policy "own export writes" on exports for all
  using (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()));

create policy "own keys read" on api_keys for select
  using (owner = auth.uid());
-- api_keys has no client insert/update: keys are issued server-side only.

-- =========================================================================
-- Storage: private bucket for audio, stroke previews and exports.
-- =========================================================================
insert into storage.buckets (id, name, public)
values ('media', 'media', false)
on conflict (id) do nothing;

-- =========================================================================
-- Realtime: keep second editors live on strokes (Book 10.3).
-- =========================================================================
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'strokes'
  ) then
    alter publication supabase_realtime add table strokes;
  end if;
end $$;
