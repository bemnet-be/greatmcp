# AGENTS.md — for AI coding assistants

This project uses **greatmcp**, a Next.js-first MCP framework for TypeScript.

## Before writing any greatmcp code

1. Read `docs/ai-guide.md` in the greatmcp package/repo. It contains the exact
   API signatures, working examples, security rules, and common mistakes.
2. Do not invent APIs, options, imports, or config keys. If something is not
   in the guide, it does not exist in greatmcp v0.3.0.
3. Only import from `"greatmcp"` and `"zod"` for greatmcp features:
   `createMCP, tool, resource, resourceTemplate, prompt, apiKeyAuth,
   oauthAuth, auditLog, rateLimit, approval, analytics, memoryStore,
   redisStore, GreatMcp, GreatMcpError`.

## Conventions

- One `createMCP({...})` instance per server. Tools/resources/prompts are
  arrays passed to it; names must be unique (duplicates throw at startup).
- Tool and prompt names: letters, numbers, `_`, `-` only. Prefer `snake_case`.
- Tool `input` and prompt `args` are Zod schemas — always `z.object({...})`.
  Prompt argument values arrive as strings; use `z.string()` fields
  (`.optional()` when not required). Numbers/booleans are not coerced.
- Handlers return JSON-serializable values or a string. Throwing inside a
  handler returns an MCP tool error; it does not crash the server.
- HTTP: `export const POST = mcp.httpHandler();` in a Next.js route file.
  Always configure `auth` for HTTP in production.
- Stdio: `await mcp.stdio();` for local agents. Stdio is trusted — no auth
  is checked. Never expose stdio to a network.
- Secrets come from environment variables. Never hardcode API keys, never
  log keys or tool arguments.

## Security rules (non-negotiable)

- Sensitive tools (refunds, deletes, sends, payments) must be gated with
  `approval({ tools: [...], approve })`. Approval fails closed: no approver,
  denial, or approver error blocks the tool. Never wire `approve: async () => true`
  in production code.
- With `oauthAuth`, protect tools with `requiredScopes: ["..."]` (array of
  scope strings). Missing scope = denied (fail closed).
- Treat all tool arguments as untrusted input, even after Zod validation.
  Scope database access in handlers to the caller's identity (`ctx.callerId`,
  `ctx.scopes`) where relevant.

## Verify your work

- Typecheck and run the project's tests after generating code.
- Test the MCP endpoint: initialize → tools/list → tools/call, plus a
  request without auth (must return 401 when auth is configured).
