"use client";
import { StrokeStyle, StrokeTool } from "@/lib/types";

const SWATCHES = [
  "#111827", "#ffffff", "#ef4444", "#f59e0b", "#22c55e",
  "#3b82f6", "#a855f7", "#ec4899", "#14b8a6", "#78716c",
];

const TOOLS: { id: StrokeTool; label: string }[] = [
  { id: "brush", label: "Brush" },
  { id: "eraser", label: "Eraser" },
  { id: "rect", label: "Rect" },
  { id: "ellipse", label: "Ellipse" },
  { id: "line", label: "Line" },
];

export interface ToolbarProps {
  tool: StrokeTool;
  style: StrokeStyle;
  onion: boolean;
  canUndo: boolean;
  activeLayerVisible: boolean;
  hasRig: boolean;
  onTool: (t: StrokeTool) => void;
  onStyle: (patch: Partial<StrokeStyle>) => void;
  onOnion: (v: boolean) => void;
  onUndo: () => void;
  onClearFrame: () => void;
  onAddCharacter: () => void;
}

export default function Toolbar(props: ToolbarProps) {
  return (
    <div className="toolbar">
      <div className="panel-title">Tools</div>
      <div className="tool-grid">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            className={"tool-btn" + (props.tool === t.id ? " active" : "")}
            onClick={() => props.onTool(t.id)}
            title={t.label}
          >
            {t.id === "brush" ? <BrushIcon /> : null}
            {t.id === "eraser" ? <EraserIcon /> : null}
            {t.id === "rect" ? <RectIcon /> : null}
            {t.id === "ellipse" ? <EllipseIcon /> : null}
            {t.id === "line" ? <LineIcon /> : null}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      <div className="panel-title">Color</div>
      <div className="swatch-grid">
        {SWATCHES.map((c) => (
          <button
            key={c}
            className={"swatch" + (props.style.color === c ? " active" : "")}
            style={{ background: c }}
            onClick={() => props.onStyle({ color: c })}
            title={c}
          />
        ))}
      </div>
      <input
        className="color-input"
        type="color"
        value={props.style.color}
        onChange={(e) => props.onStyle({ color: e.target.value })}
      />

      <div className="panel-title">Size <span className="muted">{props.style.size}px</span></div>
      <input
        type="range"
        min={1}
        max={64}
        value={props.style.size}
        onChange={(e) => props.onStyle({ size: Number(e.target.value) })}
      />

      <div className="panel-title">Opacity <span className="muted">{Math.round(props.style.opacity * 100)}%</span></div>
      <input
        type="range"
        min={5}
        max={100}
        value={Math.round(props.style.opacity * 100)}
        onChange={(e) => props.onStyle({ opacity: Number(e.target.value) / 100 })}
      />

      <div className="panel-title">View</div>
      <label className="check-row">
        <input type="checkbox" checked={props.onion} onChange={(e) => props.onOnion(e.target.checked)} />
        Onion skin
      </label>

      <div className="panel-title">Characters</div>
      <button className="btn wide" onClick={props.onAddCharacter} disabled={!props.activeLayerVisible}>
        Add rico puppet
      </button>
      <div className="hint">
        {props.hasRig
          ? "Puppet ready - generate a Voice timeline to animate its mouth."
          : "Stamps a character with 9 mouth shapes (A-H/X) for lip sync."}
      </div>

      <div className="toolbar-actions">
        <button className="btn" disabled={!props.canUndo} onClick={props.onUndo}>
          Undo
        </button>
        <button
          className="btn danger"
          onClick={props.onClearFrame}
          disabled={!props.activeLayerVisible}
          title="Clear every stroke on the current frame"
        >
          Clear frame
        </button>
      </div>
      {!props.activeLayerVisible && (
        <div className="hint">The active layer is hidden - unhide it to draw.</div>
      )}
    </div>
  );
}

function BrushIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path d="M2 14c2-.5 3-1 4-2l7-7-2-2-7 7c-1 1-1.5 2-2 4z" fill="currentColor" />
    </svg>
  );
}
function EraserIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path d="M9 2l5 5-6 6H5l-3-3z" fill="currentColor" />
    </svg>
  );
}
function RectIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <rect x="2" y="3" width="12" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
function EllipseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <ellipse cx="8" cy="8" rx="6" ry="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
function LineIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path d="M2 14L14 2" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}
