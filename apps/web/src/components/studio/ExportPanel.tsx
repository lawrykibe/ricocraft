"use client";
// Phase 4 panel: renders export jobs (queued here or via MCP tools) in the
// browser: WebM (MediaRecorder), GIF (gifenc) and PNG sequence (JSZip).
// mp4 stays disabled in v1 - the book's FORMAT_DISABLED error covers it.
import { useEffect, useMemo, useRef, useState } from "react";
import { Store } from "@/lib/store";
import { Bundle, ExportFormat, ExportJob } from "@/lib/types";
import { cuesForRig, renderFrame } from "@/lib/render-frame";

interface Props {
  bundle: Bundle;
  store: Store;
  projectId: string;
  onRefresh: () => Promise<void>;
}

const FORMATS: { id: ExportFormat; label: string; enabled: boolean; hint: string }[] = [
  { id: "webm", label: "WebM video", enabled: true, hint: "VP8/VP9 via MediaRecorder" },
  { id: "gif", label: "GIF", enabled: true, hint: "256-color animated GIF" },
  { id: "png_seq", label: "PNG sequence (zip)", enabled: true, hint: "every frame as a PNG" },
  { id: "mp4", label: "MP4", enabled: false, hint: "needs the server-side ffmpeg worker (v2)" },
];

export default function ExportPanel({ bundle, store, projectId, onRefresh }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<ExportFormat>("webm");
  const [scale, setScale] = useState(1);
  const [progress, setProgress] = useState<Record<string, number>>({});

  const jobs = bundle.exports;
  const runningRef = useRef(false);

  const effFps = useMemo(
    () => bundle.project.settings.fps / Math.max(1, bundle.project.settings.hold),
    [bundle],
  );

  const fail = (label: string, e: unknown) => {
    const msg = String((e as any)?.message ?? e).slice(0, 220);
    console.error(label, e);
    setError(`${label}: ${msg}`);
    setBusy(null);
    runningRef.current = false;
  };

  // ---- canvas plumbing -------------------------------------------------------

  function makeCanvas(scaleFactor: number): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = Math.round(1920 * scaleFactor);
    c.height = Math.round(1080 * scaleFactor);
    return c;
  }

  function renderFrameTo(scaleFactor: number, frame: number, target: HTMLCanvasElement) {
    const ctx = target.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.scale(target.width / 1920, target.height / 1080);
    const rig = bundle.rigs[0];
    renderFrame(ctx, {
      strokes: bundle.strokes,
      layerOrder: [...bundle.layers]
        .sort((a, b) => a.zIndex - b.zIndex)
        .map((l) => ({ id: l.id, visible: l.visible })),
      rigs: bundle.rigs,
      visemeCues: cuesForRig(bundle.visemeTimelines, rig?.id ?? null),
      frame,
      fps: bundle.project.settings.fps,
      hold: bundle.project.settings.hold,
    });
  }

  function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const s = String(r.result);
        resolve(s.slice(s.indexOf(",") + 1));
      };
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  function download(dataBase64: string, mime: string, filename: string) {
    const bytes = Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ---- renderers -------------------------------------------------------------

  async function renderWebm(job: ExportJob) {
    const canvas = makeCanvas(job.scale === 1 ? 1920 / 1920 * 1280 / 1280 * 1 : 1);
    // use a 1280x720-ish canvas for sane bitrates at scale 1, half at 0.5
    canvas.width = Math.round(1280 * job.scale);
    canvas.height = Math.round(720 * job.scale);
    const stream = canvas.captureStream(effFps);
    const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/webm";
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
    });
    rec.start(500);
    const total = bundle.scene.frameCount;
    const stepMs = 1000 / effFps;
    for (let f = 0; f < total; f++) {
      renderFrameTo(job.scale, f, canvas);
      setProgress((p) => ({ ...p, [job.id]: Math.round((f / total) * 90) }));
      await new Promise((r) => setTimeout(r, stepMs));
    }
    await new Promise((r) => setTimeout(r, 300));
    rec.stop();
    const blob = await done;
    return { blob, mime: "video/webm" };
  }

  async function renderGif(job: ExportJob) {
    const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
    const canvas = makeCanvas(job.scale === 1 ? 0.5 : 0.25);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const enc = GIFEncoder();
    const total = bundle.scene.frameCount;
    const delay = Math.max(20, Math.round(1000 / effFps));
    for (let f = 0; f < total; f++) {
      renderFrameTo(canvas.width / 1920, f, canvas);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const palette = quantize(data, 256);
      const indexed = applyPalette(data, palette);
      enc.writeFrame(indexed, canvas.width, canvas.height, { palette, delay });
      setProgress((p) => ({ ...p, [job.id]: Math.round((f / total) * 90) }));
      if (f % 4 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    enc.finish();
    const bytes = enc.bytes();
    return {
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: "image/gif" }),
      mime: "image/gif",
    };
  }

  async function renderPngSeq(job: ExportJob) {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    const canvas = makeCanvas(job.scale);
    const total = bundle.scene.frameCount;
    for (let f = 0; f < total; f++) {
      renderFrameTo(job.scale, f, canvas);
      const blob: Blob = await new Promise((res, rej) =>
        canvas.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), "image/png"),
      );
      zip.file(`frame_${String(f).padStart(4, "0")}.png`, blob);
      setProgress((p) => ({ ...p, [job.id]: Math.round((f / total) * 90) }));
      if (f % 2 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    const blob = await zip.generateAsync({ type: "blob" });
    return { blob, mime: "application/zip" };
  }

  // ---- job runner -------------------------------------------------------------

  const runJob = async (job: ExportJob) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(`Rendering ${job.format}...`);
    setError(null);
    try {
      await store.updateExport(projectId, job.id, { status: "running", progress: 1 });
      const { blob, mime } =
        job.format === "webm"
          ? await renderWebm(job)
          : job.format === "gif"
            ? await renderGif(job)
            : await renderPngSeq(job);
      setBusy("Saving result...");
      setProgress((p) => ({ ...p, [job.id]: 95 }));
      const b64 = await blobToBase64(blob);
      await store.putExportResult(projectId, job.id, { dataBase64: b64, mime });
      setProgress((p) => ({ ...p, [job.id]: 100 }));
      await onRefresh();
      setBusy(null);
      runningRef.current = false;
    } catch (e) {
      await store
        .updateExport(projectId, job.id, {
          status: "error",
          error: String((e as any)?.message ?? e).slice(0, 300),
        })
        .catch(() => undefined);
      await onRefresh().catch(() => undefined);
      fail("render", e);
    }
  };

  // auto-run jobs queued via MCP
  useEffect(() => {
    const queued = jobs.find((j) => j.status === "queued");
    if (queued && !runningRef.current && !busy) {
      void runJob(queued);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  const createAndRender = async () => {
    setError(null);
    try {
      const job = await store.createExport(projectId, bundle.scene.id, {
        format,
        fps: bundle.project.settings.fps,
        scale,
      });
      await onRefresh();
      void runJob(job);
    } catch (e: any) {
      fail("export", e);
    }
  };

  const downloadJob = async (job: ExportJob) => {
    setBusy("Downloading...");
    try {
      const { dataBase64, mime } = await store.getExportResult(projectId, job.id);
      const ext =
        job.format === "png_seq" ? "zip" : job.format === "webm" ? "webm" : "gif";
      download(dataBase64, mime, `${bundle.project.title.replace(/\s+/g, "_")}.${ext}`);
      setBusy(null);
    } catch (e) {
      fail("download", e);
    }
  };

  return (
    <div className="side-panel">
      <div className="panel-title">Export</div>
      {busy && <div className="hint busy">{busy}</div>}
      {error && <div className="hint error">{error}</div>}

      <div className="export-form">
        <label className="field-row">
          Format
          <select value={format} onChange={(e) => setFormat(e.target.value as ExportFormat)}>
            {FORMATS.map((f) => (
              <option key={f.id} value={f.id} disabled={!f.enabled}>
                {f.label}
                {!f.enabled ? " (v2)" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="muted small-note">
          {FORMATS.find((f) => f.id === format)?.hint} · {effFps.toFixed(0)} effective
          fps · {bundle.scene.frameCount} frames
        </div>
        <label className="field-row">
          Scale
          <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
            <option value={1}>100% (1920x1080)</option>
            <option value={0.5}>50% (960x540)</option>
          </select>
        </label>
        <button className="btn primary" onClick={createAndRender} disabled={!!busy}>
          Render now
        </button>
      </div>

      <div className="panel-title">Jobs</div>
      <div className="job-list">
        {jobs.length === 0 && (
          <div className="hint">
            No export jobs. MCP agents can queue jobs with export_animation;
            they render here automatically.
          </div>
        )}
        {jobs.map((j) => (
          <div key={j.id} className="job-row">
            <span className="job-format">{j.format}</span>
            <span className={"badge " + (j.status === "done" ? "ok" : j.status === "error" ? "warn" : "idle")}>
              {j.status}
            </span>
            <div className="job-progress">
              <div
                className="job-progress-fill"
                style={{ width: `${progress[j.id] ?? j.progress}%` }}
              />
            </div>
            {j.status === "done" && (
              <button className="btn small" onClick={() => downloadJob(j)}>
                Download
              </button>
            )}
            {j.status === "queued" && (
              <button className="btn small" onClick={() => void runJob(j)} disabled={!!busy}>
                Render
              </button>
            )}
            {j.error && <span className="hint error">{j.error}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
