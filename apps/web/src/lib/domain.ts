// Pure domain logic shared by the server routes (store + MCP) and the client.
// No I/O here: validation, the energy-based lip-sync estimator (Book Ch8),
// and the procedural "rico_default" rig generator (Book Ch8 / Appendix B).
import {
  AudioTrack,
  ExportFormat,
  Layer,
  Pt,
  Rig,
  Scene,
  Stroke,
  StrokeStyle,
  StrokeTool,
  Viseme,
  VisemeCue,
  VisemeTimeline,
} from "./types";

// ---- tiny validation helpers ---------------------------------------------

export class DomainError extends Error {
  code: string;
  hint?: string;
  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

export const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

export function validTitle(title: unknown): string {
  const t = String(title ?? "").trim();
  if (t.length < 1 || t.length > 120) {
    throw new DomainError("INVALID_TITLE", "title must be 1-120 characters");
  }
  return t;
}

export function validPoints(points: unknown): Pt[] {
  if (!Array.isArray(points) || points.length < 2 || points.length > 4000) {
    throw new DomainError(
      "BAD_POINTS",
      "points must be an array of 2-4000 {x,y} pairs (normalized 0..1)",
    );
  }
  return points.map((p: any) => ({
    x: clamp(Number(p?.x) || 0, 0, 1),
    y: clamp(Number(p?.y) || 0, 0, 1),
  }));
}

export function validStyle(style: unknown): StrokeStyle {
  const s = (style ?? {}) as any;
  const color =
    typeof s.color === "string" && /^#[0-9a-fA-F]{6}$/.test(s.color)
      ? s.color
      : "#111827";
  return {
    color,
    size: clamp(Number(s.size) || 6, 1, 64),
    opacity: clamp(Number(s.opacity ?? 1), 0.05, 1),
  };
}

export function validTool(tool: unknown): StrokeTool {
  const t = String(tool ?? "brush");
  if (!["brush", "eraser", "rect", "ellipse", "line"].includes(t)) {
    throw new DomainError("BAD_TOOL", "tool must be brush|eraser|rect|ellipse|line");
  }
  return t as StrokeTool;
}

export const validFormat = (f: unknown): ExportFormat => {
  const v = String(f ?? "");
  if (!["mp4", "webm", "gif", "png_seq"].includes(v)) {
    throw new DomainError("BAD_FORMAT", "format must be mp4|webm|gif|png_seq");
  }
  return v as ExportFormat;
};

// ---- lip sync: energy envelope -> viseme cues (Book Ch8) -------------------
//
// Rhubarb-classic output has 9 visemes A-H + X. A pure amplitude envelope
// cannot hear phonemes, so we map energy *shape* to mouth classes:
//   X  silence                      A/B  low voiced energy
//   C/D  medium / high energy       F    sustained high energy
//   G  sharp onset (attack)         E/H  decay after a wide mouth
// Cues are then aligned to frames via the project fps and hold.

export interface LipSyncOptions {
  fps: number;
  hold: number;
  offsetSeconds: number;
  sensitivity: number; // 0..1, default 0.5
  duration: number;
}

const VISEME_POOL_SILENT: Viseme = "X";

export function peaksToCues(
  peaks: number[] | null,
  opts: LipSyncOptions,
): VisemeCue[] {
  const effFps = Math.max(1, opts.fps / Math.max(1, opts.hold));
  const frameDur = 1 / effFps;

  if (!peaks || peaks.length === 0) {
    // No envelope available: produce a conservative silent track with a few
    // placeholder openings so rigs do not stay static forever.
    const cues: VisemeCue[] = [
      { start: 0, end: Math.max(0.2, opts.duration), value: VISEME_POOL_SILENT },
    ];
    return cues;
  }

  const bucketDur = 0.01; // peaks are 10ms buckets
  const sens = clamp(opts.sensitivity, 0, 1);
  // thresholds scale with sensitivity: higher sensitivity -> more speech
  const tSilent = 0.055 + (1 - sens) * 0.05;
  const tLow = 0.14 + (1 - sens) * 0.06;
  const tMid = 0.32 + (1 - sens) * 0.08;
  const tHigh = 0.55 + (1 - sens) * 0.1;

  // smooth with a 3-bucket moving average
  const sm: number[] = new Array(peaks.length);
  for (let i = 0; i < peaks.length; i++) {
    const a = peaks[Math.max(0, i - 1)] ?? 0;
    const b = peaks[i] ?? 0;
    const c = peaks[Math.min(peaks.length - 1, i + 1)] ?? 0;
    sm[i] = (a + 2 * b + c) / 4;
  }

  interface Raw {
    start: number;
    end: number;
    value: Viseme;
  }
  const raw: Raw[] = [];
  let prev = VISEME_POOL_SILENT;
  let prevAmp = 0;
  let wideRun = 0; // sustained high-energy counter (buckets)

  for (let i = 0; i < sm.length; i++) {
    const t = i * bucketDur;
    const amp = sm[i];
    const delta = amp - prevAmp;
    let v: Viseme;

    if (amp < tSilent) {
      v = "X";
      wideRun = 0;
    } else if (delta > 0.16 && amp > tLow) {
      v = "G"; // attack
      wideRun = Math.max(wideRun, 1);
    } else if (amp > tHigh) {
      wideRun += 1;
      v = wideRun > 12 ? "F" : "D";
    } else if (amp > tMid) {
      wideRun += 1;
      v = prev === "D" || prev === "F" ? "C" : "C";
    } else if (amp > tLow) {
      wideRun = 0;
      if (prev === "D" || prev === "F" || prev === "C") {
        v = "E"; // decay edge
      } else if (prev === "E") {
        v = "H"; // squish after decay
      } else {
        v = "B";
      }
    } else {
      wideRun = 0;
      v = prev === "X" ? "A" : "A";
    }

    if (raw.length && raw[raw.length - 1].value === v) {
      raw[raw.length - 1].end = t + bucketDur;
    } else {
      raw.push({ start: t, end: t + bucketDur, value: v });
    }
    prev = v;
    prevAmp = amp;
  }

  // merge micro-cues (< 50ms) into neighbors, then floor to one frame
  const minCue = Math.max(0.05, frameDur);
  const merged: Raw[] = [];
  for (const r of raw) {
    if (r.end - r.start < minCue && merged.length) {
      merged[merged.length - 1].end = r.end;
    } else {
      merged.push({ ...r });
    }
  }

  const cues: VisemeCue[] = merged.map((r) => ({
    start: +(r.start + opts.offsetSeconds).toFixed(3),
    end: +(r.end + opts.offsetSeconds).toFixed(3),
    value: r.value,
  }));
  return cues;
}

export function activeVisemeAt(cues: VisemeCue[], t: number): Viseme | null {
  for (const c of cues) {
    if (t >= c.start && t < c.end) return c.value;
  }
  return cues.length && t >= cues[cues.length - 1].end
    ? cues[cues.length - 1].value
    : null;
}

// ---- procedural rig: rico_default (Book Ch8 "mouth swaps") ----------------
//
// A simple blob character drawn from stroke primitives + 9 mouth shapes.
// Everything is stored as normalized strokes so both PixiJS and Canvas2D
// renderers share the same data.

function stroke(
  tool: StrokeTool,
  color: string,
  size: number,
  points: Pt[],
  opacity = 1,
): Stroke {
  return {
    id: `rig-${Math.random().toString(36).slice(2, 10)}`,
    layerId: "",
    frameIndex: 0,
    tool,
    style: { color, size, opacity },
    points,
  };
}

const ellipsePts = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  n = 28,
): Pt[] => {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return pts;
};

const arcPts = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  a0: number,
  a1: number,
  n = 16,
): Pt[] => {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return pts;
};

const seg = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y1 },
];

/**
 * Build the full rico_default rig: body (rendered on every frame) plus the
 * nine mouth shapes. Mouth coordinates are absolute normalized scene coords,
 * anchored at the requested point.
 */
export function makeRigMouths(
  x: number,
  y: number,
  scale: number,
): Record<string, Stroke[]> {
  const ink = "#111827";
  const body = Math.max(2, 5 * scale);
  const mouth = Math.max(2, 4 * scale);

  // character geometry
  const headR = 0.062 * scale;
  const headY = y - 0.075 * scale;
  const mouthCy = headY + headR * 0.55;
  const mouthCx = x;
  const r = 0.03 * scale; // base mouth half-width

  const BODY: Stroke[] = [
    // head
    stroke("brush", ink, body, ellipsePts(x, headY, headR, headR * 1.06)),
    // eyes (filled dots)
    stroke("brush", ink, Math.max(3, 9 * scale), [
      { x: x - headR * 0.42, y: headY - headR * 0.28 },
    ]),
    stroke("brush", ink, Math.max(3, 9 * scale), [
      { x: x + headR * 0.42, y: headY - headR * 0.28 },
    ]),
    // body
    stroke(
      "brush",
      ink,
      body,
      arcPts(x, headY + headR * 2.1, headR * 0.95, headR * 1.5, Math.PI, Math.PI * 2),
    ),
    // feet
    stroke("line", ink, body, seg(x - headR * 0.5, headY + headR * 2.1, x - headR * 0.5, headY + headR * 2.1 + 0.02 * scale)),
    stroke("line", ink, body, seg(x + headR * 0.5, headY + headR * 2.1, x + headR * 0.5, headY + headR * 2.1 + 0.02 * scale)),
  ];

  const mouths: Record<string, Stroke[]> = { BODY, ...{} as Record<Viseme, Stroke[]> };

  // A - closed lips: straight line
  mouths["A"] = [stroke("line", ink, mouth, seg(mouthCx - r, mouthCy, mouthCx + r, mouthCy))];

  // B - slightly parted, teeth visible: narrow lens
  mouths["B"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r, r * 0.16)),
  ];

  // C - open oval
  mouths["C"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r * 0.85, r * 0.5)),
  ];

  // D - wide open
  mouths["D"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r * 0.9, r * 0.8)),
    stroke("brush", ink, mouth * 0.8, arcPts(mouthCx, mouthCy + r * 0.35, r * 0.45, r * 0.22, Math.PI, Math.PI * 2)),
  ];

  // E - slightly wide, tense
  mouths["E"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r * 1.15, r * 0.22)),
  ];

  // F - wide, relaxed
  mouths["F"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r * 1.2, r * 0.42)),
  ];

  // G - tongue visible
  mouths["G"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r * 0.95, r * 0.55)),
    stroke("brush", ink, mouth * 0.8, arcPts(mouthCx, mouthCy + r * 0.1, r * 0.5, r * 0.25, Math.PI * 1.05, Math.PI * 1.95)),
  ];

  // H - squished / clenched
  mouths["H"] = [
    stroke("brush", ink, mouth, ellipsePts(mouthCx, mouthCy, r * 0.55, r * 0.18)),
  ];

  // X - silent: thin closed line + smile hint
  mouths["X"] = [
    stroke("line", ink, mouth, seg(mouthCx - r, mouthCy, mouthCx + r, mouthCy)),
    stroke("brush", ink, mouth * 0.7, arcPts(mouthCx, mouthCy + r * 0.12, r * 0.5, r * 0.3, Math.PI * 1.15, Math.PI * 1.85)),
  ];

  return mouths;
}

// ---- shared frame math -----------------------------------------------------

export function frameToSeconds(
  frame: number,
  fps: number,
  hold: number,
): number {
  return frame / Math.max(1, fps / Math.max(1, hold));
}

export function secondsToFrame(
  t: number,
  fps: number,
  hold: number,
): number {
  return Math.round(t * (fps / Math.max(1, hold)));
}

/** Tracks/timelines/rigs filtered to a scene, ready for the renderer. */
export interface SceneMedia {
  tracks: AudioTrack[];
  timelines: (VisemeTimeline & { track: AudioTrack | null })[];
  rigs: Rig[];
}

export function layerSort(a: Layer, b: Layer): number {
  return a.zIndex - b.zIndex;
}

export function sceneName(n: number): string {
  return `Scene ${n}`;
}
