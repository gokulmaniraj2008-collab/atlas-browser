const MAX_REQUESTS_PER_MINUTE = 8;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, { startedAt: number; count: number }>();

async function managerRequest(path: string, method: "POST" | "DELETE", body: Record<string, unknown>, owner: string) {
  const baseValue = process.env.SESSION_MANAGER_URL;
  const token = process.env.SESSION_MANAGER_TOKEN;
  if (!baseValue || !token) throw new Error("Remote browser controls are not configured. Set SESSION_MANAGER_URL and SESSION_MANAGER_TOKEN on the Vercel MCP service.");
  let base: URL;
  try { base = new URL(baseValue); } catch { throw new Error("SESSION_MANAGER_URL must be a valid HTTPS URL."); }
  if (base.protocol !== "https:") throw new Error("SESSION_MANAGER_URL must use HTTPS.");
  const response = await fetch(new URL(path, base), {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "x-atlas-owner": owner },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok) throw new Error(String(data.error || `Remote browser manager returned HTTP ${response.status}.`));
  return data;
}

/** Capture a one-off screenshot using the same persistent Render Chromium manager as all Atlas browser controls. */
export async function getRemoteScreenshot(rawUrl: string, clientKey = "anonymous") {
  const now = Date.now();
  let bucket = rateBuckets.get(clientKey);
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
    bucket = { startedAt: now, count: 0 };
    rateBuckets.set(clientKey, bucket);
  }
  if (bucket.count >= MAX_REQUESTS_PER_MINUTE) throw new Error("Screenshot rate limit exceeded. Try again in one minute.");
  bucket.count += 1;
  if (rateBuckets.size > 2000) {
    for (const [key, value] of rateBuckets) if (now - value.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key);
  }

  let session: { sessionId: string; sessionToken: string } | undefined;
  try {
    const launched = await managerRequest("/v1/sessions", "POST", { url: rawUrl }, clientKey);
    session = { sessionId: launched.sessionId, sessionToken: launched.sessionToken };
    const captured = await managerRequest(`/v1/sessions/${encodeURIComponent(session.sessionId)}/actions`, "POST", {
      ...session, action: "screenshot", payload: {},
    }, clientKey);
    return {
      url: captured.currentUrl,
      title: String(captured.title ?? "").slice(0, 300),
      screenshot: captured.screenshot,
      pageText: String(captured.pageText ?? "").slice(0, 4000),
    };
  } finally {
    if (session) {
      await managerRequest(`/v1/sessions/${encodeURIComponent(session.sessionId)}`, "DELETE", session, clientKey).catch(() => undefined);
    }
  }
}
