import http from "node:http";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { chromium } from "playwright-core";
import bundledChromium from "@sparticuz/chromium";

const DEFAULT_TTL_MS = 15 * 60_000;
const MAX_TTL_MS = 60 * 60_000;
const DEFAULT_MAX_SESSIONS = 4;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_TRANSFER_BYTES = 3 * 1024 * 1024;
const ACTION_TIMEOUT_MS = 15_000;
const DNS_LOOKUP_TIMEOUT_MS = 4_000;
const MAX_TEXT_CHARS = 12_000;
const SENSITIVE_ACTION = /\b(buy|purchase|pay|checkout|place order|submit order|sign in|log in|login|register|create account|delete account|upload|download|transfer|withdraw|save changes|confirm payment)\b/i;

export function createSerializedChromiumConnector({ getExecutablePath, launchBrowser }) {
  let executablePathPromise;
  let launchQueue = Promise.resolve();
  return async function connect() {
    if (!executablePathPromise) executablePathPromise = Promise.resolve().then(getExecutablePath);
    let executablePath;
    try { executablePath = await executablePathPromise; }
    catch (error) { executablePathPromise = undefined; throw error; }
    const launch = launchQueue.then(() => launchBrowser(executablePath));
    launchQueue = launch.then(() => undefined, () => undefined);
    return launch;
  };
}

const connectBundledChromium = createSerializedChromiumConnector({
  getExecutablePath: async () => {
    console.log(JSON.stringify({ event: "atlas.chromium.executable_path.started" }));
    const path = await bundledChromium.executablePath();
    console.log(JSON.stringify({ event: "atlas.chromium.executable_path.ready" }));
    return path;
  },
  launchBrowser: async (executablePath) => {
    console.log(JSON.stringify({ event: "atlas.chromium.launch.started" }));
    const browser = await chromium.launch({
      headless: true,
      executablePath,
      timeout: 30_000,
      args: bundledChromium.args,
    });
    console.log(JSON.stringify({ event: "atlas.chromium.launch.ready" }));
    return browser;
  },
});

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

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

async function installPublicUrlGuard(context) {
  await context.route("**/*", async (route) => {
    const requestUrl = route.request().url();
    if (/^(?:data|blob|about):/i.test(requestUrl)) {
      await route.continue();
      return;
    }
    try {
      await validatePublicUrl(requestUrl);
      await route.continue();
    } catch (error) {
      let origin = "unknown";
      try { origin = new URL(requestUrl).origin; } catch { /* Keep the safe placeholder. */ }
      console.warn(JSON.stringify({ event: "atlas.request.blocked", origin, reason: safeMessage(error) }));
      await route.abort("blockedbyclient");
    }
  });
}

function sessionPages(session) {
  const contexts = session.contexts ?? [session.context];
  return contexts.flatMap((context) => context.pages()).filter((page) => !page.isClosed());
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
  let dnsTimer;
  try {
    addresses = await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("DNS lookup timed out.")), DNS_LOOKUP_TIMEOUT_MS); }),
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(/timed out/i.test(reason) ? "The page hostname resolution timed out." : "The page hostname could not be resolved.");
  } finally {
    if (dnsTimer) clearTimeout(dnsTimer);
  }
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

async function visibleState(session) {
  const pages = sessionPages(session);
  for (const page of pages) if (!session.pageIds.has(page)) session.pageIds.set(page, randomUUID());
  const resolvedTabs = await Promise.all(pages.map(async (page) => ({
    tabId: session.pageIds.get(page),
    url: page.url(),
    title: await withTimeout(page.title(), 1_500, "Page title timed out.").catch(() => ""),
    active: page === session.activePage,
  })));
  const page = session.activePage && !session.activePage.isClosed() ? session.activePage : pages[0];
  if (page) session.activePage = page;
  const text = page ? await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "") : "";
  const activeTabId = page ? session.pageIds.get(page) ?? null : null;
  const title = resolvedTabs.find((tab) => tab.tabId === activeTabId)?.title ?? "";
  return { actionStatus: "ok", currentUrl: page?.url() ?? "", title, pageText: text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS), tabs: resolvedTabs, activeTabId, expiresAt: new Date(session.expiresAt).toISOString() };
}

export function createSessionManager({ env = process.env, connectBrowser = connectBundledChromium, now = () => Date.now() } = {}) {
  const sessions = new Map();
  const sessionTtlMs = Math.min(MAX_TTL_MS, Math.max(60_000, Number(env.BROWSER_SESSION_TTL_MS || DEFAULT_TTL_MS)));
  const maxSessions = Math.min(16, Math.max(1, Number(env.BROWSER_MAX_SESSIONS || DEFAULT_MAX_SESSIONS)));
  const maxPerOwner = Math.min(maxSessions, Math.max(1, Number(env.BROWSER_MAX_SESSIONS_PER_CLIENT || 2)));
  const newTabContextTimeoutMs = Math.max(250, Math.min(10_000, Number(env.BROWSER_NEW_TAB_CONTEXT_TIMEOUT_MS || 5_000)));
  let shuttingDown = false;

  async function closeSession(session) {
    if (!sessions.has(session.id)) return;
    sessions.delete(session.id);
    clearInterval(session.rateResetTimer);
    await session.browser.close().catch(() => undefined);
  }

  async function makeSession(owner) {

    if (sessions.size >= maxSessions) throw Object.assign(new Error("Browser session capacity is full. Close an unused session or try later."), { status: 429 });
    const ownerHash = createHash("sha256").update(owner).digest("hex");
    const owned = [...sessions.values()].filter((session) => session.ownerHash === ownerHash).length;
    if (owned >= maxPerOwner) throw Object.assign(new Error("This client has reached its active browser session limit."), { status: 429 });
    let browser;
    try {
      console.log(JSON.stringify({ event: "atlas.session.browser_connect.started" }));
      browser = await connectBrowser();
      console.log(JSON.stringify({ event: "atlas.session.browser_connect.ready" }));
      // Never reuse Chromium's default/existing context: sessions belong to
      // different authenticated users and must not share cookies, localStorage,
      // open tabs, or page state.
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
      console.log(JSON.stringify({ event: "atlas.session.context.ready", reused: false }));
      await installPublicUrlGuard(context);
      console.log(JSON.stringify({ event: "atlas.session.routing.ready" }));
      const page = context.pages()[0] ?? await context.newPage();
      console.log(JSON.stringify({ event: "atlas.session.page.ready" }));
      const id = randomUUID();
      const accessToken = randomBytes(32).toString("base64url");
      const session = {
        id, ownerHash, accessHash: createHash("sha256").update(accessToken).digest("hex"),
        browser, context, contexts: [context], activePage: page, pageIds: new Map([[page, randomUUID()]]),
        createdAt: now(), lastActivity: now(), expiresAt: now() + sessionTtlMs,
        maxExpiresAt: now() + MAX_TTL_MS,
        actionCount: 0, actionWindowAt: now(), closed: false,
      };
      sessions.set(id, session);
      browser.on("disconnected", () => { void closeSession(session); });
      return { session, accessToken };
    } catch (error) {
      await browser?.close().catch(() => undefined);
      throw Object.assign(new Error(`Local Chromium launch failed: ${safeMessage(error)}`), { status: 502, code: "LOCAL_CHROMIUM_LAUNCH_FAILED" });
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
    session.expiresAt = Math.min(session.maxExpiresAt, session.lastActivity + sessionTtlMs);
    return session;
  }

  function basicState(session) {
    const pages = sessionPages(session);
    for (const page of pages) if (!session.pageIds.has(page)) session.pageIds.set(page, randomUUID());
    const page = session.activePage && !session.activePage.isClosed() ? session.activePage : pages[0];
    if (page) session.activePage = page;
    const activeTabId = page ? session.pageIds.get(page) ?? null : null;
    return {
      actionStatus: "ok",
      stateStatus: "partial",
      currentUrl: page?.url() ?? "",
      title: "",
      pageText: "",
      tabs: pages.map((item) => ({ tabId: session.pageIds.get(item), url: item.url(), title: "", active: item === page })),
      activeTabId,
      expiresAt: new Date(session.expiresAt).toISOString(),
    };
  }

  async function state(session) {
    try {
      return await withTimeout(visibleState(session), 5_000, "Browser state retrieval timed out.");
    } catch (error) {
      console.warn(JSON.stringify({ event: "atlas.state.partial", reason: safeMessage(error) }));
      return basicState(session);
    }
  }
  async function active(session) {
    if (!session.activePage || session.activePage.isClosed()) {
      session.activePage = sessionPages(session)[0] ?? await session.context.newPage();
      if (!session.pageIds.has(session.activePage)) session.pageIds.set(session.activePage, randomUUID());
    }
    return session.activePage;
  }

  async function act(session, action, payload = {}) {
    const page = await active(session);
    if (action === "navigate") {
      const url = await validatePublicUrl(String(payload.url ?? ""));
      let navigationTimedOut = false;
      try {
        await page.goto(url.href, { waitUntil: "commit", timeout: ACTION_TIMEOUT_MS });
      } catch (error) {
        if (!/timeout|timed out/i.test(error instanceof Error ? error.message : String(error))) throw error;
        navigationTimedOut = true;
        if (page.url() !== url.href) throw error;
      }
      const domContentLoadedTimedOut = await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).then(() => false, () => true);
      return { ...(await state(session)), navigationStatus: navigationTimedOut || domContentLoadedTimedOut ? "committed-but-still-loading" : "complete" };
    }
    if (action === "back" || action === "forward") {
      await (action === "back" ? page.goBack({ waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS }) : page.goForward({ waitUntil: "domcontentloaded", timeout: ACTION_TIMEOUT_MS })).catch(() => null);
      return state(session);
    }
    if (action === "reload") {
      let reloadTimedOut = false;
      try {
        await page.reload({ waitUntil: "commit", timeout: ACTION_TIMEOUT_MS });
      } catch (error) {
        if (!/timeout|timed out/i.test(error instanceof Error ? error.message : String(error))) throw error;
        reloadTimedOut = true;
      }
      const loadTimedOut = await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).then(() => false, () => true);
      const readyState = await page.evaluate(() => document.readyState).catch(() => "unknown");
      return { ...(await state(session)), reloadCompleted: readyState === "interactive" || readyState === "complete", reloadStatus: reloadTimedOut || loadTimedOut ? "loaded-with-timeout" : "complete" };
    }
    if (action === "state") return state(session);
    if (action === "screenshot") {
      const selector = String(payload.selector ?? "").trim();
      if (selector.length > 300) throw new Error("Screenshot selector must be 300 characters or fewer.");
      let image;
      if (selector) {
        const target = page.locator(selector).first();
        if (!(await target.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The screenshot target is not visible.");
        image = await target.screenshot({ type: "jpeg", quality: 55, animations: "disabled", caret: "hide", scale: "css", timeout: 10_000 });
      } else {
        image = await page.screenshot({ type: "jpeg", quality: 55, fullPage: payload.fullPage === true, animations: "disabled", caret: "hide", scale: "css", timeout: 15_000 });
      }
      if (image.byteLength > 1_500_000) throw new Error("Screenshot exceeded the 1.5 MB response limit.");
      const result = await state(session);
      return { ...result, screenshot: image.toString("base64"), mimeType: "image/jpeg", screenshotMode: selector ? "element" : payload.fullPage === true ? "full-page" : "viewport" };
    }
    if (action === "clickAt") {
      const x = Number(payload.x);
      const y = Number(payload.y);
      const viewport = page.viewportSize();
      if (!Number.isFinite(x) || !Number.isFinite(y) || !viewport || x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) {
        throw new Error("Click coordinates are outside the active browser viewport.");
      }
      const target = await page.evaluate(({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        if (!element) return null;
        const node = element.closest("a,button,input,textarea,select,[role=button],[role=link],[contenteditable=true],form") || element;
        return {
          tag: node.tagName.toLowerCase(),
          type: node.getAttribute("type") || "",
          autocomplete: node.getAttribute("autocomplete") || "",
          download: node.hasAttribute("download"),
          text: (node.innerText || node.getAttribute("aria-label") || node.getAttribute("title") || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500),
          href: node.getAttribute("href") || "",
        };
      }, { x, y });
      if (!target) throw new Error("No page element exists at that position.");
      const sensitive = target.type === "submit" || target.download ||
        /password|one-time-code|cc-|current-password|new-password/i.test(target.autocomplete) ||
        SENSITIVE_ACTION.test(target.text) ||
        /(?:checkout|purchase|payment|delete-account|signout|logout)/i.test(target.href);
      if (sensitive && payload.confirmedSensitiveAction !== true) {
        throw Object.assign(new Error("This page control may submit a login, payment, download, or account change. Confirm the action in Atlas tools before clicking."), { code: "CONFIRMATION_REQUIRED" });
      }
      await page.mouse.click(x, y);
      return state(session);
    }
    if (action === "keyboardType") {
      const text = String(payload.text ?? "");
      if (text.length > 5000) throw new Error("Keyboard text must be 5,000 characters or fewer.");
      const target = await page.evaluate(() => {
        const element = document.activeElement;
        if (!element) return null;
        return {
          tag: element.tagName.toLowerCase(),
          type: element.getAttribute("type") || "",
          autocomplete: element.getAttribute("autocomplete") || "",
          editable: element.isContentEditable,
        };
      });
      if (!target || !["input", "textarea"].includes(target.tag) && !target.editable) {
        throw new Error("Click a text field on the page before typing.");
      }
      if (target.type === "file") throw new Error("File upload through Atlas is not supported.");
      const sensitive = target.type === "password" ||
        /password|one-time-code|cc-/i.test(target.autocomplete);
      if (sensitive && payload.confirmedSensitiveAction !== true) {
        throw Object.assign(new Error("This field appears to contain credentials or sensitive account data. Confirm before typing."), { code: "CONFIRMATION_REQUIRED" });
      }
      await page.keyboard.insertText(text);
      return state(session);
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
    if (action === "fill") {
      const selector = String(payload.selector ?? "").trim();
      const value = String(payload.text ?? "");
      if (!selector || selector.length > 300 || value.length > 5000) throw new Error("Provide a selector up to 300 characters and text up to 5,000 characters.");
      const locator = page.locator(selector).first();
      if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The requested input is not visible.");
      const inputType = await locator.getAttribute("type").catch(() => null);
      const autocomplete = await locator.getAttribute("autocomplete").catch(() => null);
      const sensitive = inputType === "password" || inputType === "file" || /cc-|current-password|new-password|one-time-code/i.test(autocomplete ?? "");
      if (inputType === "file") throw new Error("File upload through Atlas is not supported.");
      if (sensitive && payload.confirmedSensitiveAction !== true) throw Object.assign(new Error("This input appears sensitive. Get explicit user confirmation before filling it."), { code: "CONFIRMATION_REQUIRED" });
      await locator.fill(value, { timeout: ACTION_TIMEOUT_MS });
      return state(session);
    }
    if (action === "wait") {
      const selector = String(payload.selector ?? "").trim();
      const timeout = Math.max(250, Math.min(15_000, Number(payload.timeoutMs ?? 5_000)));
      if (!selector || selector.length > 300) throw new Error("Provide a selector up to 300 characters.");
      await page.locator(selector).first().waitFor({ state: payload.state === "hidden" ? "hidden" : "visible", timeout });
      return state(session);
    }
    if (action === "select") {
      const selector = String(payload.selector ?? "").trim();
      const value = String(payload.value ?? "");
      if (!selector || selector.length > 300 || value.length > 500) throw new Error("Provide a selector up to 300 characters and a dropdown value up to 500 characters.");
      const locator = page.locator(selector).first();
      if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The requested dropdown is not visible.");
      await locator.selectOption(value, { timeout: ACTION_TIMEOUT_MS });
      return state(session);
    }
    if (action === "upload") {
      if (payload.confirmedSensitiveAction !== true) throw Object.assign(new Error("File upload requires explicit user confirmation."), { code: "CONFIRMATION_REQUIRED" });
      const selector = String(payload.selector ?? "").trim();
      const encoded = String(payload.contentBase64 ?? "");
      if (!selector || selector.length > 300 || !encoded || encoded.length > 4_200_000) throw new Error("Provide a file input selector and a base64 file up to 3 MB.");
      const buffer = Buffer.from(encoded, "base64");
      if (!buffer.length || buffer.length > MAX_TRANSFER_BYTES || buffer.toString("base64").replace(/=+$/,"") !== encoded.replace(/=+$/,"")) throw new Error("The uploaded file is empty, invalid, or larger than 3 MB.");
      const locator = page.locator(selector).first();
      if (!(await locator.count())) throw new Error("The requested file input was not found.");
      if ((await locator.getAttribute("type").catch(() => "")) !== "file") throw new Error("The upload target must be an input[type=file].");
      const filename = String(payload.filename ?? "upload.bin").replace(/[\\/:*?"<>|]/g, "_").slice(0, 180) || "upload.bin";
      const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(String(payload.mimeType ?? "")) ? String(payload.mimeType) : "application/octet-stream";
      await locator.setInputFiles({ name: filename, mimeType, buffer }, { timeout: ACTION_TIMEOUT_MS });
      return { ...(await state(session)), uploadedFile: { filename, mimeType, size: buffer.length } };
    }
    if (action === "download") {
      if (payload.confirmedSensitiveAction !== true) throw Object.assign(new Error("File download requires explicit user confirmation."), { code: "CONFIRMATION_REQUIRED" });
      const selector = String(payload.selector ?? "").trim();
      if (!selector || selector.length > 300) throw new Error("Provide a CSS selector for the download link or button.");
      const locator = page.locator(selector).first();
      if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The requested download control is not visible.");
      const timeoutMs = Math.max(1_000, Math.min(15_000, Number(payload.timeoutMs ?? 10_000)));
      const downloadEvent = page.waitForEvent("download", { timeout: timeoutMs });
      let download;
      try {
        await locator.click({ timeout: ACTION_TIMEOUT_MS });
        download = await downloadEvent;
      } catch (error) {
        downloadEvent.catch(() => undefined);
        throw error;
      }
      const filePath = await download.path();
      if (!filePath) throw new Error("The browser download did not produce a saved file.");
      const buffer = await readFile(filePath);
      if (!buffer.length || buffer.length > MAX_TRANSFER_BYTES) throw new Error("The downloaded file is empty or exceeds the 3 MB transfer limit.");
      const filename = String(download.suggestedFilename() ?? "download.bin").replace(/[\\/:*?"<>|]/g, "_").slice(0, 180) || "download.bin";
      const extension = filename.split(".").pop()?.toLowerCase() ?? "";
      const mimeType = ({ pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", zip: "application/zip" })[extension] ?? "application/octet-stream";
      return { ...(await state(session)), downloadedFile: { filename, mimeType, size: buffer.length, contentBase64: buffer.toString("base64") } };
    }
    if (action === "setViewport") {
      const width = Math.max(320, Math.min(1920, Math.round(Number(payload.width ?? 1280))));
      const height = Math.max(480, Math.min(1600, Math.round(Number(payload.height ?? 800))));
      await page.setViewportSize({ width, height });
      return { ...(await state(session)), viewport: { width, height } };
    }
    if (action === "press") {
      const key = String(payload.key ?? "").trim();
      const selector = String(payload.selector ?? "").trim();
      if (!key || key.length > 40 || selector.length > 300) throw new Error("Provide a valid keyboard key and optional selector.");
      if (selector) {
        const locator = page.locator(selector).first();
        if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The keyboard target is not visible.");
        await locator.press(key, { timeout: ACTION_TIMEOUT_MS });
      } else {
        await page.keyboard.press(key);
      }
      return state(session);
    }
    if (action === "hover") {
      const selector = String(payload.selector ?? "").trim();
      const text = String(payload.text ?? "").trim();
      if ((!selector && !text) || selector.length > 300 || text.length > 300) throw new Error("Provide a short visible selector or exact visible text target.");
      const locator = selector ? page.locator(selector).first() : page.getByText(text, { exact: true }).first();
      if (!(await locator.isVisible({ timeout: 3_000 }).catch(() => false))) throw new Error("The requested hover target is not visible.");
      await locator.hover({ timeout: ACTION_TIMEOUT_MS });
      return state(session);
    }
    if (action === "extract") {
      const selector = String(payload.selector ?? "body").trim() || "body";
      if (selector.length > 300) throw new Error("Extraction selector must be 300 characters or fewer.");
      const locator = page.locator(selector).first();
      if (!(await locator.count())) throw new Error("The extraction target was not found.");
      const text = (await locator.innerText({ timeout: ACTION_TIMEOUT_MS }).catch(() => "")).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS);
      const links = await locator.locator("a[href]").evaluateAll((nodes) => nodes.slice(0, 100).map((node) => ({ title: (node.textContent || "").trim().slice(0, 200), url: node.href }))).catch(() => []);
      const safeLinks = [];
      const checkedOrigins = new Set();
      for (const item of links.slice(0, 50)) {
        try {
          const url = new URL(String(item.url));
          if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) continue;
          if (!checkedOrigins.has(url.origin)) {
            await validatePublicUrl(url.origin);
            checkedOrigins.add(url.origin);
          }
          safeLinks.push({ title: String(item.title || "").trim(), url: url.href });
        } catch { /* Ignore unsafe, unresolved or non-web links. */ }
      }
      const metadata = {
        title: await page.title().catch(() => ""),
        description: await page.locator('meta[name="description"]').getAttribute("content").catch(() => null),
        canonical: await page.locator('link[rel="canonical"]').getAttribute("href").catch(() => null),
        headings: await page.locator("h1,h2,h3").evaluateAll((nodes) => nodes.slice(0, 30).map((node) => ({ level: node.tagName.toLowerCase(), text: (node.textContent || "").trim().slice(0, 300) })).filter((item) => item.text)).catch(() => []),
      };
      const structuredData = await page.locator('script[type="application/ld+json"]').evaluateAll((nodes) => nodes.slice(0, 10).map((node) => (node.textContent || "").trim()).filter(Boolean).map((raw) => {
        try { return JSON.parse(raw); } catch { return raw.slice(0, 4000); }
      })).catch(() => []);
      return { ...(await state(session)), extractedText: text, links: safeLinks, metadata, structuredData };
    }
    if (action === "scroll") {
      const deltaX = Math.max(-3000, Math.min(3000, Number(payload.deltaX ?? 0)));
      const deltaY = Math.max(-3000, Math.min(3000, Number(payload.deltaY ?? 600)));
      await page.mouse.wheel(deltaX, deltaY);
      await page.waitForTimeout(150);
      return state(session);
    }
    if (action === "newTab") {
      console.log(JSON.stringify({ event: "atlas.action.new_tab.started" }));
      let newPage;
      const primaryPagePromise = session.context.newPage();
      try {
        newPage = await withTimeout(primaryPagePromise, newTabContextTimeoutMs, "The active Chromium context did not create a tab in time.");
      } catch (error) {
        primaryPagePromise.then((latePage) => latePage.close().catch(() => undefined)).catch(() => undefined);
        console.warn(JSON.stringify({ event: "atlas.action.new_tab.context_fallback", reason: safeMessage(error) }));
        newPage = await withTimeout(session.browser.newPage(), 10_000, "Chromium could not create a fallback tab; restart the browser session and retry.");
        const fallbackContext = newPage.context();
        await installPublicUrlGuard(fallbackContext);
        if (!session.contexts.includes(fallbackContext)) session.contexts.push(fallbackContext);
      }
      console.log(JSON.stringify({ event: "atlas.action.new_tab.page_created", isolatedContext: newPage.context() !== session.context }));
      const tabId = randomUUID();
      session.pageIds.set(newPage, tabId);
      session.activePage = newPage;
      if (payload.url) {
        const url = await validatePublicUrl(String(payload.url));
        console.log(JSON.stringify({ event: "atlas.action.new_tab.url_validated", origin: url.origin }));
        let navigationTimedOut = false;
        try {
          await newPage.goto(url.href, { waitUntil: "commit", timeout: 10_000 });
        } catch (error) {
          if (!/timeout|timed out/i.test(error instanceof Error ? error.message : String(error))) throw error;
          navigationTimedOut = true;
          if (newPage.url() !== url.href) throw error;
        }
        const domContentLoadedTimedOut = await newPage.waitForLoadState("domcontentloaded", { timeout: 2_000 }).then(() => false, () => true);
        console.log(JSON.stringify({ event: "atlas.action.new_tab.navigation_complete", origin: url.origin, navigationTimedOut, domContentLoadedTimedOut }));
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
      if (sessionPages(session).length <= 1) throw new Error("Cannot close the final browser tab; close the browser session instead.");
      const id = session.pageIds.get(target);
      const owningContext = target.context();
      await target.close();
      session.pageIds.delete(target);
      if (owningContext !== session.context && owningContext.pages().length === 0) {
        await owningContext.close().catch(() => undefined);
        session.contexts = session.contexts.filter((context) => context !== owningContext);
      }
      if (target === session.activePage) session.activePage = sessionPages(session)[0];
      return { ...(await state(session)), closedTabId: id };
    }
    if (action === "youtubePlay") {
      const query = "Tamil songs";
      const resultsUrl = new URL("https://www.youtube.com/results");
      resultsUrl.searchParams.set("search_query", query);
      await page.goto((await validatePublicUrl(resultsUrl.href)).href, { waitUntil: "commit", timeout: ACTION_TIMEOUT_MS });
      await page.waitForLoadState("domcontentloaded", { timeout: 8_000 }).catch(() => undefined);
      const videos = page.locator("a#video-title");
      await videos.first().waitFor({ state: "visible", timeout: 12_000 });
      const candidates = await videos.evaluateAll((nodes) => nodes.map((node) => ({ href: node.href, label: (node.textContent || "").trim() })).filter((item) => item.label && new URL(item.href).hostname.endsWith("youtube.com") && new URL(item.href).pathname === "/watch").slice(0, 20));
      if (!candidates.length) throw new Error("YouTube did not provide a visible Tamil-song video result.");
      const chosen = candidates[Math.floor(Math.random() * candidates.length)];
      await page.goto((await validatePublicUrl(chosen.href)).href, { waitUntil: "commit", timeout: ACTION_TIMEOUT_MS });
      await page.waitForLoadState("domcontentloaded", { timeout: 8_000 }).catch(() => undefined);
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
      json(res, 200, { ok: true, name: "atlas-browser-session-manager", providerConfigured: true, browserMode: "local-chromium", serviceTokenConfigured: Boolean(env.SESSION_MANAGER_TOKEN), commit: env.RENDER_GIT_COMMIT ?? null, activeSessions: sessions.size, maxSessions, ttlMs: sessionTtlMs, state: shuttingDown ? "shutting-down" : "ready" });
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
        const action = String(body.action ?? "");
        console.log(JSON.stringify({ event: "atlas.action.started", action }));
        const result = await act(session, action, body.payload ?? {});
        console.log(JSON.stringify({ event: "atlas.action.completed", action }));
        json(res, 200, result);
        return;
      }
      json(res, 405, { error: "Method not allowed for this route." });
    } catch (error) {
      const status = error.status ?? (error.code === "CONFIRMATION_REQUIRED" ? 403 : 400);
      const message = safeMessage(error);
      if (status >= 500) console.error(JSON.stringify({ event: "atlas.session_manager_error", path: url.pathname, status, code: error.code ?? null, message }));
      json(res, status, { error: message, code: error.code });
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
