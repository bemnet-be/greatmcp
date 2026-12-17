# greatmcp — AI Guide

> **For AI coding assistants (Cursor, Claude Code, Copilot, etc.):**
> This file is the complete reference for greatmcp v0.3.0. Everything in it
> matches the actual source. If an API, option, or import is not listed
> here, it does not exist — do not invent it. Follow the checklist at the
> end when generating code.

greatmcp is a Next.js-first MCP (Model Context Protocol) framework for
TypeScript. A developer defines **tools** (actions an AI agent can call),
**resources** (data an agent can read), and **prompts** (reusable prompt
templates) with Zod schemas. greatmcp handles protocol transport (stdio and
stateless streamable HTTP, via the official `@modelcontextprotocol/sdk`),
input validation, auth, approval gates, audit logs, rate limits, and
analytics.

- Install: `npm install greatmcp zod` (Node >= 18, ESM only)
- Scaffold: `npx greatmcp init [dir]` writes `mcp-server.ts` + `.env.example`,
  refuses to overwrite existing files.
- License: MIT. It is a library that runs inside the developer's app.
  There is no hosted cloud, dashboard, or authorization server.

---

## 1. Complete working example (Next.js)

Save as `app/api/mcp/route.ts`. Set `MCP_API_KEY` in the environment.
Clients connect to `/api/mcp` with `Authorization: Bearer <key>` or
`x-api-key: <key>`.

```ts
import { z } from "zod";
import {
  createMCP,
  tool,
  resource,
  resourceTemplate,
  prompt,
  apiKeyAuth,
  auditLog,
  rateLimit,
  approval,
  analytics,
} from "greatmcp";

export const mcp = createMCP({
  name: "my-shop",
  auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] }),
  plugins: [
    auditLog(),
    rateLimit({ max: 60, windowMs: 60_000 }),
    analytics(),
    approval({
      tools: ["issue_refund"],
      // Replace with a real human check (dashboard, Telegram tap, etc.).
      // Returning false denies. Omitting `approve` also denies (fail closed).
      approve: async ({ tool, input, callerId }) => {
        console.error(`Approval requested: ${tool} by ${callerId}`, input);
        return false;
      },
    }),
  ],
  tools: [
    tool({
      name: "get_sales",
      description: "Today's sales total",
      input: z.object({ date: z.string().optional() }),
      handler: async ({ date }) => ({
        total: 12500,
        currency: "ETB",
        date: date ?? new Date().toISOString().slice(0, 10),
      }),
    }),
    tool({
      name: "get_stock",
      description: "Stock level for a product",
      input: z.object({ product: z.string().min(1) }),
      handler: async ({ product }) => ({ product, inStock: 42 }),
    }),
    tool({
      name: "issue_refund",
      description: "Sensitive: issue a refund (requires approval)",
      input: z.object({ orderId: z.string(), amount: z.number().positive() }),
      handler: async ({ orderId, amount }) => ({ refunded: amount, orderId }),
    }),
  ],
  resources: [
    resource({
      uri: "shop://menu",
      name: "Menu",
      description: "Current menu and prices",
      mimeType: "application/json",
      handler: async () => ({ items: [{ name: "Buna", price: 60, currency: "ETB" }] }),
    }),
    resourceTemplate({
      uriTemplate: "shop://products/{id}",
      name: "Product",
      description: "One product by id",
      mimeType: "application/json",
      handler: async ({ id }) => ({ id, name: "Buna", price: 60, currency: "ETB" }),
    }),
  ],
  prompts: [
    prompt({
      name: "daily_report",
      description: "Write today's shop report",
      args: z.object({ date: z.string().optional() }),
      handler: async ({ date }) =>
        `Use get_sales${date ? ` for ${date}` : ""} and shop://menu to write a short daily shop report.`,
    }),
  ],
});

export const POST = mcp.httpHandler();
```

## 2. Complete working example (stdio, local agents)

For Claude Code / Cursor / local MCP clients. Stdio runs as a local process
and is **trusted: no auth is checked on stdio**, even if `auth` is
configured. Never expose a stdio server to a network.

```ts
import { z } from "zod";
import { createMCP, tool, auditLog } from "greatmcp";

const mcp = createMCP({
  name: "my-tools",
  plugins: [auditLog()],
  tools: [
    tool({
      name: "get_status",
      description: "App status",
      input: z.object({}),
      handler: async () => ({ ok: true }),
    }),
  ],
});

await mcp.stdio();
```

Important: in a stdio server, never `console.log` to stdout — stdout is the
protocol channel and logging there corrupts it. Log to stderr
(`console.error`) only. greatmcp's `auditLog()` already logs to stderr by
default.

---

## 3. API reference (exact signatures)

All imports come from `"greatmcp"`. Schemas come from `"zod"`. There are no
subpath imports (no `greatmcp/plugins`, no `greatmcp/next`, etc.).

### createMCP(options) → GreatMcp

```ts
createMCP(opts: {
  name: string;                    // required, server name
  version?: string;                // default "0.3.0"
  tools: ToolDef[];                // required, may be an empty array
  resources?: (ResourceDef | ResourceTemplateDef)[];
  prompts?: PromptDef[];
  auth?: AuthProvider;             // apiKeyAuth(...) or oauthAuth(...)
  plugins?: Plugin[];
}): GreatMcp
```

Duplicate tool names, prompt names, or resource URIs/templates throw at
startup. `new GreatMcp(opts)` is equivalent; prefer `createMCP`.

GreatMcp instance methods:

```ts
mcp.httpHandler(): (req: Request) => Promise<Response>
  // Web-standard handler. Next.js: export const POST = mcp.httpHandler();
  // Stateless streamable HTTP, JSON responses. Auth enforced before dispatch;
  // unauthorized requests get 401 { error: "Unauthorized" }.

mcp.stdio(): Promise<void>
  // Serve over stdio for local agents. Trusted, no auth check.

mcp.stats(): Record<string, ToolStats>
  // Aggregated plugin stats (from analytics()). ToolStats =
  // { calls, errors, totalDurationMs, avgDurationMs, lastCalledAt? }

mcp.listTools() / mcp.listResources() / mcp.listResourceTemplates() / mcp.listPrompts()
mcp.callTool(name, args, ctx?)    // core dispatch, throws GreatMcpError
mcp.readResource(uri, ctx?)       // throws GreatMcpError NOT_FOUND for unknown URI
mcp.getPrompt(name, args?, ctx?)  // args: Record<string, string>
```

### tool(def) → ToolDef

```ts
tool({
  name: string;              // letters, numbers, _ or - only; prefer snake_case
  description: string;       // shown to the agent; be specific
  input: z.object({...});    // Zod schema; validated before handler runs
  requiredScopes?: string[]; // OAuth scopes; enforced fail-closed
  handler: (input, ctx) => result | Promise<result>;
})
```

- `input` is the validated, typed value (`z.infer` of the schema).
- `ctx` is `ToolContext`:
  `{ transport: "stdio" | "http" | "direct", callerId: string, ip?: string, scopes?: string[] }`.
  `callerId` is an opaque identity (e.g. `"api-key-0"`, OAuth `sub`,
  `"anonymous"`, `"stdio"`) — never the raw key.
- Return a JSON-serializable value or a string. Objects are returned as
  JSON text plus `structuredContent`.
- Throwing in the handler returns an MCP tool error (`isError: true`) with
  the error message. It does not crash the server.
- Invalid input returns a validation error naming the bad field; the
  handler is not called.

### resource(def) / resourceTemplate(def)

```ts
resource({
  uri: string;               // e.g. "shop://menu"
  name: string;
  description?: string;
  mimeType?: string;         // default "text/plain" (JSON objects: "application/json")
  handler: (ctx) => content | Promise<content>;
})

resourceTemplate({
  uriTemplate: string;       // e.g. "shop://products/{id}" — at least one {variable}
  name: string;
  description?: string;
  mimeType?: string;
  handler: (params: Record<string, string>, ctx) => content | Promise<content>;
})
```

Handler content may be: a string (text), `{ text, mimeType? }`,
`{ blob, mimeType? }` (base64 blob), or any JSON object/array (serialized
to JSON). Template variables match a single path segment (`[^/]+`) and are
URI-decoded. Unknown URIs throw `GreatMcpError` with code `NOT_FOUND`.

### prompt(def) → PromptDef

```ts
prompt({
  name: string;              // letters, numbers, _ or -
  description: string;
  args: z.object({...});     // argument values arrive as STRINGS
  handler: (args, ctx) => string
    | { role: "user" | "assistant"; content: string | { type: "text"; text: string } }[]
    | { description?: string; messages: [...] };
})
```

Prompt argument fields must be `z.string()` (`.optional()` when not
required). MCP prompt arguments are strings; numbers/booleans are **not**
coerced, so `z.number()` args will fail validation. A returned string
becomes a single user message.

### apiKeyAuth({ keys }) → AuthProvider

```ts
auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] })
```

- HTTP only. Accepts `Authorization: Bearer <key>` or `x-api-key: <key>`.
- At least one non-empty key is required (throws otherwise). Empty strings
  in the array are ignored — so `keys: [process.env.MCP_API_KEY ?? ""]`
  throws at startup if the env var is missing. That is intentional
  fail-fast; do not "fix" it by hardcoding a fallback key.
- Keys are SHA-256 hashed and compared in constant time; never logged.
- Multiple keys are supported (rotation): `keys: [oldKey, newKey]`.

### oauthAuth({ issuer, audience, jwksUrl?, verify? }) → AuthProvider

```ts
auth: oauthAuth({
  issuer: "https://your-tenant.auth0.com/",   // expected iss
  audience: "https://api.example.com/mcp",    // expected aud
  // jwksUrl?: defaults to `${issuer}/.well-known/jwks.json`
  // verify?: (token: string) => Promise<JWTPayload>  // custom verifier escape hatch
})
```

- Validates JWT bearer tokens: JWKS signature, `exp`, `iss`, `aud`.
- Scopes come from the `scope` (space-separated string) or `scp` (array)
  claim and land on `ctx.scopes`. `callerId` is `sub`, else `client_id`.
- Protect tools with `requiredScopes: ["orders:read"]` on the tool def.
  Missing scope → `FORBIDDEN` error, handler not called (fail closed).
  Note: with `apiKeyAuth` there are no scopes, so tools with
  `requiredScopes` will always be denied — only combine `requiredScopes`
  with `oauthAuth`.
- This is resource-server validation only. greatmcp is **not** an
  authorization server: no login pages, no token issuing. Use Auth0,
  Clerk, Better Auth, Keycloak, etc. as the issuer.

OAuth + scoped tool example:

```ts
import { z } from "zod";
import { createMCP, tool, oauthAuth, auditLog } from "greatmcp";

export const mcp = createMCP({
  name: "orders-api",
  auth: oauthAuth({
    issuer: process.env.OAUTH_ISSUER!,
    audience: process.env.OAUTH_AUDIENCE!,
  }),
  plugins: [auditLog()],
  tools: [
    tool({
      name: "list_orders",
      description: "List recent orders",
      input: z.object({ limit: z.number().int().min(1).max(100).default(20) }),
      requiredScopes: ["orders:read"],
      handler: async ({ limit }, ctx) => ({ caller: ctx.callerId, limit, orders: [] }),
    }),
  ],
});

export const POST = mcp.httpHandler();
```

### Plugins

Plugins are passed as `plugins: [...]`. Order matters: `beforeCall` hooks
run in array order after input validation and scope checks, before the
handler; `afterCall` hooks run after every call, success or failure.

```ts
auditLog(opts?: {
  log?: (line: string) => void;  // default: console.error (stderr)
  store?: McpStore;              // also persist entries as JSON in the store
  ttlMs?: number;                // TTL for persisted entries
})
// Logs one JSON line per call: tool, caller, transport, durationMs, ok,
// error message, timestamp. Never logs arguments or secrets.

rateLimit(opts: { max: number; windowMs: number; store?: McpStore })
// Fixed-window limit per caller (callerId, else IP). Exceeding it throws
// RATE_LIMITED before the handler runs.

approval(opts: {
  tools: string[] | ((tool: string, input: unknown) => boolean);
  approve?: (ctx: ApprovalContext) => Promise<boolean> | boolean;
})
// ApprovalContext = ToolContext & { tool: string; input: unknown } where
// input is the VALIDATED tool input. Fail closed: no approver, approve
// returns false, or approve throws => APPROVAL_DENIED, handler not called.

analytics(opts?: {
  onEvent?: (event: AnalyticsEvent) => void;
  store?: McpStore;
})
// AnalyticsEvent = { tool, callerId, transport, durationMs, ok, error?, at }
// Counters via mcp.stats(); with a store, also plugin.statsAsync().
// Never stores arguments or secrets. Shared-store counts are approximate
// under heavy concurrency.
```

Custom plugins implement this interface (exported types: `Plugin`,
`ToolContext`, `ToolStats`, `AnalyticsEvent`, `ApprovalContext`):

```ts
interface Plugin {
  name: string;
  beforeCall?: (info: { tool: string; ctx: ToolContext; input: unknown }) => void | Promise<void>;
  afterCall?: (info: { tool: string; ctx: ToolContext; durationMs: number; ok: boolean; error?: string }) => void | Promise<void>;
  stats?: () => Record<string, ToolStats>;
}
```

Throwing `GreatMcpError` from `beforeCall` rejects the call with that code.
`afterCall` errors are swallowed so plugins never break tool calls.

### Stores

```ts
interface McpStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs?: number): Promise<void>;
  incr(key: string, ttlMs?: number): Promise<number>;
}

memoryStore(): McpStore   // default; per-instance, resets on restart
redisStore(client): McpStore
  // client must provide: get(key), set(key, value), incr(key), expire(key, seconds)
  // Works with ioredis, node-redis, Upstash. greatmcp does not bundle a Redis package.
```

Share one store across plugins/instances for consistent limits:

```ts
import Redis from "ioredis"; // developer installs this themselves
import { redisStore, rateLimit, analytics, auditLog } from "greatmcp";

const store = redisStore(new Redis(process.env.REDIS_URL));
const plugins = [
  auditLog({ store, ttlMs: 7 * 24 * 60 * 60 * 1000 }),
  rateLimit({ max: 60, windowMs: 60_000, store }),
  analytics({ store }),
];
```

### Errors

`GreatMcpError` has a `code`:
`"VALIDATION" | "UNAUTHORIZED" | "RATE_LIMITED" | "NOT_FOUND" |
"APPROVAL_DENIED" | "FORBIDDEN" | "TOOL_ERROR"`.
Over MCP, tool failures return `{ isError: true, content: [{ type: "text", text: message }] }`.
Over HTTP, missing/invalid auth returns `401` before dispatch.

### CLI

```bash
npx greatmcp init [dir]   # writes mcp-server.ts + .env.example, refuses overwrite
```

That is the only CLI command. There is no `greatmcp dev`, `greatmcp start`, or
config file.

---

## 4. Security rules (non-negotiable when generating code)

1. Always configure `auth` for HTTP in production. Without it, the
   endpoint is open to anyone.
2. Secrets come from environment variables. Never hardcode API keys, never
   commit `.env`, never add a fallback key like `?? "dev-key"`.
3. Never log API keys, tokens, or tool arguments. `auditLog()` already
   avoids this; custom logging must too.
4. Gate sensitive tools (refunds, deletes, payments, sends, writes) with
   `approval(...)` and a real approver. Never generate
   `approve: async () => true` for production. If no real approver exists
   yet, omit `approve` so calls fail closed, and tell the developer.
5. With OAuth, set `requiredScopes` on every non-public tool.
6. Treat tool arguments as untrusted even after Zod validation. Scope
   database access by `ctx.callerId` / `ctx.scopes` where relevant;
   handlers run with the app's full privileges.
7. Stdio is trusted local access. Do not add auth checks expecting them to
   run on stdio, and never expose stdio to a network.
8. In stdio servers, log only to stderr (`console.error`), never stdout.

## 5. Common mistakes to avoid

- Inventing options: there is no `cors`, `port`, `host`, `basePath`,
  `session`, `transport`, `middleware`, `database`, or `dashboard` option
  on `createMCP`. The only options are `name`, `version`, `tools`,
  `resources`, `prompts`, `auth`, `plugins`.
- Importing from subpaths (`greatmcp/next`, `greatmcp/plugins`) — everything is
  exported from `"greatmcp"`.
- Forgetting `zod`: schemas are Zod, always `import { z } from "zod"`.
- Tool input not an object: use `z.object({...})`; for no arguments use
  `z.object({})`, not `z.void()` or omitting `input`.
- Prompt args as numbers/booleans: prompt arguments are strings; use
  `z.string()` and parse inside the handler if needed.
- Duplicate names: tool/prompt names and resource URIs must be unique.
- Expecting sessions/notifications/sampling: HTTP is stateless. There is no
  server-initiated messaging, resumability, or session state between calls.
  Keep state in the app's own database/store.
- Expecting greatmcp to issue OAuth tokens or render login: it only validates
  bearer JWTs from an external issuer.
- Returning non-serializable values (functions, class instances with
  methods, `undefined` fields you depend on) from handlers.
- Putting `export const POST = mcp.httpHandler()` in a client component or
  adding `"use client"` — it is a server route handler.
- Calling `mcp.stdio()` and `mcp.httpHandler()` in the same entry file for
  the same deployment; pick the transport per entry point.

## 6. Honest limits (do not promise these)

- OAuth: bearer-token validation only, no authorization server.
- HTTP: stateless only — no sessions, resumability, sampling, or
  server-initiated notifications.
- Rate limit/analytics/audit default to in-memory per instance; shared
  store analytics counts are approximate under heavy concurrency.
- No dashboard, hosted cloud, or GUI. CLI is `init` only.
- Version 0.3.0: API may change before 1.0.

## 7. Checklist for AI generating greatmcp code

1. Install `greatmcp` and `zod`. Node >= 18, ESM (`"type": "module"` or a
   framework like Next.js that handles it).
2. Create one `createMCP({...})` with a clear `name`.
3. Define tools with `snake_case` names, specific descriptions (agents pick
   tools by description), `z.object` inputs with constraints
   (`.min()`, `.max()`, `.default()` where sensible).
4. Add resources for read-only data agents should fetch; prompts for
   reusable instruction templates (string args only).
5. Configure auth for HTTP (`apiKeyAuth` simple, `oauthAuth` + scopes for
   user-facing/enterprise). Keys/issuer from environment variables.
6. Add plugins: `auditLog()` always; `rateLimit(...)` for HTTP;
   `approval(...)` for every sensitive tool; `analytics()` if useful.
   Use `redisStore(...)` when running multiple instances.
7. Wire exactly one transport per entry point:
   Next.js route `export const POST = mcp.httpHandler();` or local
   `await mcp.stdio();`.
8. Tell the developer which environment variables to set
   (e.g. `MCP_API_KEY`, `OAUTH_ISSUER`, `OAUTH_AUDIENCE`, `REDIS_URL`)
   and add them to `.env.example` without real values.
9. Verify: typecheck, then test initialize → tools/list → tools/call,
   a validation-error call, a sensitive tool without approval (must be
   denied), and an HTTP request without auth (must return 401).
