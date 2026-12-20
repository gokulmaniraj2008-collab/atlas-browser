import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

type Address = { address: string; family: number };

function isBlockedAddress(address: string): boolean {
  const value = address.toLowerCase().split("%", 1)[0];
  if (isIP(value) === 4) {
    const [a, b, c] = value.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 192 && b === 2) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0) || (a === 255 && b === 255) || (a === 192 && b === 88 && c === 99);
  }
  if (isIP(value) === 6) {
    const mapped = value.match(/^::ffff:(\\d+\\.\\d+\\.\\d+\\.\\d+)$/i);
    if (mapped) return isBlockedAddress(mapped[1]);
    const first = parseInt(value.split(":")[0] || "0", 16);
    return !(first >= 0x2000 && first <= 0x3fff) || first === 0x2002 || first === 0x3fff || value.startsWith("ff");
  }
  return true;
}

export async function validatePublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Enter a valid public HTTP or HTTPS URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Only public HTTP/HTTPS URLs without embedded credentials are supported.");
  const hostname = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) throw new Error("Private/local addresses are blocked.");
  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) throw new Error("Private/local addresses are blocked.");
    return url;
  }
  let addresses: Address[];
  try { addresses = await lookup(hostname, { all: true, verbatim: true }); } catch { throw new Error("The page hostname could not be resolved."); }
  if (!addresses.length || addresses.some(({ address }) => isBlockedAddress(address))) throw new Error("The page hostname resolves to a private or reserved network address.");
  return url;
}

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
