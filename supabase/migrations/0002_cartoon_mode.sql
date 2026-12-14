-- RicoCraft migration 0002 - Cartoon Network mode extensions
-- (Developer Book, Appendix C). OPTIONAL for Phase 1; run after 0001 when
-- the camera/rig/FX features ship (phases C1-C3).

-- bones turn a rig from "mouth swaps" into a full cut-out puppet
create table rig_bones (
  id uuid primary key default gen_random_uuid(),
  rig_id uuid not null references rigs(id) on delete cascade,
  parent_id uuid references rig_bones(id),   -- null = root of the chain
  name text not null,
  length float not null default 40,          -- px in rig-local units
  rest_angle float not null default 0,
  rest_x float not null default 0,
  rest_y float not null default 0,
  constraint no_self_parent check (parent_id <> id)
);

create table rig_attachments (
  id uuid primary key default gen_random_uuid(),
  bone_id uuid not null references rig_bones(id) on delete cascade,
  z int not null default 0,                  -- draw order inside the rig
  asset_path text not null,                  -- PNG layer in Supabase Storage
  pivot_x float not null default 0,
  pivot_y float not null default 0
);

-- one pose key per bone per frame; reuses the existing frame indices, so
-- playback, onion skin and export resolve it exactly like a drawing
create table rig_pose_keys (
  id uuid primary key default gen_random_uuid(),
  bone_id uuid not null references rig_bones(id) on delete cascade,
  frame_index int not null,
  dx float not null default 0,
  dy float not null default 0,
  dangle float not null default 0,
  dscale float not null default 1 check (dscale between 0.2 and 3),
  ease text not null default 'linear',       -- linear | ease_in_out | hold
  unique (bone_id, frame_index)
);

-- camera: one keyframe set per scene, resolved on top of all layers
create table camera_keys (
  id uuid primary key default gen_random_uuid(),
  scene_id uuid not null references scenes(id) on delete cascade,
  frame_index int not null,
  x float not null default 0.5,
  y float not null default 0.5,
  zoom float not null default 1 check (zoom between 0.2 and 4),
  rotate_deg float not null default 0,
  ease text not null default 'linear',
  unique (scene_id, frame_index)
);

-- per-layer look: blend mode + timed effects
alter table layers
  add column blend text not null default 'normal',  -- normal|multiply|screen|overlay
  add column fx jsonb not null default '[]';        -- [{type,params,from,to}]

-- project-level color models for palette discipline
create table palettes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name text not null,
  colors jsonb not null,                     -- ["#RRGGBB",...] or {part:color}
  unique (project_id, name)
);

-- RLS follows the same owner-through-join pattern as 0001 for the new
-- tables (join through rigs/scenes/projects).
alter table rig_bones enable row level security;
alter table rig_attachments enable row level security;
alter table rig_pose_keys enable row level security;
alter table camera_keys enable row level security;
alter table palettes enable row level security;

create policy "own rig bone writes" on rig_bones for all
  using (exists (select 1 from rigs r
                 join scenes s on s.id = r.scene_id
                 join projects p on p.id = s.project_id
                 where r.id = rig_id and p.owner = auth.uid()))
  with check (exists (select 1 from rigs r
                 join scenes s on s.id = r.scene_id
                 join projects p on p.id = s.project_id
                 where r.id = rig_id and p.owner = auth.uid()));

create policy "own attachment writes" on rig_attachments for all
  using (exists (select 1 from rig_bones b
                 join rigs r on r.id = b.rig_id
                 join scenes s on s.id = r.scene_id
                 join projects p on p.id = s.project_id
                 where b.id = bone_id and p.owner = auth.uid()))
  with check (exists (select 1 from rig_bones b
                 join rigs r on r.id = b.rig_id
                 join scenes s on s.id = r.scene_id
                 join projects p on p.id = s.project_id
                 where b.id = bone_id and p.owner = auth.uid()));

create policy "own pose key writes" on rig_pose_keys for all
  using (exists (select 1 from rig_bones b
                 join rigs r on r.id = b.rig_id
                 join scenes s on s.id = r.scene_id
                 join projects p on p.id = s.project_id
                 where b.id = bone_id and p.owner = auth.uid()))
  with check (exists (select 1 from rig_bones b
                 join rigs r on r.id = b.rig_id
                 join scenes s on s.id = r.scene_id
                 join projects p on p.id = s.project_id
                 where b.id = bone_id and p.owner = auth.uid()));

create policy "own camera keys" on camera_keys for all
  using (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()))
  with check (exists (select 1 from scenes s
                 join projects p on p.id = s.project_id
                 where s.id = scene_id and p.owner = auth.uid()));

create policy "own palettes" on palettes for all
  using (exists (select 1 from projects p
                 where p.id = project_id and p.owner = auth.uid()))
  with check (exists (select 1 from projects p
                 where p.id = project_id and p.owner = auth.uid()));
