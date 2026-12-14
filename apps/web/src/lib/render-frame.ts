// Canvas2D frame renderer used by the export pipeline (Book Ch11).
// Mirrors the PixiJS stroke drawing in CanvasEngine so exports match what
// the studio shows: white paper, visible layers in z order, onion-free,
// plus rig bodies and the active viseme mouth at the requested frame.
import { Pt, Rig, Stroke, VisemeCue, VisemeTimeline } from "./types";
import { activeVisemeAt } from "./domain";

export const EXPORT_W = 1920;
export const EXPORT_H = 1080;

function strokePath(
  ctx: CanvasRenderingContext2D,
  s: Stroke,
  colorOverride?: string,
) {
  const st = s.style;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = st.opacity;
  const color =
    s.tool === "eraser" && !colorOverride ? "#ffffff" : colorOverride ?? st.color;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = st.size;
  const P = (p: Pt) => ({ x: p.x * EXPORT_W, y: p.y * EXPORT_H });

  if (s.tool === "rect" || s.tool === "ellipse" || s.tool === "line") {
    const a = P(s.points[0] ?? { x: 0, y: 0 });
    const b = P(s.points[1] ?? a);
    ctx.beginPath();
    if (s.tool === "rect") {
      ctx.rect(
        Math.min(a.x, b.x),
        Math.min(a.y, b.y),
        Math.abs(b.x - a.x),
        Math.abs(b.y - a.y),
      );
      ctx.stroke();
    } else if (s.tool === "ellipse") {
      ctx.ellipse(
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
        Math.abs(b.x - a.x) / 2,
        Math.abs(b.y - a.y) / 2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    } else {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    return;
  }

  if (!s.points.length) return;
  if (s.points.length === 1) {
    const p = P(s.points[0]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.5, st.size / 2), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const pts = s.points.map(P);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

export interface RenderInput {
  strokes: Stroke[];
  layerOrder: { id: string; visible: boolean }[]; // ascending z
  rigs: Rig[];
  visemeCues: VisemeCue[]; // first matching timeline for the rig
  frame: number;
  fps: number;
  hold: number;
  /** time in seconds used for viseme lookup; default = frame time */
  timeSeconds?: number;
}

/**
 * Render one frame into a 2D context already scaled to the target size
 * (caller sets canvas.width/height and optional ctx.scale).
 */
export function renderFrame(ctx: CanvasRenderingContext2D, input: RenderInput): void {
  const { strokes, layerOrder, rigs, visemeCues, frame } = input;
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, EXPORT_W, EXPORT_H);

  const visibleIds = new Set(layerOrder.filter((l) => l.visible).map((l) => l.id));
  for (const layer of layerOrder) {
    if (!layer.visible) continue;
    for (const s of strokes) {
      if (s.layerId === layer.id && s.frameIndex === frame) {
        strokePath(ctx, s);
      }
    }
  }

  // rigs: body every frame + active mouth (skip rigs on hidden layers)
  const t =
    input.timeSeconds ?? frame / Math.max(1, input.fps / Math.max(1, input.hold));
  for (const rig of rigs) {
    if (!visibleIds.has(rig.layerId)) continue;
    const body = rig.mouths["BODY"] ?? [];
    for (const s of body) strokePath(ctx, s);
    const v = activeVisemeAt(visemeCues, t) ?? "X";
    const mouth = rig.mouths[v] ?? rig.mouths["X"] ?? [];
    for (const s of mouth) strokePath(ctx, s);
  }
  ctx.restore();
}

/** Pick the timeline that drives the most rigs: first rig -> matching cues. */
export function cuesForRig(
  timelines: VisemeTimeline[],
  rigId: string | null,
): VisemeCue[] {
  const tl =
    timelines.find((t) => t.rigId && rigId && t.rigId === rigId) ??
    timelines.find((t) => !t.rigId) ??
    timelines[0];
  return tl?.cues ?? [];
}
