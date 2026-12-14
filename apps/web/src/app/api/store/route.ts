// Thin op-dispatch endpoint for the studio UI.
// The browser never sees the Supabase secret key; this route and /api/mcp
// are the only callers of the server-side store (Supabase or sandbox).
import { NextRequest, NextResponse } from "next/server";
import { applyOp } from "@/lib/server/store";
import { DomainError } from "@/lib/domain";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 24 * 1024 * 1024; // uploads ride along as base64

export async function POST(req: NextRequest) {
  let body: { op?: string; args?: any; forceCheck?: boolean };
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) {
      return NextResponse.json({ error: "TOO_LARGE", message: "payload too large" }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "BAD_JSON", message: "bad json" }, { status: 400 });
  }
  const op = String(body.op ?? "");
  let args = body.args ?? {};
  // compatibility alias: clearFrame -> clearFrameRange on one frame
  if (op === "clearFrame") {
    args = {
      ...args,
      from: args.frameIndex ?? 0,
      to: args.frameIndex ?? 0,
    };
  }
  try {
    const { backend, data } = await applyOp(op, args, {
      forceCheck: body.forceCheck ?? op === "health",
    });
    return NextResponse.json({ backend, ...((data as object) ?? {}) });
  } catch (e: any) {
    if (e instanceof DomainError) {
      return NextResponse.json(
        { error: e.code, message: e.message, hint: e.hint },
        { status: 400 },
      );
    }
    const msg = String(e?.message ?? e).slice(0, 300);
    console.error(`store op ${op} failed:`, msg);
    return NextResponse.json({ error: "INTERNAL", message: msg }, { status: 500 });
  }
}
