import type { VercelRequest } from "@vercel/node";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Validate the bearer token with Supabase Auth and return a stable owner key.
 * Never accept user IDs or owner keys from request bodies or custom headers. */
export async function authenticateSupabaseUser(
  req: VercelRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) throw Object.assign(
    new Error("Atlas authentication is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY."),
    { status: 503 },
  );
  let base: URL;
  try { base = new URL(supabaseUrl); }
  catch { throw Object.assign(new Error("SUPABASE_URL must be a valid HTTPS URL."), { status: 503 }); }
  if (base.protocol !== "https:") throw Object.assign(new Error("SUPABASE_URL must use HTTPS."), { status: 503 });

  const header = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || match[1].length > 8192) throw Object.assign(new Error("Sign in to Atlas Browser and provide a valid access token."), { status: 401 });

  let response: Response;
  try {
    response = await fetchImpl(new URL("/auth/v1/user", base), {
      headers: { apikey: anonKey, Authorization: "Bearer " + match[1] },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
  } catch {
    throw Object.assign(new Error("Atlas authentication service is temporarily unavailable."), { status: 503 });
  }
  if (!response.ok) throw Object.assign(new Error("Atlas login is invalid or expired. Sign in again."), { status: 401 });
  const user = await response.json() as { id?: string };
  if (!user.id || !UUID.test(user.id)) throw Object.assign(new Error("Supabase returned an invalid user identity."), { status: 401 });
  return "atlas_" + user.id;
}
