// Client-side store: every op goes through /api/store (server-side backend:
// Supabase when migrated, else the sandbox demo store). If the network or
// backend dies mid-session we downgrade to browser-local persistence.
import { localStore, makeStroke } from "./local-store";
import {
  AudioTrack,
  Bundle,
  ExportJob,
  Layer,
  Project,
  Rig,
  Stroke,
  StrokeStyle,
  StrokeTool,
  VisemeCue,
  VisemeTimeline,
} from "./types";

export type StoreMode = "supabase" | "sandbox" | "local" | "unknown";

/** Thrown when the server reports the cloud store is unavailable. */
export class ModeDowngradedError extends Error {
  constructor() {
    super("store downgraded to local");
    this.name = "ModeDowngraded";
  }
}

interface HealthReply {
  backend?: string;
  mode?: string;
  reason?: string;
}

let cachedMode: StoreMode = "unknown";
let cachedReason: string | null = null;

export function modeReason(): string | null {
  return cachedReason;
}

export async function detectMode(force = false): Promise<StoreMode> {
  if (!force && cachedMode !== "unknown") return cachedMode;
  try {
    const res = await fetch("/api/store", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "health", forceCheck: true }),
    });
    const data = (await res.json()) as HealthReply;
    const b = (data.backend ?? data.mode ?? "local") as string;
    cachedReason = data.reason ?? null;
    if (b === "supabase") cachedMode = "supabase";
    else if (b === "sandbox") cachedMode = "sandbox";
    else cachedMode = "local";
  } catch {
    cachedMode = "local";
  }
  return cachedMode;
}

class RpcError extends Error {
  code: string;
  hint?: string;
  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

async function rpc<T>(op: string, args?: unknown): Promise<T> {
  const res = await fetch("/api/store", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, args }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new RpcError(
      String(data.error ?? "HTTP_" + res.status),
      String(data.message ?? data.error ?? res.statusText),
      data.hint as string | undefined,
    );
  }
  if (data.error) {
    throw new RpcError(String(data.error), String(data.message ?? data.error), data.hint as string | undefined);
  }
  return data as T;
}

/** Switch to local persistence; optionally keep the in-memory bundle. */
export async function downgradeToLocal(bundle?: Bundle): Promise<void> {
  cachedMode = "local";
  if (bundle) await localStore.saveBundle(bundle);
}

export interface Store {
  mode(): StoreMode;
  listProjects(): Promise<Project[]>;
  createProject(title: string, opts?: { fps?: 12 | 24 | 30; seconds?: number }): Promise<Bundle>;
  getBundle(projectId: string): Promise<Bundle | null>;
  updateProject(projectId: string, patch: { title?: string; settings?: any }): Promise<void>;
  deleteProject(projectId: string): Promise<void>;
  addStrokes(projectId: string, strokes: Stroke[]): Promise<Stroke[]>;
  deleteStrokes(projectId: string, ids: string[]): Promise<void>;
  createLayer(projectId: string, name: string, zIndex: number): Promise<Layer>;
  updateLayer(
    projectId: string,
    layerId: string,
    patch: Partial<Pick<Layer, "name" | "visible" | "zIndex">>,
  ): Promise<void>;
  deleteLayer(projectId: string, layerId: string): Promise<void>;
  setSceneFrames(projectId: string, sceneId: string, frameCount: number): Promise<void>;
  addFrames(
    projectId: string,
    sceneId: string,
    opts: { after?: number; count?: number; copyFrom?: number },
  ): Promise<{ newIndices: number[]; frameCount: number }>;
  duplicateFrame(projectId: string, sceneId: string, frameIndex: number): Promise<Stroke[]>;
  clearFrameRange(
    projectId: string,
    sceneId: string,
    opts: { from: number; to: number; layerId?: string },
  ): Promise<Stroke[]>;
  clearFrame(projectId: string, sceneId: string, frameIndex: number): Promise<Stroke[]>;

  addAudio(
    projectId: string,
    sceneId: string,
    input: {
      name?: string;
      kind?: "voice" | "music" | "sfx";
      duration: number;
      peaks?: number[] | null;
      dataBase64?: string;
      mime?: string;
      offsetSeconds?: number;
    },
  ): Promise<AudioTrack>;
  getAudio(projectId: string, trackId: string): Promise<{ dataBase64: string; mime: string }>;
  deleteAudio(projectId: string, trackId: string): Promise<void>;
  setVisemeTimeline(
    projectId: string,
    input: {
      trackId: string;
      rigId?: string | null;
      cues: VisemeCue[];
      generator?: string;
    },
  ): Promise<{ timeline: VisemeTimeline; cueCount: number }>;
  createRig(
    projectId: string,
    sceneId: string,
    layerId: string,
    opts?: { x?: number; y?: number; scale?: number; preset?: string },
  ): Promise<Rig>;
  deleteRig(projectId: string, rigId: string): Promise<void>;
  createExport(
    projectId: string,
    sceneId: string,
    input: { format: string; fps?: number; scale?: number },
  ): Promise<ExportJob>;
  updateExport(
    projectId: string,
    exportId: string,
    patch: { status?: string; progress?: number; resultPath?: string; error?: string },
  ): Promise<ExportJob>;
  putExportResult(
    projectId: string,
    exportId: string,
    input: { dataBase64: string; mime: string },
  ): Promise<{ resultPath: string }>;
  getExportResult(
    projectId: string,
    exportId: string,
  ): Promise<{ dataBase64: string; mime: string }>;
}

// ---- local mode (safety net) ---------------------------------------------

function mutateBundle(
  projectId: string,
  fn: (b: Bundle) => Stroke[] | void,
): Promise<Stroke[]> {
  return (async () => {
    const b = await localStore.getBundle(projectId);
    if (!b) throw new Error("bundle not found");
    const produced = fn(b) || [];
    await localStore.saveBundle(b);
    return produced;
  })();
}

const localAdapter: Store = {
  mode: () => "local",
  listProjects: () => localStore.listProjects(),
  createProject: (title) => localStore.createProject(title),
  getBundle: (id) => localStore.getBundle(id),

  async updateProject(projectId, patch) {
    const b = await localStore.getBundle(projectId);
    if (!b) return;
    if (patch.title) b.project.title = patch.title.slice(0, 120);
    if (patch.settings) b.project.settings = { ...b.project.settings, ...patch.settings };
    await localStore.saveBundle(b);
  },

  async deleteProject(projectId) {
    await localStore.deleteProject(projectId);
  },

  async addStrokes(projectId, strokes) {
    const added = strokes.map((s) => ({ ...s, id: localStore.uid() }));
    await mutateBundle(projectId, (b) => {
      b.strokes.push(...added);
    });
    return added;
  },

  async deleteStrokes(projectId, ids) {
    await mutateBundle(projectId, (b) => {
      const kill = new Set(ids);
      b.strokes = b.strokes.filter((s) => !kill.has(s.id));
    });
  },

  async createLayer(projectId, name, zIndex) {
    const layer: Layer = {
      id: localStore.uid(),
      sceneId: "",
      name,
      zIndex,
      visible: true,
      kind: "drawing",
    };
    await mutateBundle(projectId, (b) => {
      layer.sceneId = b.scene.id;
      b.layers.push(layer);
    });
    return layer;
  },

  async updateLayer(projectId, layerId, patch) {
    await mutateBundle(projectId, (b) => {
      const l = b.layers.find((x) => x.id === layerId);
      if (l) Object.assign(l, patch);
    });
  },

  async deleteLayer(projectId, layerId) {
    await mutateBundle(projectId, (b) => {
      b.layers = b.layers.filter((l) => l.id !== layerId);
      b.strokes = b.strokes.filter((s) => s.layerId !== layerId);
    });
  },

  async setSceneFrames(projectId, _sceneId, frameCount) {
    await mutateBundle(projectId, (b) => {
      b.scene.frameCount = Math.max(1, frameCount);
      if (b.strokes.length) {
        b.strokes = b.strokes.filter((s) => s.frameIndex < b.scene.frameCount);
      }
    });
  },

  async addFrames(projectId, _sceneId, opts) {
    const count = Math.max(1, opts.count ?? 1);
    let out: number[] = [];
    await mutateBundle(projectId, (b) => {
      const insertAt = opts.after === undefined ? b.scene.frameCount : opts.after + 1;
      b.strokes = b.strokes.map((s) =>
        s.frameIndex >= insertAt ? { ...s, frameIndex: s.frameIndex + count } : s,
      );
      for (let i = 0; i < count; i++) out.push(insertAt + i);
      b.scene.frameCount += count;
      if (opts.copyFrom !== undefined) {
        const proto = b.strokes.filter((s) => s.frameIndex === opts.copyFrom);
        for (const idx of out) {
          for (const c of proto) {
            b.strokes.push({ ...c, id: localStore.uid(), frameIndex: idx });
          }
        }
      }
    });
    return { newIndices: out, frameCount: 0 };
  },

  async duplicateFrame(projectId, _sceneId, frameIndex) {
    let copied: Stroke[] = [];
    await mutateBundle(projectId, (b) => {
      const target = b.scene.frameCount;
      copied = b.strokes
        .filter((s) => s.frameIndex === frameIndex)
        .map((s) => ({ ...s, id: localStore.uid(), frameIndex: target }));
      b.strokes.push(...copied);
      b.scene.frameCount = target + 1;
    });
    return copied;
  },

  async clearFrameRange(projectId, _sceneId, opts) {
    let removed: Stroke[] = [];
    await mutateBundle(projectId, (b) => {
      removed = b.strokes.filter(
        (s) =>
          s.frameIndex >= opts.from &&
          s.frameIndex <= opts.to &&
          (!opts.layerId || s.layerId === opts.layerId),
      );
      const kill = new Set(removed.map((s) => s.id));
      b.strokes = b.strokes.filter((s) => !kill.has(s.id));
    });
    return removed;
  },

  async clearFrame(projectId, sceneId, frameIndex) {
    return this.clearFrameRange(projectId, sceneId, { from: frameIndex, to: frameIndex });
  },

  async addAudio(projectId, _sceneId, input) {
    const track: AudioTrack = {
      id: localStore.uid(),
      sceneId: "",
      name: input.name ?? "Voice line",
      kind: input.kind ?? "voice",
      storagePath: "local://" + input.name,
      offsetSeconds: input.offsetSeconds ?? 0,
      gain: 1,
      duration: input.duration,
      peaks: input.peaks ?? null,
      createdAt: new Date().toISOString(),
    };
    const payload = input.dataBase64
      ? { mime: input.mime ?? "audio/webm", data: input.dataBase64 }
      : null;
    await mutateBundle(projectId, (b) => {
      track.sceneId = b.scene.id;
      b.audioTracks.push(track);
    });
    if (payload) {
      await localStore.saveBlob(`audio:${track.id}`, payload);
    }
    return track;
  },

  async getAudio(projectId, trackId) {
    const blob = await localStore.getBlob(`audio:${trackId}`);
    if (!blob) throw new Error("audio not found");
    return { dataBase64: blob.data, mime: blob.mime };
  },

  async deleteAudio(projectId, trackId) {
    await mutateBundle(projectId, (b) => {
      b.audioTracks = b.audioTracks.filter((t) => t.id !== trackId);
      b.visemeTimelines = b.visemeTimelines.filter((t) => t.trackId !== trackId);
    });
    await localStore.deleteBlob(`audio:${trackId}`);
  },

  async setVisemeTimeline(projectId, input) {
    let out!: { timeline: VisemeTimeline; cueCount: number };
    await mutateBundle(projectId, (b) => {
      b.visemeTimelines = b.visemeTimelines.filter(
        (t) => !(t.trackId === input.trackId && (input.rigId ? t.rigId === input.rigId : true)),
      );
      const timeline: VisemeTimeline = {
        id: localStore.uid(),
        trackId: input.trackId,
        rigId: input.rigId ?? null,
        generator: input.generator ?? "ricocraft-energy-v1",
        cues: input.cues,
        frozen: false,
      };
      b.visemeTimelines.push(timeline);
      out = { timeline, cueCount: input.cues.length };
    });
    return out;
  },

  async createRig(projectId, sceneId, layerId, opts = {}) {
    // procedural rig needs the shared generator; fall back to a minimal rig
    const { makeRigMouths } = await import("./domain");
    const x = opts.x ?? 0.5;
    const y = opts.y ?? 0.5;
    const scale = opts.scale ?? 1;
    const rig: Rig = {
      id: localStore.uid(),
      sceneId,
      layerId,
      preset: opts.preset ?? "rico_default",
      mouths: makeRigMouths(x, y, scale),
      anchor: { x, y, scale },
    };
    await mutateBundle(projectId, (b) => {
      b.rigs.push(rig);
    });
    return rig;
  },

  async deleteRig(projectId, rigId) {
    await mutateBundle(projectId, (b) => {
      b.rigs = b.rigs.filter((r) => r.id !== rigId);
      b.visemeTimelines = b.visemeTimelines.filter((t) => t.rigId !== rigId);
    });
  },

  async createExport(projectId, _sceneId, input) {
    const job: ExportJob = {
      id: localStore.uid(),
      sceneId: _sceneId,
      format: input.format as any,
      status: "queued",
      progress: 0,
      fps: input.fps ?? 24,
      scale: input.scale ?? 1,
      resultPath: null,
      error: null,
      createdAt: new Date().toISOString(),
    };
    await mutateBundle(projectId, (b) => {
      b.exports.unshift(job);
    });
    return job;
  },

  async updateExport(projectId, exportId, patch) {
    let out!: ExportJob;
    await mutateBundle(projectId, (b) => {
      const e = b.exports.find((x) => x.id === exportId);
      if (e) Object.assign(e, patch);
      out = e as ExportJob;
    });
    return out;
  },

  async putExportResult(projectId, exportId, input) {
    await localStore.saveBlob(`export:${exportId}`, {
      mime: input.mime,
      data: input.dataBase64,
    });
    await mutateBundle(projectId, (b) => {
      const e = b.exports.find((x) => x.id === exportId);
      if (e) {
        e.status = "done";
        e.progress = 100;
        e.resultPath = "local://" + exportId;
      }
    });
    return { resultPath: "local://" + exportId };
  },

  async getExportResult(projectId, exportId) {
    const blob = await localStore.getBlob(`export:${exportId}`);
    if (!blob) throw new Error("export result not found");
    return { dataBase64: blob.data, mime: blob.mime };
  },
};

// ---- server mode ---------------------------------------------------------

const serverAdapter: Store = {
  mode: () => "sandbox",
  listProjects: () => rpc<Project[]>("listProjects").then((d: any) => d.projects),

  createProject: (title, opts = {}) =>
    rpc<Bundle>("createProject", {
      title,
      fps: opts.fps,
      seconds: opts.seconds,
    }).then((d: any) => d.bundle),

  getBundle: (id) =>
    rpc<Bundle | null>("getBundle", { projectId: id }).then((d: any) => d.bundle ?? null),

  updateProject: (projectId, patch) =>
    rpc<void>("updateProject", { projectId, patch }).then(() => undefined),

  deleteProject: (projectId) =>
    rpc<void>("deleteProject", { projectId }).then(() => undefined),

  addStrokes: (projectId, strokes) =>
    rpc<Stroke[]>("addStrokes", { projectId, strokes }).then((d: any) => d.strokes),

  deleteStrokes: (projectId, ids) =>
    rpc<void>("deleteStrokes", { projectId, ids }).then(() => undefined),

  createLayer: (projectId, name, zIndex) =>
    rpc<Layer>("createLayer", { projectId, name, zIndex }).then((d: any) => d.layer),

  updateLayer: (projectId, layerId, patch) =>
    rpc<void>("updateLayer", { projectId, layerId, patch }).then(() => undefined),

  deleteLayer: (projectId, layerId) =>
    rpc<void>("deleteLayer", { projectId, layerId }).then(() => undefined),

  setSceneFrames: (projectId, sceneId, frameCount) =>
    rpc<void>("setSceneFrames", { projectId, sceneId, frameCount }).then(() => undefined),

  addFrames: (projectId, sceneId, opts) =>
    rpc<{ newIndices: number[]; frameCount: number }>("addFrames", {
      projectId,
      sceneId,
      ...opts,
    }),

  duplicateFrame: (projectId, sceneId, frameIndex) =>
    rpc<Stroke[]>("duplicateFrame", { projectId, sceneId, frameIndex }).then(
      (d: any) => d.strokes,
    ),

  clearFrameRange: (projectId, sceneId, opts) =>
    rpc<Stroke[]>("clearFrameRange", { projectId, sceneId, ...opts }).then(
      (d: any) => d.strokes,
    ),

  clearFrame: (projectId, sceneId, frameIndex) =>
    rpc<Stroke[]>("clearFrame", { projectId, sceneId, frameIndex }).then(
      (d: any) => d.strokes,
    ),

  addAudio: (projectId, sceneId, input) =>
    rpc<AudioTrack>("addAudio", { projectId, sceneId, ...input }).then((d: any) => d.track),

  getAudio: (projectId, trackId) =>
    rpc<{ dataBase64: string; mime: string }>("getAudio", { projectId, trackId }),

  deleteAudio: (projectId, trackId) =>
    rpc<void>("deleteAudio", { projectId, trackId }).then(() => undefined),

  setVisemeTimeline: (projectId, input) =>
    rpc<{ timeline: VisemeTimeline; cueCount: number }>("setVisemeTimeline", {
      projectId,
      ...input,
    }),

  createRig: (projectId, sceneId, layerId, opts = {}) =>
    rpc<Rig>("createRig", { projectId, sceneId, layerId, ...opts }).then((d: any) => d.rig),

  deleteRig: (projectId, rigId) =>
    rpc<void>("deleteRig", { projectId, rigId }).then(() => undefined),

  createExport: (projectId, sceneId, input) =>
    rpc<ExportJob>("createExport", { projectId, sceneId, ...input }).then((d: any) => d.export),

  updateExport: (projectId, exportId, patch) =>
    rpc<ExportJob>("updateExport", { projectId, exportId, patch }).then((d: any) => d.export),

  putExportResult: (projectId, exportId, input) =>
    rpc<{ resultPath: string }>("putExportResult", { projectId, exportId, ...input }),

  getExportResult: (projectId, exportId) =>
    rpc<{ dataBase64: string; mime: string }>("getExportResult", { projectId, exportId }),
};

export function getStore(mode: StoreMode): Store {
  return mode === "local" ? localAdapter : serverAdapter;
}

export { makeStroke, RpcError };
