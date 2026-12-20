# Atlas Browser Full-Stack ZIP Audit

**Reviewed source:** `atlas-browser-dec-20-2026-10-39-36-am.zip`  
**Review date:** 2026-12-20  
**Target repository:** `gokulmaniraj2008-collab/atlas-browser`  
**Decision:** Do not deploy or replace the current production browser with this ZIP until the security blockers below are fixed.

## What the ZIP contains

The archive is a separate full-stack application: React 19 + Vite UI, Express + WebSocket server, Playwright Chromium manager, CDP screencast streaming, HTML5/YouTube playback controls, a Gemini-powered agent, an MCP JSON-RPC server with 19 tools, persistent bookmarks/history/downloads, and a 15-test Chromium verification suite.

It is not a drop-in patch for the current repository. Its server contract, UI, package manifest, runtime, and deployment model differ from the existing Vercel UI + Render session-manager architecture. Replacing root files would remove existing browser APIs, the Vercel UI proxy, MCP widget, and deployment configuration.

## Blocking security findings

1. **Unauthenticated browser control APIs.** Most `/api/*` routes (session creation, navigation, clicks, typing, media control, agent execution, downloads, settings, and test execution) have no authentication middleware. The optional token protects only `POST /api/mcp`; it does not protect `/api/mcp/call` or the other APIs.
2. **Unauthenticated WebSocket control.** `/ws/browser` accepts connections without checking an Origin or an access token. A remote page can attempt a cross-origin WebSocket connection and send subscription, pointer, and keyboard messages.
3. **Shared predictable default session.** Requests default to session ID `default`, and caller-supplied session IDs are accepted after simple character filtering. There is no authenticated per-user ownership boundary, so clients can target the same browser session.
4. **Incomplete SSRF protection.** Navigation rejects several literal private/loopback IPs and metadata hostnames, but it does not resolve hostnames and reject private DNS answers, nor does the browser request-routing layer revalidate every request and redirect. This leaves DNS-rebinding and redirect-based private-network access concerns.
5. **Sensitive actions are not consistently gated.** The AI agent uses a sensitive-action heuristic, but direct MCP and REST browser actions call click/type/fill/press handlers without a common mandatory confirmation gate. An MCP caller can therefore bypass the agent's confirmation flow.
6. **MCP exposure is inconsistent.** The MCP tools listing and direct tool-call endpoints are public even when `ATLAS_MCP_TOKEN` is configured.

These findings mean the ZIP should be treated as an experimental codebase, not exposed as a public Render service or connected to a public MCP endpoint in its current form.

## Other review notes

- The ZIP includes runtime state under `.atlas-data/` and a generated sample video. These are runtime artifacts and must not be committed as application source or used to overwrite existing user data.
- The sample-video route depends on a generated WebM fixture and optionally invokes `ffmpeg`; production availability should be tested on the target host.
- The ZIP's `npm install` did not complete in the review environment (dependency installation timed out), so a full TypeScript build and Chromium test run could not be verified. A global `tsc` invocation stopped because `vite/client` dependencies were not installed.
- The source documents a 15-test Chromium suite, but test execution has not been confirmed in this environment.

## Safe integration plan

1. Keep the current production root and Vercel/Render architecture intact.
2. Integrate the full-stack implementation in an isolated directory or dedicated branch first; exclude `.atlas-data/`, generated media, secrets, and local state.
3. Add mandatory authentication and per-user session isolation to every browser API, MCP route, and WebSocket connection.
4. Enforce SSRF checks at the browser request layer, including DNS resolution, redirects, IPv4/IPv6 private ranges, and metadata endpoints.
5. Centralize sensitive-action confirmation so REST, MCP, UI, and AI-agent callers all use the same policy.
6. Install dependencies, run type-check/build, run unit/security tests, then run real Chromium and WebSocket end-to-end tests before any production cutover.

## Current production source

The existing root application remains unchanged by this audit commit. The ZIP's feature set is valuable, especially live CDP streaming and real media playback, but it should be integrated only after the blockers above are addressed.
