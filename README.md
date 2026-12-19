# Atlas Browser

Atlas Browser is an experimental MCP App with a mobile-responsive, always-light web-reader interface. It is not a full interactive browser.

## Current capabilities

- `search_web`: uses Tavily when configured; otherwise searches with Bing RSS and a DuckDuckGo fallback. YouTube-specific intent may use the public YouTube video feed, with a search fallback. URLs are screened and results are deduplicated and capped. Provider failures are reported, not fabricated.
- `open_page`: fetches public HTML/plain text, validates up to five redirects, caps streamed response data at 800 KB, and extracts a title, readable text, and up to 30 sanitized HTTP(S) links. The widget presents links for reader navigation. Page scripts do not execute inside Atlas. Script-heavy or interactive pages may be incomplete.
- `get_screenshot`: captures a public URL in isolated Chromium through a configured remote Playwright-compatible CDP endpoint and returns a JPEG. It requires server-side `BROWSER_WS_ENDPOINT`; otherwise the tool returns an explicit configuration error.
- The in-chat reader offers search/address entry, Back/Forward/Reload/Home, current title/URL, readable page text, navigation history in the current widget instance, loading/errors, and an animated tap pointer/ripple. It forces a light color scheme and respects reduced-motion preferences.
- Short natural-language commands cover search, first result, navigation, opening YouTube, and Tamil-song search intent. The reader does **not** play audio or video, does not verify autoplay, and does not claim playback success. Open a YouTube result on YouTube to play it.

## Explicit limitations

Arbitrary webpage click/type/scroll actions, browser tabs, persistent remote sessions, authenticated browsing, and media playback are not implemented. Reader history is transient in-memory state, not persistent across widget reloads. The UI is a text reader, not an embedded arbitrary website. Application-level IP checks are defense in depth, not a substitute for network-level egress controls; DNS rebinding remains a provider/network-layer concern.

## Stack and configuration

- Node.js 22.x, TypeScript, MCP SDK and MCP Apps SDK
- Vercel serverless endpoint (`/mcp`, rewritten to `/api/mcp`)
- `playwright-core` remote CDP client for screenshot capture only

Set `TAVILY_API_KEY` server-side to enable Tavily as the primary search provider. Without it, Bing RSS is primary and DuckDuckGo is the fallback. Provider requests use timeouts; provider markup may change.

Set `BROWSER_WS_ENDPOINT` as a Vercel server-side secret to enable screenshots. It must be a trusted `wss://` Playwright Chromium CDP endpoint. A fresh isolated context is created and closed per screenshot call. In-memory guardrails limit each client to 8 screenshot requests per minute and 2 concurrent browser calls per serverless instance; these are per-instance controls, not a global quota. The browser service may have independent cost, quota and terms.

## Security

Only public HTTP/HTTPS URLs without embedded credentials are accepted. Local, private and reserved network addresses are rejected, including resolved host addresses and redirect destinations. Browser screenshot requests are also routed through URL checks. Provider-level egress controls are still recommended. No page JavaScript is inserted or evaluated in the reader widget.

## Local development and tests

```bash
npm install
npm run build
npm run lint
npm test
npm run test:mobile
npm run dev
```

`lint` is currently the TypeScript compiler check (`tsc --noEmit`); there is no separate stylistic linter configured. The security tests exercise blocked IPs, redirect checks and byte limits. The root-level Playwright widget suite uses local Chromium and a JSON-RPC host fixture. The separate upstream M6 mobile suite covers 393×852, 360×800, 375×812, 412×915, 768×1024 and 1280×800, including theme, accessibility, navigation and responsive behavior. These Chromium viewport tests are emulation, not real Android hardware or ChatGPT Android-host validation. Test reports and screenshots are generated under `test-results/`; a representative local light-theme screenshot is checked in at `artifacts/atlas-mobile-dark-host-light.png`.

The optional screenshot-provider test runs only when `BROWSER_WS_ENDPOINT` is configured; otherwise that capability remains unverified. Health check: `/api/health`. The app UI is provided through the MCP App resource to compatible hosts.

## Deployment and roadmap

The linked Vercel project is `atlas-browser-mcp`. Production deployment requires a pushed `main` commit and must be checked for READY status. The production MCP URL is `https://atlas-browser-mcp.vercel.app/mcp`.

Roadmap: real Android/ChatGPT-host testing; persistent browser sessions and tabs; safe page actions with explicit action boundaries; network-level egress controls and distributed rate limits before broader public use.
