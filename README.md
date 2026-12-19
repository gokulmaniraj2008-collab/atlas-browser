# Atlas Browser

Atlas Browser is an experimental ChatGPT App built with the Model Context Protocol (MCP) and MCP Apps UI standard.

## Current MVP

- Search public web pages through DuckDuckGo HTML results.
- Open a public HTTP/HTTPS page and extract readable text in the in-chat widget.
- Browser-style search interface rendered inside ChatGPT.
- Does not execute website JavaScript, preserve login sessions, or embed arbitrary websites like Chrome.
- Blocks obvious localhost/private-network URLs; this is a prototype safeguard, not a substitute for production-grade egress controls.

## Stack

- Node.js 22.6+
- TypeScript
- `@modelcontextprotocol/sdk`
- `@modelcontextprotocol/ext-apps`
- Vercel-compatible MCP endpoint planned at `/mcp`

## Run locally

```bash
npm install
npm run dev
```

The MCP endpoint runs at `http://localhost:8787/mcp`; health check: `/health`.

## ChatGPT connection

Deploy the MCP endpoint to a public HTTPS host, then add its `/mcp` URL as a custom app/connector in ChatGPT Developer Mode where available. App availability and custom connector controls depend on the ChatGPT plan and workspace settings.

## Roadmap

1. Validate MCP tools and in-chat UI.
2. Deploy a public HTTPS MCP endpoint.
3. Add tabs, bookmarks, history and saved reading lists.
4. Add robust URL/IP/DNS egress validation and rate limiting before public release.
5. Explore richer page rendering only within host security and iframe restrictions.

## Security note

Never use this prototype to submit passwords, payment details, or sensitive information to websites. It is a text extraction reader, not a full browser.


Deployment note: Vercel project uses the Other framework preset so `/api/mcp` is deployed as a serverless function.
