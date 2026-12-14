"use client";
import { Bundle, Layer } from "@/lib/types";

export interface LayersPanelProps {
  bundle: Bundle;
  activeLayerId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onToggleVisible: (l: Layer) => void;
  onRename: (l: Layer) => void;
  onDelete: (l: Layer) => void;
  onMove: (l: Layer, dir: -1 | 1) => void;
}

export default function LayersPanel(props: LayersPanelProps) {
  const ordered = [...props.bundle.layers].sort((a, b) => b.zIndex - a.zIndex);
  const strokesPerLayer = new Map<string, number>();
  for (const s of props.bundle.strokes) {
    strokesPerLayer.set(s.layerId, (strokesPerLayer.get(s.layerId) ?? 0) + 1);
  }

  return (
    <div className="layers-panel">
      <div className="panel-title">
        Layers
        <button className="btn small" onClick={props.onAdd} title="Add layer">
          + Add
        </button>
      </div>
      <div className="layer-list">
        {ordered.map((l) => (
          <div
            key={l.id}
            className={
              "layer-row" + (l.id === props.activeLayerId ? " active" : "") +
              (l.visible ? "" : " hidden-layer")
            }
            onClick={() => props.onSelect(l.id)}
          >
            <button
              className="icon-btn"
              title={l.visible ? "Hide layer" : "Show layer"}
              onClick={(e) => {
                e.stopPropagation();
                props.onToggleVisible(l);
              }}
            >
              {l.visible ? <EyeIcon /> : <EyeOffIcon />}
            </button>
            <span className="layer-name" onDoubleClick={() => props.onRename(l)}>
              {l.name}
              <span className="muted small-note">
                {" "}
                {strokesPerLayer.get(l.id) ?? 0}
              </span>
            </span>
            <span className="layer-actions">
              <button
                className="icon-btn"
                title="Move up"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onMove(l, 1);
                }}
              >
                <UpIcon />
              </button>
              <button
                className="icon-btn"
                title="Move down"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onMove(l, -1);
                }}
              >
                <DownIcon />
              </button>
              <button
                className="icon-btn"
                title="Rename (or double-click the name)"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onRename(l);
                }}
              >
                <PencilIcon />
              </button>
              <button
                className="icon-btn danger"
                title="Delete layer and its strokes"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onDelete(l);
                }}
              >
                <TrashIcon />
              </button>
            </span>
          </div>
        ))}
      </div>
      <div className="hint">Double-click a name to rename. Top of list is frontmost.</div>
    </div>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
      <path d="M8 3C4 3 1.5 8 1.5 8S4 13 8 13s6.5-5 6.5-5S12 3 8 3zm0 7.5A2.5 2.5 0 118 5.5a2.5 2.5 0 010 5z" fill="currentColor" />
    </svg>
  );
}
function EyeOffIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
      <path d="M8 3C4 3 1.5 8 1.5 8s1 1.7 2.7 3.1L2 13.2l1 1L14.2 3l-1-1-2 2A9.4 9.4 0 008 3zm4.8 3.1A17 17 0 0114.5 8S12 13 8 13c-.7 0-1.3-.1-1.9-.3l1.5-1.5A2.5 2.5 0 0010.5 8l2.3-2.3z" fill="currentColor" />
    </svg>
  );
}
function UpIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path d="M8 3l5 6H3z" fill="currentColor" />
    </svg>
  );
}
function DownIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path d="M8 13L3 7h10z" fill="currentColor" />
    </svg>
  );
}
function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path d="M2 12.5c1.5-.3 2.3-.8 3-1.5l7-7-1.5-1.5-7 7c-.7.7-1.2 1.5-1.5 3z" fill="currentColor" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path d="M3 4h10l-1 11H4L3 4zm3-2h4l.5 1.5h-5L6 2z" fill="currentColor" />
    </svg>
  );
}
