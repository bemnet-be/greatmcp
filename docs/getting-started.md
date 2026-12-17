# Getting started

greatmcp is a Next.js-first MCP framework for TypeScript. You write tools,
resources, and prompts; greatmcp handles protocol, validation, auth, rate
limits, audit logs, approvals, and analytics.

## Install

```bash
npm install greatmcp zod
# or scaffold a starter:
npx greatmcp init
```

## Your first server

```ts
import { z } from "zod";
import { createMCP, tool, apiKeyAuth, auditLog, rateLimit } from "greatmcp";

export const mcp = createMCP({
  name: "my-shop",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] }),
  plugins: [auditLog(), rateLimit({ max: 60, windowMs: 60_000 })],
  tools: [
    tool({
      name: "get_sales",
      description: "Today's sales",
      input: z.object({ date: z.string().optional() }),
      handler: async ({ date }) => ({ total: 12500, currency: "ETB", date }),
    }),
  ],
});
```

## Serve it

Next.js App Router (`app/api/mcp/route.ts`):

```ts
export const POST = mcp.httpHandler();
```

Local agents (Claude Code, Cursor) over stdio:

```ts
await mcp.stdio();
```

Clients connect over HTTP with `Authorization: Bearer <key>` or
`x-api-key: <key>`. Stdio is a local trusted process; no key is checked.

Next: [Tools](./tools.md) · [Resources](./resources.md) ·
[Prompts](./prompts.md) · [Auth](./auth.md) · [Plugins](./plugins.md) ·
[Next.js guide](./nextjs.md) · [Security](./security.md) ·
[API reference](./api-reference.md)
