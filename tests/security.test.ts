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


test("MCP authentication rejects missing Supabase bearer tokens", async () => {
  const { authenticateSupabaseUser } = await import("../api/auth.ts");
  const previousUrl = process.env.SUPABASE_URL;
  const previousKey = process.env.SUPABASE_ANON_KEY;
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  try {
    await assert.rejects(
      authenticateSupabaseUser({ headers: {} } as never, async () => new Response("{}")),
      /Sign in to Atlas Browser/,
    );
  } finally {
    if (previousUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = previousKey;
  }
});

test("MCP authentication derives the owner from the verified Supabase user", async () => {
  const { authenticateSupabaseUser } = await import("../api/auth.ts");
  const previousUrl = process.env.SUPABASE_URL;
  const previousKey = process.env.SUPABASE_ANON_KEY;
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  const userId = "123e4567-e89b-42d3-a456-426614174000";
  let requestedUrl = "";
  let requestedAuthorization = "";
  try {
    const owner = await authenticateSupabaseUser(
      { headers: { authorization: "Bearer valid-test-token" } } as never,
      async (input, init) => {
        requestedUrl = String(input);
        requestedAuthorization = new Headers(init?.headers).get("authorization") || "";
        return new Response(JSON.stringify({ id: userId }), { status: 200, headers: { "content-type": "application/json" } });
      },
    );
    assert.equal(owner, "atlas_" + userId);
    assert.equal(requestedUrl, "https://example.supabase.co/auth/v1/user");
    assert.equal(requestedAuthorization, "Bearer valid-test-token");
  } finally {
    if (previousUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = previousKey;
  }
});

test("MCP authentication rejects expired Supabase access tokens", async () => {
  const { authenticateSupabaseUser } = await import("../api/auth.ts");
  const previousUrl = process.env.SUPABASE_URL;
  const previousKey = process.env.SUPABASE_ANON_KEY;
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_ANON_KEY = "test-anon-key";
  try {
    await assert.rejects(
      authenticateSupabaseUser({ headers: { authorization: "Bearer expired-token" } } as never, async () => new Response("{}", { status: 401 })),
      /login is invalid or expired/,
    );
  } finally {
    if (previousUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = previousKey;
  }
});
