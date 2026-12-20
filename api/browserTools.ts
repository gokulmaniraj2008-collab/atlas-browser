import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

const RESOURCE_URI = "ui://atlas/browser-v1.html";
const sessionFields = {
  sessionId: z.string().uuid(),
  sessionToken: z.string().min(43).max(100),
};
const sensitiveFlag = z.boolean().optional().default(false).describe("Set true only after the user explicitly confirms the sensitive action in this conversation.");

async function callManager(path: string, method: "GET" | "POST" | "DELETE", body: Record<string, unknown>, clientKey: string) {
  const managerUrl = process.env.SESSION_MANAGER_URL;
  const token = process.env.SESSION_MANAGER_TOKEN;
  if (!managerUrl || !token) throw new Error("Remote browser controls are not configured. Set SESSION_MANAGER_URL and SESSION_MANAGER_TOKEN on the Vercel MCP service.");
  let base: URL;
  try { base = new URL(managerUrl); } catch { throw new Error("SESSION_MANAGER_URL must be a valid HTTPS URL."); }
  if (base.protocol !== "https:") throw new Error("SESSION_MANAGER_URL must use HTTPS.");
  const target = new URL(path, base);
  const response = await fetch(target, {
    method,
    headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json", "x-atlas-owner": clientKey },
    body: method === "GET" ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const data = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok) throw new Error(String(data.error || `Remote browser manager returned HTTP ${response.status}.`));
  return data;
}

function result(data: any, text = "Browser action completed.") {
  const content: any[] = [{ type: "text", text }];
  if (data?.screenshot && data?.mimeType) content.push({ type: "image", data: data.screenshot, mimeType: data.mimeType });
  return { content, structuredContent: data };
}

function fail(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error ?? "Browser action failed.");
  const status = raw.match(/(?:unexpected response|response)\\D{0,20}(401|403|404|429|5\\d{2})\\b/i)?.[1]
    ?? raw.match(/\\b(401|403|404|429|5\\d{2})\\s+(?:Unauthorized|Forbidden|Not Found|Too Many Requests|Bad Gateway|Service Unavailable)/i)?.[1];
  const code = Number(status);
  let message = raw;
  if (code === 401) message = "Remote browser provider authentication failed (HTTP 401). The browser provider rejected the WebSocket handshake before Chromium started. Verify the Browserless token is active, the endpoint region matches your account, and BROWSER_WS_ENDPOINT includes ?token=YOUR_API_KEY. Do not share the token.";
  else if (code === 403) message = "Remote browser provider denied access (HTTP 403). Check Browserless account permissions, token restrictions, and plan status.";
  else if (code === 404) message = "Remote browser provider endpoint not found (HTTP 404). Use the Playwright/CDP WebSocket endpoint from Browserless, not its REST API URL.";
  else if (code === 429) message = "Remote browser provider rate/concurrency limit reached (HTTP 429). Close unused sessions or check the Browserless plan limit.";
  else if (/timeout|timed out/i.test(raw)) message = "Remote browser provider connection timed out. Check provider availability, region, and account capacity.";
  else message = raw.replace(/wss?:\\/\\/[^\\s)"']+/gi, "[remote browser endpoint]").slice(0, 500);
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

function register(s: any, name: string, title: string, description: string, inputSchema: Record<string, any>, run: (args: any) => Promise<any>) {
  registerAppTool(s, name, {
    title,
    description,
    inputSchema,
    _meta: { ui: { resourceUri: RESOURCE_URI }, "openai/widgetDescription": "Atlas Browser remote Chromium controls. Actions run in a real Playwright-controlled browser session; setup errors are reported rather than simulated." },
  }, async (args: any) => {
    try { return await run(args); }
    catch (error) { return fail(error); }
  });
}

export function registerBrowserTools(s: any, clientKey: string) {
  const sessionPath = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;
  const act = (args: any, action: string, payload: Record<string, unknown> = {}) =>
    callManager(`${sessionPath(args.sessionId)}/actions`, "POST", { sessionToken: args.sessionToken, action, payload }, clientKey);

  register(s, "browser_launch", "Launch remote browser", "Create an isolated, real remote Chromium session through Browserless and Playwright. Returns a random sessionId and a secret per-session sessionToken; pass both to every subsequent browser tool and do not share them. The session is held by the Render manager until TTL, explicit close, service restart, or provider failure.", {
    url: z.string().url().optional(),
  }, async ({ url }) => {
    const data = await callManager("/v1/sessions", "POST", { url }, clientKey);
    if (url) return result(data, `Remote browser launched and navigated to ${data.currentUrl}.`);
    return result(data, "Remote browser launched. Use browser_navigate to open a public webpage.");
  });

  register(s, "browser_navigate", "Navigate browser", "Navigate the active real browser tab to a public HTTP/HTTPS URL. Private/local targets and redirects are blocked.", {
    ...sessionFields, url: z.string().url(),
  }, async (args) => result(await act(args, "navigate", { url: args.url }), "Navigated the remote browser."));

  register(s, "browser_click", "Click visible element", "Click a visible element in the remote browser using a CSS selector or exact visible text. The action is real. Before sensitive login, purchase, upload/download, or account-change actions, obtain explicit user confirmation and set confirmedSensitiveAction=true.", {
    ...sessionFields, selector: z.string().max(300).optional(), text: z.string().max(300).optional(), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => result(await act(args, "click", { selector: args.selector, text: args.text, confirmedSensitiveAction: args.confirmedSensitiveAction }), "Clicked the requested visible browser element."));

  register(s, "browser_type", "Type into browser field", "Fill a visible page input selected by CSS. Credential and sensitive account inputs require explicit user confirmation; file uploads are not supported. Never pass arbitrary JavaScript.", {
    ...sessionFields, selector: z.string().min(1).max(300), text: z.string().max(5000), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => result(await act(args, "type", { selector: args.selector, text: args.text, confirmedSensitiveAction: args.confirmedSensitiveAction }), "Typed into the visible browser field."));

  register(s, "browser_scroll", "Scroll browser page", "Scroll the active page by bounded vertical and horizontal pixel amounts.", {
    ...sessionFields, deltaX: z.number().int().min(-3000).max(3000).optional(), deltaY: z.number().int().min(-3000).max(3000).optional(),
  }, async (args) => result(await act(args, "scroll", { deltaX: args.deltaX, deltaY: args.deltaY }), "Scrolled the active browser page."));

  for (const [name, title, action] of [["browser_back", "Navigate back", "back"], ["browser_forward", "Navigate forward", "forward"], ["browser_reload", "Reload page", "reload"]] as const) {
    register(s, name, title, `${title} in the active remote browser tab.`, sessionFields, async (args) => result(await act(args, action), `${title} completed.`));
  }

  register(s, "browser_get_state", "Get browser state", "Return the actual active tab URL, title, visible text, tabs, action status, and session expiration.", sessionFields, async (args) => result(await act(args, "state"), "Current remote browser state."));

  register(s, "browser_screenshot", "Capture browser screenshot", "Capture a JPEG screenshot of the current real remote browser tab.", sessionFields, async (args) => {
    const data = await act(args, "screenshot");
    return result(data, `Captured the active browser tab at ${data.currentUrl || "the current page"}.`);
  });

  register(s, "browser_new_tab", "Open browser tab", "Create a real browser tab and optionally navigate it to a public URL.", {
    ...sessionFields, url: z.string().url().optional(),
  }, async (args) => result(await act(args, "newTab", { url: args.url }), "Opened a new remote browser tab."));

  register(s, "browser_switch_tab", "Switch browser tab", "Switch the active browser tab using a tabId returned by browser_get_state.", {
    ...sessionFields, tabId: z.string().uuid(),
  }, async (args) => result(await act(args, "switchTab", { tabId: args.tabId }), "Switched the active browser tab."));

  register(s, "browser_close_tab", "Close browser tab", "Close a remote browser tab by tabId. The final tab cannot be closed; use browser_close to close the session.", {
    ...sessionFields, tabId: z.string().uuid(),
  }, async (args) => result(await act(args, "closeTab", { tabId: args.tabId }), "Closed the selected browser tab."));

  register(s, "browser_close", "Close remote browser", "Close the remote Chromium browser session immediately and release its Browserless resources. This action cannot be undone.", sessionFields, async (args) => {
    const data = await callManager(sessionPath(args.sessionId), "DELETE", { sessionToken: args.sessionToken }, clientKey);
    return result(data, "Remote browser session closed and resources released.");
  });

  register(s, "browser_youtube_play", "Play a Tamil song on YouTube", "Search YouTube for Tamil songs, choose a visible result at random, open it, attempt to start playback through the visible YouTube control, and verify that the video time advances. Reports playback only when observed; audio output is not verified. If YouTube blocks playback or requires interaction, returns that status without claiming success.", sessionFields, async (args) => {
    const data = await act(args, "youtubePlay");
    return result(data, data.playback === "confirmed" ? `Playback confirmed: ${data.title || data.videoUrl}. Video time advanced; audio output is not verified.` : data.message || "YouTube opened, but playback was not confirmed.");
  });
}
