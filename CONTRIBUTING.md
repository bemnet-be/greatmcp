# Contributing to greatmcp

Thanks for helping make MCP safer and easier for TypeScript developers.

## Before you start

- Search existing issues first; open an issue before large changes so we can
  agree on API shape. greatmcp is opinionated and pre-1.0 — small, focused PRs
  merge fastest.
- Security problems go through [SECURITY.md](SECURITY.md), never public issues.

## Development setup

```bash
git clone https://github.com/bemnet-be/greatmcp.git
cd greatmcp
npm install
npm run build
npm run typecheck
npm test
```

Node >= 18 required.

## Pull requests

- One concern per PR; include tests for behavior changes.
- Keep the public API Better-Auth-simple: `createMCP({ tools, resources,
  prompts, auth, plugins })`. New surface area needs an issue first.
- Security defaults must fail closed. Never log API keys, tool arguments, or
  secrets in audit/analytics paths.
- Update README/docs when behavior or API changes; call out breaking changes
  clearly in the PR description.
- Run build, typecheck, and the full test suite before requesting review.

## Good first contributions

- Examples (database, CRM, Telegram, payments) using generic/fake data only.
- Docs fixes and clearer error messages.
- Plugin ideas with tests: approval transports, analytics sinks, auth providers.
- Conformance and interoperability reports from real MCP clients.

## Commit style

Short imperative subject, optional scope prefix:

```
feat(auth): add scope check to resource templates
fix(rate-limit): fail closed when store errors
docs: add resources example
test(approval): cover approver timeout
```

## Security-sensitive areas

Changes to auth (`apiKeyAuth`, `oauthAuth`), approval, audit logging, rate
limiting, or scope checks **must include tests proving the change fails
closed** — missing/denied/error paths block the tool, never allow it. Never
log API keys, tokens, or tool arguments in any code path.

## AI-assisted contributions

AI-assisted PRs are welcome — greatmcp itself is built with AI help. The
rules are the same as for humans: tests pass, you understand and can explain
every line, and you disclose AI assistance in the PR template. Unreviewed
AI output that does not build or has no tests will be closed.

New to the codebase? Start with a
[good first issue](https://github.com/bemnet-be/greatmcp/labels/good%20first%20issue).

## Code of conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Be kind, be specific,
assume good faith; critique code and ideas, not people.

## License

By contributing, you agree your contributions are licensed under the MIT
license covering this project.
