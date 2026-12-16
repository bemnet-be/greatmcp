# Auth

## API keys (HTTP)

```ts
import { apiKeyAuth } from "mcpkit";

auth: apiKeyAuth({ keys: [process.env.MCP_API_KEY!] })
```

- Clients send `Authorization: Bearer <key>` or `x-api-key: <key>`.
- Keys are compared via SHA-256 + constant-time comparison and never logged.
  Audit/analytics identify callers as `api-key-0`, `api-key-1`, …
- Missing/wrong key → `401` before any dispatch.
- Keep keys in environment variables, use long random values, rotate on leak.
- Multiple keys are supported for rotation and per-client revocation.

## Stdio

Stdio runs as a local process started by the client and is **trusted** — no
key is checked. Never expose a stdio server to a network or untrusted users.

## Not yet

OAuth is not implemented yet. If you need per-user identity today, put mcpkit
behind your existing auth gateway and pass a scoped API key per tenant.
