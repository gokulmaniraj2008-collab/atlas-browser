# Atlas Browser MCP Server

Standalone MCP browser automation service, deployed independently from the existing Atlas Browser session manager.

## Endpoints
- GET /health — plain-text `ok`
- GET /sse — MCP Server-Sent Events connection
- POST /messages?sessionId=... — MCP message transport
- POST /action — authenticated JSON fallback

## MCP tools
`browser_navigate`, `browser_click`, `browser_type`, `browser_scroll`, `browser_extract`, `browser_screenshot`, and `browser_play_youtube`.

## Local development
Requires Node.js 20+ and Chromium:
```bash
npm install
npx playwright install chromium
MCP_AUTH_TOKEN=replace-me npm start
```

Send `Authorization: Bearer <MCP_AUTH_TOKEN>` to all routes except /health. Never expose the token in client-side code or logs.
