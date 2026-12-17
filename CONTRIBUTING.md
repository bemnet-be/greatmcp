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

## Code of conduct

Be kind, be specific, assume good faith. Critique code and ideas, not people.
Maintainers may close issues/PRs that are abusive, spammy, or off-scope.

## License

By contributing, you agree your contributions are licensed under the MIT
license covering this project.
