// Store selector: picks the backend for every request.
//   - Supabase tables present  -> SupabaseStore (cloud, multi-user, RLS)
//   - migration not applied    -> SandboxStore (file-backed demo store)
// The decision is cached briefly so the studio and MCP agree on one backend.
import { getSandboxStore } from "./sandbox";
import { getSupabaseStore } from "./supabase-store";

export type Backend = "supabase" | "sandbox";

interface Decision {
  backend: Backend;
  at: number;
}
const DECISION_TTL_MS = 20_000;

const globalAny = globalThis as any;

async function decide(force = false): Promise<Backend> {
  const cached: Decision | undefined = globalAny.__ricocraftBackend;
  if (!force && cached && Date.now() - cached.at < DECISION_TTL_MS) {
    return cached.backend;
  }
  let backend: Backend = "sandbox";
  const sb = getSupabaseStore();
  if (sb) {
    try {
      const h = await sb.health();
      backend = h.mode === "supabase" ? "supabase" : "sandbox";
    } catch (e: any) {
      // unreachable project also falls back to sandbox so demos keep working
      console.error("supabase health failed, using sandbox:", String(e?.message ?? e).slice(0, 160));
      backend = "sandbox";
    }
  }
  globalAny.__ricocraftBackend = { backend, at: Date.now() };
  return backend;
}

/**
 * Run one store op against the active backend.
 * Returns { backend, data } so callers can surface the mode to clients.
 */
export async function applyOp(
  op: string,
  args: any,
  opts: { forceCheck?: boolean } = {},
): Promise<{ backend: Backend; data: unknown }> {
  const backend = await decide(opts.forceCheck);
  if (backend === "supabase") {
    const sb = getSupabaseStore()!;
    try {
      const data = await sb.apply(op, args);
      return { backend, data };
    } catch (e: any) {
      // a mid-flight table drop downgrades gracefully
      if (/could not find the table|pgrst205|does not exist/i.test(String(e?.message))) {
        globalAny.__ricocraftBackend = { backend: "sandbox", at: Date.now() };
        const data = await getSandboxStore().apply(op, args);
        return { backend: "sandbox", data };
      }
      throw e;
    }
  }
  const data = await getSandboxStore().apply(op, args);
  return { backend, data };
}

export { getSandboxStore, getSupabaseStore };
