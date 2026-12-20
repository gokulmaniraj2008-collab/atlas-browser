import test from "node:test";
import { writeFile, unlink } from "node:fs/promises";
import assert from "node:assert/strict";
import { createSessionManager, createSerializedChromiumConnector, validatePublicUrl } from "../session-manager/server.mjs";

async function withManager(env, run) {
  const manager = createSessionManager({ env: { PORT: "0", ...env } });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try { await run(base); } finally { await manager.close(); }
}

const jsonHeaders = (owner = "test-owner", token = "test-internal-token") => ({
  "content-type": "application/json",
  authorization: `Bearer ${token}`,
  "x-atlas-owner": owner,
});

test("Chromium executable extraction is shared and launches are serialized", async () => {
  let pathCalls = 0;
  let activeLaunches = 0;
  let maxConcurrentLaunches = 0;
  let launchCalls = 0;
  const connector = createSerializedChromiumConnector({
    getExecutablePath: async () => {
      pathCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return "/tmp/atlas-test-chromium";
    },
    launchBrowser: async (executablePath) => {
      assert.equal(executablePath, "/tmp/atlas-test-chromium");
      launchCalls += 1;
      activeLaunches += 1;
      maxConcurrentLaunches = Math.max(maxConcurrentLaunches, activeLaunches);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeLaunches -= 1;
      return { executablePath };
    },
  });
  const browsers = await Promise.all([connector(), connector(), connector()]);
  assert.equal(pathCalls, 1);
  assert.equal(launchCalls, 3);
  assert.equal(maxConcurrentLaunches, 1);
  assert.equal(browsers.length, 3);
});

test("health reports the local Chromium browser mode", async () => {
  await withManager({ SESSION_MANAGER_TOKEN: "test-internal-token", RENDER_GIT_COMMIT: "test-commit" }, async (base) => {
    const response = await fetch(`${base}/health`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.providerConfigured, true);
    assert.equal(data.browserMode, "local-chromium");
    assert.equal(data.commit, "test-commit");
    assert.equal(data.activeSessions, 0);
  });
});

test("internal API rejects unauthenticated service calls", async () => {
  await withManager({ SESSION_MANAGER_TOKEN: "test-internal-token" }, async (base) => {
    const response = await fetch(`${base}/v1/sessions`, {
      method: "POST", headers: { "content-type": "application/json", "x-atlas-owner": "test-owner" }, body: "{}",
    });
    assert.equal(response.status, 401);
    assert.match((await response.json()).error, /unauthorized/i);
  });
});

test("missing internal secret returns an explicit setup error", async () => {
  await withManager({}, async (base) => {
    const response = await fetch(`${base}/v1/sessions`, {
      method: "POST", headers: jsonHeaders(), body: "{}",
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /SESSION_MANAGER_TOKEN/);
  });
});

test("local Chromium launch failures return a clear diagnostic and create no session", async () => {
  const manager = createSessionManager({ env: { PORT: "0", SESSION_MANAGER_TOKEN: "test-internal-token" }, connectBrowser: async () => { throw new Error("test binary unavailable"); } });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${base}/v1/sessions`, {
      method: "POST", headers: jsonHeaders(), body: "{}",
    });
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /Local Chromium launch failed/i);
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.activeSessions, 0);
  } finally { await manager.close(); }
});

test("malformed and oversized request bodies are rejected", async () => {
  await withManager({ SESSION_MANAGER_TOKEN: "test-internal-token" }, async (base) => {
    const invalid = await fetch(`${base}/v1/sessions`, {
      method: "POST", headers: jsonHeaders(), body: "{invalid",
    });
    assert.equal(invalid.status, 400);
    const large = await fetch(`${base}/v1/sessions`, {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ padding: "x".repeat(5_400_000) }),
    });
    assert.equal(large.status, 413);
  });
});

test("URL validation blocks local, private, and non-web schemes", async () => {
  for (const url of ["http://localhost", "http://127.0.0.1", "http://10.0.0.1", "http://192.168.1.1", "file:///etc/passwd", "javascript:alert(1)"]) {
    await assert.rejects(validatePublicUrl(url), /blocked|Only public HTTP\/HTTPS/);
  }
});

test("URL validation rejects embedded credentials", async () => {
  await assert.rejects(validatePublicUrl("https://user:pass@example.com/"), /without embedded credentials/);
});

class FakePage {
  constructor(url = "about:blank") { this.address = url; this.heading = url === "about:blank" ? "New tab" : new URL(url).hostname; this.closed = false; this.scrolls = []; }
  isClosed() { return this.closed; }
  url() { return this.address; }
  async title() { return this.heading; }
  async goto(url) { this.address = url; this.heading = new URL(url).hostname; }
  async reload() { this.heading += " refreshed"; }
  async waitForLoadState() {}
  async evaluate() { return "complete"; }
  async goBack() { return null; }
  async goForward() { return null; }
  async screenshot(options = {}) { this.lastScreenshot = options; return Buffer.from("fake-image"); }
  async setViewportSize(size) { this.viewport = size; }
  locator(selector) {
    const page = this;
    const locator = {
      first() { return this; },
      innerText: async () => selector === "body" ? `Visible content at ${page.address}` : `Visible ${selector}`,
      isVisible: async () => true,
      getAttribute: async () => null,
      fill: async (value) => { page.lastFill = value; },
      click: async () => { page.lastClick = selector; },
      count: async () => 1,
      waitFor: async (options) => { page.lastWait = options; },
      press: async (key) => { page.lastKey = key; },
      hover: async () => { page.lastHover = selector; },
      selectOption: async (value) => { page.lastSelected = value; },
      setInputFiles: async (file) => { page.lastUpload = file; },
      screenshot: async () => Buffer.from("fake-element-image"),
      evaluateAll: async () => [],
      locator: () => ({ evaluateAll: async () => [] }),
    };
    return locator;
  }
  keyboard = { press: async (key) => { this.lastKey = key; } };
  async waitForEvent(event) {
    if (event === "download") return { suggestedFilename: () => "atlas-test.txt", path: async () => this.downloadPath };
    throw new Error("Unexpected event " + event);
  }
  async waitForTimeout() {}
  async close() { this.closed = true; }
  mouse = { wheel: async (x, y) => { this.lastScroll = [x, y]; } };
}
class FakeContext {
  constructor() { const page = new FakePage(); page.context = () => this; this.pageList = [page]; }
  pages() { return this.pageList.filter((page) => !page.isClosed()); }
  async newPage() { const page = new FakePage(); page.context = () => this; this.pageList.push(page); return page; }
  async route() {}
}
class FakeBrowser {
  constructor() { this.context = new FakeContext(); this.contextList = [this.context]; this.closeCount = 0; this.listeners = {}; }
  contexts() { return this.contextList; }
  async newContext() { this.context = new FakeContext(); this.contextList.push(this.context); return this.context; }
  on(event, callback) { this.listeners[event] = callback; }
  async close() { this.closeCount += 1; }
}

test("each authenticated browser session receives a fresh isolated Chromium context", async () => {
  const fakeBrowser = new FakeBrowser();
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const launch = () => fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders(), body: "{}" });
    const first = await launch();
    const second = await launch();
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(fakeBrowser.contextList.length, 3); // default + one context per session
    assert.notEqual(fakeBrowser.contextList[1], fakeBrowser.contextList[2]);
  } finally { await manager.close(); }
});

test("browser fill, wait, keyboard, hover and extraction actions are dispatched", async () => {
  const fakeBrowser = new FakeBrowser();
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const launch = await fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders(), body: "{}" });
    const session = await launch.json();
    const action = async (name, payload = {}) => {
      const response = await fetch(`${base}/v1/sessions/${session.sessionId}/actions`, {
        method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: name, payload }),
      });
      if (response.status !== 200) throw new Error(await response.text());
      return response.json();
    };
    await action("fill", { selector: "input[name=q]", text: "atlas browser" });
    assert.equal(fakeBrowser.context.pages()[0].lastFill, "atlas browser");
    await action("wait", { selector: "#results", timeoutMs: 1000 });
    assert.equal(fakeBrowser.context.pages()[0].lastWait.state, "visible");
    await action("press", { key: "Enter" });
    assert.equal(fakeBrowser.context.pages()[0].lastKey, "Enter");
    await action("hover", { selector: "button.menu" });
    assert.equal(fakeBrowser.context.pages()[0].lastHover, "button.menu");
    const extracted = await action("extract", { selector: "body" });
    assert.match(extracted.extractedText, /Visible content at/);
    assert.equal(extracted.metadata.title, "New tab");
    assert.deepEqual(extracted.links, []);
    assert.deepEqual(extracted.structuredData, []);
  } finally { await manager.close(); }
});

test("browser supports full-page and element screenshots, dropdowns and mobile viewports", async () => {
  const fakeBrowser = new FakeBrowser();
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const session = await (await fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    const action = async (name, payload = {}) => {
      const response = await fetch(`${base}/v1/sessions/${session.sessionId}/actions`, {
        method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: name, payload }),
      });
      if (response.status !== 200) throw new Error(await response.text());
      return response.json();
    };
    const full = await action("screenshot", { fullPage: true });
    assert.equal(full.screenshotMode, "full-page");
    const element = await action("screenshot", { selector: "main" });
    assert.equal(element.screenshotMode, "element");
    await action("select", { selector: "select[name=sort]", value: "newest" });
    assert.equal(fakeBrowser.context.pages()[0].lastSelected, "newest");
    const mobile = await action("setViewport", { width: 390, height: 844 });
    assert.deepEqual(mobile.viewport, { width: 390, height: 844 });
    assert.deepEqual(fakeBrowser.context.pages()[0].viewport, { width: 390, height: 844 });
  } finally { await manager.close(); }
});

test("expired browser sessions return HTTP 410", async () => {
  let clock = 1_000;
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token", BROWSER_SESSION_TTL_MS: "60000" },
    connectBrowser: async () => new FakeBrowser(),
    now: () => clock,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const session = await (await fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    clock += 60_001;
    const response = await fetch(`${base}/v1/sessions/${session.sessionId}/actions`, {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: "state" }),
    });
    assert.equal(response.status, 410);
    assert.match((await response.json()).error, /expired/i);
  } finally { await manager.close(); }
});

test("active browser sessions extend idle expiry up to the maximum lifetime", async () => {
  let clock = 1_000;
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token", BROWSER_SESSION_TTL_MS: "60000" },
    connectBrowser: async () => new FakeBrowser(),
    now: () => clock,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const session = await (await fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    const action = () => fetch(`${base}/v1/sessions/${session.sessionId}/actions`, {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: "state" }),
    });
    clock += 50_000;
    assert.equal((await action()).status, 200);
    clock += 40_000;
    assert.equal((await action()).status, 200);
  } finally { await manager.close(); }
});

test("browser disconnect cleans up its session so it cannot be reused", async () => {
  const fakeBrowser = new FakeBrowser();
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const session = await (await fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    fakeBrowser.listeners.disconnected();
    const response = await fetch(`${base}/v1/sessions/${session.sessionId}/actions`, {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: "state" }),
    });
    assert.equal(response.status, 404);
    assert.equal(fakeBrowser.closeCount, 1);
  } finally { await manager.close(); }
});

test("session capability isolates owners, supports real action dispatch and closes cleanly", async () => {
  const fakeBrowser = new FakeBrowser();
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token", BROWSER_WS_ENDPOINT: "wss://browser.example.test?token=provider-secret" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const launchResponse = await fetch(`${base}/v1/sessions`, { method: "POST", headers: jsonHeaders("owner-a"), body: "{}" });
    assert.equal(launchResponse.status, 201);
    const session = await launchResponse.json();
    assert.ok(session.sessionId);
    assert.ok(session.sessionToken);
    assert.match(session.sessionToken, /^[A-Za-z0-9_-]{40,}$/);
    assert.equal(JSON.stringify(session).includes("provider-secret"), false);

    const makeAction = (owner, action, payload = {}, token = session.sessionToken) => fetch(`${base}/v1/sessions/${session.sessionId}/actions`, {
      method: "POST", headers: jsonHeaders(owner), body: JSON.stringify({ sessionToken: token, action, payload }),
    });
    const denied = await makeAction("owner-b", "state");
    assert.equal(denied.status, 403);
    const wrongCapability = await makeAction("owner-a", "state", {}, "not-the-capability");
    assert.equal(wrongCapability.status, 403);

    const nav = await makeAction("owner-a", "navigate", { url: "https://example.com/article" });
    assert.equal(nav.status, 200);
    assert.equal((await nav.json()).currentUrl, "https://example.com/article");

    const blocked = await makeAction("owner-a", "navigate", { url: "http://127.0.0.1/admin" });
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json()).error, /Private\/local/);

    const newTab = await makeAction("owner-a", "newTab", {});
    const tabs = (await newTab.json()).tabs;
    assert.equal(tabs.length, 2);
    const switched = await makeAction("owner-a", "switchTab", { tabId: tabs[0].tabId });
    assert.equal((await switched.json()).activeTabId, tabs[0].tabId);
    const closedTab = await makeAction("owner-a", "closeTab", { tabId: tabs[1].tabId });
    assert.equal((await closedTab.json()).tabs.length, 1);

    const closed = await fetch(`${base}/v1/sessions/${session.sessionId}`, { method: "DELETE", headers: jsonHeaders("owner-a"), body: JSON.stringify({ sessionToken: session.sessionToken }) });
    assert.equal(closed.status, 200);
    assert.equal(fakeBrowser.closeCount, 1);
    assert.equal((await (await fetch(`${base}/health`)).json()).activeSessions, 0);
  } finally { await manager.close(); }
});


test("reload tolerates slow DOMContentLoaded after navigation commits", async () => {
  const fakeBrowser = new FakeBrowser();
  fakeBrowser.newContext = async () => {
    fakeBrowser.context = new FakeContext();
    fakeBrowser.contextList.push(fakeBrowser.context);
    const page = fakeBrowser.context.pages()[0];
    page.reload = async () => { page.address = "https://example.com/reloaded"; };
    page.waitForLoadState = async (_state, options) => {
      if (options?.timeout === 5_000) throw new Error("Timeout 5000ms exceeded");
    };
    return fakeBrowser.context;
  };
  const manager = createSessionManager({ env: { SESSION_MANAGER_TOKEN: "test-internal-token" }, connectBrowser: async () => fakeBrowser });
  const address = await manager.listen(0, "127.0.0.1");
  const base = "http://127.0.0.1:" + address.port;
  try {
    const session = await (await fetch(base + "/v1/sessions", { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    const response = await fetch(base + "/v1/sessions/" + session.sessionId + "/actions", {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: "reload" }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.reloadCompleted, true);
    assert.equal(result.reloadStatus, "loaded-with-timeout");
    assert.match(result.currentUrl, /reloaded/);
  } finally { await manager.close(); }
});

test("browser routing permits embedded data and blob resources but blocks private network URLs", async () => {
  let routeHandler;
  const fakeBrowser = new FakeBrowser();
  fakeBrowser.newContext = async () => {
    fakeBrowser.context = new FakeContext();
    fakeBrowser.contextList.push(fakeBrowser.context);
    fakeBrowser.context.route = async (_pattern, handler) => { routeHandler = handler; };
    return fakeBrowser.context;
  };
  const manager = createSessionManager({ env: { SESSION_MANAGER_TOKEN: "test-internal-token" }, connectBrowser: async () => fakeBrowser });
  const address = await manager.listen(0, "127.0.0.1");
  const base = "http://127.0.0.1:" + address.port;
  const makeRoute = (url) => ({
    request: () => ({ url: () => url }), continued: false, aborted: false,
    async continue() { this.continued = true; }, async abort() { this.aborted = true; },
  });
  try {
    const session = await (await fetch(base + "/v1/sessions", { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    assert.ok(session.sessionId);
    const dataRoute = makeRoute("data:text/plain,hello");
    await routeHandler(dataRoute);
    assert.equal(dataRoute.continued, true);
    const blobRoute = makeRoute("blob:https://example.com/123");
    await routeHandler(blobRoute);
    assert.equal(blobRoute.continued, true);
    const privateRoute = makeRoute("http://127.0.0.1/private");
    await routeHandler(privateRoute);
    assert.equal(privateRoute.aborted, true);
  } finally { await manager.close(); }
});


test("new tab falls back to a protected isolated context when the active context hangs", async () => {
  const fakeBrowser = new FakeBrowser();
  fakeBrowser.context.newPage = () => new Promise(() => {});
  const fallbackContext = new FakeContext();
  const fallbackPage = new FakePage();
  fallbackContext.pageList = [fallbackPage];
  fallbackPage.context = () => fallbackContext;
  fallbackPage.title = () => new Promise(() => {});
  fallbackPage.locator = () => ({ innerText: () => new Promise(() => {}) });
  fakeBrowser.newPage = async () => fallbackPage;
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token", BROWSER_NEW_TAB_CONTEXT_TIMEOUT_MS: "250" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = "http://127.0.0.1:" + address.port;
  try {
    const session = await (await fetch(base + "/v1/sessions", { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    const response = await fetch(base + "/v1/sessions/" + session.sessionId + "/actions", {
      method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: "newTab" }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.tabs.length, 2);
    assert.ok(result.activeTabId);
  } finally { await manager.close(); }
});


test("browser uploads and downloads bounded files with explicit confirmation", async () => {
  const fakeBrowser = new FakeBrowser();
  const downloadPath = "/tmp/atlas-browser-transfer-test.txt";
  await writeFile(downloadPath, "download payload");
  fakeBrowser.newContext = async () => {
    fakeBrowser.context = new FakeContext();
    fakeBrowser.contextList.push(fakeBrowser.context);
    const page = fakeBrowser.context.pages()[0];
    page.downloadPath = downloadPath;
    page.locator = function(selector) {
      const locator = FakePage.prototype.locator.call(this, selector);
      locator.getAttribute = async (name) => name === "type" ? "file" : null;
      return locator;
    };
    return fakeBrowser.context;
  };
  const manager = createSessionManager({
    env: { SESSION_MANAGER_TOKEN: "test-internal-token" },
    connectBrowser: async () => fakeBrowser,
  });
  const address = await manager.listen(0, "127.0.0.1");
  const base = "http://127.0.0.1:" + address.port;
  try {
    const session = await (await fetch(base + "/v1/sessions", { method: "POST", headers: jsonHeaders(), body: "{}" })).json();
    const action = async (name, payload = {}) => {
      const response = await fetch(base + "/v1/sessions/" + session.sessionId + "/actions", {
        method: "POST", headers: jsonHeaders(), body: JSON.stringify({ sessionToken: session.sessionToken, action: name, payload }),
      });
      return { status: response.status, data: await response.json() };
    };
    const uploaded = await action("upload", { selector: "input[type=file]", filename: "hello.txt", mimeType: "text/plain", contentBase64: Buffer.from("hello upload").toString("base64"), confirmedSensitiveAction: true });
    assert.equal(uploaded.status, 200);
    assert.equal(fakeBrowser.context.pages()[0].lastUpload.buffer.toString(), "hello upload");
    const downloaded = await action("download", { selector: "a#download", confirmedSensitiveAction: true, timeoutMs: 5000 });
    assert.equal(downloaded.status, 200);
    assert.equal(Buffer.from(downloaded.data.downloadedFile.contentBase64, "base64").toString(), "download payload");
    assert.equal(downloaded.data.downloadedFile.filename, "atlas-test.txt");
  } finally {
    await manager.close();
    await unlink(downloadPath).catch(() => undefined);
  }
});
