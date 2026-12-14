"use client";
import { Bundle } from "@/lib/types";

export interface FramesBarProps {
  bundle: Bundle;
  currentFrame: number;
  playing: boolean;
  onFrame: (f: number) => void;
  onPlay: () => void;
  onAddBlank: () => void;
  onDuplicate: () => void;
  onDeleteLast: () => void;
  onFps: (fps: 12 | 24 | 30) => void;
  onHold: (hold: number) => void;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
      <path d="M4 2l10 6-10 6z" fill="currentColor" />
    </svg>
  );
}
function PauseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
      <path d="M4 2h3v12H4zM9 2h3v12H9z" fill="currentColor" />
    </svg>
  );
}

export default function FramesBar(props: FramesBarProps) {
  const { bundle, currentFrame } = props;
  const frameCount = bundle.scene.frameCount;
  const drawn = new Set(bundle.strokes.map((s) => s.frameIndex));

  const jump = (f: number) => props.onFrame(Math.min(frameCount - 1, Math.max(0, f)));

  return (
    <div className="frames-bar">
      <div className="transport">
        <button className="btn small" onClick={() => jump(0)} title="First frame">
          |&lt;
        </button>
        <button className="btn small" onClick={() => jump(currentFrame - 1)} title="Previous frame">
          &lt;
        </button>
        <button className="btn small primary" onClick={props.onPlay} title="Play / pause (space)">
          {props.playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button className="btn small" onClick={() => jump(currentFrame + 1)} title="Next frame">
          &gt;
        </button>
        <button className="btn small" onClick={() => jump(frameCount - 1)} title="Last frame">
          &gt;|
        </button>
        <span className="frame-counter">
          {currentFrame + 1} / {frameCount}
        </span>
        <label className="mini-label">
          fps
          <select
            value={bundle.project.settings.fps}
            onChange={(e) => props.onFps(Number(e.target.value) as 12 | 24 | 30)}
          >
            <option value={12}>12</option>
            <option value={24}>24</option>
            <option value={30}>30</option>
          </select>
        </label>
        <label className="mini-label">
          step
          <select
            value={bundle.project.settings.hold}
            onChange={(e) => props.onHold(Number(e.target.value))}
          >
            <option value={1}>on ones</option>
            <option value={2}>on twos</option>
            <option value={3}>on threes</option>
          </select>
        </label>
      </div>

      <div className="frame-strip">
        {Array.from({ length: frameCount }, (_, f) => (
          <button
            key={f}
            className={
              "frame-chip" + (f === currentFrame ? " active" : "") +
              (drawn.has(f) ? " drawn" : "")
            }
            onClick={() => jump(f)}
            title={`Frame ${f + 1}${drawn.has(f) ? " (drawn)" : ""}`}
          >
            {f + 1}
          </button>
        ))}
      </div>

      <div className="frame-actions">
        <button className="btn small" onClick={props.onAddBlank} title="Append a blank frame at the end">
          + Blank
        </button>
        <button className="btn small" onClick={props.onDuplicate} title="Duplicate the current frame onto a new frame">
          Duplicate
        </button>
        <button
          className="btn small danger"
          onClick={props.onDeleteLast}
          disabled={frameCount <= 1}
          title="Delete the last frame"
        >
          Delete last
        </button>
      </div>
    </div>
  );
}
