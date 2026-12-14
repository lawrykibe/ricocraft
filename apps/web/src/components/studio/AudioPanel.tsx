"use client";
// Phase 2 panel: record or upload a voice line, see its waveform, generate
// the A-H/X viseme timeline against a rig, and preview lip sync on canvas.
import { useCallback, useEffect, useRef, useState } from "react";
import { Store } from "@/lib/store";
import { AudioTrack, Bundle, Viseme, VisemeCue } from "@/lib/types";
import { activeVisemeAt, frameToSeconds, peaksToCues } from "@/lib/domain";

const VISEME_COLORS: Record<Viseme, string> = {
  A: "#6c757d",
  B: "#8a9299",
  C: "#3b82f6",
  D: "#2563eb",
  E: "#22c55e",
  F: "#16a34a",
  G: "#f59e0b",
  H: "#ef4444",
  X: "#39404d",
};

interface Props {
  bundle: Bundle;
  store: Store;
  projectId: string;
  currentFrame: number;
  onRefresh: () => Promise<void>;
}

type RecordState = "idle" | "recording" | "processing";

export default function AudioPanel({ bundle, store, projectId, currentFrame, onRefresh }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recordState, setRecordState] = useState<RecordState>("idle");
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recordingSecs, setRecordingSecs] = useState(0);

  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<any>(null);

  const tracks = bundle.audioTracks;
  const timelines = bundle.visemeTimelines;
  const rigs = bundle.rigs;
  const activeTrack = tracks.find((t) => t.id === activeTrackId) ?? tracks[0] ?? null;

  // ---- helpers -------------------------------------------------------------

  const fail = (label: string, e: unknown) => {
    const msg = String((e as any)?.message ?? e).slice(0, 220);
    console.error(label, e);
    setError(`${label}: ${msg}`);
    setBusy(null);
  };

  async function blobToPeaks(blob: Blob): Promise<{ peaks: number[]; duration: number }> {
    const buf = await blob.arrayBuffer();
    const AC: typeof AudioContext =
      (window as any).AudioContext || (window as any).webkitAudioContext;
    const ctx = new AC();
    const audio = await ctx.decodeAudioData(buf.slice(0));
    const data = audio.getChannelData(0);
    const bucket = Math.round(audio.sampleRate * 0.01); // 10ms
    const n = Math.floor(data.length / bucket);
    const peaks: number[] = [];
    let max = 0.0001;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      const start = i * bucket;
      const end = Math.min(start + bucket, data.length);
      for (let j = start; j < end; j++) sum += data[j] * data[j];
      const rms = Math.sqrt(sum / Math.max(1, end - start));
      peaks.push(rms);
      if (rms > max) max = rms;
    }
    peaks.push(0);
    await ctx.close();
    return { peaks: peaks.map((p) => Math.min(1, p / max)), duration: audio.duration };
  }

  async function attachAudio(blob: Blob, name: string, mime: string) {
    setBusy("Decoding audio...");
    setError(null);
    try {
      const { peaks, duration } = await blobToPeaks(blob);
      setBusy("Uploading track...");
      const b64 = await blobToBase64(blob);
      const track = await store.addAudio(projectId, bundle.scene.id, {
        name,
        kind: "voice",
        duration,
        peaks,
        dataBase64: b64,
        mime,
      });
      setActiveTrackId(track.id);
      await onRefresh();
      setBusy(null);
    } catch (e) {
      fail("attachAudio", e);
    }
  }

  const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const s = String(r.result);
        resolve(s.slice(s.indexOf(",") + 1));
      };
      r.onerror = reject;
      r.readAsDataURL(blob);
    });

  // ---- recording -----------------------------------------------------------

  const startRecording = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunksRef.current = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => {
        if (e.data.size) chunksRef.current.push(e.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        setRecordState("processing");
        await attachAudio(blob, `Recording ${new Date().toLocaleTimeString()}`, rec.mimeType || "audio/webm");
        setRecordState("idle");
      };
      rec.start(200);
      recRef.current = rec;
      setRecordState("recording");
      setRecordingSecs(0);
      timerRef.current = setInterval(() => setRecordingSecs((s) => s + 1), 1000);
    } catch (e) {
      fail("microphone", e);
    }
  };

  const stopRecording = () => {
    clearInterval(timerRef.current);
    recRef.current?.stop();
    recRef.current = null;
  };

  useEffect(() => () => clearInterval(timerRef.current), []);

  // ---- lip sync ------------------------------------------------------------

  const generateLipSync = async () => {
    if (!activeTrack) return;
    setBusy("Generating visemes...");
    setError(null);
    try {
      const cues = peaksToCues(activeTrack.peaks, {
        fps: bundle.project.settings.fps,
        hold: bundle.project.settings.hold,
        offsetSeconds: activeTrack.offsetSeconds,
        sensitivity: 0.5,
        duration: activeTrack.duration,
      });
      const rig = rigs[0]; // first rig drives the mouth swap
      await store.setVisemeTimeline(projectId, {
        trackId: activeTrack.id,
        rigId: rig?.id ?? null,
        cues,
        generator: "ricocraft-energy-v1",
      });
      await onRefresh();
      setBusy(null);
    } catch (e) {
      fail("lip sync", e);
    }
  };

  // ---- preview -------------------------------------------------------------

  const loadPreview = useCallback(async () => {
    if (!activeTrack) return;
    setBusy("Loading audio...");
    try {
      const { dataBase64, mime } = await store.getAudio(projectId, activeTrack.id);
      const bytes = Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setPreviewUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return url;
      });
      setBusy(null);
    } catch (e) {
      fail("preview", e);
    }
  }, [activeTrack, projectId, store]);

  const deleteTrack = async (t: AudioTrack) => {
    if (!window.confirm(`Delete "${t.name}" and its viseme timeline?`)) return;
    setBusy("Deleting...");
    try {
      await store.deleteAudio(projectId, t.id);
      if (activeTrackId === t.id) setActiveTrackId(null);
      await onRefresh();
      setBusy(null);
    } catch (e) {
      fail("deleteTrack", e);
    }
  };

  // ---- render ---------------------------------------------------------------

  const activeCues: VisemeCue[] = activeTrack
    ? (timelines.find((t) => t.trackId === activeTrack.id)?.cues ?? [])
    : [];
  const playheadSec = frameToSeconds(
    currentFrame,
    bundle.project.settings.fps,
    bundle.project.settings.hold,
  );
  const currentViseme = activeCues.length ? activeVisemeAt(activeCues, playheadSec) : null;

  return (
    <div className="side-panel">
      <div className="panel-title">Voice & lip sync</div>
      {busy && <div className="hint busy">{busy}</div>}
      {error && <div className="hint error">{error}</div>}

      <div className="audio-actions">
        {recordState === "recording" ? (
          <button className="btn danger" onClick={stopRecording}>
            Stop ({recordingSecs}s)
          </button>
        ) : (
          <button
            className="btn"
            disabled={recordState === "processing" || !!busy}
            onClick={startRecording}
          >
            Record line
          </button>
        )}
        <label className={"btn file-btn" + (busy ? " disabled" : "")}>
          Upload audio
          <input
            type="file"
            accept="audio/*"
            hidden
            disabled={!!busy || recordState === "recording"}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void attachAudio(f, f.name.slice(0, 110), f.type || "audio/webm");
            }}
          />
        </label>
      </div>

      <div className="track-list">
        {tracks.length === 0 && (
          <div className="hint">
            No audio yet. Record a voice line or upload one, then generate lip
            sync against your rig.
          </div>
        )}
        {tracks.map((t) => (
          <div
            key={t.id}
            className={"track-row" + (activeTrack?.id === t.id ? " active" : "")}
            onClick={() => setActiveTrackId(t.id)}
          >
            <span className="track-name">{t.name}</span>
            <span className="muted small-note">
              {t.duration.toFixed(1)}s · {t.kind}
              {t.peaks ? " · peaks" : ""}
            </span>
            <button
              className="btn small ghost"
              title="Delete track"
              onClick={(e) => {
                e.stopPropagation();
                void deleteTrack(t);
              }}
            >
              x
            </button>
          </div>
        ))}
      </div>

      {activeTrack && (
        <div className="track-detail">
          <div className="waveform">
            {(activeTrack.peaks ?? []).map((p, i) => (
              <div
                key={i}
                className="wave-bar"
                style={{
                  height: `${Math.max(2, p * 100)}%`,
                  opacity:
                    (i * 0.01) >= playheadSec - activeTrack.offsetSeconds ? 0.45 : 1,
                }}
              />
            ))}
          </div>

          {activeCues.length > 0 && (
            <>
              <div className="cue-strip">
                {activeCues.map((c, i) => {
                  const dur = activeTrack.duration || 1;
                  return (
                    <div
                      key={i}
                      className="cue-block"
                      style={{
                        left: `${((c.start - activeTrack.offsetSeconds) / dur) * 100}%`,
                        width: `${Math.max(1, ((c.end - c.start) / dur) * 100)}%`,
                        background: VISEME_COLORS[c.value] ?? "#888",
                      }}
                      title={`${c.value} @ ${c.start}s`}
                    >
                      {c.end - c.start > 0.12 ? c.value : ""}
                    </div>
                  );
                })}
              </div>
              <div className="muted small-note">
                playhead: {playheadSec.toFixed(2)}s · viseme{" "}
                <b>{currentViseme ?? "X"}</b>
              </div>
            </>
          )}

          <div className="audio-actions">
            <button className="btn" onClick={generateLipSync} disabled={!!busy}>
              {activeCues.length ? "Regenerate lip sync" : "Generate lip sync"}
            </button>
            {previewUrl && <audio controls src={previewUrl} className="audio-preview" />}
            {!previewUrl && (
              <button className="btn ghost" onClick={loadPreview} disabled={!!busy}>
                Load preview
              </button>
            )}
          </div>
          {!rigs.length && (
            <div className="hint">
              Add a character first (Tools panel) so the visemes have a mouth to
              animate.
            </div>
          )}
        </div>
      )}

      {rigs.length > 0 && (
        <div className="panel-title">Characters</div>
      )}
      {rigs.map((r) => (
        <div key={r.id} className="track-row">
          <span className="track-name">rico puppet</span>
          <span className="muted small-note">
            @ {r.anchor.x.toFixed(2)}, {r.anchor.y.toFixed(2)} · scale{" "}
            {r.anchor.scale}
          </span>
          <button
            className="btn small ghost"
            onClick={async () => {
              await store.deleteRig(projectId, r.id);
              await onRefresh();
            }}
          >
            x
          </button>
        </div>
      ))}
    </div>
  );
}
