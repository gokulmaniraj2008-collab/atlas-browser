# Atlas unified browser architecture (v1)

## Purpose
This document establishes the compatibility contract for the hosted browser service and the desktop application. The schema in `contracts/browser-provider.v1.schema.json` defines the first versioned operation envelope.

## Existing implementation discovered
- Hosted UI and Vercel API routes: `api/browser.ts`, `api/browser-ui.ts`, `api/mcp.ts`.
- Remote execution: Render session manager in `session-manager/server.mjs`, with `/health`, `/v1/sessions`, and per-session `/actions`.
- Desktop counterpart: Electron + Express + Playwright in the separate Atlas desktop repository. It currently exposes different route shapes and its own agent/MCP lifecycle.

## Contract operations
- `capabilities`
- `session.create`
- `session.close`
- `tabs.list`
- `page.navigate`
- `page.observe`
- `action.execute`

Every request has a version and request ID. Every response has a version, request ID, and explicit `ok`; successful actions may include `verified`. Errors expose a stable code, safe message, and retryability. The schema is a compatibility envelope, not a replacement for service authentication.

## Security invariants
1. Authenticate the user at the Vercel/API boundary and derive the owner from the verified token.
2. The Render service must authenticate Vercel-to-Render calls and independently verify owner + session capability.
3. Never authorize based on a client-supplied owner/user ID.
4. Keep session tokens out of logs, task history, prompts, and ordinary memory.
5. Enforce URL/redirect safety at the browser network boundary.
6. Apply server-side upload limits and content validation.
7. Consequential actions require an approval record checked by the executing service, not just a UI checkbox.

## Migration sequence
1. Add the versioned contract schema (this branch).
2. Add a cloud adapter that maps current Vercel/Render operations to the provider-neutral contract.
3. Add a desktop adapter in the desktop repository.
4. Add a provider registry in the shared application/agent layer.
5. Add contract tests that run the same cases against fake, desktop, and cloud providers.
6. Migrate MCP and UI callers only after adapter parity is verified.

## Compatibility
Existing API routes remain in place during migration. Do not change the current session manager wire format until the adapter and regression suite are in place.

## Verification status
This branch adds the versioned schema and architecture record. It does not yet implement the adapter, unified identity, cloud workflows, persistent memory, voice, or cross-provider routing. CI must validate the schema and existing regression suites before this change is considered complete.
