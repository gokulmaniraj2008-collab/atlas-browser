import type { VercelRequest, VercelResponse } from "@vercel/node";

const ACTIONS = new Set([
  "navigate", "back", "forward", "reload", "state", "screenshot", "click", "clickAt", "keyboardType",
  "type", "fill", "wait", "select", "setViewport", "press", "hover",
  "extract", "scroll", "newTab", "switchTab", "closeTab", "youtubePlay", "upload", "download",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const rate = new Map<string, { at: number; count: number }>();

function send(res: VercelResponse, status: number, data: Record<string, unknown>) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(data);
}
function cleanError(error: unknown) {
  const message = error instanceof Error ? error.message : "Atlas browser request failed.";
  return message.replace(/wss?:\/\/[^\s)"']+/gi, "[redacted browser endpoint]").slice(0, 500);
}
async function authenticate(req: VercelRequest) {
  const baseValue = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!baseValue || !anonKey) throw Object.assign(new Error("Login is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY to Vercel."), { status: 503 });
  let base: URL;
  try { base = new URL(baseValue); } catch { throw Object.assign(new Error("SUPABASE_URL must be a valid HTTPS URL."), { status: 503 }); }
  if (base.protocol !== "https:") throw Object.assign(new Error("SUPABASE_URL must use HTTPS."), { status: 503 });
  const header = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || match[1].length > 8192) throw Object.assign(new Error("Sign in to use Atlas Browser."), { status: 401 });
  const response = await fetch(new URL("/auth/v1/user", base), {
    headers: { apikey: anonKey, Authorization: `Bearer ${match[1]}` },
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!response.ok) throw Object.assign(new Error("Your login session is invalid or expired. Please sign in again."), { status: 401 });
  const user = await response.json() as { id?: string; email?: string };
  if (!user.id || !UUID.test(user.id)) throw Object.assign(new Error("Supabase returned an invalid user identity."), { status: 401 });
  return { owner: `atlas_${user.id}`, user };
}
async function manager(path: string, method: "GET" | "POST" | "DELETE", body: Record<string, unknown>, owner: string) {
  const baseValue = process.env.SESSION_MANAGER_URL;
  const token = process.env.SESSION_MANAGER_TOKEN;
  if (!baseValue || !token) throw Object.assign(new Error("Live Chromium is not configured. Add SESSION_MANAGER_URL and SESSION_MANAGER_TOKEN to Vercel, and set the matching token on Render."), { status: 503 });
  let base: URL;
  try { base = new URL(baseValue); } catch { throw Object.assign(new Error("SESSION_MANAGER_URL must be a valid HTTPS URL."), { status: 503 }); }
  if (base.protocol !== "https:") throw Object.assign(new Error("SESSION_MANAGER_URL must use HTTPS."), { status: 503 });
  const response = await fetch(new URL(path, base), {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "x-atlas-owner": owner },
    body: method === "GET" ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw Object.assign(new Error(String(data.error || `Browser manager returned HTTP ${response.status}.`)), { status: response.status });
  return data;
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
    const url = process.env.SUPABASE_URL || "";
    const key = process.env.SUPABASE_ANON_KEY || "";
    if (!url || !key) return send(res, 503, { error: "Login is not configured. Add SUPABASE_URL and SUPABASE_ANON_KEY to Vercel." });
    try { if (new URL(url).protocol !== "https:") return send(res, 503, { error: "SUPABASE_URL must use HTTPS." }); }
    catch { return send(res, 503, { error: "SUPABASE_URL must be a valid HTTPS URL." }); }
    return send(res, 200, { url: url.replace(/\/$/, ""), anonKey: key });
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
    const { owner } = await authenticate(req);
    const now = Date.now();
    let bucket = rate.get(owner);
    if (!bucket || now - bucket.at > 60_000) { bucket = { at: now, count: 0 }; rate.set(owner, bucket); }
    if (++bucket.count > 90) return send(res, 429, { error: "Atlas UI rate limit reached. Wait one minute and retry." });
    if (rate.size > 3000) for (const [key, value] of rate) if (now - value.at > 60_000) rate.delete(key);

    if (operation === "launch") {
      const url = body.url == null ? undefined : String(body.url);
      if (url && url.length > 2048) return send(res, 400, { error: "URL is too long." });
      const data = await manager("/v1/sessions", "POST", url ? { url } : {}, owner);
      return send(res, 201, data);
    }
    const sessionId = String(body.sessionId ?? "");
    const sessionToken = String(body.sessionToken ?? "");
    if (!UUID.test(sessionId) || sessionToken.length < 43 || sessionToken.length > 100) return send(res, 400, { error: "Invalid or expired browser session credentials." });
    const credentials = { sessionToken };
    if (operation === "close") {
      const data = await manager(`/v1/sessions/${encodeURIComponent(sessionId)}`, "DELETE", credentials, owner);
      return send(res, 200, data);
    }
    if (operation !== "action") return send(res, 400, { error: "Unknown browser operation." });
    const action = String(body.action ?? "");
    if (!ACTIONS.has(action)) return send(res, 400, { error: "This browser action is not allowed." });
    const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload as Record<string, unknown> : {};
    const payloadSize = JSON.stringify(payload).length;
    const maxPayloadSize = action === "upload" ? 4_250_000 : 12_000;
    if (payloadSize > maxPayloadSize) return send(res, 413, { error: action === "upload" ? "Upload payload exceeds the 3 MB file-transfer limit." : "Browser action payload is too large." });
    const data = await manager(`/v1/sessions/${encodeURIComponent(sessionId)}/actions`, "POST", { ...credentials, action, payload }, owner);
    return send(res, 200, data);
  } catch (error) {
    const status = Number((error as { status?: number })?.status) || 502;
    return send(res, status >= 400 && status <= 599 ? status : 502, { error: cleanError(error) });
  }
}
