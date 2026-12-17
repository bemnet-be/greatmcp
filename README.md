# greatmcp

## Add MCP to your Next.js app in 5 minutes.

**Next.js-first MCP framework for TypeScript** — define tools, resources, and
prompts with Zod; get API-key and OAuth auth, approval gates, audit logs, rate limits,
and analytics built in. Agents get access. You keep control.

```ts
import { createMCP, tool, apiKeyAuth, auditLog, approval } from "greatmcp";
import { z } from "zod";

export const mcp = createMCP({
  name: "my-shop",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] }),
  plugins: [auditLog(), approval({ tools: ["issue_refund"], approve })],
  tools: [
    tool({
      name: "get_sales",
      description: "Today's sales",
      input: z.object({ date: z.string().optional() }),
      handler: async ({ date }) => ({ total: 12500, currency: "ETB", date }),
    }),
  ],
});

// app/api/mcp/route.ts
export const POST = mcp.httpHandler();
```

> Status: v0.3, MIT, live on npm. API may change before 1.0.

## Why greatmcp

Raw MCP is a protocol. The SDK is plumbing. greatmcp is the opinionated layer
that removes boilerplate and security footguns — built on the official
`@modelcontextprotocol/sdk` transports, so protocol correctness isn't reinvented.

| Feature | Included |
|---|---|
| Tools with Zod validation + JSON Schema | ✅ |
| Resources + resource templates | ✅ |
| Prompts with typed arguments | ✅ |
| API-key auth (Bearer / `x-api-key`, constant-time) | ✅ |
| OAuth JWT validation via JWKS + per-tool scopes | ✅ |
| Approval gates for sensitive tools (fail-closed) | ✅ |
| Audit log (never logs args/secrets) | ✅ |
| Rate limiting + analytics + audit, memory or Redis store | ✅ |
| Next.js route handler (`httpHandler()`) | ✅ |
| Stdio for Claude Code / Cursor / local agents | ✅ |
| CLI scaffolding (`greatmcp init`) | ✅ |
| Sessions, dashboard, hosted cloud, auth server | Roadmap |

## Install

```bash
npm install greatmcp zod
# or scaffold a starter server:
npx greatmcp init
```

## Quick start

```ts
import { createMCP, tool, resource, prompt, apiKeyAuth, auditLog, rateLimit, approval, analytics } from "greatmcp";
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
- **Resources & prompts** — static resources, URI templates, and typed prompts via protocol list/read/get.
- **Auth** — `apiKeyAuth` for HTTP: Bearer or `x-api-key`, constant-time comparison, keys never logged.
- **Plugins** — `approval()` (sensitive tools require approval, fail-closed), `auditLog()` (structured logs: tool, caller, duration, outcome — never args/secrets), `rateLimit({ max, windowMs })` (per caller/IP), `analytics()` (per-tool counts/errors/duration). Write your own with `beforeCall` / `afterCall` hooks.
- **CLI** — `npx greatmcp init` scaffolds a starter server; refuses to overwrite.
- **Errors** — handler failures return MCP tool errors (`isError`), validation errors name the bad field. Nothing crashes the server.
- **Protocol** — official `@modelcontextprotocol/sdk` transports (stdio + web-standard streamable HTTP).

## Security notes

- Always configure `auth` for HTTP in production; without it the endpoint is open.
- Keep API keys in environment variables; rotate if leaked. Keys are compared via SHA-256 + `timingSafeEqual` and never appear in audit logs.
- Approval gates fail closed: no approver, denial, or approver error blocks the tool.
- Rate limiting/analytics/audit default to in-memory per instance; pass a Redis store (`redisStore`) to share across instances.
- Tool handlers run with your app's privileges: validate inputs (Zod does), scope DB access, and treat tool arguments as untrusted.

## Honest limits

- OAuth is bearer-token validation only (resource server) — greatmcp is not an authorization server; bring Auth0/Clerk/Better Auth/Keycloak as issuer.
- Stateless HTTP only — no sessions, resumability, sampling, or server-initiated notifications.
- Analytics counters in a shared store are approximate under heavy concurrency; audit log to stderr/console by default, optionally persisted to store.
- No dashboard or hosted cloud yet — greatmcp is a library that runs in your app.

## Examples

- `examples/shop-server.ts` — stdio shop server (tools, resource, template, prompt, approval-gated refund, analytics).
- `examples/nextjs-route.ts` — Next.js route handler.

## Using an AI coding assistant?

Give it [`docs/ai-guide.md`](docs/ai-guide.md) (or [`llms.txt`](llms.txt)) and ask:

> Build an MCP server with greatmcp for my app: tools for ..., approval on
> sensitive actions, API-key auth, Next.js route handler.

The guide is a complete, self-contained API reference written for AI
assistants — exact signatures, working examples, security rules, and common
mistakes — so Cursor / Claude Code / Copilot generate correct greatmcp code
without guessing. [`AGENTS.md`](AGENTS.md) carries the short version for
agents working inside a project that uses greatmcp.

## Documentation

- [Getting started](docs/getting-started.md)
- [Tools](docs/tools.md) · [Resources](docs/resources.md) · [Prompts](docs/prompts.md)
- [Auth](docs/auth.md) · [Plugins](docs/plugins.md) · [Security](docs/security.md)
- [Next.js guide](docs/nextjs.md) · [API reference](docs/api-reference.md)

## Contributing

Issues and PRs welcome from anyone — see [CONTRIBUTING.md](CONTRIBUTING.md)
and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). New here? Start with a
[good first issue](https://github.com/bemnet-be/greatmcp/labels/good%20first%20issue)
or a [help wanted](https://github.com/bemnet-be/greatmcp/labels/help%20wanted)
task. AI-assisted PRs are welcome if tests pass and you can explain the change.
Report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## License

MIT © Bemnet Jemal — built in Addis Ababa, Ethiopia 🇪🇹
