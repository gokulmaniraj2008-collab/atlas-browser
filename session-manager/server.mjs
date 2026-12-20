import http from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { chromium } from "playwright-core";

const DEFAULT_TTL_MS = 15 * 60_000;
const MAX_TTL_MS = 60 * 60_000;
const DEFAULT_MAX_SESSIONS = 4;
const MAX_BODY_BYTES = 64 * 1024;
const ACTION_TIMEOUT_MS = 15_000;
const MAX_TEXT_CHARS = 12_000;
const SENSITIVE_ACTION = /\b(buy|purchase|pay|checkout|place order|submit order|sign in|log in|login|register|create account|delete account|upload|download|transfer|withdraw|save changes|confirm payment)\b/i;

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}

function safeMessage(error, endpoint) {
  let message = error instanceof Error ? error.message : "Browser operation failed.";
  if (endpoint) {
    try {
      const secret = new URL(endpoint).searchParams.get("token");
      if (secret) message = message.replaceAll(secret, "[redacted]");
    } catch { /* Ignore endpoint parse errors. */ }
  }
  message = message.replace(/wss?:\/\/[^\s)"']+/gi, "[remote browser endpoint]");
  return message.slice(0, 400);
}

function browserProviderFailure(error, endpoint) {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const status = raw.match(/(?:unexpected response|response)\\D{0,20}(401|403|404|429|5\\d{2})\\b/i)?.[1]
    ?? raw.match(/\\b(401|403|404|429|5\\d{2})\\s+(?:Unauthorized|Forbidden|Not Found|Too Many Requests|Bad Gateway|Service Unavailable)/i)?.[1];
  const code = Number(status);
  if (code === 401) {
    return Object.assign(new Error("Browser provider authentication failed (HTTP 401). Browserless rejected the WebSocket handshake before Chromium started. Check that BROWSER_WS_ENDPOINT is the Browserless Playwright/CDP WebSocket endpoint for your account, includes the active API token in its query string (?token=...), and uses the correct region/endpoint shown in your Browserless dashboard. The token is redacted from logs; never share it."), { status: 502, code: "BROWSER_PROVIDER_AUTH_FAILED" });
  }
  if (code === 403) {
    return Object.assign(new Error("Browser provider denied this connection (HTTP 403). Check Browserless account access, token permissions/restrictions, and plan limits."), { status: 502, code: "BROWSER_PROVIDER_FORBIDDEN" });
  }
  if (code === 404) {
    return Object.assign(new Error("Browser provider endpoint was not found (HTTP 404). Check that BROWSER_WS_ENDPOINT is the Playwright/CDP WebSocket URL from your Browserless dashboard, not the REST API URL."), { status: 502, code: "BROWSER_PROVIDER_ENDPOINT_NOT_FOUND" });
  }
  if (code === 429) {
    return Object.assign(new Error("Browser provider rate or concurrency limit reached (HTTP 429). Close unused browser sessions or check your Browserless plan limits, then retry."), { status: 502, code: "BROWSER_PROVIDER_RATE_LIMITED" });
  }
  if (/timeout|timed out/i.test(raw)) {
    return Object.assign(new Error("Timed out connecting to the remote browser provider. Check Browserless availability, endpoint region, and account capacity, then retry."), { status: 504, code: "BROWSER_PROVIDER_TIMEOUT" });
  }
  return Object.assign(new Error(safeMessage(error, endpoint)), { status: 502, code: "BROWSER_PROVIDER_CONNECTION_FAILED" });
}

function blockedIp(address) {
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
    const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return blockedIp(mapped[1]);
    const first = parseInt(value.split(":")[0] || "0", 16);
    return !(first >= 0x2000 && first <= 0x3fff) || first === 0x2002 || first === 0x3fff || value.startsWith("ff");
  }
  return true;
}

export async function validatePublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("Enter a valid public HTTP or HTTPS URL."); }
  if (!(["http:", "https:"].includes(url.protocol)) || url.username || url.password) throw new Error("Only public HTTP/HTTPS URLs without embedded credentials are supported.");
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) throw new Error("Private/local addresses are blocked.");
  if (isIP(hostname)) {
    if (blockedIp(hostname)) throw new Error("Private/local addresses are blocked.");
    return url;
  }
  let addresses;
  try { addresses = await lookup(hostname, { all: true, verbatim: true }); } catch { throw new Error("The page hostname could not be resolved."); }
  if (!addresses.length || addresses.some(({ address }) => blockedIp(address))) throw new Error("The page hostname resolves to a private or reserved network address.");
  return url;
}

function sameSecret(expected, actual) {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(req) {
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > MAX_BODY_BYTES) throw Object.assign(new Error("Request body is too large."), { status: 413 });
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  if (!total) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 }); }
}

function visibleState(session) {
  const pages = session.context.pages().filter((page) => !page.isClosed());
  for (const page of pages) if (!session.pageIds.has(page)) session.pageIds.set(page, randomUUID());
  const tabs = pages.map((page) => ({
    tabId: session.pageIds.get(page),
    url: page.url(),
    title: "",
    active: page === session.activePage,
  }));
  return Promise.all(tabs.map(async (tab, index) => {
    const page = pages[index];
    tab.title = await page.title().catch(() => "");
    return tab;
  })).then(async (resolvedTabs) => {
    const page = session.activePage && !session.activePage.isClosed() ? session.activePage : pages[0];
    if (page) session.activePage = page;
    const text = page ? await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "") : "";
    return { actionStatus: "ok", currentUrl: page?.url() ?? "", title: page ? await page.title().catch(() => "") : "", pageText: text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS), tabs: resolvedTabs, activeTabId: page ? session.pageIds.get(page) ?? null : null, expiresAt: new Date(session.expiresAt).toISOString() };
  });
}

export function createSessionManager({ env = process.env, connectBrowser = (endpoint) => chromium.connectOverCDP(endpoint, { timeout: 15_000 }), now = () => Date.now() } = {}) {
  const sessions = new Map();
  const sessionTtlMs = Math.min(MAX_TTL_MS, Math.max(60_000, Number(env.BROWSER_SESSION_TTL_MS || DEFAULT_TTL_MS)));
  const maxSessions = Math.min(16, Math.max(1, Number(env.BROWSER_MAX_SESSIONS || DEFAULT_MAX_SESSIONS)));
  const maxPerOwner = Math.min(maxSessions, Math.max(1, Number(env.BROWSER_MAX_SESSIONS_PER_CLIENT || 2)));
  let shuttingDown = false;

  async function closeSession(session) {
    if (!sessions.has(session.id)) return;
    sessions.delete(session.id);
    clearInterval(session.rateResetTimer);
    await session.browser.close().catch(() => undefined);
  }

  async function makeSession(owner) {
    const endpoint = env.BROWSER_WS_ENDPOINT;
    if (!endpoint) throw Object.assign(new Error("Browserless is not configured on the Render session manager. Set BROWSER_WS_ENDPOINT as a server-side secret."), { status: 503 });
    let parsed;
    try { parsed = new URL(endpoint); } catch { throw Object.assign(new Error("BROWSER_WS_ENDPOINT must be a valid secure WebSocket URL."), { status: 503 }); }
    if (parsed.protocol !== "wss:") throw Object.assign(new Error("BROWSER_WS_ENDPOINT must use secure wss:// transport."), { status: 503 });
    if (sessions.size >= maxSessions) throw Object.assign(new Error("Browser session capacity is full. Close an unused session or try later."), { status: 429 });
    const ownerHash = createHash("sha256").update(owner).digest("hex");
    const owned = [...sessions.values()].filter((session) => session.ownerHash === ownerHash).length;
    if (owned >= maxPerOwner) throw Object.assign(new Error("This client has reached its active browser session limit."), { status: 429 });
    let browser;
    try {
      browser = await connectBrowser(endpoint);
      const context = browser.contexts()[0] ?? await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: false });
      await context.route("**/*", async (route) => {
        try { await validatePublicUrl(route.request().url()); await route.continue(); }
        catch { await route.abort("blockedbyclient"); }
      });
      const page = context.pages()[0] ?? await context.newPage();
      const id = randomUUID();
      const accessToken = randomBytes(32).toString("base64url");
      const session = {
        id, ownerHash, accessHash: createHash("sha256").update(accessToken).digest("hex"),
        browser, context, activePage: page, pageIds: new Map([[page, randomUUID()]]),
        createdAt: now(), lastActivity: now(), expiresAt: now() + sessionTtlMs,
        actionCount: 0, actionWindowAt: now(), closed: false,
      };
      sessions.set(id, session);
      browser.on("disconnected", () => { void closeSession(session); });
      return { session, accessToken };
    } catch (error) {
      await browser?.close().catch(() => undefined);
      throw browserProviderFailure(error, endpoint);
    }
  }

  function authorize(req, session, body) {
    const internalToken = env.SESSION_MANAGER_TOKEN;
    if (!internalToken) throw Object.assign(new Error("SESSION_MANAGER_TOKEN is not configured on the Render service."), { status: 503 });
    if (!sameSecret(internalToken, req.headers.authorization?.replace(/^Bearer\s+/i, ""))) throw Object.assign(new Error("Unauthorized service request."), { status: 401 });
    const owner = String(req.headers["x-atlas-owner"] ?? "").slice(0, 200);
    if (!owner) throw Object.assign(new Error("A client identity is required."), { status: 400 });
    if (!session) throw Object.assign(new Error("Browser session not found or expired."), { status: 404 });
    const ownerHash = createHash("sha256").update(owner).digest("hex");
    const suppliedHash = createHash("sha256").update(String(body.sessionToken ?? "")).digest("hex");
    if (!sameSecret(session.ownerHash, ownerHash) || !sameSecret(session.accessHash, suppliedHash)) throw Object.assign(new Error("Browser session access denied."), { status: 403 });
    if (now() >= session.expiresAt) throw Object.assign(new Error("Browser session has expired. Launch a new browser session."), { status: 410 });
    if (session.actionWindowAt + 60_000 <= now()) { session.actionWindowAt = now(); session.actionCount = 0; }
    if (session.actionCount >= 60) throw Object.assign(new Error("Browser action rate limit reached. Wait one minute and retry."), { status: 429 });
    session.actionCount += 1;
    session.lastActivity = now();
    return session;
  }

  async function state(session) { return visibleState(session); }
  async function active(session) {
    if (!session.activePage || session.activePage.isClosed()) {
      session.activePage = session.context.pages()[0] ?? await session.context.newPage();
      if (!session.pageIds.has(session.activePage)) session.pageIds.set(session.activePage, randomUUID());
    }
    return session.activePage;
  }

  async function act(session, action, payload = {}) {
    const page = await active(session);
    if (action === "navigate") {
      const url = await validatePublicUrl(String(payload.url ?? ""));
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS });
      return state(session);
    }
    if (action === "back" || action === "forward") {
      await (action === "back" ? page.goBack({ waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS }) : page.goForward({ waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS })).catch(() => null);
      return state(session);
    }
    if (action === "reload") { await page.reload({ waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS }); return state(session); }
    if (action === "state") return state(session);
    if (action === "screenshot") {
      const image = await page.screenshot({ type: "jpeg", quality: 65, fullPage: false, timeout: 10_000 });
      if (image.byteLength > 1_500_000) throw new Error("Screenshot exceeded the 1.5 MB response limit.");
      const result = await state(session);
      return { ...result, screenshot: image.toString("base64"), mimeType: "image/jpeg" };
    }
    if (action === "click") {
      const selector = String(payload.selector ?? "").trim();
      const text = String(payload.text ?? "").trim();
      if ((!selector && !text) || selector.length > 300 || text.length > 300) throw new Error("Provide a short visible selector or exact visible text target.");
      const locator = selector ? page.locator(selector).first() : page.getByText(text, { exact: true }).first();
      if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The requested click target is not visible.");
      const targetText = `${await locator.innerText().catch(() => "")} ${await locator.getAttribute("aria-label").catch(() => "")}`.slice(0, 1000);
      const type = await locator.getAttribute("type").catch(() => null);
      const download = await locator.getAttribute("download").catch(() => null);
      const sensitive = type === "submit" || Boolean(download) || SENSITIVE_ACTION.test(targetText);
      if (sensitive && payload.confirmedSensitiveAction !== true) throw Object.assign(new Error("This visible control may submit a login, purchase, upload/download, or account change. Get explicit user confirmation, then retry with confirmedSensitiveAction=true."), { code: "CONFIRMATION_REQUIRED" });
      await locator.click({ timeout: ACTION_TIMEOUT_MS });
      return state(session);
    }
    if (action === "type") {
      const selector = String(payload.selector ?? "").trim();
      const text = String(payload.text ?? "");
      if (!selector || selector.length > 300 || text.length > 5000) throw new Error("Provide a selector up to 300 characters and text up to 5,000 characters.");
      const locator = page.locator(selector).first();
      if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The requested input is not visible.");
      const inputType = await locator.getAttribute("type").catch(() => null);
      const autocomplete = await locator.getAttribute("autocomplete").catch(() => null);
      const sensitive = inputType === "password" || inputType === "file" || /cc-|current-password|new-password|one-time-code/i.test(autocomplete ?? "");
      if (inputType === "file") throw new Error("File upload through Atlas is not supported.");
      if (sensitive && payload.confirmedSensitiveAction !== true) throw Object.assign(new Error("This input appears to contain credentials or sensitive account data. Get explicit user confirmation, then retry with confirmedSensitiveAction=true."), { code: "CONFIRMATION_REQUIRED" });
      await locator.fill(text, { timeout: ACTION_TIMEOUT_MS });
      return state(session);
    }
    if (action === "scroll") {
      const deltaX = Math.max(-3000, Math.min(3000, Number(payload.deltaX ?? 0)));
      const deltaY = Math.max(-3000, Math.min(3000, Number(payload.deltaY ?? 600)));
      await page.mouse.wheel(deltaX, deltaY);
      await page.waitForTimeout(150);
      return state(session);
    }
    if (action === "newTab") {
      const newPage = await session.context.newPage();
      const tabId = randomUUID();
      session.pageIds.set(newPage, tabId);
      session.activePage = newPage;
      if (payload.url) {
        const url = await validatePublicUrl(String(payload.url));
        await newPage.goto(url.href, { waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS });
      }
      return state(session);
    }
    if (action === "switchTab") {
      const target = [...session.pageIds.entries()].find(([page, id]) => id === payload.tabId && !page.isClosed())?.[0];
      if (!target) throw new Error("That browser tab no longer exists.");
      session.activePage = target;
      return state(session);
    }
    if (action === "closeTab") {
      const target = [...session.pageIds.entries()].find(([page, id]) => id === payload.tabId && !page.isClosed())?.[0];
      if (!target) throw new Error("That browser tab no longer exists.");
      if (session.context.pages().length <= 1) throw new Error("Cannot close the final browser tab; close the browser session instead.");
      const id = session.pageIds.get(target);
      await target.close();
      session.pageIds.delete(target);
      if (target === session.activePage) session.activePage = session.context.pages()[0];
      return { ...(await state(session)), closedTabId: id };
    }
    if (action === "youtubePlay") {
      const query = "Tamil songs";
      const resultsUrl = new URL("https://www.youtube.com/results");
      resultsUrl.searchParams.set("search_query", query);
      await page.goto((await validatePublicUrl(resultsUrl.href)).href, { waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS });
      const videos = page.locator("a#video-title");
      await videos.first().waitFor({ state: "visible", timeout: 12_000 });
      const candidates = await videos.evaluateAll((nodes) => nodes.map((node) => ({ href: node.href, label: (node.textContent || "").trim() })).filter((item) => item.label && new URL(item.href).hostname.endsWith("youtube.com") && new URL(item.href).pathname === "/watch").slice(0, 20));
      if (!candidates.length) throw new Error("YouTube did not provide a visible Tamil-song video result.");
      const chosen = candidates[Math.floor(Math.random() * candidates.length)];
      await page.goto((await validatePublicUrl(chosen.href)).href, { waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS });
      const playButton = page.locator("button.ytp-play-button").first();
      await playButton.waitFor({ state: "visible", timeout: 12_000 });
      const aria = await playButton.getAttribute("aria-label").catch(() => "");
      if (/play/i.test(aria ?? "")) await playButton.click({ timeout: 5_000 });
      const video = page.locator("video").first();
      await video.waitFor({ state: "attached", timeout: 10_000 });
      const started = await video.evaluate(async (element) => {
        const videoElement = element;
        const start = videoElement.currentTime;
        const limit = Date.now() + 8_000;
        while (Date.now() < limit) {
          if (!videoElement.paused && videoElement.currentTime > start + 0.25) return true;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return false;
      }).catch(() => false);
      const result = await state(session);
      return { ...result, playback: started ? "confirmed" : "not-confirmed", videoUrl: page.url(), message: started ? "Video playback was observed advancing. Audio output is not verified." : "The video page opened, but playback did not start or could not be confirmed. Try the visible YouTube Play control or a different result." };
    }
    throw Object.assign(new Error("Unknown browser action."), { status: 404 });
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      json(res, 200, { ok: true, name: "atlas-browser-session-manager", providerConfigured: Boolean(env.BROWSER_WS_ENDPOINT), serviceTokenConfigured: Boolean(env.SESSION_MANAGER_TOKEN), activeSessions: sessions.size, maxSessions, ttlMs: sessionTtlMs, state: shuttingDown ? "shutting-down" : "ready" });
      return;
    }
    if (!["POST", "DELETE"].includes(req.method ?? "")) { json(res, 405, { error: "Method not allowed." }); return; }
    if (!env.SESSION_MANAGER_TOKEN) { json(res, 503, { error: "SESSION_MANAGER_TOKEN is not configured on the Render service." }); return; }
    if (!sameSecret(env.SESSION_MANAGER_TOKEN, req.headers.authorization?.replace(/^Bearer\s+/i, ""))) { json(res, 401, { error: "Unauthorized service request." }); return; }
    let body;
    try { body = await readBody(req); } catch (error) { json(res, error.status ?? 400, { error: error.message }); return; }
    const owner = String(req.headers["x-atlas-owner"] ?? "").slice(0, 200);
    if (!owner) { json(res, 400, { error: "A client identity is required." }); return; }
    try {
      if (req.method === "POST" && url.pathname === "/v1/sessions") {
        if (shuttingDown) throw Object.assign(new Error("Session manager is shutting down; retry shortly."), { status: 503 });
        const { session, accessToken } = await makeSession(owner);
        if (body.url) await act(session, "navigate", { url: body.url });
        json(res, 201, { sessionId: session.id, sessionToken: accessToken, expiresAt: new Date(session.expiresAt).toISOString(), actionStatus: "launched", ...(await state(session)) });
        return;
      }
      const actionPath = url.pathname.match(/^\/v1\/sessions\/([0-9a-f-]{36})\/actions$/i);
      const closePath = url.pathname.match(/^\/v1\/sessions\/([0-9a-f-]{36})$/i);
      const id = actionPath?.[1] ?? closePath?.[1];
      if (!id) { json(res, 404, { error: "Unknown session-manager route." }); return; }
      const session = sessions.get(id);
      try { authorize(req, session, body); } catch (error) { json(res, error.status ?? 500, { error: error.message }); return; }
      if (closePath && req.method === "DELETE") {
        await closeSession(session);
        json(res, 200, { actionStatus: "closed", sessionId: id });
        return;
      }
      if (actionPath && req.method === "POST") {
        const result = await act(session, String(body.action ?? ""), body.payload ?? {});
        json(res, 200, result);
        return;
      }
      json(res, 405, { error: "Method not allowed for this route." });
    } catch (error) {
      const status = error.status ?? (error.code === "CONFIRMATION_REQUIRED" ? 403 : 400);
      json(res, status, { error: safeMessage(error, env.BROWSER_WS_ENDPOINT), code: error.code });
    }
  }

  const server = http.createServer((req, res) => { void handle(req, res); });
  const cleanupTimer = setInterval(() => {
    const time = now();
    for (const session of sessions.values()) if (time >= session.expiresAt) void closeSession(session);
  }, 15_000);
  cleanupTimer.unref();
  server.on("close", () => clearInterval(cleanupTimer));
  server.on("clientError", (_error, socket) => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));

  return {
    server,
    sessions,
    listen(port = Number(env.PORT || 10000), host = "0.0.0.0") { return new Promise((resolve) => server.listen(port, host, () => resolve(server.address()))); },
    async close() { shuttingDown = true; clearInterval(cleanupTimer); await Promise.all([...sessions.values()].map(closeSession)); await new Promise((resolve) => server.close(() => resolve())); },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const manager = createSessionManager();
  const address = await manager.listen();
  console.log(`Atlas session manager listening on ${typeof address === "object" ? address.port : address}`);
  const shutdown = () => { void manager.close().finally(() => process.exit(0)); };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
