# Atlas Browser

Atlas Browser is an experimental MCP App with a mobile-responsive, always-light reader and a remote Chromium control path. Interactive remote browsing is available only after the Render session manager and Browserless provider are configured and verified.

## Current capabilities

- `search_web`: uses Tavily when configured; otherwise searches with Bing RSS and a DuckDuckGo fallback. YouTube-specific intent may use the public YouTube video feed, with a search fallback. URLs are screened and results are deduplicated and capped. Provider failures are reported, not fabricated.
- `open_page`: fetches public HTML/plain text, validates up to five redirects, caps streamed response data at 800 KB, and extracts a title, readable text, and up to 30 sanitized HTTP(S) links. The widget presents links for reader navigation. Page scripts do not execute inside Atlas. Script-heavy or interactive pages may be incomplete.
- `get_screenshot`: captures a public URL in isolated Chromium through a configured remote Playwright-compatible CDP endpoint and returns a JPEG. It requires server-side `BROWSER_WS_ENDPOINT`; otherwise it returns an explicit configuration error.
- Remote browser tools: `browser_launch`, `browser_navigate`, `browser_click`, `browser_type`, `browser_scroll`, `browser_back`, `browser_forward`, `browser_reload`, `browser_get_state`, `browser_screenshot`, `browser_new_tab`, `browser_switch_tab`, `browser_close_tab`, `browser_close`, and `browser_youtube_play`.
- The remote tool path uses Vercel as MCP gateway and the standalone Node session manager (`session-manager/server.mjs`) as a Render Web Service. The manager keeps Browserless Playwright/CDP connections and page/tab objects alive between tool requests in one service process. MCP responses hold a random session identifier and a separate high-entropy capability token; manager requests also require a server-to-server bearer secret.
- The in-chat widget offers a light-only reader and a separate live-browser mode with address navigation, Back/Forward/Reload/Home, tab selection/creation/closure, visible click/type/scroll controls, screenshots, action status, and session expiry. It forces a light color scheme and respects reduced-motion preferences.
- `browser_youtube_play` attempts to search YouTube, open a randomly selected visible video, activate the visible play control, and verify advancing video time. It reports playback only when advancement is observed; audio output is not verified. Autoplay blocks, anti-bot interstitials and consent screens are returned as unconfirmed/errors rather than fabricated successes. Sensitive actions (sign-in, purchase, account change, upload/download, credentials) are blocked unless explicit confirmation is supplied; file upload remains unsupported.

## Explicit limitations

The live-browser path depends on externally configured Render and Browserless services and is not considered production-connected merely because the code or deployment exists. Render Free services can spin down after 15 minutes without inbound traffic and restart on a later request; in-memory sessions are lost on spin-down, restart, deploy or instance replacement. A paid always-on service is needed for dependable live session continuity. Multiple Render instances would require an external durable session store or single-instance routing; this prototype configures one service instance. Authenticated browsing is possible only by using the visible browser UI; Atlas does not collect or store user passwords. Application-level IP checks are defense in depth, not a substitute for network-level egress controls; DNS rebinding and browser subresource routing remain provider/network-layer concerns.

## Stack and configuration

- Node.js 22.x, TypeScript, MCP SDK and MCP Apps SDK
- Vercel serverless endpoint (`/mcp`, rewritten to `/api/mcp`)
- `playwright-core` remote CDP client; dedicated Node.js manager process for live session state

Set `TAVILY_API_KEY` server-side to enable Tavily as the primary search provider. Without it, Bing RSS is primary and DuckDuckGo is the fallback. Provider requests use timeouts; provider markup may change.

For legacy stateless screenshot capture, set `BROWSER_WS_ENDPOINT` as a Vercel server-side secret; it must be a trusted `wss://` Playwright Chromium CDP endpoint. For persistent browsing, deploy the `atlas-browser-session-manager` service using [`render.yaml`](./render.yaml), provide `BROWSER_WS_ENDPOINT` and `SESSION_MANAGER_TOKEN` as secrets in Render, and configure `SESSION_MANAGER_URL` plus the same `SESSION_MANAGER_TOKEN` as encrypted Vercel production variables. Use a high-entropy random service token and never commit it or expose it to the widget. The manager endpoint is HTTPS-only from Vercel and requires an internal bearer token. The manager health endpoint is `/health` and reveals configuration presence but never secrets.

The Blueprint sets a 15-minute session TTL and free prototype compute. Tune `BROWSER_SESSION_TTL_MS`, `BROWSER_MAX_SESSIONS`, and `BROWSER_MAX_SESSIONS_PER_CLIENT` as appropriate. Browserless plan session/capacity/usage limits still apply. Browser URL targets and page requests are screened; session IDs are random UUIDs and each session token is an independent 256-bit capability. Each client can launch at most two sessions by default; each session accepts up to 60 actions per minute. These limits are process-local. Review sensitive-action requests with the user before setting the confirmation flag.

## Security

Only public HTTP/HTTPS URLs without embedded credentials are accepted for direct navigation and browser requests. Local, private and reserved network addresses are rejected, including resolved host addresses; browser contexts also block disallowed requests and redirects. The widget never runs page-provided scripts. The browser necessarily executes first-party scripts while rendering sites in the remote Chromium process. Provider-level egress controls and additional review of protocol coverage are recommended before broad production use.

## Local development and tests

```bash
npm install
npm run build
npm run test:security
npm run test:manager
npm run test:mobile
npm run dev
npm run start:session-manager
```

`lint` is currently the TypeScript compiler check (`tsc --noEmit`); there is no separate stylistic linter configured. The security tests exercise blocked IPs, redirect checks and byte limits. The manager tests verify auth, isolated capabilities, URL policy, tab lifecycle and missing-provider handling through an explicitly mocked Playwright boundary; they do not prove a live Browserless connection. The root-level Playwright widget suite uses local Chromium and a JSON-RPC host fixture. The separate upstream M6 mobile suite covers 393×852, 360×800, 375×812, 412×915, 768×1024 and 1280×800. These Chromium viewport tests are emulation, not real Android hardware or ChatGPT Android-host validation. Test reports and screenshots are generated under `test-results/`; a representative local light-theme screenshot is checked in at `artifacts/atlas-mobile-dark-host-light.png`.

The optional screenshot-provider test runs only when `BROWSER_WS_ENDPOINT` is configured; otherwise that capability remains unverified. Health check: Vercel `/api/health`; Render manager `/health`. The app UI is provided through the MCP App resource to compatible hosts. Real Browserless browser actions and YouTube playback must be independently tested after both services are configured.

## Deployment and roadmap

The linked Vercel project is `atlas-browser-mcp`. Production deployment requires a pushed `main` commit and must be checked for READY status. The production MCP URL is `https://atlas-browser-mcp.vercel.app/mcp`. Render deployment is configured by the repository Blueprint, but still requires initial service creation and secret entry in the Render dashboard; a READY Vercel deployment alone does not mean the remote browser manager is connected.

Roadmap: configure and verify Render/Browserless; run real remote Chromium action tests; test YouTube playback through the actual user-facing host; add a durable distributed session store and multi-instance routing; add network-level egress controls and distributed rate limits; perform real Android/ChatGPT-host testing.
