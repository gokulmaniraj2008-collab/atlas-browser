import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { CloudSessionCredentialStore } from "./cloudBrowserProvider.js";

function encryptionKey(): Buffer {
  const raw = process.env.ATLAS_SESSION_ENCRYPTION_KEY || "";
  let key: Buffer;
  try {
    key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  } catch { throw new Error("ATLAS_SESSION_ENCRYPTION_KEY must be a 32-byte hex or base64 value."); }
  if (key.length !== 32) throw new Error("ATLAS_SESSION_ENCRYPTION_KEY must decode to exactly 32 bytes.");
  return key;
}

function encryptToken(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decryptToken(value: string): string {
  const [version, iv, tag, encrypted] = value.split(".");
  if (version !== "v1" || !iv || !tag || !encrypted) throw new Error("Stored browser session credential has an unsupported format.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}

export class SupabaseCloudSessionCredentialStore implements CloudSessionCredentialStore {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  private config(): { base: URL; key: string } {
    const raw = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!raw || !key) throw new Error("Cloud session credential storage requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
    const base = new URL(raw);
    if (base.protocol !== "https:") throw new Error("SUPABASE_URL must use HTTPS.");
    encryptionKey();
    return { base, key };
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const { base, key } = this.config();
    const response = await this.fetchImpl(new URL("/rest/v1/" + path, base), {
      ...init,
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        ...init.headers,
      },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Supabase session credential storage failed with HTTP " + response.status + ".");
    return response;
  }

  async save(ownerId: string, sessionId: string, token: string, expiresAt: string | null): Promise<void> {
    const row = { owner_id: ownerId, session_id: sessionId, token_ciphertext: encryptToken(token), expires_at: expiresAt };
    await this.request("atlas_browser_session_credentials?on_conflict=owner_id%2Csession_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(row),
    });
  }

  async get(ownerId: string, sessionId: string): Promise<{ token: string; expiresAt: string | null } | null> {
    const query = new URLSearchParams({
      select: "token_ciphertext,expires_at",
      owner_id: "eq." + ownerId,
      session_id: "eq." + sessionId,
      limit: "1",
    });
    const response = await this.request("atlas_browser_session_credentials?" + query.toString(), { method: "GET" });
    const rows = await response.json() as Array<{ token_ciphertext?: string; expires_at?: string | null }>;
    const row = rows[0];
    if (!row?.token_ciphertext) return null;
    return { token: decryptToken(row.token_ciphertext), expiresAt: row.expires_at ?? null };
  }

  async delete(ownerId: string, sessionId: string): Promise<void> {
    const query = new URLSearchParams({ owner_id: "eq." + ownerId, session_id: "eq." + sessionId });
    await this.request("atlas_browser_session_credentials?" + query.toString(), {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
}
