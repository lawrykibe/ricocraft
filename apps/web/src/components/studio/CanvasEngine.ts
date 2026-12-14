// CanvasEngine - PixiJS v8 world renderer (Book Ch6/Ch7 conventions).
// World space is fixed 1920x1080; strokes store normalized 0..1 points.
// The engine renders current-frame strokes per layer, optional red/green
// onion skins (+/- hold frames), and a live draft while the user draws.
import { Application, Container, Graphics } from "pixi.js";
import { Layer, Pt, Rig, Stroke, StrokeTool, StrokeStyle, VisemeCue } from "@/lib/types";
import { activeVisemeAt } from "@/lib/domain";

export const WORLD_W = 1920;
export const WORLD_H = 1080;

export interface StrokeDraft {
  tool: StrokeTool;
  style: StrokeStyle;
  points: Pt[];
}

export class CanvasEngine {
  app: Application | null = null;
  stage = new Container();
  private bg = new Graphics();
  private onionPrev = new Graphics();
  private onionNext = new Graphics();
  private layerGfx = new Map<string, Graphics>();
  private draft = new Graphics();
  private strokes: Stroke[] = [];
  private layers: Layer[] = [];
  private rigs: Rig[] = [];
  private visemeCues: VisemeCue[] = [];
  private mediaTime: number | null = null; // playback time for lip sync
  private currentFrame = 0;
  private onion = false;
  private hold = 2;
  private fps = 24;
  private drawing: { tool: StrokeTool; style: StrokeStyle; points: Pt[] } | null =
    null;

  static async create(host: HTMLDivElement): Promise<CanvasEngine> {
    const engine = new CanvasEngine();
    const app = new Application();
    await app.init({
      width: host.clientWidth || 960,
      height: host.clientHeight || 540,
      backgroundColor: "#171a21",
      antialias: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
      canvas: document.createElement("canvas"),
    });
    engine.app = app;
    app.stage.addChild(engine.stage);
    engine.stage.addChild(engine.bg);
    engine.stage.addChild(engine.onionPrev);
    engine.stage.addChild(engine.onionNext);
    engine.stage.addChild(engine.draft);
    host.appendChild(app.canvas);
    app.canvas.style.display = "block";
    engine.fit();
    engine.paintStatic();
    return engine;
  }

  fit(): void {
    if (!this.app) return;
    const parent = this.app.canvas.parentElement;
    if (!parent) return;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.app.renderer.resize(w, h);
    const scale = Math.min(w / WORLD_W, h / WORLD_H);
    this.stage.scale.set(scale);
    this.stage.position.set((w - WORLD_W * scale) / 2, (h - WORLD_H * scale) / 2);
  }

  /** world bounds + white paper */
  private paintStatic(): void {
    this.bg.clear();
    this.bg.rect(0, 0, WORLD_W, WORLD_H).fill({ color: "#ffffff" });
    this.bg
      .rect(0, 0, WORLD_W, WORLD_H)
      .stroke({ width: 2, color: "#39404d", alignment: 0 });
  }

  setScene(strokes: Stroke[], layers: Layer[], hold: number, fps = 24): void {
    this.strokes = strokes;
    this.layers = layers;
    this.hold = hold;
    this.fps = Math.max(1, fps);
    this.syncLayerGraphics();
    this.redraw();
  }

  setCurrentFrame(frame: number): void {
    if (frame !== this.currentFrame) {
      this.currentFrame = frame;
      this.redraw();
    }
  }

  setOnion(on: boolean): void {
    if (on !== this.onion) {
      this.onion = on;
      this.redraw();
    }
  }

  /** Phase 2: rigs (mouth-swap puppets) + the viseme cue list that drives them */
  setRigs(rigs: Rig[], cues: VisemeCue[]): void {
    this.rigs = rigs;
    this.visemeCues = cues;
    this.redraw();
  }

  /** playback clock used for viseme lookup; null = use current frame time */
  setMediaTime(t: number | null): void {
    this.mediaTime = t;
    this.redraw();
  }

  private syncLayerGraphics(): void {
    const alive = new Set(this.layers.map((l) => l.id));
    for (const [id, g] of this.layerGfx) {
      if (!alive.has(id)) {
        g.destroy();
        this.layerGfx.delete(id);
      }
    }
    // keep stage order = z order
    const ordered = [...this.layers].sort((a, b) => a.zIndex - b.zIndex);
    let prevIndex = this.stage.getChildIndex(this.onionNext);
    for (const layer of ordered) {
      let g = this.layerGfx.get(layer.id);
      if (!g) {
        g = new Graphics();
        this.layerGfx.set(layer.id, g);
        this.stage.addChildAt(g, ++prevIndex);
      }
    }
  }

  redraw(): void {
    if (!this.app) return;
    const visible = new Set(
      this.layers.filter((l) => l.visible).map((l) => l.id),
    );
    for (const [id, g] of this.layerGfx) {
      g.clear();
      if (!visible.has(id)) continue;
      for (const s of this.strokes) {
        if (s.layerId === id && s.frameIndex === this.currentFrame) {
          this.drawStroke(g, s);
        }
      }
    }
    this.redrawOnion(this.onionPrev, this.currentFrame - Math.max(1, this.hold), "#ff6b6b", visible);
    this.redrawOnion(this.onionNext, this.currentFrame + Math.max(1, this.hold), "#51cf66", visible);
    this.onionPrev.alpha = this.onion ? 0.28 : 0;
    this.onionNext.alpha = this.onion ? 0.28 : 0;
    this.redrawRigs(visible);
  }

  private redrawRigs(visible: Set<string>): void {
    if (!this.rigs.length) return;
    const t =
      this.mediaTime ?? (this.currentFrame * this.hold) / this.fps;
    for (const rig of this.rigs) {
      const g = this.layerGfx.get(rig.layerId);
      if (!g || !visible.has(rig.layerId)) continue;
      const body = rig.mouths["BODY"] ?? [];
      for (const s of body) this.drawStroke(g, s);
      const v = activeVisemeAt(this.visemeCues, t) ?? "X";
      const mouth = rig.mouths[v] ?? rig.mouths["X"] ?? [];
      for (const s of mouth) this.drawStroke(g, s);
    }
  }

  private redrawOnion(
    g: Graphics,
    frame: number,
    color: string,
    visible: Set<string>,
  ): void {
    g.clear();
    if (!this.onion || frame < 0) return;
    for (const s of this.strokes) {
      if (s.frameIndex === frame && visible.has(s.layerId) && s.tool !== "eraser") {
        this.drawStroke(g, s, color, 1);
      }
    }
  }

  private drawStroke(
    g: Graphics,
    s: Stroke,
    colorOverride?: string,
    alphaOverride?: number,
  ): void {
    const st = s.style;
    // eraser always paints the paper color, onion skins skip it entirely
    const color =
      s.tool === "eraser" && !colorOverride
        ? "#ffffff"
        : (colorOverride ?? st.color);
    const alpha = alphaOverride ?? st.opacity;
    const P = (p: Pt) => ({ x: p.x * WORLD_W, y: p.y * WORLD_H });

    if (s.tool === "rect" || s.tool === "ellipse" || s.tool === "line") {
      const a = P(s.points[0] ?? { x: 0, y: 0 });
      const b = P(s.points[1] ?? a);
      if (s.tool === "rect") {
        g
          .rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y))
          .stroke({ width: st.size, color, alpha, cap: "round", join: "round" });
      } else if (s.tool === "ellipse") {
        g
          .ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2)
          .stroke({ width: st.size, color, alpha, cap: "round", join: "round" });
      } else {
        g
          .moveTo(a.x, a.y)
          .lineTo(b.x, b.y)
          .stroke({ width: st.size, color, alpha, cap: "round", join: "round" });
      }
      return;
    }

    // brush / eraser: smoothed polyline
    if (s.points.length === 0) return;
    if (s.points.length === 1) {
      const p = P(s.points[0]);
      const r = Math.max(0.5, st.size / 2);
      g.circle(p.x, p.y, r).fill({ color, alpha });
      return;
    }
    const pts = s.points.map(P);
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      g.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    g.lineTo(last.x, last.y);
    g.stroke({ width: st.size, color, alpha, cap: "round", join: "round" });
  }

  // ---- live drawing -------------------------------------------------------

  normFromEvent(e: { clientX: number; clientY: number }): Pt {
    if (!this.app) return { x: 0, y: 0 };
    const rect = this.app.canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * this.app.renderer.width;
    const py = ((e.clientY - rect.top) / rect.height) * this.app.renderer.height;
    const wx = (px - this.stage.x) / (this.stage.scale.x || 1);
    const wy = (py - this.stage.y) / (this.stage.scale.y || 1);
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return { x: clamp(wx / WORLD_W), y: clamp(wy / WORLD_H) };
  }

  beginDraw(tool: StrokeTool, style: StrokeStyle, pt: Pt): void {
    this.drawing = {
      tool,
      style: { ...style },
      points: tool === "brush" || tool === "eraser" ? [pt] : [pt, pt],
    };
    this.redrawDraft();
  }

  extendDraw(pt: Pt): void {
    if (!this.drawing) return;
    if (this.drawing.tool === "brush" || this.drawing.tool === "eraser") {
      const last = this.drawing.points[this.drawing.points.length - 1];
      if (Math.abs(last.x - pt.x) + Math.abs(last.y - pt.y) > 0.0015) {
        this.drawing.points.push(pt);
      }
    } else {
      this.drawing.points[1] = pt;
    }
    this.redrawDraft();
  }

  endDraw(): StrokeDraft | null {
    if (!this.drawing) return null;
    const d = this.drawing;
    this.drawing = null;
    this.draft.clear();
    const minPts = d.tool === "brush" || d.tool === "eraser" ? 1 : 2;
    if (d.points.length < minPts) return null;
    return { tool: d.tool, style: d.style, points: d.points };
  }

  private redrawDraft(): void {
    if (!this.drawing || !this.app) return;
    const draftStroke: Stroke = {
      id: "__draft",
      layerId: "",
      frameIndex: this.currentFrame,
      tool: this.drawing.tool,
      style: this.drawing.style,
      points: this.drawing.points,
    };
    this.draft.clear();
    // eraser paints white (paper color) - simple Phase 1 semantics
    const style = { ...this.drawing.style };
    if (this.drawing.tool === "eraser") style.color = "#ffffff";
    this.drawStroke(this.draft, { ...draftStroke, style });
    this.draft.alpha = 1;
  }

  isDrawing(): boolean {
    return this.drawing !== null;
  }

  destroy(): void {
    this.app?.destroy(true, { children: true, texture: true });
    this.app = null;
  }
}
