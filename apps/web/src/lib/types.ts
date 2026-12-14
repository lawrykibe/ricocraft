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

export interface Bundle {
  project: Project;
  scene: Scene;
  layers: Layer[];
  strokes: Stroke[];
}

export const DEFAULT_SETTINGS: ProjectSettings = {
  fps: 24,
  hold: 2,
  width: 1920,
  height: 1080,
};

export const DEFAULT_FRAME_COUNT = 48;
