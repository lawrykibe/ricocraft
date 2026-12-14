// Client-side store: dispatches ops to the server (Supabase via service
// routes) when the database is migrated, otherwise to localStorage.
// The secret key never reaches this side of the app.
import { localStore, makeStroke } from "./local-store";
import {
  Bundle,
  Layer,
  Project,
  Stroke,
  StrokeStyle,
  StrokeTool,
} from "./types";

export type StoreMode = "supabase" | "local" | "unknown";

/** Thrown when the server reports the cloud store is unavailable. */
export class ModeDowngradedError extends Error {
  constructor() {
    super("store downgraded to local");
    this.name = "ModeDowngraded";
  }
}

interface HealthReply {
  mode: StoreMode;
  reason?: string;
}

let cachedMode: StoreMode = "unknown";

export async function detectMode(force = false): Promise<StoreMode> {
  if (!force && cachedMode !== "unknown") return cachedMode;
  try {
    const res = await fetch("/api/store", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "health" }),
    });
    const data = (await res.json()) as HealthReply;
    cachedMode = data.mode;
  } catch {
    cachedMode = "local";
  }
  return cachedMode;
}

async function rpc<T>(op: string, args?: unknown): Promise<T> {
  const res = await fetch("/api/store", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, args }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`store ${op} failed: ${res.status} ${text.slice(0, 200)}`);
  }
  const data = await res.json() as Record<string, unknown>;
  if (data && (data as any).mode === "local") {
    cachedMode = "local";
    throw new ModeDowngradedError();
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
  createProject(title: string): Promise<Bundle>;
  getBundle(projectId: string): Promise<Bundle | null>;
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
  duplicateFrame(projectId: string, sceneId: string, frameIndex: number): Promise<Stroke[]>;
  clearFrame(projectId: string, sceneId: string, frameIndex: number): Promise<Stroke[]>;
}

// ---- local mode ---------------------------------------------------------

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

  async clearFrame(projectId, _sceneId, frameIndex) {
    let removed: Stroke[] = [];
    await mutateBundle(projectId, (b) => {
      removed = b.strokes.filter((s) => s.frameIndex === frameIndex);
      b.strokes = b.strokes.filter((s) => s.frameIndex !== frameIndex);
    });
    return removed;
  },
};

// ---- supabase mode ------------------------------------------------------

const supabaseAdapter: Store = {
  mode: () => "supabase",
  listProjects: () => rpc<Project[]>("listProjects"),
  createProject: (title) => rpc<Bundle>("createProject", { title }),
  getBundle: (id) => rpc<Bundle | null>("getBundle", { projectId: id }),

  async addStrokes(projectId, strokes) {
    return rpc<Stroke[]>("addStrokes", { projectId, strokes });
  },

  deleteStrokes: (projectId, ids) =>
    rpc<void>("deleteStrokes", { projectId, ids }),

  createLayer: (projectId, name, zIndex) =>
    rpc<Layer>("createLayer", { projectId, name, zIndex }),

  updateLayer: (projectId, layerId, patch) =>
    rpc<void>("updateLayer", { projectId, layerId, patch }),

  deleteLayer: (projectId, layerId) =>
    rpc<void>("deleteLayer", { projectId, layerId }),

  setSceneFrames: (projectId, sceneId, frameCount) =>
    rpc<void>("setSceneFrames", { projectId, sceneId, frameCount }),

  duplicateFrame: (projectId, sceneId, frameIndex) =>
    rpc<Stroke[]>("duplicateFrame", { projectId, sceneId, frameIndex }),

  clearFrame: (projectId, sceneId, frameIndex) =>
    rpc<Stroke[]>("clearFrame", { projectId, sceneId, frameIndex }),
};

export function getStore(mode: StoreMode): Store {
  return mode === "supabase" ? supabaseAdapter : localAdapter;
}

export { makeStroke };
