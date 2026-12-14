// Single server-side store endpoint (op dispatch).
// This is the ONLY file that touches SUPABASE_SECRET_KEY. The browser talks
// to this route with relative URLs and never sees the key.
import { NextRequest, NextResponse } from "next/server";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_FRAME_COUNT, DEFAULT_SETTINGS } from "@/lib/types";

export const dynamic = "force-dynamic";

const DEMO_EMAIL = "demo@ricocraft.local";

let server: SupabaseClient | null = null;
let demoOwnerId: string | null = null;

function getServer(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  if (!server) server = createClient(url, key);
  return server;
}

function isMissingTable(msg: string): boolean {
  const m = (msg || "").toLowerCase();
  return (
    m.includes("could not find the table") ||
    m.includes("does not exist") ||
    m.includes("pgrst205") ||
    m.includes("relation")
  );
}

async function ensureDemoOwner(db: SupabaseClient): Promise<string | null> {
  if (demoOwnerId) return demoOwnerId;
  // create the Phase 1 demo owner (no auth UI yet); reuse if it exists
  try {
    const { data, error } = await db.auth.admin.createUser({
      email: DEMO_EMAIL,
      password:
        "rc_" + Math.random().toString(36).slice(2, 14) + "!Aa1",
      email_confirm: true,
    });
    if (data?.user) {
      demoOwnerId = data.user.id;
      return demoOwnerId;
    }
    if (error && !/already|registered|exist/i.test(error.message)) {
      console.error("demo owner create:", error.message);
    }
  } catch (e) {
    console.error("demo owner create threw", e);
  }
  const listed = await db.auth.admin.listUsers({ perPage: 200 });
  const found = listed.data?.users?.find((u) => u.email === DEMO_EMAIL);
  demoOwnerId = found?.id ?? null;
  return demoOwnerId;
}

async function assertOwned(
  db: SupabaseClient,
  ownerId: string,
  projectId: string,
): Promise<boolean> {
  const { data } = await db
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("owner", ownerId)
    .limit(1);
  return !!data && data.length > 0;
}

type Reply = Record<string, unknown>;

async function dispatch(op: string, args: any): Promise<Reply | string> {
  const db = getServer();
  if (!db) return "nokeys";
  const ownerId = await ensureDemoOwner(db);
  if (!ownerId) return "noowner";

  switch (op) {
    case "health": {
      const { error } = await db.from("projects").select("id").limit(1);
      if (error && isMissingTable(error.message)) {
        return { mode: "local", reason: "unmigrated" };
      }
      if (error) throw error;
      return { mode: "supabase" };
    }

    case "listProjects": {
      const { data, error } = await db
        .from("projects")
        .select("*")
        .eq("owner", ownerId)
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return {
        projects: (data ?? []).map((p: any) => ({
          id: p.id,
          title: p.title,
          settings: p.settings,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
        })),
      };
    }

    case "createProject": {
      const title = String(args?.title ?? "").slice(0, 120) || "Untitled cartoon";
      const { data: p, error: pe } = await db
        .from("projects")
        .insert({ owner: ownerId, title, settings: DEFAULT_SETTINGS })
        .select("*")
        .single();
      if (pe) throw pe;
      const { data: s, error: se } = await db
        .from("scenes")
        .insert({ project_id: p.id, name: "Scene 1", frame_count: DEFAULT_FRAME_COUNT, position: 1 })
        .select("*")
        .single();
      if (se) throw se;
      const { data: ls, error: le } = await db
        .from("layers")
        .insert(
          [1, 2, 3].map((z) => ({
            scene_id: s.id,
            name: `Layer ${z}`,
            z_index: z,
            kind: "drawing",
          })),
        )
        .select("*");
      if (le) throw le;
      return {
        bundle: {
          project: {
            id: p.id,
            title: p.title,
            settings: p.settings,
            createdAt: p.created_at,
            updatedAt: p.updated_at,
          },
          scene: {
            id: s.id,
            projectId: s.project_id,
            name: s.name,
            frameCount: s.frame_count,
            position: s.position,
          },
          layers: (ls ?? []).map((l: any) => ({
            id: l.id,
            sceneId: l.scene_id,
            name: l.name,
            zIndex: l.z_index,
            visible: l.visible,
            kind: l.kind,
          })),
          strokes: [],
        },
      };
    }

    case "getBundle": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { bundle: null };
      const projectId = String(args.projectId);
      const { data: p, error: pe } = await db
        .from("projects")
        .select("*")
        .eq("id", projectId)
        .single();
      if (pe) throw pe;
      const { data: s, error: se } = await db
        .from("scenes")
        .select("*")
        .eq("project_id", projectId)
        .order("position")
        .limit(1);
      if (se) throw se;
      const scene = (s ?? [])[0];
      if (!scene) return { bundle: null };
      const { data: ls, error: le } = await db
        .from("layers")
        .select("*")
        .eq("scene_id", scene.id)
        .order("z_index");
      if (le) throw le;
      const { data: st, error: ste } = await db
        .from("strokes")
        .select("*")
        .eq("scene_id", scene.id)
        .order("frame_index");
      if (ste) throw ste;
      return {
        bundle: {
          project: {
            id: p.id,
            title: p.title,
            settings: p.settings,
            createdAt: p.created_at,
            updatedAt: p.updated_at,
          },
          scene: {
            id: scene.id,
            projectId: scene.project_id,
            name: scene.name,
            frameCount: scene.frame_count,
            position: scene.position,
          },
          layers: (ls ?? []).map((l: any) => ({
            id: l.id,
            sceneId: l.scene_id,
            name: l.name,
            zIndex: l.z_index,
            visible: l.visible,
            kind: l.kind,
          })),
          strokes: (st ?? []).map((k: any) => ({
            id: k.id,
            layerId: k.layer_id,
            frameIndex: k.frame_index,
            tool: k.tool,
            style: k.style,
            points: k.points,
          })),
        },
      };
    }

    case "addStrokes": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const rows = (args?.strokes ?? []).map((s: any) => ({
        scene_id: null, // filled below per layer lookup
        layer_id: s.layerId,
        frame_index: s.frameIndex,
        tool: s.tool ?? "brush",
        style: s.style,
        points: s.points,
      }));
      if (!rows.length) return { strokes: [] };
      // resolve scene_id from the project's first scene
      const { data: sc } = await db
        .from("scenes")
        .select("id")
        .eq("project_id", args.projectId)
        .order("position")
        .limit(1);
      const sceneId = (sc ?? [])[0]?.id;
      if (!sceneId) return { error: "no scene" };
      rows.forEach((r: any) => (r.scene_id = sceneId));
      const { data, error } = await db
        .from("strokes")
        .insert(rows)
        .select("id, layer_id, frame_index, tool, style, points");
      if (error) throw error;
      return {
        strokes: (data ?? []).map((k: any) => ({
          id: k.id,
          layerId: k.layer_id,
          frameIndex: k.frame_index,
          tool: k.tool,
          style: k.style,
          points: k.points,
        })),
      };
    }

    case "deleteStrokes": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const ids: string[] = args?.ids ?? [];
      if (!ids.length) return { ok: true };
      const { error } = await db.from("strokes").delete().in("id", ids);
      if (error) throw error;
      return { ok: true };
    }

    case "createLayer": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const { data: sc } = await db
        .from("scenes")
        .select("id")
        .eq("project_id", args.projectId)
        .order("position")
        .limit(1);
      const sceneId = (sc ?? [])[0]?.id;
      if (!sceneId) return { error: "no scene" };
      const { data, error } = await db
        .from("layers")
        .insert({
          scene_id: sceneId,
          name: String(args?.name ?? "Layer").slice(0, 60),
          z_index: Number(args?.zIndex ?? 1),
          kind: "drawing",
        })
        .select("*")
        .single();
      if (error) throw error;
      return {
        layer: {
          id: data.id,
          sceneId: data.scene_id,
          name: data.name,
          zIndex: data.z_index,
          visible: data.visible,
          kind: data.kind,
        },
      };
    }

    case "updateLayer": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const patch: any = {};
      if ("name" in (args?.patch ?? {})) patch.name = String(args.patch.name).slice(0, 60);
      if ("visible" in (args?.patch ?? {})) patch.visible = !!args.patch.visible;
      if ("zIndex" in (args?.patch ?? {})) patch.z_index = Number(args.patch.zIndex);
      if (!Object.keys(patch).length) return { ok: true };
      const { error } = await db
        .from("layers")
        .update(patch)
        .eq("id", String(args.layerId));
      if (error) throw error;
      return { ok: true };
    }

    case "deleteLayer": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const layerId = String(args.layerId);
      const { error: e1 } = await db
        .from("strokes")
        .delete()
        .eq("layer_id", layerId);
      if (e1) throw e1;
      const { error: e2 } = await db.from("layers").delete().eq("id", layerId);
      if (e2) throw e2;
      return { ok: true };
    }

    case "setSceneFrames": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const frameCount = Math.max(1, Number(args?.frameCount ?? 1));
      const sceneId = String(args.sceneId);
      const { error: eu } = await db
        .from("scenes")
        .update({ frame_count: frameCount })
        .eq("id", sceneId);
      if (eu) throw eu;
      const { error: ed } = await db
        .from("strokes")
        .delete()
        .eq("scene_id", sceneId)
        .gte("frame_index", frameCount);
      if (ed) throw ed;
      return { ok: true };
    }

    case "duplicateFrame": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const sceneId = String(args.sceneId);
      const frameIndex = Number(args.frameIndex);
      const { data: sc } = await db
        .from("scenes")
        .select("*")
        .eq("id", sceneId)
        .single();
      if (!sc) return { error: "no scene" };
      const target = sc.frame_count;
      const { data: src, error: e1 } = await db
        .from("strokes")
        .select("*")
        .eq("scene_id", sceneId)
        .eq("frame_index", frameIndex);
      if (e1) throw e1;
      const copies = (src ?? []).map((k: any) => ({
        scene_id: sceneId,
        layer_id: k.layer_id,
        frame_index: target,
        tool: k.tool,
        style: k.style,
        points: k.points,
      }));
      if (copies.length) {
        const { error: e2 } = await db.from("strokes").insert(copies);
        if (e2) throw e2;
      }
      const { error: e3 } = await db
        .from("scenes")
        .update({ frame_count: target + 1 })
        .eq("id", sceneId);
      if (e3) throw e3;
      return {
        strokes: copies.map((k: any, i: number) => ({
          id: `pending-${i}`,
          layerId: k.layer_id,
          frameIndex: k.frame_index,
          tool: k.tool,
          style: k.style,
          points: k.points,
        })),
        newFrameCount: target + 1,
      };
    }

    case "clearFrame": {
      const ok = await assertOwned(db, ownerId, String(args?.projectId ?? ""));
      if (!ok) return { error: "not found" };
      const sceneId = String(args.sceneId);
      const frameIndex = Number(args.frameIndex);
      const { data: src, error: e1 } = await db
        .from("strokes")
        .select("*")
        .eq("scene_id", sceneId)
        .eq("frame_index", frameIndex);
      if (e1) throw e1;
      const { error: e2 } = await db
        .from("strokes")
        .delete()
        .eq("scene_id", sceneId)
        .eq("frame_index", frameIndex);
      if (e2) throw e2;
      return {
        strokes: (src ?? []).map((k: any) => ({
          id: k.id,
          layerId: k.layer_id,
          frameIndex: k.frame_index,
          tool: k.tool,
          style: k.style,
          points: k.points,
        })),
      };
    }

    default:
      return { error: `unknown op ${op}` };
  }
}

export async function POST(req: NextRequest) {
  let body: { op?: string; args?: any };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }
  const op = String(body.op ?? "");
  try {
    const result = await dispatch(op, body.args);
    if (typeof result === "string") {
      // 'nokeys' | 'noowner' -> fall back to local mode on the client
      return NextResponse.json({ mode: "local", reason: result });
    }
    if (op === "health") return NextResponse.json(result);
    return NextResponse.json(result);
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (isMissingTable(msg)) {
      return NextResponse.json({ mode: "local", reason: "unmigrated", error: msg });
    }
    return NextResponse.json({ error: msg.slice(0, 300) }, { status: 500 });
  }
}
