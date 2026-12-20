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
  if (!managerUrl || !token) throw new Error("Browser controls are not configured. Set SESSION_MANAGER_URL and SESSION_MANAGER_TOKEN on the Vercel MCP service.");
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
  if (!response.ok) throw new Error(String(data.error || `Browser manager returned HTTP ${response.status}.`));
  return data;
}

function result(data: any, text = "Browser action completed.") {
  const content: any[] = [{ type: "text", text }];
  if (data?.screenshot && data?.mimeType) content.push({ type: "image", data: data.screenshot, mimeType: data.mimeType });
  return { content, structuredContent: data };
}

function fail(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error ?? "Browser action failed.");
  const status = raw.match(/\b(401|403|404|410|429|5\d{2})\b/)?.[1];
  const code = Number(status);
  let message = raw;
  if (code === 401) message = "Atlas session manager authentication failed (HTTP 401). Check the server-to-server SESSION_MANAGER_TOKEN configuration.";
  else if (code === 403) message = "Atlas denied access to this browser session (HTTP 403). Verify that the session belongs to this client and that its session token is correct.";
  else if (code === 404 || code === 410) message = "This Atlas browser session was not found or has expired. Launch a new browser session and retry.";
  else if (code === 429) message = "Atlas browser capacity or action rate limit reached. Close unused sessions or wait before retrying.";
  else if (code === 502 && /Local Chromium launch failed:/i.test(raw)) message = raw.replace(/wss?:\/\/[^\s)"']+/gi, "[remote browser endpoint]").slice(0, 500);
  else if (code >= 500) message = "Atlas session manager or local Chromium returned a server error (HTTP " + code + "). Check the Render service health and logs.";
  else if (/timeout|timed out/i.test(raw)) message = "The Atlas browser action timed out. Check Render session-manager health and retry the action.";
  else message = raw.replace(/wss?:\/\/[^\s)"']+/gi, "[redacted browser endpoint]").slice(0, 500);
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

function register(s: any, name: string, title: string, description: string, inputSchema: Record<string, any>, run: (args: any) => Promise<any>) {
  registerAppTool(s, name, {
    title,
    description,
    inputSchema,
    _meta: { ui: { resourceUri: RESOURCE_URI }, "openai/widgetDescription": "Atlas Browser local Chromium controls. Actions run in a real Playwright-controlled browser session; setup errors are reported rather than simulated." },
  }, async (args: any) => {
    try { return await run(args); }
    catch (error) { return fail(error); }
  });
}

export function registerBrowserTools(s: any, clientKey: string) {
  const sessionPath = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;
  const act = (args: any, action: string, payload: Record<string, unknown> = {}) =>
    callManager(`${sessionPath(args.sessionId)}/actions`, "POST", { sessionToken: args.sessionToken, action, payload }, clientKey);

  register(s, "browser_launch", "Launch browser", "Create an isolated, real Chromium session managed by Render through the Render local-Chromium session manager. Returns a random sessionId and a secret per-session sessionToken; pass both to every subsequent browser tool and do not share them. The session is held by the Render manager until TTL, explicit close, service restart, or provider failure.", {
    url: z.string().url().optional(),
  }, async ({ url }) => {
    const data = await callManager("/v1/sessions", "POST", { url }, clientKey);
    if (url) return result(data, `Browser launched and navigated to ${data.currentUrl}.`);
    return result(data, "Browser launched. Use browser_navigate to open a public webpage.");
  });

  register(s, "browser_navigate", "Navigate browser", "Navigate the active real browser tab to a public HTTP/HTTPS URL. Private/local targets and redirects are blocked.", {
    ...sessionFields, url: z.string().url(),
  }, async (args) => result(await act(args, "navigate", { url: args.url }), "Navigated the browser."));

  register(s, "browser_click", "Click visible element", "Click a visible element in the browser using a CSS selector or exact visible text. The action is real. Before sensitive login, purchase, upload/download, or account-change actions, obtain explicit user confirmation and set confirmedSensitiveAction=true.", {
    ...sessionFields, selector: z.string().max(300).optional(), text: z.string().max(300).optional(), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => result(await act(args, "click", { selector: args.selector, text: args.text, confirmedSensitiveAction: args.confirmedSensitiveAction }), "Clicked the requested visible browser element."));

  register(s, "browser_type", "Type into browser field", "Fill a visible page input selected by CSS. Credential and sensitive account inputs require explicit user confirmation. Use browser_upload for file inputs; never pass arbitrary JavaScript.", {
    ...sessionFields, selector: z.string().min(1).max(300), text: z.string().max(5000), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => result(await act(args, "type", { selector: args.selector, text: args.text, confirmedSensitiveAction: args.confirmedSensitiveAction }), "Typed into the visible browser field."));

  register(s, "browser_fill", "Fill browser field", "Fill a visible form field using Playwright locator.fill. Credential and sensitive account fields require explicit user confirmation. Use browser_upload for file inputs.", {
    ...sessionFields, selector: z.string().min(1).max(300), text: z.string().max(5000), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => result(await act(args, "fill", { selector: args.selector, text: args.text, confirmedSensitiveAction: args.confirmedSensitiveAction }), "Filled the visible browser field."));

  register(s, "browser_wait", "Wait for page element", "Wait for a CSS selector to become visible or hidden, with a bounded timeout.", {
    ...sessionFields, selector: z.string().min(1).max(300), state: z.enum(["visible", "hidden"]).optional(), timeoutMs: z.number().int().min(250).max(15000).optional(),
  }, async (args) => result(await act(args, "wait", { selector: args.selector, state: args.state, timeoutMs: args.timeoutMs }), "The requested page element reached its expected state."));

  register(s, "browser_select", "Select dropdown option", "Choose an option in a visible HTML select element using its value.", {
    ...sessionFields, selector: z.string().min(1).max(300), value: z.string().max(500),
  }, async (args) => result(await act(args, "select", { selector: args.selector, value: args.value }), "Selected the requested dropdown option."));
  register(s, "browser_upload", "Upload file to webpage", "Upload a user-provided file to a page input[type=file]. Files are limited to 3 MB; requires explicit user confirmation. Supply base64 file bytes.", {
    ...sessionFields, selector: z.string().min(1).max(300), filename: z.string().min(1).max(180), mimeType: z.string().max(120).optional(), contentBase64: z.string().min(1).max(4_200_000), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => result(await act(args, "upload", { selector: args.selector, filename: args.filename, mimeType: args.mimeType, contentBase64: args.contentBase64, confirmedSensitiveAction: args.confirmedSensitiveAction }), "Uploaded " + args.filename + " to the webpage."));
  register(s, "browser_download", "Download file from webpage", "Click a visible download link or button, wait for the browser download, and return the saved file as base64 (maximum 3 MB). Requires explicit user confirmation.", {
    ...sessionFields, selector: z.string().min(1).max(300), timeoutMs: z.number().int().min(1000).max(15000).optional(), confirmedSensitiveAction: sensitiveFlag,
  }, async (args) => {
    const data = await act(args, "download", { selector: args.selector, timeoutMs: args.timeoutMs, confirmedSensitiveAction: args.confirmedSensitiveAction });
    const file = data.downloadedFile;
    return result(data, file ? "Downloaded " + file.filename + " (" + file.size + " bytes)." : "Download completed.");
  });

  register(s, "browser_set_viewport", "Set browser viewport", "Set the active browser tab viewport to a desktop or mobile-sized viewport.", {
    ...sessionFields, width: z.number().int().min(320).max(1920), height: z.number().int().min(480).max(1600),
  }, async (args) => result(await act(args, "setViewport", { width: args.width, height: args.height }), `Browser viewport set to ${args.width}×${args.height}.`));

  register(s, "browser_press", "Press keyboard key", "Press a Playwright keyboard key or key combination, optionally focused on a visible selector.", {
    ...sessionFields, key: z.string().min(1).max(40), selector: z.string().max(300).optional(),
  }, async (args) => result(await act(args, "press", { key: args.key, selector: args.selector }), "Pressed the requested keyboard key."));

  register(s, "browser_hover", "Hover browser element", "Move the real browser pointer over a visible CSS selector or exact visible text.", {
    ...sessionFields, selector: z.string().max(300).optional(), text: z.string().max(300).optional(),
  }, async (args) => result(await act(args, "hover", { selector: args.selector, text: args.text }), "Hovered over the requested visible element."));

  register(s, "browser_extract", "Extract page content", "Extract bounded visible text and safe public links from the active page or a CSS-selected region.", {
    ...sessionFields, selector: z.string().max(300).optional(),
  }, async (args) => result(await act(args, "extract", { selector: args.selector }), "Extracted visible page text and safe links."));

  register(s, "browser_scroll", "Scroll browser page", "Scroll the active page by bounded vertical and horizontal pixel amounts.", {
    ...sessionFields, deltaX: z.number().int().min(-3000).max(3000).optional(), deltaY: z.number().int().min(-3000).max(3000).optional(),
  }, async (args) => result(await act(args, "scroll", { deltaX: args.deltaX, deltaY: args.deltaY }), "Scrolled the active browser page."));

  for (const [name, title, action] of [["browser_back", "Navigate back", "back"], ["browser_forward", "Navigate forward", "forward"], ["browser_reload", "Reload page", "reload"]] as const) {
    register(s, name, title, `${title} in the active browser tab.`, sessionFields, async (args) => result(await act(args, action), `${title} completed.`));
  }

  register(s, "browser_get_state", "Get browser state", "Return the actual active tab URL, title, visible text, tabs, action status, and session expiration.", sessionFields, async (args) => result(await act(args, "state"), "Current browser state."));

  register(s, "browser_screenshot", "Capture browser screenshot", "Capture a real JPEG screenshot of the active viewport, the full page, or a selected element.", {
    ...sessionFields, fullPage: z.boolean().optional(), selector: z.string().max(300).optional(),
  }, async (args) => {
    const data = await act(args, "screenshot", { fullPage: args.fullPage, selector: args.selector });
    return result(data, `Captured a ${data.screenshotMode || "viewport"} screenshot at ${data.currentUrl || "the current page"}.`);
  });

  register(s, "browser_new_tab", "Open browser tab", "Create a real browser tab and optionally navigate it to a public URL.", {
    ...sessionFields, url: z.string().url().optional(),
  }, async (args) => result(await act(args, "newTab", { url: args.url }), "Opened a new browser tab."));

  register(s, "browser_switch_tab", "Switch browser tab", "Switch the active browser tab using a tabId returned by browser_get_state.", {
    ...sessionFields, tabId: z.string().uuid(),
  }, async (args) => result(await act(args, "switchTab", { tabId: args.tabId }), "Switched the active browser tab."));

  register(s, "browser_close_tab", "Close browser tab", "Close a browser tab by tabId. The final tab cannot be closed; use browser_close to close the session.", {
    ...sessionFields, tabId: z.string().uuid(),
  }, async (args) => result(await act(args, "closeTab", { tabId: args.tabId }), "Closed the selected browser tab."));

  register(s, "browser_close", "Close browser", "Close the remote Chromium browser session immediately and release its Chromium resources. This action cannot be undone.", sessionFields, async (args) => {
    const data = await callManager(sessionPath(args.sessionId), "DELETE", { sessionToken: args.sessionToken }, clientKey);
    return result(data, "Browser session closed and resources released.");
  });

  register(s, "browser_youtube_play", "Play a Tamil song on YouTube", "Search YouTube for Tamil songs, choose a visible result at random, open it, attempt to start playback through the visible YouTube control, and verify that the video time advances. Reports playback only when observed; audio output is not verified. If YouTube blocks playback or requires interaction, returns that status without claiming success.", sessionFields, async (args) => {
    const data = await act(args, "youtubePlay");
    return result(data, data.playback === "confirmed" ? `Playback confirmed: ${data.title || data.videoUrl}. Video time advanced; audio output is not verified.` : data.message || "YouTube opened, but playback was not confirmed.");
  });
}
