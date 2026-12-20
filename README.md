# Atlas Browser

Atlas Browser is an experimental MCP browser app with a mobile-responsive reader and a live Chromium control path. Vercel hosts the MCP gateway; a persistent Node.js session manager on Render launches and owns local Chromium sessions using `playwright-core` and the bundled `@sparticuz/chromium` runtime. **Browserless is not required.**

## Standalone browser website

The repository root now serves a Chrome-inspired Atlas Browser interface at `/`. It uses the same Render-managed, real Playwright Chromium engine as the MCP tools; the website does not fake page rendering with an iframe. The UI includes Supabase sign-in, tabs, omnibox/Google search, back/forward/reload, bookmarks, local history, page screenshots, a browser-tools panel (click, fill, extract, upload/download), keyboard shortcuts, mobile layout and session reconnection within the same browser tab. Session capability tokens are encrypted and held server-side; the UI receives only session IDs.

The standalone UI calls `/api/browser-ui`, a same-origin Vercel proxy. It supports `health`, `auth-config`, `launch`, `action` and `close` operations. All session operations require a valid Supabase bearer token; the authenticated owner is derived server-side.

## Current capabilities

- `search_web`: uses Tavily when configured; otherwise searches with Bing RSS and a DuckDuckGo fallback. YouTube-specific intent may use the public YouTube video feed, with a search fallback. URLs are screened and results are deduplicated and capped.
- `open_page`: fetches public HTML/plain text, validates redirects, caps streamed response data, and extracts a title, readable text, and sanitized links. Page scripts do not execute inside the reader; script-heavy pages may be incomplete.
- `get_screenshot`: captures a public URL in a temporary isolated session managed by Render's local Chromium process.
- Persistent browser tools: `browser_launch`, `browser_navigate`, `browser_click`, `browser_type`, `browser_scroll`, `browser_back`, `browser_forward`, `browser_reload`, `browser_get_state`, `browser_screenshot`, `browser_new_tab`, `browser_switch_tab`, `browser_close_tab`, `browser_close`, and `browser_youtube_play`.
- The Vercel MCP gateway uses the provider registry and a cloud adapter to call Render over HTTPS. Per-session capability tokens are AES-256-GCM encrypted in Supabase and never returned to MCP tools or the browser UI.
- The standalone website and in-chat widget provide address navigation, Back/Forward/Reload, tab controls, visible click/type/scroll actions, screenshots, status and session expiry.
- `browser_youtube_play` reports playback only when advancing video time is observed; audio output is not verified. Autoplay blocks, consent screens and anti-bot interstitials are reported as unconfirmed/errors.

## Architecture

- **ChatGPT / compatible MCP host:** connects to the MCP endpoint and displays the app.
- **Vercel:** stateless Streamable HTTP MCP gateway at `/mcp` (rewritten to `/api/mcp`).
- **Render:** persistent Node.js session manager; launches bundled local Chromium and maintains in-memory browser/page/tab state.
- **Playwright:** controls the local Chromium process; no external CDP provider is used.

## Deployment and environment

### Render session manager

Deploy the repository Blueprint from [`render.yaml`](./render.yaml) as the Render Web Service `atlas-browser-session-manager`.

Required secret:
- `SESSION_MANAGER_TOKEN`: a high-entropy random secret. Keep it private; never commit it or expose it to the widget.

The Blueprint configures `NODE_ENV=production`, a 15-minute session TTL, up to four sessions total and two per client. Optional tuning variables are `BROWSER_SESSION_TTL_MS`, `BROWSER_MAX_SESSIONS`, and `BROWSER_MAX_SESSIONS_PER_CLIENT`.

The service health endpoint is `/health`. It reports health/configuration presence without revealing secrets. Chromium is bundled through `@sparticuz/chromium`; `BROWSER_WS_ENDPOINT` is not used or required.

### Vercel service (MCP gateway and standalone website)

Set these encrypted Production environment variables in the linked Vercel project:

- `SESSION_MANAGER_URL=https://atlas-browser-g4ah.onrender.com` (use the actual public URL of your Render service).
- `SESSION_MANAGER_TOKEN`: exactly the same secret configured on Render.
- `SUPABASE_URL` and `SUPABASE_ANON_KEY`: Supabase Auth project URL and public anon key.
- `SUPABASE_SERVICE_ROLE_KEY`: server-only key used to access the credential table; never expose it to the browser.
- `ATLAS_SESSION_ENCRYPTION_KEY`: independent 32-byte key, encoded as base64 or 64 hexadecimal characters; generate with `openssl rand -base64 32`.

Optional:
- `TAVILY_API_KEY`: enables Tavily as the primary search provider; without it, Bing RSS and DuckDuckGo fallbacks are used.

Before creating cloud sessions, apply `supabase/migrations/20261220000100_atlas_browser_session_credentials.sql` to the linked Supabase project. Then redeploy Vercel after changing environment variables. The standalone browser website is served at the project root:

`https://atlas-browser-mcp.vercel.app/`

The production MCP URL is:

`https://atlas-browser-mcp.vercel.app/mcp`

## Important limitations

- Render Free services may spin down after inactivity. In-memory browser sessions are lost on spin-down, restart, deploy or instance replacement. A paid always-on service is needed for dependable session continuity.
- This prototype uses one Render process. Multiple instances require durable shared session storage or single-instance routing.
- Supabase Auth handles Atlas account sign-in. Atlas does not collect or store passwords for websites visited inside the browser.
- Only session capability credentials are durable; live Chromium browser contexts and tabs remain in Render process memory and are lost on restart or spin-down.
- Application URL/IP checks are defense in depth, not a replacement for network-level egress controls. Review DNS rebinding, browser subresource routing and provider/network controls before production use.
- Only public HTTP/HTTPS targets without embedded credentials are accepted for direct navigation. Browser contexts also screen disallowed requests and redirects.

## Local development and tests

Requires Node.js 22.x.

```bash
npm install
npm run build
npm run test:security
npm run test:manager
npm run test:mobile
npm run dev
npm run start:session-manager
```

`lint` currently runs the TypeScript compiler check (`tsc --noEmit`). Manager tests use a mocked Playwright boundary; they verify manager behavior but do not prove that the deployed Render service can launch Chromium. Widget viewport tests are emulation, not real Android hardware or ChatGPT Android-host validation. Test reports and screenshots are generated under `test-results/`.

Health checks:
- Vercel: `/api/health`
- Render: `/health`

A Vercel deployment marked READY confirms the build/deployment, not a successful MCP handshake, Render browser launch, website navigation or YouTube playback. Those require a real MCP-client end-to-end test.

## Security

Only public HTTP/HTTPS URLs without embedded credentials are accepted for direct navigation. Local, private and reserved network addresses are rejected, including resolved host addresses; browser contexts also block disallowed requests and redirects. The reader does not execute page-provided scripts, although Chromium executes website scripts while rendering. Review sensitive actions (sign-in, purchase, account changes, upload/download and credentials) with the user before confirmation. The current boolean confirmation mechanism still needs a signed, short-lived approval record for production-grade assurance.

## Roadmap

- Complete a real MCP-client end-to-end test against the production endpoint.
- Verify Render local Chromium launch, navigation, click, screenshot, tabs and Back/Forward.
- Test YouTube playback through the actual user-facing MCP host.
- Add durable session storage, multi-instance routing, network-level egress controls and distributed rate limits.
- Validate on real Android devices and the ChatGPT Android host.
