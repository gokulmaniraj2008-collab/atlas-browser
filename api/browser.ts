import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const NAVIGATION_TIMEOUT_MS = 20_000;
const MAX_SCREENSHOT_BYTES = 1_500_000;
const MAX_REQUESTS_PER_MINUTE = 8;
const MAX_CONCURRENT_BROWSERS = 2;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, { startedAt: number; count: number }>();
let activeBrowsers = 0;
const MAX_REQUESTS_PER_MINUTE = 8;
const MAX_CONCURRENT_BROWSERS = 2;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, { startedAt: number; count: number }>();
let activeBrowsers = 0;

type Address = { address: string; family: number };

function isBlockedAddress(address: string): boolean {
  const value = address.toLowerCase().split("%", 1)[0];
  if (isIP(value) === 4) {
    const [a, b] = value.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19));
  }
  if (isIP(value) === 6) {
    return value === "::" || value === "::1" || value.startsWith("fe8") ||
      value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb") ||
      value.startsWith("fc") || value.startsWith("fd") || value.startsWith("ff") ||
      value.startsWith("::ffff:127.") || value.startsWith("::ffff:10.") ||
      value.startsWith("::ffff:192.168.") || value.startsWith("::ffff:169.254.");
  }
  return true;
}

/** Reject non-public hosts and DNS names resolving to any non-public address. */
export async function validatePublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Only public HTTP/HTTPS URLs without embedded credentials are supported.");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Private/local addresses are blocked.");
  }
  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) throw new Error("Private/local addresses are blocked.");
    return url;
  }
  let addresses: Address[];
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("The page hostname could not be resolved.");
  }
  if (!addresses.length || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new Error("The page hostname resolves to a private or reserved network address.");
  }
  return url;
}

async function guardContext(context: BrowserContext): Promise<void> {
  await context.route("**/*", async (route) => {
    try {
      await validatePublicUrl(route.request().url());
      await route.continue();
    } catch {
      await route.abort("blockedbyclient");
    }
  });
}

export async function capturePage(page: Page, rawUrl: string) {
  const target = await validatePublicUrl(rawUrl);
  await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
  const finalUrl = await validatePublicUrl(page.url());
  await page.waitForTimeout(500);
  const title = (await page.title()).slice(0, 300) || finalUrl.hostname;
  const image = await page.screenshot({ type: "jpeg", quality: 65, fullPage: false, timeout: 10_000 });
  if (image.byteLength > MAX_SCREENSHOT_BYTES) throw new Error("Screenshot exceeded the 1.5 MB response limit.");
  const pageText = (await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 4000);
  return { url: finalUrl.href, title, screenshot: image.toString("base64"), pageText };
}

export async function getRemoteScreenshot(rawUrl: string, clientKey = "anonymous") {
  const endpoint = process.env.BROWSER_WS_ENDPOINT;
  if (!endpoint) throw new Error("Browser screenshots are not configured. Set BROWSER_WS_ENDPOINT to a trusted Playwright Chromium CDP endpoint.");
  let ws: URL;
  try { ws = new URL(endpoint); } catch { throw new Error("BROWSER_WS_ENDPOINT must be a valid secure WebSocket URL."); }
  if (ws.protocol !== "wss:") throw new Error("BROWSER_WS_ENDPOINT must use secure wss:// transport.");

  const now = Date.now();
  let bucket = rateBuckets.get(clientKey);
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) {
    bucket = { startedAt: now, count: 0 };
    rateBuckets.set(clientKey, bucket);
  }
  if (bucket.count >= MAX_REQUESTS_PER_MINUTE) throw new Error("Screenshot rate limit exceeded. Try again in one minute.");
  if (activeBrowsers >= MAX_CONCURRENT_BROWSERS) throw new Error("Browser capacity is temporarily full. Try again shortly.");
  bucket.count += 1;
  activeBrowsers += 1;
  if (rateBuckets.size > 2000) {
    for (const [key, value] of rateBuckets) if (now - value.startedAt >= RATE_WINDOW_MS) rateBuckets.delete(key);
  }

  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  let context: BrowserContext | undefined;
  try {
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15_000 });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    await guardContext(context);
    const page = await context.newPage();
    return await capturePage(page, rawUrl);
  } finally {
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    activeBrowsers = Math.max(0, activeBrowsers - 1);
  }
}
