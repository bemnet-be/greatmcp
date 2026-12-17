# Next.js guide

greatmcp is Next.js-first: the HTTP handler is a Web-standard
`(Request) => Promise<Response>`, which is exactly a route handler.

## 1. Define the server

`lib/mcp.ts`:

```ts
import { z } from "zod";
import { createMCP, tool, apiKeyAuth, auditLog, rateLimit, analytics } from "greatmcp";

export const mcp = createMCP({
  name: "my-shop",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] }),
  plugins: [auditLog(), rateLimit({ max: 60, windowMs: 60_000 }), analytics()],
  tools: [/* ... */],
  resources: [/* ... */],
  prompts: [/* ... */],
});
```

## 2. Mount the route

`app/api/mcp/route.ts`:

```ts
import { mcp } from "@/lib/mcp";
export const POST = mcp.httpHandler();
```

## 3. Configure

Set `MCP_API_KEY` in your environment (Vercel project settings, `.env.local`
for dev). Clients connect to `https://your-app.example/api/mcp` with
`Authorization: Bearer <key>`.

Notes:
- Transport is stateless streamable HTTP with JSON responses — friendly to
  serverless. Sessions/notifications are not supported yet.
- Rate limiting and analytics are in-memory per instance. On serverless,
  treat them as best-effort per warm instance, or move enforcement to your
  gateway/Redis via a custom plugin.
- Keep tool handlers fast; long work should enqueue a job and return an id.
