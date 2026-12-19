# Atlas Browser

Atlas Browser is an experimental ChatGPT App built with the Model Context Protocol (MCP) and MCP Apps UI standard.

## Current capabilities

- `search_web`: searches the public web through Tavily when configured, with public search fallbacks.
- `open_page`: fetches and extracts readable text from a public HTTP/HTTPS page. It does not execute page JavaScript.
- `get_screenshot`: opens a public URL in an isolated Chromium context through a configured remote Playwright-compatible CDP endpoint, then returns a JPEG screenshot and page-text preview. This is real browser rendering, not an HTTP-fetch substitute.
- The in-chat widget uses a light theme only and includes browser-style Back, Forward and Reload controls, an address/search bar, extracted page reading, and screenshot previews.
- An animated cursor indicator visibly moves to controls when they are clicked or tapped; this is interaction feedback inside the Atlas widget, not a remote-page automation agent.
- Natural-language YouTube requests such as “open YouTube and play a random Tamil song” become a YouTube-focused search; Atlas selects a matching result and hands playback off when the user taps the YouTube action.

Existing search and text-reader behavior is preserved. Browser automation currently covers one isolated, one-shot screenshot capture per call; persistent remote sessions, remote-page clicking, typing, scrolling and authenticated browsing are not implemented. The in-widget cursor only visualizes interaction with Atlas's own controls.

## Stack

- Node.js 22.x and TypeScript
- `@modelcontextprotocol/sdk` and `@modelcontextprotocol/ext-apps`
- `playwright-core` as a remote browser client
- Vercel serverless functions for the MCP endpoint

## Browser service configuration

The Vercel function cannot keep a local Chromium process or browser session alive. To enable `get_screenshot`, configure `BROWSER_WS_ENDPOINT` as a secret environment variable in the deployment. It must be a `wss://` Playwright Chromium CDP WebSocket endpoint from a browser service you trust. The endpoint and its credentials remain server-side. Without it, `get_screenshot` returns an explicit configuration error.

The browser provider may have separate pricing, quotas, regional restrictions or usage terms; this repository does not bundle or select a provider. Use a provider that supports isolated contexts and permits the intended public-web workload.

## Security and limitations

- Only HTTP/HTTPS URLs without embedded credentials are accepted.
- Localhost and known private/reserved IP ranges are rejected; hostnames are resolved before navigation, and browser requests are checked as they occur. This is defense in depth, not a substitute for network-level egress controls at the browser provider.
- A fresh browser context is created and closed for each screenshot call. No cookies or credentials are accepted or returned.
- Page navigation has a timeout; screenshots are viewport-sized JPEGs with a response-size cap.
- This is not a persistent browser profile, an authentication bypass, a CAPTCHA bypass, or a guarantee of compatibility with every website.
- The tool does not perform clicks, form submissions, payments, or account changes. Remote screenshot requests are limited to 8 per client per minute and at most 2 concurrent browser sessions per serverless instance; this in-memory guard is per instance, so a durable shared limiter and provider-side egress controls remain recommended for high-volume public use.

## Run locally

```bash
npm install
npm run build
npm run dev
```

For local development, a `BROWSER_WS_ENDPOINT` is required to call `get_screenshot`; `/usr/bin/chromium` is used only by the repository's local verification procedure, not by the deployed function.

The MCP endpoint is `/mcp` (rewritten to `/api/mcp`); health check: `/api/health`.

## Deployment

The Vercel project uses the Other framework preset so `/api/mcp` is deployed as a serverless function. After configuring `BROWSER_WS_ENDPOINT`, deploy and verify `/api/health` and the MCP `tools/list` response. The root URL is not a user-facing browser page; the interactive interface is supplied as an MCP App resource inside a compatible host.

## Roadmap

1. Real browser rendering and screenshots (implemented; requires remote endpoint configuration).
2. Persistent remote browser sessions with click, type, scroll and navigation actions.
3. Isolated persistent tabs and sessions using a dedicated state store and browser service.
4. Multi-step AI-controlled browsing and Android host testing.
5. Hardened network-level egress restrictions and operational rate limits before broader public release.

## M6 mobile quality assurance

The repository includes a Playwright Test suite that runs Chromium against the **actual** `public/atlas-widget.html` inside a small MCP Apps host test harness. The harness implements the widget's JSON-RPC initialization and tool-call bridge; it is not a replacement widget or a static HTML test.

Run locally with Node.js 22:

```bash
npm install
npx playwright install chromium
npm run build
npm run test:mobile
npm run test:mobile:report
npm run test:mobile:screenshots
```

The responsive suite covers 393×852, 360×800, 375×812, 412×915, 768×1024 and 1280×800. It checks the real widget iframe for horizontal overflow and usable search controls and saves screenshots under `test-results/screenshots/`. Other tests cover search-result selection, page rendering/navigation, keyboard focus, simulated error recovery, light/dark theme contrast (WCAG 2.2 AA normal-text target 4.5:1), and a live Chromium navigation to the MDPI Agriculture journal page.

The JSON execution report is written to `test-results/report.json`. The optional remote-provider test runs only when `BROWSER_WS_ENDPOINT` is present in the environment; without it, remote-provider verification is explicitly reported as NOT TESTED. GitHub Actions installs Chromium, runs the build and suite, and uploads reports/screenshots even on failure.

**Scope boundary:** Playwright mobile emulation verifies responsive layout and touch-capable browser behavior; it does not prove rendering inside the native ChatGPT Android host. That requires a separate test on a physical Android device with the ChatGPT app and the connected MCP App.

The widget intentionally forces a light theme regardless of the MCP host theme, with scoped styles and visible keyboard focus styling. YouTube playback is handed off to YouTube after an explicit user tap; autoplay inside the ChatGPT widget is not claimed or guaranteed.
