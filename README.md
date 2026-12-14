# RicoCraft

Browser-based 2D animation studio in the spirit of FlipaClip, with a
**Model Context Protocol (MCP) server** so AI agents can create cartoons
through tool calls. Designed around the *RicoCraft Developer Book* —
Rico-style dialogue shorts first, Cartoon-Network-grade features on the
roadmap (Appendix C).

## Features

**Drawing studio (Phase 1)**
- PixiJS v8 canvas, 1920x1080 world, brush / eraser / rect / ellipse / line
- Layers (add, reorder, rename, hide), frame strip (add, duplicate, delete)
- Onion skin (previous / next frame ghosts), playback with fps + on-ones/twos/threes
- Undo/redo, keyboard shortcuts (Space = play, arrows = scrub, Ctrl+Z = undo)

**Voice + lip sync (Phase 2)**
- Record from the mic or upload audio (webm / mp3 / wav, <= 12 MB)
- Client-side amplitude envelope (10 ms peaks) stored with the track
- Rhubarb-style viseme timeline generator (A–H/X) from the energy envelope
- Procedural `rico_default` puppet with 9 procedural mouth shapes + body,
  rendered on-canvas and swapped live during playback

**MCP server (Phase 3)**
- `POST /api/mcp` — JSON-RPC 2.0 (Streamable HTTP), stateless
- 11 v1 tools: `create_project`, `get_project_state`, `add_frame`,
  `clear_frame`, `delete_scene`, `draw_stroke`, `add_character`,
  `import_audio`, `generate_voice`, `apply_lip_sync`, `export_animation`
- Idempotency via `client_token`, error envelope `{code, message, hint}`,
  rate limiting, optional `Authorization: Bearer` key
  (`RICOCRAFT_MCP_KEY`, open demo mode when unset)
- Everything an agent builds is instantly visible in the studio

**Export (Phase 4)**
- Jobs queued in the store (from the studio *or* via MCP) render in the
  browser: WebM (MediaRecorder), animated GIF (gifenc), PNG sequence (zip)
- `mp4` returns `FORMAT_DISABLED` in v1 (needs the server-side ffmpeg worker)
- Finished results are stored server-side (Supabase Storage in cloud mode)
  and downloadable from the Export tab

## Persistence

| Mode | When | Storage |
| --- | --- | --- |
| `supabase` | migration `supabase/migrations/0001_init.sql` applied | Postgres + RLS, audio/exports in Storage |
| `sandbox` | demo mode (default before migration) | JSON file on the server, shared by studio + MCP |
| `local` | server unreachable | browser localStorage |

The studio auto-detects the mode on load (`health` op) and shows a badge.

## Run

```bash
npm install
npm run dev --workspace apps/web   # http://localhost:3000
```

Environment (server-side only, never shipped to the client):

```
NEXT_PUBLIC_SUPABASE_URL=...     # optional until cloud save
SUPABASE_SECRET_KEY=...          # sb_secret_...
RICOCRAFT_MCP_KEY=...            # optional; unset = open demo MCP
```

### Enable cloud save

Migrations live in `supabase/migrations/` and are applied in order:

1. `0001_init.sql` — Ch. 10 schema (9 tables), full RLS policies, private `media` bucket, realtime publication
2. `0002_cartoon_mode.sql` — Appendix C extensions (rig bones, pose keys, camera keys, palettes, layer blend/fx)
3. `0003_client_grants.sql` — PostgREST DML grants (needed when tables are created via direct SQL)
4. `0004_owner_defaults.sql` — `owner` defaults to `auth.uid()`

All four are applied to the current Supabase project and verified end-to-end
(`scripts/rls_smoke_test.py` signs in two users over REST and proves user B
sees zero of user A's rows).

## Try the MCP server

```bash
curl -s http://localhost:3000/api/mcp | jq
```

MCP client config (Streamable HTTP):

```json
{
  "mcpServers": {
    "ricocraft": {
      "type": "http",
      "url": "https://<your-deployment>/api/mcp"
    }
  }
}
```

Typical agent flow: `create_project` → `draw_stroke` / `add_character` →
`import_audio` → `apply_lip_sync` → `export_animation`, polling
`get_project_state` for ids and job status.

## Layout

```
apps/web/
  src/app/api/mcp/route.ts        MCP JSON-RPC endpoint (11 tools)
  src/app/api/store/route.ts      studio op dispatch (thin)
  src/lib/server/                 sandbox (file) + supabase stores, selector
  src/lib/domain.ts               validation, viseme algorithm, rig generator
  src/lib/render-frame.ts         Canvas2D frame renderer for exports
  src/components/studio/          Studio, CanvasEngine, Toolbar, LayersPanel,
                                  FramesBar, AudioPanel, ExportPanel
supabase/migrations/              0001_init.sql (Ch10 schema + RLS)
                                  0002_cartoon_mode.sql (Appendix C extras)
                                  0003_client_grants.sql (PostgREST grants)
                                  0004_owner_defaults.sql (owner = auth.uid())
```

## Deploy

- Vercel project `ricocraft` (root directory `apps/web`), framework Next.js
- Env vars: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` (server-only),
  optional `RICOCRAFT_MCP_KEY` to close the MCP endpoint
- Prod URL: https://ricocraft.vercel.app
