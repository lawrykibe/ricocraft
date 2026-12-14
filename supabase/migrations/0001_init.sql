-- RicoCraft migration 0001_init
-- Source: Developer Book chapter 10 (MVP schema + RLS + storage + realtime)
-- Tables are created dependency-order (rigs before viseme_timelines).

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  settings jsonb not null default '{"fps":24,"hold":2,"width":1920,"height":1080}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.scenes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null default 'Scene 1',
  frame_count int not null default 240,
  position int not null default 1
);

create table public.layers (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes(id) on delete cascade,
  name text not null default 'Layer',
  z_index int not null default 0,
  visible boolean not null default true,
  kind text not null default 'drawing'   -- drawing | reference | rig
);

create table public.rigs (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes(id) on delete cascade,
  layer_id uuid not null references public.layers(id) on delete cascade,
  mouths jsonb not null,                 -- {A:[strokes],B:[...],...,X:[...]}
  anchor jsonb not null                  -- {x,y,scale} normalized
);

create table public.strokes (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes(id) on delete cascade,
  layer_id uuid not null references public.layers(id) on delete cascade,
  frame_index int not null,
  tool text not null default 'brush',    -- brush | eraser | shape
  style jsonb not null,                  -- {color,size,opacity}
  points jsonb not null,                 -- normalized 0..1 [{x,y},...]
  client_token text,                     -- MCP idempotency key
  created_at timestamptz not null default now(),
  unique (client_token, layer_id, frame_index)
);

create index strokes_lookup on public.strokes (scene_id, layer_id, frame_index);

create table public.audio_tracks (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes(id) on delete cascade,
  storage_path text not null,            -- Supabase Storage object
  kind text not null default 'voice',    -- voice | music | sfx
  offset_seconds float not null default 0,
  gain float not null default 1.0,
  duration float not null,
  peaks jsonb                            -- ~10ms amplitude buckets
);

create table public.viseme_timelines (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references public.audio_tracks(id) on delete cascade,
  rig_id uuid references public.rigs(id) on delete set null,
  generator text not null,
  cues jsonb not null,                   -- [{start,end,value},...]
  frozen boolean not null default false  -- manual edit lock
);

create table public.exports (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes(id) on delete cascade,
  format text not null check (format in ('mp4','webm','gif','png_seq')),
  status text not null default 'queued', -- queued|running|done|error
  progress smallint not null default 0,
  result_path text,                      -- Storage object when done
  error text,
  created_at timestamptz not null default now()
);

create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  name text not null,
  key_hash text not null,                -- sha256(salt || raw key)
  prefix text not null,                  -- rc_live_abcd (display only)
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

-- keep updated_at honest on projects
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

-- ============================================================
-- Row Level Security (owner-through-join pattern)
-- ============================================================
alter table public.projects         enable row level security;
alter table public.scenes           enable row level security;
alter table public.layers           enable row level security;
alter table public.rigs             enable row level security;
alter table public.strokes          enable row level security;
alter table public.audio_tracks     enable row level security;
alter table public.viseme_timelines enable row level security;
alter table public.exports          enable row level security;
alter table public.api_keys         enable row level security;

create policy "own projects all" on public.projects for all
  using (owner = auth.uid())
  with check (owner = auth.uid());

create policy "own scenes all" on public.scenes for all
  using (exists (select 1 from public.projects p
                 where p.id = scenes.project_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.projects p
                 where p.id = scenes.project_id and p.owner = auth.uid()));

create policy "own layers all" on public.layers for all
  using (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = layers.scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = layers.scene_id and p.owner = auth.uid()));

create policy "own rigs all" on public.rigs for all
  using (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = rigs.scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = rigs.scene_id and p.owner = auth.uid()));

create policy "own strokes all" on public.strokes for all
  using (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = strokes.scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = strokes.scene_id and p.owner = auth.uid()));

create policy "own audio all" on public.audio_tracks for all
  using (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = audio_tracks.scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = audio_tracks.scene_id and p.owner = auth.uid()));

create policy "own visemes all" on public.viseme_timelines for all
  using (exists (select 1 from public.audio_tracks t
                 join public.scenes s on s.id = t.scene_id
                 join public.projects p on p.id = s.project_id
                 where t.id = viseme_timelines.track_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.audio_tracks t
                 join public.scenes s on s.id = t.scene_id
                 join public.projects p on p.id = s.project_id
                 where t.id = viseme_timelines.track_id and p.owner = auth.uid()));

create policy "own exports all" on public.exports for all
  using (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = exports.scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = exports.scene_id and p.owner = auth.uid()));

-- api_keys: keys are issued server-side only; clients may read their own rows.
create policy "own keys read" on public.api_keys for select
  using (owner = auth.uid());

-- ============================================================
-- Storage: private media bucket, user-scoped folders
-- ============================================================
insert into storage.buckets (id, name, public)
values ('media', 'media', false)
on conflict (id) do nothing;

create policy "media read own" on storage.objects for select to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "media write own" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "media update own" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "media delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================================
-- Realtime: studio + agents subscribe to these tables
-- ============================================================
alter publication supabase_realtime add table public.projects;
alter publication supabase_realtime add table public.scenes;
alter publication supabase_realtime add table public.layers;
alter publication supabase_realtime add table public.strokes;
alter publication supabase_realtime add table public.exports;
