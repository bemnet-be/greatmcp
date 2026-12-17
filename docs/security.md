# Security

- **Always configure `auth` for HTTP in production.** Without it, the
  endpoint is open to anyone who finds the URL.
- **Stdio is trusted.** It runs locally with your privileges. Never expose it
  to a network or let untrusted users spawn it.
- **Keys:** long random values, environment variables only, rotate on leak,
  one key per client so you can revoke individually. Keys are never logged.
- **Sensitive tools:** gate refunds/deletes/sends with `approval()`. It fails
  closed — no approver means denied, not allowed.
- **Untrusted input:** Zod validates shape; your handlers must still enforce
  authorization and scope database access per caller. An agent can be
  prompt-injected; design tools so a manipulated call cannot exceed the
  caller's real permissions.
- **Audit:** keep `auditLog()` on. It records who called what and the
  outcome, without arguments or secrets.
- **Rate limits:** in-memory per instance. Put a gateway/Redis limiter in
  front for multi-instance or serverless deployments.
- **Errors:** handler error messages are returned to the client. Do not put
  secrets, SQL, or internal paths in thrown error messages.


## OAuth

`oauthAuth` validates JWT bearer tokens against the issuer JWKS with
exp/iss/aud checks and per-tool scope enforcement (fail closed). greatmcp does
not issue tokens and is not an authorization server; use a real identity
provider. Keep audiences specific to your MCP server, use short token
lifetimes, and require scopes on every sensitive tool.
