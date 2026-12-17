# Auth

## API keys (HTTP)

```ts
import { apiKeyAuth } from "greatmcp";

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

OAuth is not implemented yet. If you need per-user identity today, put greatmcp
behind your existing auth gateway and pass a scoped API key per tenant.


## OAuth bearer validation

For remote servers with real identity providers, validate JWT access tokens:

```ts
import { createMCP, oauthAuth, tool } from "greatmcp";

export const mcp = createMCP({
  name: "my-shop",
  auth: oauthAuth({
    issuer: "https://your-tenant.auth0.com/",
    audience: "https://api.my-shop.example/mcp",
    // jwksUrl defaults to `${issuer}/.well-known/jwks.json`
  }),
  tools: [
    tool({
      name: "issue_refund",
      description: "Issue a refund",
      input: z.object({ amount: z.number() }),
      requiredScopes: ["shop:refund"], // enforced fail-closed
      handler: async ({ amount }) => ({ refunded: amount }),
    }),
  ],
});
```

Signature (via JWKS), `exp`, `iss`, and `aud` are verified with `jose`.
Scopes come from the `scope` or `scp` claim and are exposed as `ctx.scopes`;
the caller id is the token `sub`. A custom `verify` callback can replace JWKS
fetching. greatmcp is a resource server only — it is **not** an authorization
server. Use Auth0, Clerk, Better Auth, Keycloak, etc. as the issuer.
