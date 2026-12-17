# API reference

## createMCP(options) → GreatMcp

```ts
createMCP({
  name: string,
  version?: string,
  tools: ToolDef[],
  resources?: (ResourceDef | ResourceTemplateDef)[],
  prompts?: PromptDef[],
  auth?: AuthProvider,
  plugins?: Plugin[],
})
```

### GreatMcp methods

| Method | Description |
| --- | --- |
| `httpHandler()` | Web-standard handler for Next.js route handlers. Stateless streamable HTTP, JSON responses. |
| `stdio()` | Serve local agents over stdio (trusted, no key check). |
| `callTool(name, args, ctx?)` | Direct dispatch: validation → plugins → handler. Throws `GreatMcpError`. |
| `listTools()` | Tools with JSON Schema inputs. |
| `listResources()` / `listResourceTemplates()` | Resource listings. |
| `readResource(uri, ctx?)` | Read exact or templated resource. |
| `listPrompts()` / `getPrompt(name, args?, ctx?)` | Prompt listing and rendering with Zod-validated string arguments. |
| `stats()` | Aggregated plugin counters (analytics). No args/secrets. |

## Constructors

- `tool({ name, description, input, handler })`
- `resource({ uri, name, description?, mimeType?, handler })`
- `resourceTemplate({ uriTemplate, name, description?, mimeType?, handler })`
- `prompt({ name, description, args, handler })`
- `apiKeyAuth({ keys })`
- `auditLog({ log? })`, `rateLimit({ max, windowMs })`
- `approval({ tools, approve? })` — fail-closed human gate.
- `analytics({ onEvent? })` — counters + events; read via `mcp.stats()`.

## Context

Handlers receive `ctx: { transport: "stdio" | "http" | "direct", callerId, ip? }`.
Approval callbacks additionally receive `{ tool, input }` (validated input).

## Errors

`GreatMcpError` codes: `VALIDATION`, `UNAUTHORIZED`, `RATE_LIMITED`,
`NOT_FOUND`, `APPROVAL_DENIED`, `TOOL_ERROR`. Over the protocol, tool
failures return `isError` content; HTTP auth failure returns `401`.

## CLI

```bash
npx greatmcp init [dir]
```

Writes `mcp-server.ts` and `.env.example`; refuses to overwrite existing files.


## v0.3 additions

- `oauthAuth({ issuer, audience, jwksUrl?, verify? })` — OAuth JWT bearer
  validation via JWKS (signature, exp, iss, aud); scopes on `ctx.scopes`.
- `tool({ ..., requiredScopes })` — per-tool scope enforcement, fail-closed
  (`FORBIDDEN` error when missing).
- `memoryStore()` / `redisStore(client)` / `McpStore` — storage adapters for
  `rateLimit({ store })`, `analytics({ store })` (+ `statsAsync()`),
  `auditLog({ store, ttlMs })`.
- `AuthProvider.authenticate` may be async and return `{ callerId, scopes }`.
