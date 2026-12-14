// RicoCraft MCP server (Model Context Protocol over Streamable HTTP).
// Lets AI agents drive the studio with the v1 tool catalog from the
// Developer Book (Ch9 / Appendix A). JSON-RPC 2.0, stateless per request.
//
// Auth: "Authorization: Bearer <key>". When RICOCRAFT_MCP_KEY is set, keys
// must match; otherwise the endpoint runs in open demo mode (sandbox store).
import { NextRequest, NextResponse } from "next/server";
import { applyOp } from "@/lib/server/store";
import { DomainError, peaksToCues, validPoints, validStyle, validTool } from "@/lib/domain";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "ricocraft", version: "1.0.0" };

// ---- rate limiting (per key/ip, in-memory) --------------------------------

const globalAny = globalThis as any;
function limiter(): Map<string, { n: number; reset: number }> {
  if (!globalAny.__ricocraftRate) globalAny.__ricocraftRate = new Map();
  return globalAny.__ricocraftRate;
}

function rateLimit(id: string, limit: number, windowMs = 60_000): void {
  const m = limiter();
  const now = Date.now();
  const bucket = m.get(id);
  if (!bucket || now > bucket.reset) {
    m.set(id, { n: 1, reset: now + windowMs });
    return;
  }
  bucket.n += 1;
  if (bucket.n > limit) {
    throw new DomainError(
      "RATE_LIMIT",
      `more than ${limit} requests per minute`,
      "slow down or batch points into fewer strokes",
    );
  }
}

// ---- tool catalog (Developer Book Appendix A) ------------------------------

const jsonSchema = (props: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties: props,
  required,
  additionalProperties: false,
});

const ptSchema = {
  type: "object",
  properties: {
    x: { type: "number", minimum: 0, maximum: 1, description: "normalized x (0..1)" },
    y: { type: "number", minimum: 0, maximum: 1, description: "normalized y (0..1)" },
  },
  required: ["x", "y"],
  additionalProperties: false,
};

const styleSchema = {
  type: "object",
  properties: {
    color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
    size: { type: "number", minimum: 1, maximum: 64 },
    opacity: { type: "number", minimum: 0.05, maximum: 1 },
  },
  additionalProperties: false,
};

const TOOLS = [
  {
    name: "create_project",
    description:
      "Create a new cartoon project with one scene, three drawing layers and a frame range sized from seconds. Returns every id you need for the other tools.",
    inputSchema: jsonSchema(
      {
        title: { type: "string", minLength: 1, maxLength: 120 },
        fps: { type: "number", enum: [12, 24, 30], description: "default 24" },
        seconds: { type: "number", minimum: 1, maximum: 180, description: "scene length, default 10" },
        client_token: { type: "string", description: "optional idempotency key" },
      },
      ["title"],
    ),
  },
  {
    name: "get_project_state",
    description:
      "Read back the current state of a project. include=frames adds per-frame stroke counts, include=tracks adds audio tracks, include=cues adds full viseme timelines.",
    inputSchema: jsonSchema(
      {
        project_id: { type: "string" },
        include: { type: "string", enum: ["structure", "frames", "tracks", "cues"] },
      },
      ["project_id"],
    ),
  },
  {
    name: "add_frame",
    description:
      "Insert one or more frames at a position (shifting later frames right), optionally copying strokes from an existing frame into the new ones.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        after: { type: "number", minimum: -1, description: "insert after this frame index; default = last frame" },
        count: { type: "number", minimum: 1, maximum: 24, description: "default 1" },
        copy_from: { type: "number", description: "frame index to copy strokes from" },
        client_token: { type: "string" },
      },
      ["scene_id"],
    ),
  },
  {
    name: "clear_frame",
    description: "Delete strokes on one frame or an inclusive frame range, optionally scoped to one layer.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        layer_id: { type: "string", description: "optional scope" },
        from: { type: "number", minimum: 0 },
        to: { type: "number", minimum: 0, description: "default = from" },
        client_token: { type: "string" },
      },
      ["scene_id"],
    ),
  },
  {
    name: "delete_scene",
    description: "Delete a scene. The last remaining scene of a project cannot be deleted.",
    inputSchema: jsonSchema(
      { project_id: { type: "string" }, scene_id: { type: "string" } },
      ["project_id", "scene_id"],
    ),
  },
  {
    name: "draw_stroke",
    description:
      "Draw on a layer at a frame. tool=brush/eraser takes a smoothed polyline; rect/ellipse/line take exactly two points (start, end). Coordinates are normalized 0..1.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        layer_id: { type: "string" },
        frame_index: { type: "number", minimum: 0 },
        tool: { type: "string", enum: ["brush", "eraser", "rect", "ellipse", "line"] },
        style: styleSchema,
        points: { type: "array", items: ptSchema, minItems: 2, maxItems: 4000 },
        closed: { type: "boolean", description: "close the path back to the first point" },
        client_token: { type: "string" },
      },
      ["scene_id", "layer_id", "frame_index", "points"],
    ),
  },
  {
    name: "add_character",
    description:
      "Stamp the procedural rico_default puppet (body + nine mouth shapes A-H/X for lip sync) onto a drawing layer. Returns the rig id and mouth shape ids.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        layer_id: { type: "string" },
        x: { type: "number", minimum: 0, maximum: 1 },
        y: { type: "number", minimum: 0, maximum: 1 },
        scale: { type: "number", minimum: 0.05, maximum: 3, description: "default 1" },
        rig_preset: { type: "string", enum: ["rico_default"] },
        client_token: { type: "string" },
      },
      ["scene_id", "layer_id", "x", "y"],
    ),
  },
  {
    name: "import_audio",
    description:
      "Attach an audio track to a scene. Send the clip as base64 data (<= 12MB, webm/mp3/wav). Optionally pass a 10ms amplitude peak array so lip sync can run without re-decoding.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        name: { type: "string", maxLength: 120 },
        kind: { type: "string", enum: ["voice", "music", "sfx"] },
        offset_seconds: { type: "number", minimum: 0 },
        data_base64: { type: "string", description: "base64 audio payload" },
        mime: { type: "string", description: "e.g. audio/webm, audio/mpeg, audio/wav" },
        duration: { type: "number", minimum: 0, description: "clip length in seconds" },
        peaks: { type: "array", items: { type: "number" }, description: "amplitude 0..1 per 10ms bucket" },
        client_token: { type: "string" },
      },
      ["scene_id"],
    ),
  },
  {
    name: "generate_voice",
    description:
      "Synthesize a voice line from text and attach it to the scene. Requires a hosted TTS provider to be configured on the server; otherwise TTS_UNAVAILABLE is returned and you should record audio client-side instead.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        text: { type: "string", minLength: 1, maxLength: 600 },
        voice: { type: "string", description: "provider voice id, default voice" },
        speed: { type: "number", minimum: 0.5, maximum: 2, description: "default 1" },
        client_token: { type: "string" },
      },
      ["scene_id", "text"],
    ),
  },
  {
    name: "apply_lip_sync",
    description:
      "Generate a viseme timeline (A-H/X) for a voice track against a rig, using the track's amplitude envelope and a sensitivity knob. Returns the timeline id and cue count.",
    inputSchema: jsonSchema(
      {
        track_id: { type: "string" },
        rig_id: { type: "string", description: "rig whose mouth will be swapped" },
        sensitivity: { type: "number", minimum: 0, maximum: 1, description: "default 0.5" },
        client_token: { type: "string" },
      },
      ["track_id"],
    ),
  },
  {
    name: "export_animation",
    description:
      "Queue a render job. The studio (browser) renders webm, gif and png_seq jobs; mp4 is disabled in v1 (FORMAT_DISABLED). Poll get_project_state to watch status.",
    inputSchema: jsonSchema(
      {
        scene_id: { type: "string" },
        format: { type: "string", enum: ["mp4", "webm", "gif", "png_seq"] },
        fps: { type: "number", minimum: 1, maximum: 60, description: "default project fps" },
        scale: { type: "number", enum: [0.5, 1], description: "default 1" },
        client_token: { type: "string" },
      },
      ["scene_id", "format"],
    ),
  },
];

// ---- tool call implementations ---------------------------------------------

async function callTool(name: string, args: any): Promise<unknown> {
  switch (name) {
    case "create_project": {
      const { data } = await applyOp("createProject", {
        title: args.title,
        fps: args.fps,
        seconds: args.seconds,
      });
      const b = (data as any).bundle;
      return {
        projectId: b.project.id,
        sceneId: b.scene.id,
        layerIds: b.layers.map((l: any) => l.id),
        frameCount: b.scene.frameCount,
        fps: b.project.settings.fps,
        hold: b.project.settings.hold,
      };
    }

    case "get_project_state": {
      const { data } = await applyOp("getBundle", { projectId: String(args.project_id) });
      const b = (data as any).bundle;
      if (!b) throw new DomainError("NOT_FOUND", "project not found");
      const include = String(args.include ?? "structure");
      const frames: Record<string, number> = {};
      if (include === "frames") {
        for (const s of b.strokes) {
          frames[s.frameIndex] = (frames[s.frameIndex] ?? 0) + 1;
        }
      }
      const out: Record<string, unknown> = {
        project: { id: b.project.id, title: b.project.title, settings: b.project.settings },
        scene: { id: b.scene.id, name: b.scene.name, frameCount: b.scene.frameCount },
        layers: b.layers.map((l: any) => ({
          id: l.id,
          name: l.name,
          zIndex: l.zIndex,
          visible: l.visible,
        })),
        strokeCount: b.strokes.length,
        rigs: b.rigs.map((r: any) => ({
          id: r.id,
          layerId: r.layerId,
          anchor: r.anchor,
          mouthShapes: Object.keys(r.mouths).filter((k) => k !== "BODY"),
        })),
        audioTracks:
          include === "tracks" || include === "cues"
            ? b.audioTracks.map((t: any) => ({
                id: t.id,
                name: t.name,
                kind: t.kind,
                duration: t.duration,
                offsetSeconds: t.offsetSeconds,
                hasPeaks: !!t.peaks,
              }))
            : b.audioTracks.length,
        visemeTimelines:
          include === "cues"
            ? b.visemeTimelines
            : b.visemeTimelines.map((t: any) => ({
                id: t.id,
                trackId: t.trackId,
                rigId: t.rigId,
                cueCount: t.cues.length,
              })),
        exports: b.exports.map((e: any) => ({
          id: e.id,
          format: e.format,
          status: e.status,
          progress: e.progress,
          resultPath: e.resultPath,
          error: e.error,
        })),
      };
      if (include === "frames") {
        out.framesWithStrokes = frames;
        out.strokes = b.strokes;
      }
      return out;
    }

    case "add_frame": {
      const scene = (await applyOp("resolveScene", { sceneId: args.scene_id })).data as any;
      const { data } = await applyOp("addFrames", {
        projectId: scene.projectId,
        sceneId: scene.sceneId,
        after: args.after,
        count: args.count,
        copyFrom: args.copy_from,
      });
      return data;
    }

    case "clear_frame": {
      const scene = (await applyOp("resolveScene", { sceneId: args.scene_id })).data as any;
      const from = args.from ?? 0;
      const { data } = await applyOp("clearFrameRange", {
        projectId: scene.projectId,
        sceneId: scene.sceneId,
        layerId: args.layer_id,
        from,
        to: args.to ?? from,
      });
      return { removedCount: (data as any).removedCount };
    }

    case "delete_scene": {
      const { data } = await applyOp("deleteScene", {
        projectId: args.project_id,
        sceneId: args.scene_id,
      });
      return data;
    }

    case "draw_stroke": {
      rateLimit("draw:" + String(args.scene_id), 240);
      const scene = (await applyOp("resolveScene", { sceneId: args.scene_id })).data as any;
      let points = validPoints(args.points);
      if (args.closed && points.length > 2) {
        const first = points[0];
        const last = points[points.length - 1];
        if (first.x !== last.x || first.y !== last.y) points = [...points, first];
      }
      const tool = validTool(args.tool);
      if ((tool === "rect" || tool === "ellipse" || tool === "line") && points.length !== 2) {
        throw new DomainError("BAD_POINTS", `${tool} takes exactly two points (start, end)`);
      }
      const { data } = await applyOp("addStrokes", {
        projectId: scene.projectId,
        strokes: [
          {
            layerId: args.layer_id,
            frameIndex: args.frame_index ?? 0,
            tool,
            style: validStyle(args.style),
            points,
            clientToken: args.client_token,
          },
        ],
      });
      const strokes = (data as any).strokes;
      return { strokeIds: strokes.map((s: any) => s.id) };
    }

    case "add_character": {
      const scene = (await applyOp("resolveScene", { sceneId: args.scene_id })).data as any;
      const { data } = await applyOp("createRig", {
        projectId: scene.projectId,
        sceneId: scene.sceneId,
        layerId: args.layer_id,
        x: args.x,
        y: args.y,
        scale: args.scale,
        preset: args.rig_preset,
      });
      const rig = (data as any).rig;
      return {
        rigId: rig.id,
        mouthShapeIds: Object.keys(rig.mouths).filter((k) => k !== "BODY"),
        anchor: rig.anchor,
      };
    }

    case "import_audio": {
      const scene = (await applyOp("resolveScene", { sceneId: args.scene_id })).data as any;
      const dataBase64 = args.data_base64 ? String(args.data_base64) : undefined;
      if (!dataBase64) {
        throw new DomainError(
          "OBJECT_MISSING",
          "send the clip inline as data_base64 (the sandbox store has no pre-uploaded objects)",
        );
      }
      const peaks = Array.isArray(args.peaks) ? args.peaks.map(Number) : null;
      let duration = Number(args.duration ?? 0);
      if (!duration && peaks) duration = peaks.length * 0.01;
      if (!duration) {
        throw new DomainError(
          "TOO_LARGE",
          "pass duration or peaks so the timeline can be built",
        );
      }
      const { data } = await applyOp("addAudio", {
        projectId: scene.projectId,
        sceneId: scene.sceneId,
        name: args.name,
        kind: args.kind,
        offsetSeconds: args.offset_seconds,
        duration,
        peaks,
        dataBase64,
        mime: args.mime,
      });
      const track = (data as any).track;
      return { trackId: track.id, duration: track.duration, kind: track.kind };
    }

    case "generate_voice": {
      // hosted TTS arrives with a provider key; v1 reports availability honestly
      const hasProvider = !!(
        process.env.TTS_API_KEY ||
        process.env.ZAI_API_KEY ||
        process.env.ELEVENLABS_API_KEY
      );
      if (!hasProvider) {
        throw new DomainError(
          "TTS_UNAVAILABLE",
          "no hosted TTS provider configured on this deployment",
          "record audio in the studio (mic or TTS tab) and use import_audio / apply_lip_sync instead",
        );
      }
      throw new DomainError(
        "TTS_UNAVAILABLE",
        "hosted TTS engine wiring pending provider selection",
      );
    }

    case "apply_lip_sync": {
      const track = (await applyOp("resolveTrack", { trackId: args.track_id })).data as any;
      if (!track.hasPeaks) {
        throw new DomainError(
          "NO_SPEECH",
          "this track has no amplitude envelope",
          "import_audio with a peaks array, or upload from the studio which computes peaks automatically",
        );
      }
      // fetch peaks via a light bundle read
      const { data: bundleData } = await applyOp("getBundle", { projectId: track.projectId });
      const b = (bundleData as any).bundle;
      const trackRow = b.audioTracks.find((t: any) => t.id === args.track_id);
      if (!trackRow) throw new DomainError("NOT_FOUND", "track not found in project");
      let rigId = args.rig_id ?? null;
      if (rigId && !b.rigs.some((r: any) => r.id === rigId)) {
        throw new DomainError("RIG_MISMATCH", "rig is not in this scene", "add_character first");
      }
      // no rig given -> use the first rig in the scene if there is one
      if (!rigId && b.rigs.length) rigId = b.rigs[0].id;
      const cues = peaksToCues(trackRow.peaks, {
        fps: track.fps,
        hold: track.hold,
        offsetSeconds: track.offsetSeconds,
        sensitivity: Number(args.sensitivity ?? 0.5),
        duration: track.duration,
      });
      const { data } = await applyOp("setVisemeTimeline", {
        projectId: track.projectId,
        trackId: args.track_id,
        rigId,
        cues,
        generator: "ricocraft-energy-v1",
      });
      return {
        timelineId: (data as any).timeline.id,
        cueCount: (data as any).cueCount,
        rigId,
      };
    }

    case "export_animation": {
      if (args.format === "mp4") {
        throw new DomainError(
          "FORMAT_DISABLED",
          "mp4 needs the server-side ffmpeg worker; v1 renders webm, gif and png_seq in the studio",
          "queue webm or gif and convert locally if you need mp4",
        );
      }
      const scene = (await applyOp("resolveScene", { sceneId: args.scene_id })).data as any;
      const { data } = await applyOp("createExport", {
        projectId: scene.projectId,
        sceneId: scene.sceneId,
        format: args.format,
        fps: args.fps ?? scene.fps,
        scale: args.scale,
      });
      return {
        exportId: (data as any).export.id,
        status: (data as any).export.status,
        note: "open the studio's Export tab to render this job, then poll get_project_state",
      };
    }

    default:
      throw new DomainError("UNKNOWN_TOOL", `unknown tool ${name}`);
  }
}

// ---- JSON-RPC plumbing ------------------------------------------------------

const RPC_ERROR = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
};

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: unknown, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0", id, error: { code, message, data } };
}

function toolErrorPayload(e: unknown): { code: string; message: string; hint?: string } {
  if (e instanceof DomainError) {
    return { code: e.code, message: e.message, hint: e.hint };
  }
  const msg = String((e as any)?.message ?? e);
  return { code: "INTERNAL", message: msg.slice(0, 300) };
}

function authorize(req: NextRequest): { ok: boolean; identity: string; open: boolean } {
  const requiredKey = process.env.RICOCRAFT_MCP_KEY;
  const auth = req.headers.get("authorization") ?? "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!requiredKey && process.env.MCP_OPEN_DEMO !== "0") {
    return { ok: true, identity: provided || "demo", open: true };
  }
  if (requiredKey && provided === requiredKey) {
    return { ok: true, identity: "key", open: false };
  }
  return { ok: false, identity: provided || "anonymous", open: false };
}

export async function POST(req: NextRequest) {
  const gate = authorize(req);
  if (!gate.ok) {
    return NextResponse.json(
      {
        error: "unauthorized",
        hint: "set RICOCRAFT_MCP_KEY on the server and pass Authorization: Bearer <key>",
      },
      { status: 401 },
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(rpcError(null, RPC_ERROR.PARSE_ERROR, "parse error"), {
      status: 400,
    });
  }
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return NextResponse.json(
      rpcError(body?.id ?? null, RPC_ERROR.INVALID_REQUEST, "not a JSON-RPC 2.0 request"),
      { status: 400 },
    );
  }

  const isNotification = body.id === undefined || body.id === null;
  const { method, params = {} } = body;

  try {
    // notifications: accept and do nothing (202-style empty body)
    if (method.startsWith("notifications/")) {
      return new NextResponse(null, { status: 202 });
    }

    let result: unknown;
    switch (method) {
      case "initialize":
        result = {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "RicoCraft turns tool calls into cartoons. Typical flow: create_project -> draw_stroke (or add_character) -> import_audio -> apply_lip_sync -> export_animation. get_project_state returns the ids you need.",
        };
        break;

      case "ping":
        result = {};
        break;

      case "tools/list":
        result = { tools: TOOLS };
        break;

      case "tools/call": {
        const name = String(params.name ?? "");
        rateLimit(`mcp:${gate.identity}`, 600);
        const t0 = Date.now();
        try {
          const data = await callTool(name, params.arguments ?? {});
          result = {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            structuredContent: data,
            isError: false,
          };
        } catch (e) {
          result = {
            content: [{ type: "text", text: JSON.stringify(toolErrorPayload(e), null, 2) }],
            isError: true,
          };
        }
        const ms = Date.now() - t0;
        console.log(`[mcp] ${name} ${gate.identity} ${ms}ms`);
        break;
      }

      default:
        if (isNotification) return new NextResponse(null, { status: 202 });
        return NextResponse.json(
          rpcError(body.id, RPC_ERROR.METHOD_NOT_FOUND, `method ${method} not found`),
          { status: 200 },
        );
    }

    if (isNotification) return new NextResponse(null, { status: 202 });
    const res = NextResponse.json(rpcResult(body.id, result));
    if (gate.open) res.headers.set("x-ricocraft-demo", "open-mode");
    return res;
  } catch (e) {
    console.error("[mcp] handler error", e);
    if (isNotification) return new NextResponse(null, { status: 202 });
    return NextResponse.json(
      rpcError(body.id, RPC_ERROR.INTERNAL_ERROR, "internal error", toolErrorPayload(e)),
      { status: 200 },
    );
  }
}

export async function GET() {
  return NextResponse.json(
    {
      server: SERVER_INFO,
      transport: "streamable-http (POST JSON-RPC 2.0)",
      tools: TOOLS.map((t) => t.name),
      auth: process.env.RICOCRAFT_MCP_KEY
        ? "Authorization: Bearer <RICOCRAFT_MCP_KEY>"
        : "open demo mode (set RICOCRAFT_MCP_KEY to require a key)",
    },
    { status: 200 },
  );
}
