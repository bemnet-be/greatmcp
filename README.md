# mcpkit

**Next.js-first MCP framework for TypeScript.** Tools, resources, prompts, auth, and plugins in one file — add an MCP server to your app in minutes, with the hard boring parts (auth, approvals, rate limits, audit logs, analytics, validation) handled for you.

> Status: v0.2 prototype. API may change. Not yet published to npm.

## Install

```bash
npm install mcpkit zod
# or scaffold a starter server:
npx mcpkit init
```

## Quick start

```ts
import { createMCP, tool, resource, prompt, apiKeyAuth, auditLog, rateLimit, approval, analytics } from "mcpkit";
import { z } from "zod";

export const mcp = createMCP({
  name: "my-shop",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] }),
  plugins: [auditLog(), rateLimit({ max: 60, windowMs: 60_000 })],
  tools: [
    tool({
      name: "get_sales",
      description: "Today's sales",
      input: z.object({ date: z.string().optional() }),
      handler: async ({ date }, ctx) => ({ total: 12500, currency: "ETB", date }),
    }),
  ],
});
```

## Next.js (App Router)

Save as `app/api/mcp/route.ts`:

```ts
export const POST = mcp.httpHandler();
```

Clients connect to `/api/mcp` with `Authorization: Bearer <key>` or `x-api-key: <key>`. Stateless streamable HTTP, JSON responses.

## Local agents (stdio)

```ts
await mcp.stdio();
```

For Claude Code / Cursor / local MCP clients. Stdio runs as a local process and is **trusted** — no API key is checked on stdio. Never expose a stdio server to a network.

## What's included

- **Tools** — define with Zod schemas; inputs validated, JSON Schema generated for tool listing.
- **Auth** — `apiKeyAuth` for HTTP: Bearer or `x-api-key`, constant-time comparison, keys never logged.
- **Plugins** — `auditLog()` (structured logs: tool, caller, duration, outcome — never args/secrets), `rateLimit({ max, windowMs })` (per caller/IP). Write your own with `beforeCall` / `afterCall` hooks.
- **Errors** — handler failures return MCP tool errors (`isError`), validation errors name the bad field. Nothing crashes the server.
- **Protocol** — official `@modelcontextprotocol/sdk` transports (stdio + web-standard streamable HTTP).

## Security notes

- Always configure `auth` for HTTP in production; without it the endpoint is open.
- Keep API keys in environment variables; rotate if leaked. Keys are compared via SHA-256 + `timingSafeEqual` and never appear in audit logs.
- Rate limiting is in-memory per instance — good for single-instance deploys, not a distributed limiter.
- Tool handlers run with your app's privileges: validate inputs (Zod does), scope DB access, and treat tool arguments as untrusted.

## Honest limits

- API-key auth only — no OAuth yet.
- Stateless HTTP only — no sessions, resumability, sampling, or server-initiated notifications.
- Rate limit and analytics are in-memory per instance; audit log to stderr/console by default.
- No dashboard or hosted cloud yet — mcpkit is a library that runs in your app.

## Examples

- `examples/shop-server.ts` — stdio shop server (tools, resource, template, prompt, approval-gated refund, analytics).
- `examples/nextjs-route.ts` — Next.js route handler.

## License

MIT © Bemnet Jemal
