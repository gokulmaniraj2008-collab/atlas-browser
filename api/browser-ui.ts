import type { VercelRequest, VercelResponse } from "@vercel/node";
import { randomUUID } from "node:crypto";
import { authenticateSupabaseUser } from "./auth.js";
import { CloudBrowserProvider } from "./cloudBrowserProvider.js";
import { SupabaseCloudSessionCredentialStore } from "./supabaseSessionCredentialStore.js";

const ACTIONS = new Set([
  "navigate", "back", "forward", "reload", "state", "screenshot", "click", "clickAt", "keyboardType",
  "type", "fill", "wait", "select", "setViewport", "press", "hover",
  "extract", "scroll", "newTab", "switchTab", "closeTab", "youtubePlay", "upload", "download",
]);
const rate = new Map<string, { at: number; count: number }>();
const provider = new CloudBrowserProvider(new SupabaseCloudSessionCredentialStore());

function send(res: VercelResponse, status: number, data: Record<string, unknown>) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(data);
}
function cleanError(error: unknown) {
  const message = error instanceof Error ? error.message : "Atlas browser request failed.";
  return message.replace(/wss?:\/\/[^\s)"']+/gi, "[redacted browser endpoint]").slice(0, 500);
}
function authConfig() {
  const url = process.env.SUPABASE_URL || "";
  const anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!url || !anonKey) throw Object.assign(new Error("Login is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY to Vercel."), { status: 503 });
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw Object.assign(new Error("SUPABASE_URL must use HTTPS."), { status: 503 });
  return { url: url.replace(/\/$/, ""), anonKey };
}
function unwrap(value: { ok: boolean; result?: unknown; error?: { message: string } }) {
  if (!value.ok) throw new Error(value.error?.message || "Cloud browser action failed.");
  return value.result ?? {};
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, { error: "Use POST for Atlas browser actions." });
  }
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (!host || parsed.host !== host) return send(res, 403, { error: "Cross-origin browser requests are blocked." });
    } catch { return send(res, 403, { error: "Invalid request origin." }); }
  }
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
  const operation = String(body.operation ?? "");

  if (operation === "auth-config") {
    try { return send(res, 200, authConfig()); }
    catch (error) { return send(res, 503, { error: cleanError(error) }); }
  }
  if (operation === "health") {
    try {
      const baseValue = process.env.SESSION_MANAGER_URL;
      if (!baseValue || !process.env.SESSION_MANAGER_TOKEN) return send(res, 503, { ok: false, configured: false, error: "Live Chromium is not configured on Vercel." });
      const base = new URL(baseValue);
      if (base.protocol !== "https:") return send(res, 503, { ok: false, configured: false, error: "SESSION_MANAGER_URL must use HTTPS." });
      const response = await fetch(new URL("/health", base), { signal: AbortSignal.timeout(8000), cache: "no-store" });
      const data = await response.json().catch(() => ({})) as Record<string, unknown>;
      return send(res, response.ok ? 200 : 503, { ...data, configured: true });
    } catch (error) { return send(res, 503, { ok: false, configured: false, error: cleanError(error) }); }
  }

  try {
    const owner = await authenticateSupabaseUser(req);
    const principal = { userId: owner, requestId: randomUUID() };
    const now = Date.now();
    let bucket = rate.get(owner);
    if (!bucket || now - bucket.at > 60_000) { bucket = { at: now, count: 0 }; rate.set(owner, bucket); }
    if (++bucket.count > 90) return send(res, 429, { error: "Atlas UI rate limit reached. Wait one minute and retry." });
    if (rate.size > 3000) for (const [key, value] of rate) if (now - value.at > 60_000) rate.delete(key);

    if (operation === "launch") {
      const url = body.url == null ? undefined : String(body.url);
      if (url && url.length > 2048) return send(res, 400, { error: "URL is too long." });
      const data = unwrap(await provider.createSession(principal, { startUrl: url })) as Record<string, unknown>;
      return send(res, 201, data);
    }

    const sessionId = String(body.sessionId ?? "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
      return send(res, 400, { error: "Invalid browser session ID." });
    }
    if (operation === "close") {
      const data = unwrap(await provider.closeSession(principal, sessionId)) as Record<string, unknown>;
      return send(res, 200, data);
    }
    if (operation !== "action") return send(res, 400, { error: "Unknown browser operation." });
    const action = String(body.action ?? "");
    if (!ACTIONS.has(action)) return send(res, 400, { error: "This browser action is not allowed." });
    const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload as Record<string, unknown> : {};
    const payloadSize = JSON.stringify(payload).length;
    const maxPayloadSize = action === "upload" ? 4_250_000 : 12_000;
    if (payloadSize > maxPayloadSize) return send(res, 413, { error: action === "upload" ? "Upload payload exceeds the 3 MB file-transfer limit." : "Browser action payload is too large." });
    const data = unwrap(await provider.execute(principal, sessionId, undefined, {
      name: action,
      args: payload,
      ...(payload.confirmedSensitiveAction === true
        ? { approval: { approved: true as const, approvalId: "explicit-user-confirmation" } }
        : {}),
    }));
    return send(res, 200, (data && typeof data === "object" ? data : { result: data }) as Record<string, unknown>);
  } catch (error) {
    const status = Number((error as { status?: number })?.status) || 502;
    return send(res, status >= 400 && status <= 599 ? status : 502, { error: cleanError(error) });
  }
}
