# Atlas unified browser architecture (v1)

## Goal
Unify the existing hosted and Electron browser implementations behind a stable provider contract while preserving their current engines and wire protocols during migration.

## Current components
- Hosted MCP gateway and website: Vercel API routes.
- Cloud execution: Render session manager using Playwright and bundled Chromium.
- Desktop execution: separate Electron + React/Vite + Express + Playwright repository.
- Shared operation model: versioned contract schema plus TypeScript provider interfaces.

## Implemented in this branch
- Versioned provider request/response schema and contract regression test.
- Cloud adapter mapping the provider contract to the existing Render session-manager API.
- Cloud provider registry, now used by the MCP gateway to select the hosted provider.
- Desktop adapter mapping the provider contract to the existing Electron BrowserManager, plus a local provider registry.
- Verified Supabase identity at both MCP and standalone browser UI API boundaries; owner IDs are derived from the verified Supabase user and never accepted from request bodies.
- Per-user cloud session credentials are encrypted with AES-256-GCM and stored in a Supabase table through the server-only service-role API. The session token is not returned to MCP tools or the browser UI.
- Render creates a fresh Playwright BrowserContext for every session, isolating cookies, localStorage and tabs.
- MCP widget and standalone browser UI now pass session IDs only; credentials remain server-side.
- Regression tests cover provider schema, authentication, encrypted credential storage and per-session context isolation.

## Security invariants
1. Authenticate users at Vercel with Supabase Auth; derive owner identity from the verified UUID.
2. Authenticate Vercel-to-Render requests with the server-only session-manager secret.
3. Render independently verifies owner identity and the session capability token.
4. Keep session capability tokens encrypted at rest and out of prompts, logs, UI payloads and ordinary memory.
5. The Supabase credential table has RLS enabled and no anon/authenticated policies; only the service role is granted access.
6. Keep the AES-256-GCM encryption key separate from Supabase keys and store it only in Vercel server environment variables.
7. Validate public URLs and redirects at the browser network boundary.
8. Consequential actions must require explicit user confirmation. Neither the cloud MCP adapter nor the Render session manager accepts caller-supplied `confirmedSensitiveAction` booleans as authorization; the session manager rejects sensitive clicks, credential fills and all file transfers even when that flag is forged. These actions remain fail-closed until a trusted confirmation surface and signed, short-lived, one-time approval flow are implemented end-to-end.

## Cloud deployment prerequisites
Apply `supabase/migrations/20261220000100_atlas_browser_session_credentials.sql` to the linked Supabase project before creating cloud sessions. Configure these Vercel server-side variables:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (never expose to browser code)
- `ATLAS_SESSION_ENCRYPTION_KEY` (32 bytes encoded as base64 or 64 hex characters)
- `SESSION_MANAGER_URL`
- `SESSION_MANAGER_TOKEN`

Generate a separate encryption key, for example with `openssl rand -base64 32`. Do not reuse the session-manager secret or Supabase service-role key.

## Known boundaries and remaining work
- The cloud provider registry is connected to MCP and the standalone UI. The desktop provider registry is implemented in the desktop repository but is not yet connected to its AI agent/MCP entry points.
- Render browser/page state remains in process memory; a Render restart or free-tier spin-down closes active sessions. Only session capability credentials are durable.
- The Supabase migration must be applied in the actual project; repository code cannot prove that remote schema is deployed.
- The desktop app still needs a verified login/session principal before its provider adapter can be exposed through public routes.
- Signed, short-lived, one-time approval tokens and a trusted user-confirmation surface remain future work; sensitive cloud actions and file transfers are intentionally blocked at both the MCP and session-manager boundaries until that flow is complete. Distributed rate limiting, durable cloud browser state, cross-deployment provider discovery, shared identity and session-to-provider mapping also remain future work. Cloud MCP calls default to the cloud provider; an explicit local selection currently fails closed because no local adapter is registered in the cloud deployment. Callers must retain the same provider selection for all actions on a session.
- The provider contract is an integration boundary, not a claim that every feature has identical behavior on both engines.

## Verification
CI must pass the TypeScript build, unit/security/session-manager tests, provider contract tests, encrypted credential-store tests and widget tests. A successful CI run does not prove that Vercel environment variables, Supabase migration, Render deployment or a live MCP handshake are configured correctly.

- `api/browserOrchestrator.ts` is the cloud MCP orchestration boundary. Tests cover default selection, explicit selection, missing/offline provider rejection, and HTTP(S)-only start URL validation. It does not yet coordinate separate desktop and cloud processes.


## Session routing hardening
- The orchestrator now records each newly created session's provider and authenticated owner in a process-local binding. Follow-up actions and close operations reuse that binding, reject provider overrides, and reject a different owner. The binding map is ephemeral; after a service restart, the cloud-only deployment default and the credential store's owner check remain the fallback. This is not a durable multi-provider session directory.
