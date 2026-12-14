"use client";
// Phase 1 studio slice: draw, layers, frames, onion skin, playback,
// persistence via the store adapter (Supabase when migrated, else local).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CanvasEngine } from "./CanvasEngine";
import Toolbar from "./Toolbar";
import LayersPanel from "./LayersPanel";
import FramesBar from "./FramesBar";
import {
  detectMode,
  downgradeToLocal,
  getStore,
  makeStroke,
  ModeDowngradedError,
  Store,
  StoreMode,
} from "@/lib/store";
import { localStore } from "@/lib/local-store";
import { Bundle, Layer, Stroke, StrokeStyle, StrokeTool } from "@/lib/types";

type UndoOp =
  | { kind: "add"; ids: string[] }
  | { kind: "clear"; strokes: Stroke[] };

type SaveState = "idle" | "saving" | "saved" | "error";

export default function Studio({ projectId }: { projectId: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<CanvasEngine | null>(null);
  const undoRef = useRef<UndoOp[]>([]);
  const bundleRef = useRef<Bundle | null>(null);
  const storeRef = useRef<Store | null>(null);

  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [mode, setMode] = useState<StoreMode>("unknown");
  const [fatal, setFatal] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>("idle");

  const [tool, setTool] = useState<StrokeTool>("brush");
  const [style, setStyle] = useState<StrokeStyle>({
    color: "#111827",
    size: 6,
    opacity: 1,
  });
  const [currentFrame, setCurrentFrame] = useState(0);
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
  const [onion, setOnion] = useState(true);
  const [playing, setPlaying] = useState(false);

  // keep latest values reachable inside pointer/keyboard handlers
  const live = useRef({
    tool,
    style,
    currentFrame,
    activeLayerId,
    playing,
    onion,
  });
  live.current = { tool, style, currentFrame, activeLayerId, playing, onion };

  const run = useCallback(
    async (label: string, fn: () => Promise<void>) => {
      setSave("saving");
      try {
        await fn();
        setSave("saved");
      } catch (e: any) {
        if (e instanceof ModeDowngradedError || e?.name === "ModeDowngraded") {
          await downgradeToLocal(bundleRef.current ?? undefined);
          storeRef.current = getStore("local");
          setMode("local");
          setBanner(
            "Cloud database unavailable - switched to local browser save.",
          );
          try {
            await fn();
            setSave("saved");
            return;
          } catch {
            /* fall through to error */
          }
        }
        console.error(label, e);
        setSave("error");
      }
    },
    [],
  );

  // ---- initial load ------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const m = await detectMode(true);
      if (cancelled) return;
      setMode(m);
      const store = getStore(m);
      storeRef.current = store;
      const loaded = await store.getBundle(projectId).catch(() => null);
      if (cancelled) return;
      if (!loaded) {
        setFatal("not-found");
        return;
      }
      bundleRef.current = loaded;
      setBundle(loaded);
      const top = [...loaded.layers].sort((a, b) => b.zIndex - a.zIndex)[0];
      if (top) setActiveLayerId(top.id);
      if (m === "local") {
        setBanner(
          "Supabase tables are not created yet, so this project saves to your browser. Run supabase/migrations/0001_init.sql in the Supabase SQL editor to enable cloud save.",
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // ---- engine lifecycle --------------------------------------------------
  // The canvas host only exists once the bundle has loaded, so engine creation
  // is keyed on bundle availability (ref attaches during that same commit).
  const hasBundle = bundle !== null;
  useEffect(() => {
    if (!hasBundle) return;
    let cancelled = false;
    const onResize = () => engineRef.current?.fit();
    (async () => {
      if (!hostRef.current) return;
      const engine = await CanvasEngine.create(hostRef.current);
      if (cancelled) {
        engine.destroy();
        return;
      }
      engineRef.current = engine;
      const b = bundleRef.current;
      if (b) {
        engine.setScene(b.strokes, b.layers, b.project.settings.hold);
        engine.setCurrentFrame(live.current.currentFrame);
        engine.setOnion(live.current.onion && !live.current.playing);
      }
      window.addEventListener("resize", onResize);
    })();
    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      engineRef.current?.destroy();
      engineRef.current = null;
    };
  }, [hasBundle]);

  // sync engine scene
  useEffect(() => {
    const e = engineRef.current;
    if (e && bundle) {
      e.setScene(bundle.strokes, bundle.layers, bundle.project.settings.hold);
      e.setCurrentFrame(currentFrame);
      e.setOnion(onion && !playing);
    }
  }, [bundle, currentFrame, onion, playing]);

  // ---- playback ----------------------------------------------------------
  useEffect(() => {
    if (!playing || !bundle) return;
    const { fps, hold } = bundle.project.settings;
    const stepMs = 1000 / (fps / Math.max(1, hold));
    const t = setInterval(() => {
      setCurrentFrame((f) => (f + 1) % (bundle.scene.frameCount || 1));
    }, stepMs);
    return () => clearInterval(t);
  }, [playing, bundle]);

  // ---- keyboard ----------------------------------------------------------
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        doUndo();
        return;
      }
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) {
        return;
      }
      if (ev.code === "Space") {
        ev.preventDefault();
        setPlaying((p) => !p);
      } else if (ev.key === "ArrowLeft") {
        setCurrentFrame((f) => Math.max(0, f - 1));
      } else if (ev.key === "ArrowRight") {
        setCurrentFrame((f) => Math.min((bundleRef.current?.scene.frameCount ?? 1) - 1, f + 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- drawing -----------------------------------------------------------
  const onPointerDown = (e: React.PointerEvent) => {
    const engine = engineRef.current;
    const store = storeRef.current;
    const st = live.current;
    if (!engine || !store || st.playing || !bundleRef.current) return;
    if (e.button !== 0) return;
    const layer = bundleRef.current.layers.find((l) => l.id === st.activeLayerId);
    if (!layer || !layer.visible) return;
    engine.beginDraw(st.tool, st.style, engine.normFromEvent(e));
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const engine = engineRef.current;
    if (!engine || !engine.isDrawing()) return;
    engine.extendDraw(engine.normFromEvent(e));
  };

  const onPointerUp = () => {
    const engine = engineRef.current;
    const store = storeRef.current;
    const st = live.current;
    if (!engine || !store) return;
    const draft = engine.endDraw();
    if (!draft || !bundleRef.current) return;
    const s = makeStroke(
      st.activeLayerId ?? "",
      st.currentFrame,
      draft.tool,
      draft.style,
      draft.points,
    );
    // optimistic local echo, then canonical replace
    const tempId = s.id;
    const b = bundleRef.current;
    b.strokes.push(s);
    setBundle({ ...b });
    void run("addStrokes", async () => {
      const added = await store.addStrokes(projectId, [s]);
      const bb = bundleRef.current;
      if (bb) {
        bb.strokes = bb.strokes.map((k) => (k.id === tempId ? added[0] : k));
        bundleRef.current = bb;
        setBundle({ ...bb });
      }
      undoRef.current.push({ kind: "add", ids: [added[0]?.id ?? tempId] });
    });
  };

  const doUndo = () => {
    const op = undoRef.current.pop();
    if (!op) return;
    void run("undo", async () => {
      const b = bundleRef.current;
      if (!b) return;
      if (op.kind === "add") {
        await storeRef.current?.deleteStrokes(b.project.id, op.ids);
        const kill = new Set(op.ids);
        b.strokes = b.strokes.filter((s) => !kill.has(s.id));
      } else {
        const restored = await storeRef.current!.addStrokes(b.project.id, op.strokes);
        b.strokes.push(...restored);
      }
      bundleRef.current = b;
      setBundle({ ...b });
    });
  };

  // ---- layer ops ---------------------------------------------------------
  const addLayer = () => {
    const b = bundleRef.current;
    if (!b || !storeRef.current) return;
    void run("addLayer", async () => {
      const maxZ = Math.max(...b.layers.map((l) => l.zIndex), 0);
      const layer = await storeRef.current!.createLayer(
        b.project.id,
        `Layer ${b.layers.length + 1}`,
        maxZ + 1,
      );
      b.layers.push(layer);
      bundleRef.current = b;
      setBundle({ ...b });
      setActiveLayerId(layer.id);
    });
  };

  const toggleVisible = (l: Layer) => {
    const b = bundleRef.current;
    if (!b) return;
    l.visible = !l.visible;
    setBundle({ ...b });
    void storeRef.current?.updateLayer(b.project.id, l.id, { visible: l.visible });
  };

  const renameLayer = (l: Layer) => {
    const name = window.prompt("Layer name", l.name);
    if (!name || !name.trim()) return;
    const b = bundleRef.current;
    if (!b) return;
    l.name = name.trim().slice(0, 60);
    setBundle({ ...b });
    void storeRef.current?.updateLayer(b.project.id, l.id, { name: l.name });
  };

  const deleteLayer = (l: Layer) => {
    const b = bundleRef.current;
    if (!b) return;
    if (!window.confirm(`Delete "${l.name}" and everything drawn on it?`)) return;
    void run("deleteLayer", async () => {
      await storeRef.current!.deleteLayer(b.project.id, l.id);
      b.layers = b.layers.filter((x) => x.id !== l.id);
      b.strokes = b.strokes.filter((s) => s.layerId !== l.id);
      bundleRef.current = b;
      setBundle({ ...b });
      if (live.current.activeLayerId === l.id) {
        const top = [...b.layers].sort((a, c) => c.zIndex - a.zIndex)[0];
        setActiveLayerId(top?.id ?? null);
      }
    });
  };

  const moveLayer = (l: Layer, dir: -1 | 1) => {
    const b = bundleRef.current;
    if (!b) return;
    const other = b.layers.find((x) => x.zIndex === l.zIndex + dir);
    if (!other) return;
    const lz = l.zIndex;
    l.zIndex = other.zIndex;
    other.zIndex = lz;
    setBundle({ ...b });
    void storeRef.current?.updateLayer(b.project.id, l.id, { zIndex: l.zIndex });
    void storeRef.current?.updateLayer(b.project.id, other.id, { zIndex: other.zIndex });
  };

  // ---- frame ops ---------------------------------------------------------
  const addBlank = () => {
    const b = bundleRef.current;
    if (!b) return;
    void run("addBlank", async () => {
      const n = b.scene.frameCount + 1;
      await storeRef.current!.setSceneFrames(b.project.id, b.scene.id, n);
      b.scene.frameCount = n;
      bundleRef.current = b;
      setBundle({ ...b });
      setCurrentFrame(n - 1);
    });
  };

  const duplicateFrame = () => {
    const b = bundleRef.current;
    if (!b) return;
    void run("duplicate", async () => {
      const copies = await storeRef.current!.duplicateFrame(
        b.project.id,
        b.scene.id,
        live.current.currentFrame,
      );
      const target = copies[0]?.frameIndex ?? b.scene.frameCount;
      b.strokes.push(...copies);
      b.scene.frameCount = target + 1;
      bundleRef.current = b;
      setBundle({ ...b });
      setCurrentFrame(target);
    });
  };

  const deleteLast = () => {
    const b = bundleRef.current;
    if (!b) return;
    if (b.scene.frameCount <= 1) return;
    void run("deleteLast", async () => {
      const n = b.scene.frameCount - 1;
      await storeRef.current!.setSceneFrames(b.project.id, b.scene.id, n);
      b.scene.frameCount = n;
      b.strokes = b.strokes.filter((s) => s.frameIndex < n);
      bundleRef.current = b;
      setBundle({ ...b });
      setCurrentFrame(Math.min(live.current.currentFrame, n - 1));
    });
  };

  const clearFrame = () => {
    const b = bundleRef.current;
    if (!b) return;
    void run("clearFrame", async () => {
      const removed = await storeRef.current!.clearFrame(
        b.project.id,
        b.scene.id,
        live.current.currentFrame,
      );
      if (removed.length) {
        b.strokes = b.strokes.filter(
          (s) => !(s.frameIndex === live.current.currentFrame),
        );
        bundleRef.current = b;
        setBundle({ ...b });
        undoRef.current.push({ kind: "clear", strokes: removed });
      }
    });
  };

  const setFps = (fps: 12 | 24 | 30) => {
    const b = bundleRef.current;
    if (!b) return;
    b.project.settings.fps = fps;
    bundleRef.current = b;
    setBundle({ ...b });
  };

  const setHold = (hold: number) => {
    const b = bundleRef.current;
    if (!b) return;
    b.project.settings.hold = Math.min(3, Math.max(1, hold));
    bundleRef.current = b;
    setBundle({ ...b });
  };

  const renameProject = (title: string) => {
    const b = bundleRef.current;
    if (!b) return;
    b.project.title = title.slice(0, 120);
    bundleRef.current = b;
    setBundle({ ...b });
    void localModeTitleFix(b.project.id, title);
  };

  // title persistence: local bundles save whole bundle; supabase uses RPC op
  async function localModeTitleFix(projectId: string, title: string) {
    const store = storeRef.current;
    if (!store) return;
    if (store.mode() === "local") {
      const b = await localStore.getBundle(projectId);
      if (b) {
        b.project.title = title.slice(0, 120);
        await localStore.saveBundle(b);
      }
    }
    // Supabase title persistence arrives with the P1 polish batch.
  }

  const visibleLayers = useMemo(
    () => bundle?.layers.filter((l) => l.visible) ?? [],
    [bundle],
  );

  // ---- render ------------------------------------------------------------
  if (fatal === "not-found") {
    return (
      <div className="page-center">
        <div className="card">
          <h2>Project not found</h2>
          <p className="muted">
            It may live in another browser (local mode) or was deleted.
          </p>
          <Link className="btn primary" href="/">
            Back to projects
          </Link>
        </div>
      </div>
    );
  }

  if (!bundle) {
    return <div className="page-center muted">Loading studio...</div>;
  }

  const activeLayerVisible =
    bundle.layers.find((l) => l.id === activeLayerId)?.visible ?? false;

  return (
    <div className="studio-root">
      <header className="topbar">
        <Link className="btn small" href="/">
          Projects
        </Link>
        <input
          className="title-input"
          value={bundle.project.title}
          onChange={(e) => renameProject(e.target.value)}
          aria-label="Project title"
        />
        <span
          className={"badge " + (mode === "supabase" ? "ok" : mode === "local" ? "warn" : "idle")}
          title={
            mode === "supabase"
              ? "Saving to Supabase"
              : "Saving to this browser (local mode)"
          }
        >
          {mode === "supabase" ? "cloud" : mode === "local" ? "local" : "..."}
        </span>
        <span className={"save-pill " + save}>
          {save === "saving"
            ? "Saving..."
            : save === "saved"
              ? "Saved"
              : save === "error"
                ? "Save failed"
                : ""}
        </span>
      </header>

      {banner && (
        <div className="banner">
          <span>{banner}</span>
          <button
            className="btn small"
            onClick={async () => {
              const m = await detectMode(true);
              if (m === "supabase") {
                setMode("supabase");
                storeRef.current = getStore("supabase");
                setBanner(null);
                window.location.reload();
              } else {
                setBanner("Still not migrated - run 0001_init.sql in the Supabase SQL editor.");
              }
            }}
          >
            Re-check
          </button>
          <button className="btn small ghost" onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="studio-main">
        <Toolbar
          tool={tool}
          style={style}
          onion={onion}
          canUndo={undoRef.current.length > 0}
          activeLayerVisible={activeLayerVisible}
          onTool={setTool}
          onStyle={(patch) => setStyle((s) => ({ ...s, ...patch }))}
          onOnion={setOnion}
          onUndo={doUndo}
          onClearFrame={clearFrame}
        />

        <div
          className="canvas-wrap"
          ref={hostRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
          style={{ touchAction: "none" }}
        >
          <div className="frame-overlay">
            frame {currentFrame + 1}
            {visibleLayers.length === 0 ? " - no visible layers" : ""}
          </div>
        </div>

        <LayersPanel
          bundle={bundle}
          activeLayerId={activeLayerId}
          onSelect={setActiveLayerId}
          onAdd={addLayer}
          onToggleVisible={toggleVisible}
          onRename={renameLayer}
          onDelete={deleteLayer}
          onMove={moveLayer}
        />
      </div>

      <FramesBar
        bundle={bundle}
        currentFrame={currentFrame}
        playing={playing}
        onFrame={setCurrentFrame}
        onPlay={() => setPlaying((p) => !p)}
        onAddBlank={addBlank}
        onDuplicate={duplicateFrame}
        onDeleteLast={deleteLast}
        onFps={setFps}
        onHold={setHold}
      />
    </div>
  );
}
