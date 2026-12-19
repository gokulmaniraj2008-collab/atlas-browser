import { after, test } from "node:test";
import assert from "node:assert/strict";
import { validatePublicUrl } from "../api/browser.ts";
import { fetchReadablePage } from "../api/page.ts";

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

test("rejects private/reserved IPv4 and mapped IPv6 targets", async () => {
  for (const url of ["http://127.0.0.1", "http://10.0.0.1", "http://169.254.169.254", "http://192.0.2.1", "http://[::ffff:127.0.0.1]"]) {
    await assert.rejects(validatePublicUrl(url), /Private\/local addresses are blocked/);
  }
});

test("validates each redirect destination before fetching it", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } }); };
  await assert.rejects(fetchReadablePage("https://example.com/"), /Private\/local addresses are blocked/);
  assert.equal(calls, 1);
});

test("rejects a response exceeding the declared byte limit", async () => {
  globalThis.fetch = async () => new Response("", { status: 200, headers: { "content-type": "text/html", "content-length": "900000" } });
  await assert.rejects(fetchReadablePage("https://example.com/"), /maximum 800 KB/);
});

test("rejects oversized streaming bodies even without a content length", async () => {
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(810_000)); controller.close(); } }), { status: 200, headers: { "content-type": "text/html" } });
  await assert.rejects(fetchReadablePage("https://example.com/"), /maximum 800 KB/);
});
