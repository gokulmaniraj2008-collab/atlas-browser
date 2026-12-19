import { validatePublicUrl } from "./browser.js";

const MAX_PAGE_BYTES = 800_000;
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 15_000;

function stripMarkup(source: string): string {
  return source
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12_000);
}

async function readBodyCapped(response: Response): Promise<string> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_PAGE_BYTES) {
    await response.body?.cancel();
    throw new Error("Page is too large to read (maximum 800 KB).");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PAGE_BYTES) {
        await reader.cancel();
        throw new Error("Page is too large to read (maximum 800 KB).");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

async function fetchWithValidatedRedirects(initial: URL): Promise<{ response: Response; finalUrl: URL }> {
  let url = initial;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    await validatePublicUrl(url.href);
    const response = await fetch(url, {
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; AtlasBrowser/0.2)",
        Accept: "text/html,text/plain;q=0.9",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, finalUrl: url };
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("Page redirect did not include a destination.");
    if (redirects === MAX_REDIRECTS) throw new Error("Page exceeded the maximum of 5 redirects.");
    url = new URL(location, url);
    await validatePublicUrl(url.href);
  }
  throw new Error("Too many redirects.");
}

export async function fetchReadablePage(rawUrl: string) {
  const target = await validatePublicUrl(rawUrl);
  const { response, finalUrl } = await fetchWithValidatedRedirects(target);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Page returned HTTP " + response.status + ".");
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html") && !contentType.includes("text/plain")) {
    await response.body?.cancel();
    throw new Error("Unsupported page content type. Atlas can read HTML and plain text only.");
  }
  const body = await readBodyCapped(response);
  const titleMatch = body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = stripMarkup(titleMatch?.[1] ?? finalUrl.hostname) || finalUrl.hostname;
  const text = stripMarkup(body);
  const links: Array<{ title: string; url: string }> = [];
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of body.matchAll(anchorPattern)) {
    const href = match[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawHref = href?.[1] ?? href?.[2] ?? href?.[3];
    const label = stripMarkup(match[2]).slice(0, 160);
    if (!rawHref || !label) continue;
    try {
      const target = new URL(rawHref, finalUrl);
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) continue;
      if (links.some((link) => link.url === target.href)) continue;
      links.push({ title: label, url: target.href });
      if (links.length >= 30) break;
    } catch { /* Skip malformed links. */ }
  }
  return { url: finalUrl.href, title, text, links };
}
