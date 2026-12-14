"use client";
// Projects home: create and open cartoons. Works against the server store
// (Supabase when migrated, else the sandbox demo store shared with MCP).
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { detectMode, getStore, StoreMode } from "@/lib/store";
import { Project } from "@/lib/types";

export default function ProjectsPage() {
  const router = useRouter();
  const [mode, setMode] = useState<StoreMode>("unknown");
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const m = await detectMode(true);
    setMode(m);
    const store = getStore(m);
    try {
      const list = await store.listProjects();
      setProjects(list);
    } catch (e) {
      console.error(e);
      setError("Could not load projects - see console.");
      setProjects([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const store = getStore(await detectMode());
      const bundle = await store.createProject(title || "Untitled cartoon");
      router.push(`/studio/${bundle.project.id}`);
    } catch (e: any) {
      console.error(e);
      setError(String(e?.message ?? e).slice(0, 200));
      setBusy(false);
    }
  };

  const modeBadge =
    mode === "supabase"
      ? "cloud save active"
      : mode === "sandbox"
        ? "demo store (migration pending)"
        : mode === "local"
          ? "offline - browser save"
          : "checking store...";

  return (
    <main className="home">
      <div className="home-hero">
        <h1>
          Rico<span>Craft</span>
        </h1>
        <p className="tagline">
          Draw cartoons frame by frame, add voice lines with automatic lip
          sync, export them - and let AI agents animate via MCP.
        </p>
        <span
          className={"badge " + (mode === "supabase" ? "ok" : mode === "local" ? "warn" : "idle")}
        >
          {modeBadge}
        </span>
      </div>

      <section className="new-project">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="New cartoon title - e.g. The Hungry Robot"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !busy) void create();
          }}
          aria-label="New project title"
        />
        <button className="btn primary" onClick={create} disabled={busy}>
          {busy ? "Creating..." : "Create project"}
        </button>
      </section>
      {error && <div className="banner error">{error}</div>}

      <section className="project-grid">
        {projects === null ? (
          <div className="muted">Loading projects...</div>
        ) : projects.length === 0 ? (
          <div className="card empty">
            <h3>No cartoons yet</h3>
            <p className="muted">
              Create your first project above. You get three layers, a frame
              strip, onion skin, playback, voice lip sync and export.
            </p>
          </div>
        ) : (
          projects.map((p) => (
            <a
              key={p.id}
              className="card project-card"
              href={`/studio/${p.id}`}
            >
              <h3>{p.title}</h3>
              <div className="muted small-note">
                {p.settings.fps} fps · on{" "}
                {p.settings.hold === 1 ? "ones" : p.settings.hold === 2 ? "twos" : "threes"} ·{" "}
                {new Date(p.updatedAt).toLocaleString()}
              </div>
            </a>
          ))
        )}
      </section>

      <section className="mcp-card card">
        <h3>For AI agents: MCP endpoint</h3>
        <p className="muted">
          Point any MCP client at <code>POST /api/mcp</code> (JSON-RPC 2.0,
          Streamable HTTP). The v1 tool catalog:
        </p>
        <div className="mcp-tools">
          {[
            "create_project",
            "get_project_state",
            "add_frame",
            "clear_frame",
            "delete_scene",
            "draw_stroke",
            "add_character",
            "import_audio",
            "generate_voice",
            "apply_lip_sync",
            "export_animation",
          ].map((t) => (
            <code key={t}>{t}</code>
          ))}
        </div>
        <p className="muted small-note">
          Typical flow: create_project → draw_stroke / add_character →
          import_audio → apply_lip_sync → export_animation. Anything an agent
          builds shows up in this project list and can be finished by hand in
          the studio.
        </p>
      </section>
    </main>
  );
}
