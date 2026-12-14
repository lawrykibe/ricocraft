// Shared data model - matches supabase/migrations/0001_init.sql (Book Ch10).

export interface ProjectSettings {
  fps: 12 | 24 | 30;
  hold: number; // 1 = on ones, 2 = on twos
  width: number;
  height: number;
}

export interface Project {
  id: string;
  title: string;
  settings: ProjectSettings;
  createdAt: string;
  updatedAt: string;
}

export interface Scene {
  id: string;
  projectId: string;
  name: string;
  frameCount: number;
  position: number;
}

export type LayerKind = "drawing" | "reference" | "rig";

export interface Layer {
  id: string;
  sceneId: string;
  name: string;
  zIndex: number;
  visible: boolean;
  kind: LayerKind;
}

export type StrokeTool = "brush" | "eraser" | "rect" | "ellipse" | "line";

export interface StrokeStyle {
  color: string; // "#RRGGBB"
  size: number; // px in world units
  opacity: number; // 0..1
}

export interface Pt {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface Stroke {
  id: string;
  layerId: string;
  frameIndex: number;
  tool: StrokeTool;
  style: StrokeStyle;
  points: Pt[];
}

// ---- Phase 2: audio + lip sync -------------------------------------------

export type AudioKind = "voice" | "music" | "sfx";

export interface AudioTrack {
  id: string;
  sceneId: string;
  name: string;
  kind: AudioKind;
  storagePath: string;
  offsetSeconds: number;
  gain: number;
  duration: number;
  peaks: number[] | null; // ~10ms amplitude buckets, 0..1
  createdAt: string;
}

/** Rhubarb-style visemes (Book Appendix B). */
export type Viseme = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "X";

export interface VisemeCue {
  start: number; // seconds, relative to track start (before offset)
  end: number;
  value: Viseme;
}

export interface VisemeTimeline {
  id: string;
  trackId: string;
  rigId: string | null;
  generator: string; // e.g. "ricocraft-energy-v1", "manual"
  cues: VisemeCue[];
  frozen: boolean;
}

export interface Rig {
  id: string;
  sceneId: string;
  layerId: string;
  preset: string;
  /** { A: Stroke[], ... X: Stroke[], BODY: Stroke[] } - body renders every frame */
  mouths: Record<string, Stroke[]>;
  anchor: { x: number; y: number; scale: number };
}

// ---- Phase 4: export -------------------------------------------------------

export type ExportFormat = "mp4" | "webm" | "gif" | "png_seq";

export interface ExportJob {
  id: string;
  sceneId: string;
  format: ExportFormat;
  status: "queued" | "running" | "done" | "error";
  progress: number; // 0..100
  fps: number;
  scale: number;
  resultPath: string | null;
  error: string | null;
  createdAt: string;
}

export interface Bundle {
  project: Project;
  scene: Scene;
  layers: Layer[];
  strokes: Stroke[];
  audioTracks: AudioTrack[];
  visemeTimelines: VisemeTimeline[];
  rigs: Rig[];
  exports: ExportJob[];
}

export const DEFAULT_SETTINGS: ProjectSettings = {
  fps: 24,
  hold: 2,
  width: 1920,
  height: 1080,
};

export const DEFAULT_FRAME_COUNT = 48;

export const VISEME_ORDER: Viseme[] = ["A", "B", "C", "D", "E", "F", "G", "H", "X"];
