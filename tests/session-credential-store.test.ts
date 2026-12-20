import test from "node:test";
import assert from "node:assert/strict";
import { SupabaseCloudSessionCredentialStore } from "../api/supabaseSessionCredentialStore.ts";

const previous = {
  url: process.env.SUPABASE_URL,
  service: process.env.SUPABASE_SERVICE_ROLE_KEY,
  encryption: process.env.ATLAS_SESSION_ENCRYPTION_KEY,
};
const restore = () => {
  if (previous.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.url;
  if (previous.service === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.service;
  if (previous.encryption === undefined) delete process.env.ATLAS_SESSION_ENCRYPTION_KEY; else process.env.ATLAS_SESSION_ENCRYPTION_KEY = previous.encryption;
};
function configure() {
  process.env.SUPABASE_URL = "https://atlas-test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-secret";
  process.env.ATLAS_SESSION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
}

test("cloud session credential store encrypts tokens and scopes reads/deletes by owner", async () => {
  configure();
  const rows = new Map<string, Record<string, unknown>>();
  const calls: Array<{ url: URL; headers: Headers; body: string }> = [];
  const fetchMock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? "");
    calls.push({ url, headers, body });
    if (init?.method === "POST") {
      const row = JSON.parse(body) as Record<string, unknown>;
      rows.set(String(row.owner_id) + ":" + String(row.session_id), row);
      return new Response(null, { status: 201 });
    }
    if (init?.method === "GET") {
      const owner = url.searchParams.get("owner_id")?.slice(3) ?? "";
      const session = url.searchParams.get("session_id")?.slice(3) ?? "";
      const row = rows.get(owner + ":" + session);
      return Response.json(row ? [{ token_ciphertext: row.token_ciphertext, expires_at: row.expires_at }] : []);
    }
    if (init?.method === "DELETE") {
      const owner = url.searchParams.get("owner_id")?.slice(3) ?? "";
      const session = url.searchParams.get("session_id")?.slice(3) ?? "";
      rows.delete(owner + ":" + session);
      return new Response(null, { status: 204 });
    }
    return new Response("unexpected", { status: 405 });
  };
  try {
    const store = new SupabaseCloudSessionCredentialStore(fetchMock);
    const token = "high-entropy-session-token-value";
    await store.save("atlas_user_a", "123e4567-e89b-42d3-a456-426614174000", token, "2027-01-01T00:00:00.000Z");
    const stored = [...rows.values()][0];
    assert.ok(String(stored.token_ciphertext).startsWith("v1."));
    assert.equal(JSON.stringify(stored).includes(token), false);
    assert.equal(calls[0].headers.get("authorization"), "Bearer service-role-test-secret");
    assert.equal(await store.get("atlas_user_b", "123e4567-e89b-42d3-a456-426614174000"), null);
    assert.deepEqual(await store.get("atlas_user_a", "123e4567-e89b-42d3-a456-426614174000"), {
      token, expiresAt: "2027-01-01T00:00:00.000Z",
    });
    await store.delete("atlas_user_a", "123e4567-e89b-42d3-a456-426614174000");
    assert.equal(await store.get("atlas_user_a", "123e4567-e89b-42d3-a456-426614174000"), null);
  } finally { restore(); }
});

test("credential store rejects missing or malformed encryption configuration", async () => {
  configure();
  process.env.ATLAS_SESSION_ENCRYPTION_KEY = "not-a-32-byte-key";
  try {
    const store = new SupabaseCloudSessionCredentialStore(async () => Response.json([]));
    await assert.rejects(store.get("atlas_user", "123e4567-e89b-42d3-a456-426614174000"), /exactly 32 bytes/);
  } finally { restore(); }
});
