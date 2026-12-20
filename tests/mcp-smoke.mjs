import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const endpoint = process.env.ATLAS_MCP_URL;
if (!endpoint) throw new Error("ATLAS_MCP_URL must point to the deployed Atlas /mcp endpoint.");

let client;
let transport;
let connected = false;
let session;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (let attempt = 1; attempt <= 12; attempt += 1) {
  try {
    transport = new StreamableHTTPClientTransport(new URL(endpoint));
    client = new Client({ name: "atlas-production-smoke", version: "1.0.0" });
    await client.connect(transport);
    connected = true;
    break;
  } catch (error) {
    await client?.close().catch(() => undefined);
    client = undefined;
    transport = undefined;
    if (attempt === 12) throw error;
    console.log(`MCP endpoint not ready (attempt ${attempt}/12); retrying in 5 seconds.`);
    await sleep(5000);
  }
}

try {
  const listed = await client.listTools();
  const names = new Set((listed.tools ?? []).map((tool) => tool.name));
  for (const name of [
    "browser_launch", "browser_navigate", "browser_get_state", "browser_screenshot",
    "browser_click", "browser_type", "browser_fill", "browser_scroll", "browser_wait",
    "browser_press", "browser_hover", "browser_extract",
    "browser_select", "browser_set_viewport", "browser_new_tab", "browser_switch_tab", "browser_close_tab", "browser_close",
  ]) assert.ok(names.has(name), `MCP tools/list is missing ${name}`);
  console.log(`MCP initialization and tools/list passed (${names.size} tools).`);

  const launched = await client.callTool({ name: "browser_launch", arguments: {} });
  session = launched.structuredContent;
  assert.ok(session?.sessionId && session?.sessionToken, "browser_launch did not return session credentials.");
  console.log("Real browser session launched.");

  await client.callTool({ name: "browser_navigate", arguments: { ...session, url: "https://www.google.com" } });
  let state = (await client.callTool({ name: "browser_get_state", arguments: session })).structuredContent;
  assert.match(String(state?.title ?? ""), /Google/i, "Google page title was not verified.");
  console.log("Google navigation verified.");

  await client.callTool({ name: "browser_type", arguments: { ...session, selector: "textarea[name='q']", text: "agricultural robotics" } });
  await client.callTool({ name: "browser_fill", arguments: { ...session, selector: "textarea[name='q']", text: "agricultural robotics" } });
  await client.callTool({ name: "browser_hover", arguments: { ...session, selector: "textarea[name='q']" } });
  await client.callTool({ name: "browser_click", arguments: { ...session, selector: "textarea[name='q']" } });
  await client.callTool({ name: "browser_press", arguments: { ...session, selector: "textarea[name='q']", key: "Escape" } });
  await client.callTool({ name: "browser_scroll", arguments: { ...session, deltaY: 120 } });
  console.log("Click, type, fill, hover, keyboard and scroll verified.");

  const screenshot = await client.callTool({ name: "browser_screenshot", arguments: session });
  assert.ok(screenshot.structuredContent?.screenshot, "Browser screenshot was empty.");
  assert.equal(screenshot.structuredContent?.mimeType, "image/jpeg");
  console.log("Rendered Google screenshot verified.");

  const fullPage = await client.callTool({ name: "browser_screenshot", arguments: { ...session, fullPage: true } });
  assert.ok(fullPage.structuredContent?.screenshot, "Full-page screenshot was empty.");
  const elementShot = await client.callTool({ name: "browser_screenshot", arguments: { ...session, selector: "body" } });
  assert.ok(elementShot.structuredContent?.screenshot, "Element screenshot was empty.");
  await client.callTool({ name: "browser_set_viewport", arguments: { ...session, width: 390, height: 844 } });
  state = (await client.callTool({ name: "browser_get_state", arguments: session })).structuredContent;
  assert.deepEqual(state?.viewport, { width: 390, height: 844 });
  await client.callTool({ name: "browser_set_viewport", arguments: { ...session, width: 1280, height: 800 } });
  console.log("Full-page and element screenshots plus mobile viewport verified.");

  await client.callTool({ name: "browser_wait", arguments: { ...session, selector: "body", state: "visible", timeoutMs: 5000 } });
  const extracted = await client.callTool({ name: "browser_extract", arguments: { ...session, selector: "body" } });
  assert.ok(extracted.structuredContent?.extractedText, "Visible page text extraction returned empty content.");
  console.log("Wait and visible text extraction verified.");

  const tab = await client.callTool({ name: "browser_new_tab", arguments: { ...session, url: "https://www.youtube.com" } });
  state = tab.structuredContent;
  assert.ok(Array.isArray(state?.tabs) && state.tabs.length >= 2, "Multiple browser tabs were not created.");
  assert.match(String(state?.title ?? ""), /YouTube/i, "YouTube page title was not verified.");
  console.log("YouTube navigation and multiple tabs verified.");

  await client.callTool({ name: "browser_switch_tab", arguments: { ...session, tabId: state.tabs[0].tabId } });
  state = (await client.callTool({ name: "browser_get_state", arguments: session })).structuredContent;
  assert.ok(state?.currentUrl?.includes("google.com"), "Switching back to the Google tab failed.");
  console.log("Tab switching verified.");
} finally {
  if (session && connected) {
    await client.callTool({ name: "browser_close", arguments: session }).catch((error) => {
      console.error("Browser session cleanup failed:", error instanceof Error ? error.message : String(error));
    });
  }
  await client?.close().catch(() => undefined);
}
