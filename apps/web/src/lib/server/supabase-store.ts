// Supabase-backed store: the "cloud" implementation of the RicoCraft ops.
// Activated automatically once supabase/migrations/0001_init.sql has run.
// The secret key stays on the server; browsers and MCP clients never see it.
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_FRAME_COUNT,
  DEFAULT_SETTINGS,
} from "../types";
import {
  DomainError,
  clamp,
  makeRigMouths,
  validStyle,
  validTitle,
  validTool,
} from "../domain";

const DEMO_EMAIL = "demo@ricocraft.local";
const MEDIA_BUCKET = "media";

function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isMissingTable(msg: string): boolean {
  const m = (msg || "").toLowerCase();
  return (
    m.includes("could not find the table") ||
    m.includes("does not exist") ||
    m.includes("pgrst205") ||
    m.includes("relation")
  );
}

export class SupabaseStore {
  private db: SupabaseClient;
  private ownerId: string | null = null;
  private ownerPromise: Promise<string | null> | null = null;

  constructor(url: string, secretKey: string) {
    this.db = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  // ---- owner (Phase 1 demo identity; real auth arrives with Postgres) ------

  private async owner(): Promise<string | null> {
    if (this.ownerId) return this.ownerId;
    if (!this.ownerPromise) {
      this.ownerPromise = (async () => {
        try {
          const { data, error } = await this.db.auth.admin.createUser({
            email: DEMO_EMAIL,
            password: "rc_" + Math.random().toString(36).slice(2, 14) + "!Aa1",
            email_confirm: true,
          });
          if (data?.user) {
            this.ownerId = data.user.id;
            return this.ownerId;
          }
          if (error && !/already|registered|exist/i.test(error.message)) {
            console.error("demo owner create:", error.message);
          }
        } catch (e) {
          console.error("demo owner create threw", e);
        }
        const listed = await this.db.auth.admin.listUsers({ perPage: 200 });
        const found = listed.data?.users?.find((u) => u.email === DEMO_EMAIL);
        this.ownerId = found?.id ?? null;
        return this.ownerId;
      })();
    }
    return this.ownerPromise;
  }

  private async guard(): Promise<string> {
    const ownerId = await this.owner();
    if (!ownerId) {
      throw new DomainError("NO_OWNER", "demo owner unavailable");
    }
    return ownerId;
  }

  private async assertOwned(projectId: string, ownerId: string): Promise<void> {
    const { data, error } = await this.db
      .from("projects")
      .select("id")
      .eq("id", projectId)
      .eq("owner", ownerId)
      .limit(1);
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new DomainError("NOT_FOUND", "project not found");
    }
  }

  async health(): Promise<{ mode: string; reason?: string }> {
    const { error } = await this.db.from("projects").select("id").limit(1);
    if (error && isMissingTable(error.message)) {
      return { mode: "sandbox", reason: "unmigrated" };
    }
    if (error) throw error;
    return { mode: "supabase" };
  }

  async apply(op: string, args: any): Promise<unknown> {
    const ownerId = await this.guard();
    return this.dispatch(op, args ?? {}, ownerId);
  }

  private async resolveScene(sceneId: string, ownerId: string) {
    const { data: s, error } = await this.db
      .from("scenes")
      .select("id, project_id, name, frame_count")
      .eq("id", String(sceneId))
      .single();
    if (error || !s) throw new DomainError("NOT_FOUND", `scene ${sceneId} not found`);
    await this.assertOwned(s.project_id, ownerId);
    const { data: p } = await this.db
      .from("projects")
      .select("settings")
      .eq("id", s.project_id)
      .single();
    return {
      projectId: s.project_id,
      sceneId: s.id,
      name: s.name,
      frameCount: s.frame_count,
      fps: p?.settings?.fps ?? 24,
      hold: p?.settings?.hold ?? 2,
    };
  }

  private async resolveTrack(trackId: string, ownerId: string) {
    const { data: t, error } = await this.db
      .from("audio_tracks")
      .select("id, scene_id, duration, peaks, offset_seconds")
      .eq("id", String(trackId))
      .single();
    if (error || !t) throw new DomainError("NOT_FOUND", `track ${trackId} not found`);
    const scene = await this.resolveScene(t.scene_id, ownerId);
    return {
      projectId: scene.projectId,
      sceneId: t.scene_id,
      duration: t.duration,
      hasPeaks: !!t.peaks,
      offsetSeconds: t.offset_seconds,
      fps: scene.fps,
      hold: scene.hold,
    };
  }

  private firstSceneId = async (projectId: string): Promise<string | null> => {
    const { data, error } = await this.db
      .from("scenes")
      .select("id")
      .eq("project_id", projectId)
      .order("position")
      .limit(1);
    if (error) throw error;
    return data?.[0]?.id ?? null;
  };

  private async dispatch(op: string, a: any, ownerId: string): Promise<unknown> {
    switch (op) {
      case "health":
        return this.health();

      case "resolveScene":
        return this.resolveScene(String(a.sceneId), ownerId);

      case "resolveTrack":
        return this.resolveTrack(String(a.trackId), ownerId);

      case "listProjects": {
        const { data, error } = await this.db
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
        const title = validTitle(a.title ?? "Untitled cartoon");
        const fps = ([12, 24, 30] as const).includes(a.fps) ? a.fps : DEFAULT_SETTINGS.fps;
        const settings = { ...DEFAULT_SETTINGS, fps };
        const seconds = clamp(Number(a.seconds ?? 10), 1, 180);
        const frameCount = Math.min(4320, Math.round(seconds * fps));
        const { data: p, error: pe } = await this.db
          .from("projects")
          .insert({ owner: ownerId, title, settings })
          .select("*")
          .single();
        if (pe) throw pe;
        const { data: s, error: se } = await this.db
          .from("scenes")
          .insert({
            project_id: p.id,
            name: "Scene 1",
            frame_count: frameCount,
            position: 1,
          })
          .select("*")
          .single();
        if (se) throw se;
        const { data: ls, error: le } = await this.db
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
            project: this.projectOut(p),
            scene: this.sceneOut(s),
            layers: (ls ?? []).map((l: any) => this.layerOut(l)),
            strokes: [],
            audioTracks: [],
            visemeTimelines: [],
            rigs: [],
            exports: [],
          },
        };
      }

      case "getBundle": {
        await this.assertOwned(String(a.projectId), ownerId);
        const projectId = String(a.projectId);
        const { data: p, error: pe } = await this.db
          .from("projects")
          .select("*")
          .eq("id", projectId)
          .single();
        if (pe) throw pe;
        const sceneId = await this.firstSceneId(projectId);
        if (!sceneId) return { bundle: null };
        const [{ data: s }, { data: ls }, { data: st }, { data: tr }, { data: rg }, { data: ex }] =
          await Promise.all([
            this.db.from("scenes").select("*").eq("id", sceneId).single(),
            this.db.from("layers").select("*").eq("scene_id", sceneId).order("z_index"),
            this.db.from("strokes").select("*").eq("scene_id", sceneId).order("frame_index"),
            this.db.from("audio_tracks").select("*").eq("scene_id", sceneId),
            this.db.from("rigs").select("*").eq("scene_id", sceneId),
            this.db.from("exports").select("*").eq("scene_id", sceneId).order("created_at", { ascending: false }),
          ]);
        const trackIds = (tr ?? []).map((t: any) => t.id);
        const { data: tl } = trackIds.length
          ? await this.db.from("viseme_timelines").select("*").in("track_id", trackIds)
          : { data: [] };
        return {
          bundle: {
            project: this.projectOut(p),
            scene: this.sceneOut(s),
            layers: (ls ?? []).map((l: any) => this.layerOut(l)),
            strokes: (st ?? []).map((k: any) => this.strokeOut(k)),
            audioTracks: (tr ?? []).map((t: any) => this.trackOut(t)),
            visemeTimelines: (tl ?? []).map((t: any) => this.timelineOut(t)),
            rigs: (rg ?? []).map((r: any) => this.rigOut(r)),
            exports: (ex ?? []).map((e: any) => this.exportOut(e)),
          },
        };
      }

      case "updateProject": {
        await this.assertOwned(String(a.projectId), ownerId);
        const patch: any = {};
        const p = a.patch ?? {};
        if (typeof p.title === "string" && p.title.trim()) patch.title = validTitle(p.title);
        if (p.settings && typeof p.settings === "object") patch.settings = p.settings;
        if (!Object.keys(patch).length) return { ok: true };
        const { error } = await this.db
          .from("projects")
          .update(patch)
          .eq("id", String(a.projectId));
        if (error) throw error;
        return { ok: true };
      }

      case "deleteProject": {
        await this.assertOwned(String(a.projectId), ownerId);
        const { error } = await this.db
          .from("projects")
          .delete()
          .eq("id", String(a.projectId));
        if (error) throw error;
        return { ok: true };
      }

      case "addStrokes": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = await this.firstSceneId(String(a.projectId));
        if (!sceneId) throw new DomainError("NOT_FOUND", "project has no scene");
        const rows = (a.strokes ?? []).map((s: any) => ({
          scene_id: sceneId,
          layer_id: String(s.layerId),
          frame_index: Math.max(0, Math.round(Number(s.frameIndex) || 0)),
          tool: validTool(s.tool),
          style: validStyle(s.style),
          points: s.points,
          client_token: s.clientToken ?? null,
        }));
        if (!rows.length) return { strokes: [] };
        const { data, error } = await this.db
          .from("strokes")
          .insert(rows)
          .select("id, layer_id, frame_index, tool, style, points");
        if (error) throw error;
        return { strokes: (data ?? []).map((k: any) => this.strokeOut(k)) };
      }

      case "deleteStrokes": {
        await this.assertOwned(String(a.projectId), ownerId);
        const ids: string[] = a.ids ?? [];
        if (!ids.length) return { ok: true };
        const { error } = await this.db.from("strokes").delete().in("id", ids);
        if (error) throw error;
        return { ok: true };
      }

      case "createLayer": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = await this.firstSceneId(String(a.projectId));
        if (!sceneId) throw new DomainError("NOT_FOUND", "project has no scene");
        const { data, error } = await this.db
          .from("layers")
          .insert({
            scene_id: sceneId,
            name: String(a.name ?? "Layer").slice(0, 60),
            z_index: clamp(Math.round(Number(a.zIndex ?? 1)), 0, 999),
            kind: "drawing",
          })
          .select("*")
          .single();
        if (error) throw error;
        return { layer: this.layerOut(data) };
      }

      case "updateLayer": {
        await this.assertOwned(String(a.projectId), ownerId);
        const patch: any = {};
        const p = a.patch ?? {};
        if (typeof p.name === "string" && p.name.trim()) patch.name = p.name.trim().slice(0, 60);
        if (typeof p.visible === "boolean") patch.visible = p.visible;
        if (p.zIndex !== undefined) patch.z_index = clamp(Math.round(Number(p.zIndex)), 0, 999);
        if (!Object.keys(patch).length) return { ok: true };
        const { error } = await this.db
          .from("layers")
          .update(patch)
          .eq("id", String(a.layerId));
        if (error) throw error;
        return { ok: true };
      }

      case "deleteLayer": {
        await this.assertOwned(String(a.projectId), ownerId);
        const { error: e1 } = await this.db
          .from("strokes")
          .delete()
          .eq("layer_id", String(a.layerId));
        if (e1) throw e1;
        const { error: e2 } = await this.db
          .from("layers")
          .delete()
          .eq("id", String(a.layerId));
        if (e2) throw e2;
        return { ok: true };
      }

      case "setSceneFrames": {
        await this.assertOwned(String(a.projectId), ownerId);
        const n = clamp(Math.round(Number(a.frameCount ?? 1)), 1, 4320);
        const { error: eu } = await this.db
          .from("scenes")
          .update({ frame_count: n })
          .eq("id", String(a.sceneId));
        if (eu) throw eu;
        const { error: ed } = await this.db
          .from("strokes")
          .delete()
          .eq("scene_id", String(a.sceneId))
          .gte("frame_index", n);
        if (ed) throw ed;
        return { ok: true };
      }

      case "addFrames": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = String(a.sceneId);
        const { data: sc, error: e0 } = await this.db
          .from("scenes")
          .select("*")
          .eq("id", sceneId)
          .single();
        if (e0) throw e0;
        const count = clamp(Math.round(Number(a.count ?? 1)), 1, 24);
        const after =
          a.after === undefined || a.after === null
            ? sc.frame_count - 1
            : clamp(Math.round(Number(a.after)), -1, sc.frame_count - 1);
        const insertAt = after + 1;
        // shift strokes at/after insertAt forward by count
        const { data: shift, error: es } = await this.db
          .from("strokes")
          .select("id, frame_index")
          .eq("scene_id", sceneId)
          .gte("frame_index", insertAt);
        if (es) throw es;
        for (const row of shift ?? []) {
          const { error: eu } = await this.db
            .from("strokes")
            .update({ frame_index: row.frame_index + count })
            .eq("id", row.id);
          if (eu) throw eu;
        }
        if (a.copyFrom !== undefined && a.copyFrom !== null) {
          const src = clamp(Math.round(Number(a.copyFrom)), 0, 99999);
          const { data: proto, error: ep } = await this.db
            .from("strokes")
            .select("scene_id, layer_id, tool, style, points")
            .eq("scene_id", sceneId)
            .eq("frame_index", src);
          if (ep) throw ep;
          const copies: any[] = [];
          for (let i = 0; i < count; i++) {
            for (const c of proto ?? []) {
              copies.push({ ...c, frame_index: insertAt + i });
            }
          }
          if (copies.length) {
            const { error: ec } = await this.db.from("strokes").insert(copies);
            if (ec) throw ec;
          }
        }
        const frameCount = sc.frame_count + count;
        const { error: eu2 } = await this.db
          .from("scenes")
          .update({ frame_count: frameCount })
          .eq("id", sceneId);
        if (eu2) throw eu2;
        return {
          newIndices: Array.from({ length: count }, (_, i) => insertAt + i),
          frameCount,
        };
      }

      case "duplicateFrame": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = String(a.sceneId);
        const frameIndex = clamp(Math.round(Number(a.frameIndex)), 0, 4320);
        const { data: sc, error: e0 } = await this.db
          .from("scenes")
          .select("*")
          .eq("id", sceneId)
          .single();
        if (e0) throw e0;
        const target = sc.frame_count;
        const { data: src, error: e1 } = await this.db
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
          const { error: e2 } = await this.db.from("strokes").insert(copies);
          if (e2) throw e2;
        }
        const { error: e3 } = await this.db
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

      case "clearFrameRange": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = String(a.sceneId);
        const from = clamp(Math.round(Number(a.from ?? 0)), 0, 4320);
        const to = clamp(Math.round(Number(a.to ?? from)), from, 4320);
        let q = this.db
          .from("strokes")
          .select("*")
          .eq("scene_id", sceneId)
          .gte("frame_index", from)
          .lte("frame_index", to);
        if (a.layerId) q = q.eq("layer_id", String(a.layerId));
        const { data: src, error: e1 } = await q;
        if (e1) throw e1;
        let dq = this.db
          .from("strokes")
          .delete()
          .eq("scene_id", sceneId)
          .gte("frame_index", from)
          .lte("frame_index", to);
        if (a.layerId) dq = dq.eq("layer_id", String(a.layerId));
        const { error: e2 } = await dq;
        if (e2) throw e2;
        return {
          removedCount: (src ?? []).length,
          strokes: (src ?? []).map((k: any) => this.strokeOut(k)),
        };
      }

      case "addAudio": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = String(a.sceneId);
        const dataBase64 = typeof a.dataBase64 === "string" ? a.dataBase64 : null;
        if (dataBase64 && dataBase64.length > 12 * 1024 * 1024) {
          throw new DomainError("TOO_LARGE", "audio payload exceeds 12MB");
        }
        const trackId = uid();
        const mime = String(a.mime ?? "audio/webm");
        let storagePath = `sandbox://audio/${trackId}`;
        if (dataBase64) {
          storagePath = `audio/${sceneId}/${trackId}`;
          const buf = Buffer.from(dataBase64, "base64");
          const { error: upErr } = await this.db.storage
            .from(MEDIA_BUCKET)
            .upload(storagePath, buf, { contentType: mime, upsert: true });
          if (upErr) {
            if (/bucket/i.test(upErr.message)) {
              throw new DomainError(
                "OBJECT_MISSING",
                "storage bucket 'media' missing - run migration 0001",
              );
            }
            throw upErr;
          }
        }
        const row = {
          scene_id: sceneId,
          storage_path: storagePath,
          kind: ["voice", "music", "sfx"].includes(a.kind) ? a.kind : "voice",
          offset_seconds: clamp(Number(a.offsetSeconds ?? 0), 0, 3600),
          gain: clamp(Number(a.gain ?? 1), 0, 2),
          duration: clamp(Number(a.duration ?? 0), 0, 3600),
          peaks: Array.isArray(a.peaks)
            ? a.peaks.map((x: any) => clamp(Number(x) || 0, 0, 1))
            : null,
        };
        const { data, error } = await this.db
          .from("audio_tracks")
          .insert(row)
          .select("*")
          .single();
        if (error) throw error;
        return { track: this.trackOut(data) };
      }

      case "getAudio": {
        await this.assertOwned(String(a.projectId), ownerId);
        const { data: t, error: e1 } = await this.db
          .from("audio_tracks")
          .select("storage_path")
          .eq("id", String(a.trackId))
          .single();
        if (e1) throw e1;
        if (t.storage_path.startsWith("sandbox://")) {
          throw new DomainError("OBJECT_MISSING", "audio not stored in cloud");
        }
        const { data, error } = await this.db.storage
          .from(MEDIA_BUCKET)
          .download(t.storage_path);
        if (error) throw error;
        const buf = Buffer.from(await data.arrayBuffer());
        return { dataBase64: buf.toString("base64"), mime: data.type || "audio/webm" };
      }

      case "deleteAudio": {
        await this.assertOwned(String(a.projectId), ownerId);
        const { data: t } = await this.db
          .from("audio_tracks")
          .select("storage_path")
          .eq("id", String(a.trackId))
          .single();
        const { error } = await this.db
          .from("audio_tracks")
          .delete()
          .eq("id", String(a.trackId));
        if (error) throw error;
        if (t?.storage_path && !t.storage_path.startsWith("sandbox://")) {
          await this.db.storage.from(MEDIA_BUCKET).remove([t.storage_path]);
        }
        return { ok: true };
      }

      case "setVisemeTimeline": {
        await this.assertOwned(String(a.projectId), ownerId);
        const cues = (a.cues ?? []).map((c: any) => ({
          start: Number(c.start) || 0,
          end: Number(c.end) || 0,
          value: String(c.value ?? "X"),
        }));
        if (!cues.length) throw new DomainError("NO_SPEECH", "cues array is empty");
        // replace existing timeline for this track (+ rig when given)
        let del = this.db.from("viseme_timelines").delete().eq("track_id", String(a.trackId));
        if (a.rigId) del = del.eq("rig_id", String(a.rigId));
        const { error: de } = await del;
        if (de && !isMissingTable(de.message)) throw de;
        const { data, error } = await this.db
          .from("viseme_timelines")
          .insert({
            track_id: a.trackId,
            rig_id: a.rigId ?? null,
            generator: String(a.generator ?? "ricocraft-energy-v1"),
            cues,
            frozen: !!a.frozen,
          })
          .select("*")
          .single();
        if (error) throw error;
        return { timeline: this.timelineOut(data), cueCount: cues.length };
      }

      case "createRig": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = String(a.sceneId);
        const { data: layer, error: le } = await this.db
          .from("layers")
          .select("kind")
          .eq("id", String(a.layerId))
          .single();
        if (le) throw le;
        if (layer?.kind !== "drawing") {
          throw new DomainError("LAYER_WRONG_KIND", "rigs live on drawing layers");
        }
        const x = clamp(Number(a.x ?? 0.5), 0, 1);
        const y = clamp(Number(a.y ?? 0.5), 0, 1);
        const scale = clamp(Number(a.scale ?? 1), 0.05, 3);
        const preset = String(a.preset ?? "rico_default");
        if (preset !== "rico_default") {
          throw new DomainError("BAD_PRESET", "unknown rig preset");
        }
        const { data, error } = await this.db
          .from("rigs")
          .insert({
            scene_id: sceneId,
            layer_id: String(a.layerId),
            mouths: makeRigMouths(x, y, scale),
            anchor: { x, y, scale },
          })
          .select("*")
          .single();
        if (error) throw error;
        return { rig: this.rigOut(data) };
      }

      case "deleteRig": {
        await this.assertOwned(String(a.projectId), ownerId);
        const { error: e1 } = await this.db
          .from("viseme_timelines")
          .delete()
          .eq("rig_id", String(a.rigId));
        if (e1 && !isMissingTable(e1.message)) throw e1;
        const { error: e2 } = await this.db
          .from("rigs")
          .delete()
          .eq("id", String(a.rigId));
        if (e2) throw e2;
        return { ok: true };
      }

      case "createExport": {
        await this.assertOwned(String(a.projectId), ownerId);
        const sceneId = String(a.sceneId);
        const { data: pending, error: ep } = await this.db
          .from("exports")
          .select("id")
          .eq("scene_id", sceneId)
          .in("status", ["queued", "running"]);
        if (ep) throw ep;
        if ((pending ?? []).length >= 4) {
          throw new DomainError(
            "JOB_LIMIT",
            "too many pending export jobs (max 4)",
            "wait for the studio to finish rendering",
          );
        }
        const format = String(a.format ?? "");
        if (!["mp4", "webm", "gif", "png_seq"].includes(format)) {
          throw new DomainError("BAD_FORMAT", "format must be mp4|webm|gif|png_seq");
        }
        const { data, error } = await this.db
          .from("exports")
          .insert({
            scene_id: sceneId,
            format,
            status: "queued",
            fps: clamp(Number(a.fps ?? 24), 1, 60),
            scale: [0.5, 1].includes(a.scale) ? a.scale : 1,
          })
          .select("*")
          .single();
        if (error) throw error;
        return { export: this.exportOut(data) };
      }

      case "updateExport": {
        await this.assertOwned(String(a.projectId), ownerId);
        const patch: any = {};
        const p = a.patch ?? {};
        if (p.status) patch.status = String(p.status);
        if (p.progress !== undefined) patch.progress = clamp(Math.round(Number(p.progress)), 0, 100);
        if (p.resultPath) patch.result_path = String(p.resultPath);
        if (p.error) patch.error = String(p.error).slice(0, 500);
        if (!Object.keys(patch).length) return { ok: true };
        const { data, error } = await this.db
          .from("exports")
          .update(patch)
          .eq("id", String(a.exportId))
          .select("*")
          .single();
        if (error) throw error;
        return { export: this.exportOut(data) };
      }

      case "putExportResult": {
        await this.assertOwned(String(a.projectId), ownerId);
        const exportId = String(a.exportId);
        const dataBase64 = String(a.dataBase64 ?? "");
        if (dataBase64.length > 80 * 1024 * 1024) {
          throw new DomainError("TOO_LARGE", "export payload too large");
        }
        const resultPath = `exports/${exportId}`;
        const buf = Buffer.from(dataBase64, "base64");
        const { error: upErr } = await this.db.storage
          .from(MEDIA_BUCKET)
          .upload(resultPath, buf, {
            contentType: String(a.mime ?? "application/octet-stream"),
            upsert: true,
          });
        if (upErr) throw upErr;
        const { data, error } = await this.db
          .from("exports")
          .update({ status: "done", progress: 100, result_path: resultPath })
          .eq("id", exportId)
          .select("*")
          .single();
        if (error) throw error;
        return { resultPath, export: this.exportOut(data) };
      }

      case "getExportResult": {
        await this.assertOwned(String(a.projectId), ownerId);
        const { data: e } = await this.db
          .from("exports")
          .select("result_path")
          .eq("id", String(a.exportId))
          .single();
        if (!e?.result_path) {
          throw new DomainError("OBJECT_MISSING", "export result not ready");
        }
        const { data, error } = await this.db.storage
          .from(MEDIA_BUCKET)
          .download(e.result_path);
        if (error) throw error;
        const buf = Buffer.from(await data.arrayBuffer());
        return {
          dataBase64: buf.toString("base64"),
          mime: data.type || "application/octet-stream",
        };
      }

      case "deleteScene": {
        await this.assertOwned(String(a.projectId), ownerId);
        const projectId = String(a.projectId);
        const { data: siblings, error: es } = await this.db
          .from("scenes")
          .select("id")
          .eq("project_id", projectId);
        if (es) throw es;
        if ((siblings ?? []).length <= 1) {
          throw new DomainError("LAST_SCENE", "a project needs at least one scene");
        }
        const { error } = await this.db
          .from("scenes")
          .delete()
          .eq("id", String(a.sceneId));
        if (error) throw error;
        return { ok: true };
      }

      default:
        throw new DomainError("BAD_OP", `unknown op ${op}`);
    }
  }

  // ---- mappers -------------------------------------------------------------

  private projectOut(p: any) {
    return {
      id: p.id,
      title: p.title,
      settings: p.settings,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    };
  }

  private sceneOut(s: any) {
    return {
      id: s.id,
      projectId: s.project_id,
      name: s.name,
      frameCount: s.frame_count,
      position: s.position,
    };
  }

  private layerOut(l: any) {
    return {
      id: l.id,
      sceneId: l.scene_id,
      name: l.name,
      zIndex: l.z_index,
      visible: l.visible,
      kind: l.kind,
    };
  }

  private strokeOut(k: any) {
    return {
      id: k.id,
      layerId: k.layer_id,
      frameIndex: k.frame_index,
      tool: k.tool,
      style: k.style,
      points: k.points,
    };
  }

  private trackOut(t: any) {
    return {
      id: t.id,
      sceneId: t.scene_id,
      name: t.name ?? "Voice line",
      kind: t.kind,
      storagePath: t.storage_path,
      offsetSeconds: t.offset_seconds,
      gain: t.gain,
      duration: t.duration,
      peaks: t.peaks,
      createdAt: t.created_at,
    };
  }

  private timelineOut(t: any) {
    return {
      id: t.id,
      trackId: t.track_id,
      rigId: t.rig_id,
      generator: t.generator,
      cues: t.cues,
      frozen: t.frozen,
    };
  }

  private rigOut(r: any) {
    return {
      id: r.id,
      sceneId: r.scene_id,
      layerId: r.layer_id,
      preset: r.preset ?? "rico_default",
      mouths: r.mouths,
      anchor: r.anchor,
    };
  }

  private exportOut(e: any) {
    return {
      id: e.id,
      sceneId: e.scene_id,
      format: e.format,
      status: e.status,
      progress: e.progress,
      fps: e.fps,
      scale: e.scale,
      resultPath: e.result_path,
      error: e.error,
      createdAt: e.created_at,
    };
  }
}

const globalAny = globalThis as any;
export function getSupabaseStore(): SupabaseStore | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  if (!globalAny.__ricocraftSupabase) {
    globalAny.__ricocraftSupabase = new SupabaseStore(url, key);
  }
  return globalAny.__ricocraftSupabase;
}
