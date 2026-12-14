-- RicoCraft migration 0002_cartoon_mode
-- Source: Developer Book appendix C (v2 schema: bones, camera, look, palettes)

-- bones turn a rig from "mouth swaps" into a full cut-out puppet
create table public.rig_bones (
  id uuid primary key default gen_random_uuid(),
  rig_id uuid not null references public.rigs(id) on delete cascade,
  parent_id uuid references public.rig_bones(id),  -- null = root of the chain
  name text not null,
  length float not null default 40,                -- px in rig-local units
  rest_angle float not null default 0,
  rest_x float not null default 0,
  rest_y float not null default 0,
  constraint no_self_parent check (parent_id <> id)
);

create table public.rig_attachments (
  id uuid primary key default gen_random_uuid(),
  bone_id uuid not null references public.rig_bones(id) on delete cascade,
  z int not null default 0,                        -- draw order inside the rig
  asset_path text not null,                        -- PNG layer in Supabase Storage
  pivot_x float not null default 0,
  pivot_y float not null default 0
);

-- one pose key per bone per frame; reuses existing frame indices, so
-- playback, onion skin and export resolve it exactly like a drawing
create table public.rig_pose_keys (
  id uuid primary key default gen_random_uuid(),
  bone_id uuid not null references public.rig_bones(id) on delete cascade,
  frame_index int not null,
  dx float not null default 0,
  dy float not null default 0,
  dangle float not null default 0,
  dscale float not null default 1 check (dscale between 0.2 and 3),
  ease text not null default 'linear',             -- linear | ease_in_out | hold
  unique (bone_id, frame_index)
);

-- camera: one keyframe set per scene, resolved on top of all layers
create table public.camera_keys (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references public.scenes(id) on delete cascade,
  frame_index int not null,
  x float not null default 0.5,
  y float not null default 0.5,
  zoom float not null default 1 check (zoom between 0.2 and 4),
  rotate_deg float not null default 0,
  ease text not null default 'linear',
  unique (scene_id, frame_index)
);

-- per-layer look: blend mode + timed effects
alter table public.layers
  add column blend text not null default 'normal',  -- normal|multiply|screen|overlay
  add column fx jsonb not null default '[]';        -- [{type,params,from,to}]

-- project-level color models for palette discipline
create table public.palettes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  colors jsonb not null,                            -- ["#RRGGBB",...] or {part:color}
  unique (project_id, name)
);

-- ============================================================
-- RLS: same owner-through-join pattern as 0001
-- ============================================================
alter table public.rig_bones       enable row level security;
alter table public.rig_attachments enable row level security;
alter table public.rig_pose_keys   enable row level security;
alter table public.camera_keys     enable row level security;
alter table public.palettes        enable row level security;

create policy "own bones all" on public.rig_bones for all
  using (exists (
    select 1 from public.rigs r
    join public.scenes s on s.id = r.scene_id
    join public.projects p on p.id = s.project_id
    where r.id = rig_bones.rig_id and p.owner = auth.uid()))
  with check (exists (
    select 1 from public.rigs r
    join public.scenes s on s.id = r.scene_id
    join public.projects p on p.id = s.project_id
    where r.id = rig_bones.rig_id and p.owner = auth.uid()));

create policy "own attachments all" on public.rig_attachments for all
  using (exists (
    select 1 from public.rig_bones b
    join public.rigs r on r.id = b.rig_id
    join public.scenes s on s.id = r.scene_id
    join public.projects p on p.id = s.project_id
    where b.id = rig_attachments.bone_id and p.owner = auth.uid()))
  with check (exists (
    select 1 from public.rig_bones b
    join public.rigs r on r.id = b.rig_id
    join public.scenes s on s.id = r.scene_id
    join public.projects p on p.id = s.project_id
    where b.id = rig_attachments.bone_id and p.owner = auth.uid()));

create policy "own pose keys all" on public.rig_pose_keys for all
  using (exists (
    select 1 from public.rig_bones b
    join public.rigs r on r.id = b.rig_id
    join public.scenes s on s.id = r.scene_id
    join public.projects p on p.id = s.project_id
    where b.id = rig_pose_keys.bone_id and p.owner = auth.uid()))
  with check (exists (
    select 1 from public.rig_bones b
    join public.rigs r on r.id = b.rig_id
    join public.scenes s on s.id = r.scene_id
    join public.projects p on p.id = s.project_id
    where b.id = rig_pose_keys.bone_id and p.owner = auth.uid()));

create policy "own camera all" on public.camera_keys for all
  using (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = camera_keys.scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.scenes s
                 join public.projects p on p.id = s.project_id
                 where s.id = camera_keys.scene_id and p.owner = auth.uid()));

create policy "own palettes all" on public.palettes for all
  using (exists (select 1 from public.projects p
                 where p.id = palettes.project_id and p.owner = auth.uid()))
  with check (exists (select 1 from public.projects p
                 where p.id = palettes.project_id and p.owner = auth.uid()));

alter publication supabase_realtime add table public.rig_pose_keys;
alter publication supabase_realtime add table public.camera_keys;
