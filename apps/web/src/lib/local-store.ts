// localStorage persistence adapter (fallback while the Supabase migration
// has not been run yet, or when the server has no keys configured).
import {
  Bundle,
  DEFAULT_FRAME_COUNT,
  DEFAULT_SETTINGS,
  Layer,
  Project,
  Pt,
  Scene,
  Stroke,
  StrokeStyle,
  StrokeTool,
} from "./types";

const INDEX_KEY = "ricocraft.projects.index";
const bundleKey = (projectId: string) => `ricocraft.bundle.${projectId}`;
const blobKey = (name: string) => `ricocraft.blob.${name}`;

interface BlobRecord {
  mime: string;
  data: string; // base64
}

function trySetBlob(name: string, record: BlobRecord): boolean {
  try {
    localStorage.setItem(blobKey(name), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function uid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return "xxxxxxxxyxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export const localStore = {
  uid,

  async listProjects(): Promise<Project[]> {
    return readJSON<Project[]>(INDEX_KEY, []);
  },

  async createProject(title: string): Promise<Bundle> {
    const now = new Date().toISOString();
    const project: Project = {
      id: uid(),
      title: title.trim() || "Untitled cartoon",
      settings: { ...DEFAULT_SETTINGS },
      createdAt: now,
      updatedAt: now,
    };
    const scene: Scene = {
      id: uid(),
      projectId: project.id,
      name: "Scene 1",
      frameCount: DEFAULT_FRAME_COUNT,
      position: 1,
    };
    const layers: Layer[] = [1, 2, 3].map((z) => ({
      id: uid(),
      sceneId: scene.id,
      name: `Layer ${z}`,
      zIndex: z,
      visible: true,
      kind: "drawing" as const,
    }));
    const bundle: Bundle = {
      project,
      scene,
      layers,
      strokes: [],
      audioTracks: [],
      visemeTimelines: [],
      rigs: [],
      exports: [],
    };
    const index = await this.listProjects();
    writeJSON(INDEX_KEY, [project, ...index]);
    writeJSON(bundleKey(project.id), bundle);
    return bundle;
  },

  async getBundle(projectId: string): Promise<Bundle | null> {
    return readJSON<Bundle | null>(bundleKey(projectId), null);
  },

  async saveBundle(bundle: Bundle): Promise<void> {
    bundle.project.updatedAt = new Date().toISOString();
    writeJSON(bundleKey(bundle.project.id), bundle);
    const index = await this.listProjects();
    const i = index.findIndex((p) => p.id === bundle.project.id);
    if (i >= 0) {
      index[i] = bundle.project;
      writeJSON(INDEX_KEY, index);
    }
  },

  async deleteProject(projectId: string): Promise<void> {
    localStorage.removeItem(bundleKey(projectId));
    const index = await this.listProjects();
    writeJSON(INDEX_KEY, index.filter((p) => p.id !== projectId));
  },

  /** audio / export blobs; drops silently when localStorage is full */
  async saveBlob(name: string, record: BlobRecord): Promise<void> {
    if (!trySetBlob(name, record)) {
      console.warn("local blob store full, keeping in-memory only", name);
    }
  },

  async getBlob(name: string): Promise<BlobRecord | null> {
    return readJSON<BlobRecord | null>(blobKey(name), null);
  },

  async deleteBlob(name: string): Promise<void> {
    localStorage.removeItem(blobKey(name));
  },
};

// ---- op-level helpers shared with the Supabase adapter ------------------

export function makeStroke(
  layerId: string,
  frameIndex: number,
  tool: StrokeTool,
  style: StrokeStyle,
  points: Pt[],
): Stroke {
  return {
    id: uid(),
    layerId,
    frameIndex,
    tool,
    style,
    points,
  };
}
