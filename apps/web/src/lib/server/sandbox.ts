// Sandbox store: a JSON-file-backed implementation of the RicoCraft ops.
// Used when the Supabase migration has not been applied yet, so the studio
// and MCP agents share one working data set ("demo mode").
// Not multi-tenant: ownership checks are pass-through until Postgres exists.
import { promises as fs } from "fs";
import path from "path";
import {
  DEFAULT_FRAME_COUNT,
  DEFAULT_SETTINGS,
  Project,
  ProjectSettings,
} from "../types";
import {
  DomainError,
  clamp,
  makeRigMouths,
  validStyle,
  validTitle,
  validTool,
} from "../domain";

interface World {
  projects: any[];
  scenes: any[];
  layers: any[];
  strokes: any[];
  audioTracks: any[];
  visemeTimelines: any[];
  rigs: any[];
  exports: any[];
  blobs: Record<string, { mime: string; data: string }>; // audio + export results
}

const MAX_AUDIO_BYTES = 12 * 1024 * 1024; // 12MB base64 payloads
const MAX_EXPORT_BYTES = 80 * 1024 * 1024;

function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyWorld(): World {
  return {
    projects: [],
    scenes: [],
    layers: [],
    strokes: [],
    audioTracks: [],
    visemeTimelines: [],
    rigs: [],
    exports: [],
    blobs: {},
  };
}

async function resolveDataDir(): Promise<string> {
  if (process.env.RICOCRAFT_DATA_DIR) return process.env.RICOCRAFT_DATA_DIR;
  const candidate = path.join(process.cwd(), ".data");
  try {
    await fs.mkdir(candidate, { recursive: true });
    await fs.access(candidate);
    // also verify writability with a touch file
    await fs.writeFile(path.join(candidate, ".writable"), "ok");
    return candidate;
  } catch {
    const tmp = "/tmp/ricocraft-data";
    await fs.mkdir(tmp, { recursive: true });
    return tmp;
  }
}

class SandboxStore {
  private world: World = emptyWorld();
  private dir: string | null = null;
  private file: string | null = null;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private dirty = false;
  private flushTimer: any = null;

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        this.dir = await resolveDataDir();
        this.file = path.join(this.dir, "world.json");
        try {
          const raw = await fs.readFile(this.file, "utf8");
          this.world = { ...emptyWorld(), ...JSON.parse(raw) };
        } catch {
          this.world = emptyWorld();
        }
        this.loaded = true;
      })();
    }
    await this.loadPromise;
  }

  private touch(): void {
    this.dirty = true;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 400);
  }

  async flush(): Promise<void> {
    if (!this.dirty || !this.file) return;
    this.dirty = false;
    try {
      await fs.writeFile(this.file, JSON.stringify(this.world));
    } catch (e) {
      console.error("sandbox flush failed", e);
    }
  }

  /** serialize ops so concurrent requests cannot corrupt the world */
  private run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next as Promise<T>;
  }

  private now(): string {
    return new Date().toISOString();
  }

  private firstScene(projectId: string): any | null {
    return (
      this.world.scenes
        .filter((s) => s.project_id === projectId)
        .sort((a, b) => a.position - b.position)[0] ?? null
    );
  }

  private requireScene(sceneId: string): any {
    const s = this.world.scenes.find((x) => x.id === sceneId);
    if (!s) throw new DomainError("NOT_FOUND", `scene ${sceneId} not found`);
    return s;
  }

  async apply(op: string, args: any): Promise<unknown> {
    await this.ensureLoaded();
    return this.run(() => this.dispatch(op, args ?? {}));
  }

  private dispatch(op: string, a: any): unknown {
    switch (op) {
      case "health":
        return { mode: "sandbox", reason: "unmigrated" };

      case "resolveScene": {
        const s = this.world.scenes.find((x) => x.id === a.sceneId);
        if (!s) throw new DomainError("NOT_FOUND", `scene ${a.sceneId} not found`);
        const p = this.world.projects.find((x) => x.id === s.project_id);
        return {
          projectId: s.project_id,
          sceneId: s.id,
          name: s.name,
          frameCount: s.frame_count,
          fps: p?.settings?.fps ?? 24,
          hold: p?.settings?.hold ?? 2,
        };
      }

      case "resolveTrack": {
        const t = this.world.audioTracks.find((x) => x.id === a.trackId);
        if (!t) throw new DomainError("NOT_FOUND", `track ${a.trackId} not found`);
        const s2 = this.world.scenes.find((x) => x.id === t.scene_id);
        const p2 = s2 ? this.world.projects.find((x) => x.id === s2.project_id) : null;
        return {
          projectId: s2?.project_id ?? null,
          sceneId: t.scene_id,
          duration: t.duration,
          hasPeaks: !!t.peaks,
          offsetSeconds: t.offset_seconds,
          fps: p2?.settings?.fps ?? 24,
          hold: p2?.settings?.hold ?? 2,
        };
      }

      case "listProjects": {
        return {
          projects: [...this.world.projects]
            .sort((x, y) => (y.updated_at ?? "").localeCompare(x.updated_at ?? ""))
            .map((p) => ({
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
        const fps = ([12, 24, 30] as const).includes(a.fps)
          ? a.fps
          : DEFAULT_SETTINGS.fps;
        const settings: ProjectSettings = { ...DEFAULT_SETTINGS, fps };
        const seconds = clamp(Number(a.seconds ?? 10), 1, 180);
        const frameCount = Math.min(4320, Math.round(seconds * fps));
        const now = this.now();
        const project = {
          id: uid(),
          title,
          settings,
          created_at: now,
          updated_at: now,
        };
        const scene = {
          id: uid(),
          project_id: project.id,
          name: "Scene 1",
          frame_count: frameCount,
          position: 1,
        };
        const layers = [1, 2, 3].map((z) => ({
          id: uid(),
          scene_id: scene.id,
          name: `Layer ${z}`,
          z_index: z,
          visible: true,
          kind: "drawing",
        }));
        this.world.projects.push(project);
        this.world.scenes.push(scene);
        this.world.layers.push(...layers);
        this.touch();
        return {
          bundle: this.bundleFor(project, scene, layers, [], [], [], []),
        };
      }

      case "getBundle": {
        const p = this.world.projects.find((x) => x.id === a.projectId);
        if (!p) return { bundle: null };
        const scene = this.firstScene(p.id);
        if (!scene) return { bundle: null };
        const layers = this.world.layers
          .filter((l) => l.scene_id === scene.id)
          .sort((x, y) => x.z_index - y.z_index);
        const strokes = this.world.strokes
          .filter((s) => s.scene_id === scene.id)
          .sort((x, y) => x.frame_index - y.frame_index);
        const tracks = this.world.audioTracks.filter((t) => t.scene_id === scene.id);
        const timelines = this.world.visemeTimelines.filter((t) =>
          tracks.some((tr) => tr.id === t.track_id),
        );
        const rigs = this.world.rigs.filter((r) => r.scene_id === scene.id);
        const exports = this.world.exports
          .filter((e) => e.scene_id === scene.id)
          .sort((x, y) => (y.created_at ?? "").localeCompare(x.created_at ?? ""));
        return {
          bundle: this.bundleFor(p, scene, layers, strokes, tracks, timelines, rigs, exports),
        };
      }

      case "updateProject": {
        const p = this.world.projects.find((x) => x.id === a.projectId);
        if (!p) throw new DomainError("NOT_FOUND", "project not found");
        const patch = a.patch ?? {};
        if (typeof patch.title === "string" && patch.title.trim()) {
          p.title = validTitle(patch.title);
        }
        if (patch.settings && typeof patch.settings === "object") {
          p.settings = { ...p.settings, ...patch.settings };
        }
        p.updated_at = this.now();
        this.touch();
        return { ok: true };
      }

      case "deleteProject": {
        const sceneIds = new Set(
          this.world.scenes.filter((s) => s.project_id === a.projectId).map((s) => s.id),
        );
        this.world.projects = this.world.projects.filter((p) => p.id !== a.projectId);
        this.world.scenes = this.world.scenes.filter((s) => !sceneIds.has(s.id));
        this.world.layers = this.world.layers.filter((l) => !sceneIds.has(l.scene_id));
        this.world.strokes = this.world.strokes.filter((s) => !sceneIds.has(s.scene_id));
        this.world.audioTracks = this.world.audioTracks.filter((t) => !sceneIds.has(t.scene_id));
        this.world.rigs = this.world.rigs.filter((r) => !sceneIds.has(r.scene_id));
        this.world.exports = this.world.exports.filter((e) => !sceneIds.has(e.scene_id));
        this.world.visemeTimelines = this.world.visemeTimelines.filter(
          (t) => !this.world.audioTracks.some((tr) => tr.id === t.track_id),
        );
        this.touch();
        return { ok: true };
      }

      case "addStrokes": {
        const scene = this.firstScene(String(a.projectId));
        if (!scene) throw new DomainError("NOT_FOUND", "project has no scene");
        const created: any[] = [];
        for (const s of a.strokes ?? []) {
          const row = {
            id: uid(),
            scene_id: scene.id,
            layer_id: String(s.layerId),
            frame_index: Math.max(0, Math.round(Number(s.frameIndex) || 0)),
            tool: validTool(s.tool),
            style: validStyle(s.style),
            points: s.points,
            client_token: s.clientToken ?? null,
            created_at: this.now(),
          };
          // idempotency: same client_token + layer + frame is skipped
          if (
            row.client_token &&
            this.world.strokes.some(
              (k) =>
                k.client_token === row.client_token &&
                k.layer_id === row.layer_id &&
                k.frame_index === row.frame_index,
            )
          ) {
            continue;
          }
          this.world.strokes.push(row);
          created.push(this.strokeOut(row));
        }
        this.touch();
        return { strokes: created };
      }

      case "deleteStrokes": {
        const kill = new Set((a.ids ?? []).map(String));
        this.world.strokes = this.world.strokes.filter((s) => !kill.has(s.id));
        this.touch();
        return { ok: true };
      }

      case "createLayer": {
        const scene = this.firstScene(String(a.projectId));
        if (!scene) throw new DomainError("NOT_FOUND", "project has no scene");
        const layer = {
          id: uid(),
          scene_id: scene.id,
          name: String(a.name ?? "Layer").slice(0, 60),
          z_index: clamp(Math.round(Number(a.zIndex ?? 1)), 0, 999),
          visible: true,
          kind: "drawing",
        };
        this.world.layers.push(layer);
        this.touch();
        return { layer: this.layerOut(layer) };
      }

      case "updateLayer": {
        const l = this.world.layers.find((x) => x.id === a.layerId);
        if (!l) throw new DomainError("NOT_FOUND", "layer not found");
        const patch = a.patch ?? {};
        if (typeof patch.name === "string" && patch.name.trim()) {
          l.name = patch.name.trim().slice(0, 60);
        }
        if (typeof patch.visible === "boolean") l.visible = patch.visible;
        if (patch.zIndex !== undefined) {
          l.z_index = clamp(Math.round(Number(patch.zIndex)), 0, 999);
        }
        this.touch();
        return { ok: true };
      }

      case "deleteLayer": {
        this.world.layers = this.world.layers.filter((l) => l.id !== a.layerId);
        this.world.strokes = this.world.strokes.filter((s) => s.layer_id !== a.layerId);
        this.touch();
        return { ok: true };
      }

      case "setSceneFrames": {
        const scene = this.requireScene(String(a.sceneId));
        const n = clamp(Math.round(Number(a.frameCount ?? 1)), 1, 4320);
        scene.frame_count = n;
        this.world.strokes = this.world.strokes.filter(
          (s) => !(s.scene_id === scene.id && s.frame_index >= n),
        );
        this.touch();
        return { ok: true };
      }

      case "addFrames": {
        const scene = this.requireScene(String(a.sceneId));
        const count = clamp(Math.round(Number(a.count ?? 1)), 1, 24);
        const after =
          a.after === undefined || a.after === null
            ? scene.frame_count - 1
            : clamp(Math.round(Number(a.after)), -1, scene.frame_count - 1);
        const insertAt = after + 1;
        // shift existing strokes >= insertAt by count
        for (const s of this.world.strokes) {
          if (s.scene_id === scene.id && s.frame_index >= insertAt) {
            s.frame_index += count;
          }
        }
        const newIndices: number[] = [];
        for (let i = 0; i < count; i++) newIndices.push(insertAt + i);
        // optional copy from an existing frame into every new frame
        if (a.copyFrom !== undefined && a.copyFrom !== null) {
          const src = clamp(Math.round(Number(a.copyFrom)), 0, 99999);
          const proto = this.world.strokes
            .filter((s) => s.scene_id === scene.id && s.frame_index === src)
            .map((k) => ({
              scene_id: k.scene_id,
              layer_id: k.layer_id,
              tool: k.tool,
              style: k.style,
              points: k.points,
            }));
          const all: any[] = [];
          for (const idx of newIndices) {
            for (const c of proto) {
              all.push({ ...c, id: uid(), frame_index: idx, client_token: null });
            }
          }
          this.world.strokes.push(...all);
        }
        scene.frame_count += count;
        this.touch();
        return { newIndices, frameCount: scene.frame_count };
      }

      case "duplicateFrame": {
        const scene = this.requireScene(String(a.sceneId));
        const src = clamp(Math.round(Number(a.frameIndex)), 0, scene.frame_count - 1);
        const target = scene.frame_count;
        const copies = this.world.strokes
          .filter((s) => s.scene_id === scene.id && s.frame_index === src)
          .map((k) => ({ ...k, id: uid(), frame_index: target }));
        this.world.strokes.push(...copies);
        scene.frame_count = target + 1;
        this.touch();
        return {
          strokes: copies.map((c) => this.strokeOut(c)),
          newFrameCount: target + 1,
        };
      }

      case "clearFrameRange": {
        const scene = this.requireScene(String(a.sceneId));
        const from = clamp(Math.round(Number(a.from ?? 0)), 0, 4320);
        const to = clamp(Math.round(Number(a.to ?? from)), from, 4320);
        const layerId = a.layerId ? String(a.layerId) : null;
        const removed = this.world.strokes.filter(
          (s) =>
            s.scene_id === scene.id &&
            s.frame_index >= from &&
            s.frame_index <= to &&
            (!layerId || s.layer_id === layerId),
        );
        const kill = new Set(removed.map((s) => s.id));
        this.world.strokes = this.world.strokes.filter((s) => !kill.has(s.id));
        this.touch();
        return {
          removedCount: removed.length,
          strokes: removed.map((s) => this.strokeOut(s)),
        };
      }

      case "addAudio": {
        const scene = this.requireScene(String(a.sceneId));
        const dataBase64 = typeof a.dataBase64 === "string" ? a.dataBase64 : null;
        if (dataBase64 && dataBase64.length > MAX_AUDIO_BYTES) {
          throw new DomainError("TOO_LARGE", "audio payload exceeds 12MB");
        }
        const trackId = uid();
        const mime = String(a.mime ?? "audio/webm");
        const track = {
          id: trackId,
          scene_id: scene.id,
          name: String(a.name ?? "Voice line").slice(0, 120),
          kind: ["voice", "music", "sfx"].includes(a.kind) ? a.kind : "voice",
          storage_path: `sandbox://audio/${trackId}`,
          offset_seconds: clamp(Number(a.offsetSeconds ?? 0), 0, 3600),
          gain: clamp(Number(a.gain ?? 1), 0, 2),
          duration: clamp(Number(a.duration ?? 0), 0, 3600),
          peaks: Array.isArray(a.peaks)
            ? a.peaks.map((x: any) => clamp(Number(x) || 0, 0, 1))
            : null,
          created_at: this.now(),
        };
        this.world.audioTracks.push(track);
        if (dataBase64) this.world.blobs[`audio:${trackId}`] = { mime, data: dataBase64 };
        this.touch();
        return { track: this.trackOut(track) };
      }

      case "getAudio": {
        const blob = this.world.blobs[`audio:${a.trackId}`];
        if (!blob) throw new DomainError("OBJECT_MISSING", "audio not found");
        return { dataBase64: blob.data, mime: blob.mime };
      }

      case "deleteAudio": {
        const t = this.world.audioTracks.find((x) => x.id === a.trackId);
        this.world.audioTracks = this.world.audioTracks.filter((x) => x.id !== a.trackId);
        this.world.visemeTimelines = this.world.visemeTimelines.filter(
          (x) => x.track_id !== a.trackId,
        );
        if (t) delete this.world.blobs[`audio:${t.id}`];
        this.touch();
        return { ok: true };
      }

      case "setVisemeTimeline": {
        const track = this.world.audioTracks.find((x) => x.id === a.trackId);
        if (!track) throw new DomainError("NOT_FOUND", "track not found");
        const cues = (a.cues ?? []).map((c: any) => ({
          start: Number(c.start) || 0,
          end: Number(c.end) || 0,
          value: String(c.value ?? "X"),
        }));
        if (!cues.length) throw new DomainError("NO_SPEECH", "cues array is empty");
        // replace the timeline for this track (+ rig when given)
        this.world.visemeTimelines = this.world.visemeTimelines.filter(
          (t) => !(t.track_id === a.trackId && (a.rigId ? t.rig_id === a.rigId : true)),
        );
        const timeline = {
          id: uid(),
          track_id: a.trackId,
          rig_id: a.rigId ?? null,
          generator: String(a.generator ?? "ricocraft-energy-v1"),
          cues,
          frozen: !!a.frozen,
          created_at: this.now(),
        };
        this.world.visemeTimelines.push(timeline);
        this.touch();
        return {
          timeline: this.timelineOut(timeline),
          cueCount: cues.length,
        };
      }

      case "createRig": {
        const scene = this.requireScene(String(a.sceneId));
        const layer = this.world.layers.find((l) => l.id === a.layerId);
        if (!layer) throw new DomainError("NOT_FOUND", "layer not found");
        if (layer.kind !== "drawing") {
          throw new DomainError("LAYER_WRONG_KIND", "rigs live on drawing layers");
        }
        const x = clamp(Number(a.x ?? 0.5), 0, 1);
        const y = clamp(Number(a.y ?? 0.5), 0, 1);
        const scale = clamp(Number(a.scale ?? 1), 0.05, 3);
        const preset = String(a.preset ?? "rico_default");
        if (preset !== "rico_default") {
          throw new DomainError("BAD_PRESET", "unknown rig preset");
        }
        const rig = {
          id: uid(),
          scene_id: scene.id,
          layer_id: layer.id,
          preset,
          mouths: makeRigMouths(x, y, scale),
          anchor: { x, y, scale },
          created_at: this.now(),
        };
        this.world.rigs.push(rig);
        this.touch();
        return { rig: this.rigOut(rig) };
      }

      case "deleteRig": {
        this.world.rigs = this.world.rigs.filter((r) => r.id !== a.rigId);
        this.world.visemeTimelines = this.world.visemeTimelines.filter(
          (t) => t.rig_id !== a.rigId,
        );
        this.touch();
        return { ok: true };
      }

      case "createExport": {
        const scene = this.requireScene(String(a.sceneId));
        const pending = this.world.exports.filter(
          (e) => e.status === "queued" || e.status === "running",
        );
        if (pending.length >= 4) {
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
        const job = {
          id: uid(),
          scene_id: scene.id,
          format,
          status: "queued",
          progress: 0,
          fps: clamp(Number(a.fps ?? 24), 1, 60),
          scale: [0.5, 1].includes(a.scale) ? a.scale : 1,
          result_path: null,
          error: null,
          created_at: this.now(),
        };
        this.world.exports.push(job);
        this.touch();
        return { export: this.exportOut(job) };
      }

      case "updateExport": {
        const e = this.world.exports.find((x) => x.id === a.exportId);
        if (!e) throw new DomainError("NOT_FOUND", "export job not found");
        const patch = a.patch ?? {};
        if (patch.status) e.status = String(patch.status);
        if (patch.progress !== undefined) {
          e.progress = clamp(Math.round(Number(patch.progress)), 0, 100);
        }
        if (patch.resultPath) e.result_path = String(patch.resultPath);
        if (patch.error) e.error = String(patch.error).slice(0, 500);
        this.touch();
        return { export: this.exportOut(e) };
      }

      case "putExportResult": {
        const e = this.world.exports.find((x) => x.id === a.exportId);
        if (!e) throw new DomainError("NOT_FOUND", "export job not found");
        const dataBase64 = String(a.dataBase64 ?? "");
        if (dataBase64.length > MAX_EXPORT_BYTES) {
          throw new DomainError("TOO_LARGE", "export payload too large");
        }
        this.world.blobs[`export:${e.id}`] = {
          mime: String(a.mime ?? "application/octet-stream"),
          data: dataBase64,
        };
        e.status = "done";
        e.progress = 100;
        e.result_path = `sandbox://exports/${e.id}`;
        this.touch();
        return { resultPath: e.result_path };
      }

      case "getExportResult": {
        const blob = this.world.blobs[`export:${a.exportId}`];
        if (!blob) throw new DomainError("OBJECT_MISSING", "export result not found");
        return { dataBase64: blob.data, mime: blob.mime };
      }

      case "deleteScene": {
        const scene = this.requireScene(String(a.sceneId));
        const siblings = this.world.scenes.filter(
          (s) => s.project_id === scene.project_id,
        );
        if (siblings.length <= 1) {
          throw new DomainError("LAST_SCENE", "a project needs at least one scene");
        }
        this.world.scenes = this.world.scenes.filter((s) => s.id !== scene.id);
        this.world.layers = this.world.layers.filter((l) => l.scene_id !== scene.id);
        this.world.strokes = this.world.strokes.filter((s) => s.scene_id !== scene.id);
        this.world.audioTracks = this.world.audioTracks.filter(
          (t) => t.scene_id !== scene.id,
        );
        this.world.rigs = this.world.rigs.filter((r) => r.scene_id !== scene.id);
        this.world.exports = this.world.exports.filter((e) => e.scene_id !== scene.id);
        this.touch();
        return { ok: true };
      }

      default:
        throw new DomainError("BAD_OP", `unknown op ${op}`);
    }
  }

  // ---- row -> API shape mappers -------------------------------------------

  private strokeOut(s: any) {
    return {
      id: s.id,
      layerId: s.layer_id,
      frameIndex: s.frame_index,
      tool: s.tool,
      style: s.style,
      points: s.points,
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

  private trackOut(t: any) {
    return {
      id: t.id,
      sceneId: t.scene_id,
      name: t.name,
      kind: t.kind,
      storagePath: t.storage_path,
      offsetSeconds: t.offset_seconds,
      gain: t.gain,
      duration: t.duration,
      peaks: t.peaks,
      createdAt: t.created_at,
    };
  }

  private rigOut(r: any) {
    return {
      id: r.id,
      sceneId: r.scene_id,
      layerId: r.layer_id,
      preset: r.preset,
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

  private bundleFor(
    p: any,
    s: any,
    layers: any[],
    strokes: any[],
    tracks: any[],
    timelines: any[],
    rigs: any[],
    exports: any[] = [],
  ) {
    return {
      project: {
        id: p.id,
        title: p.title,
        settings: p.settings,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      } satisfies Project,
      scene: {
        id: s.id,
        projectId: s.project_id,
        name: s.name,
        frameCount: s.frame_count,
        position: s.position,
      },
      layers: layers.map((l) => this.layerOut(l)),
      strokes: strokes.map((k) => this.strokeOut(k)),
      audioTracks: tracks.map((t) => this.trackOut(t)),
      visemeTimelines: timelines.map((t) => this.timelineOut(t)),
      rigs: rigs.map((r) => this.rigOut(r)),
      exports: exports.map((e) => this.exportOut(e)),
    };
  }
}

// one instance per process across route modules
const globalAny = globalThis as any;
export function getSandboxStore(): SandboxStore {
  if (!globalAny.__ricocraftSandbox) {
    globalAny.__ricocraftSandbox = new SandboxStore();
  }
  return globalAny.__ricocraftSandbox;
}
