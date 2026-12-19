# Atlas Browser

Atlas Browser is an experimental ChatGPT App built with the Model Context Protocol (MCP) and MCP Apps UI standard.

## Current capabilities

- `search_web`: searches the public web through Tavily when configured, with public search fallbacks.
- `open_page`: fetches and extracts readable text from a public HTTP/HTTPS page. It does not execute page JavaScript.
- `get_screenshot`: opens a public URL in an isolated Chromium context through a configured remote Playwright-compatible CDP endpoint, then returns a JPEG screenshot and page-text preview. This is real browser rendering, not an HTTP-fetch substitute.
- The in-chat widget can render search results, extracted page text, and screenshot previews.

Existing search and text-reader behavior is preserved. Browser automation currently covers one isolated, one-shot screenshot capture per call; persistent sessions, tabs, clicking, typing, scrolling and authenticated browsing are not implemented.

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
- The tool does not perform clicks, form submissions, payments, or account changes.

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
2. Browser actions (click, type, scroll and navigation) with user confirmation for consequential actions.
3. Isolated persistent sessions and tabs using a dedicated state store and browser service.
4. Multi-step AI-controlled browsing and Android host testing.
5. Hardened network-level egress restrictions and operational rate limits before broader public release.
