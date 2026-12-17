# Security Policy

## Supported versions

greatmcp is pre-1.0. Security fixes land on the latest published 0.x release.
Please upgrade before reporting an issue that may already be fixed.

## Reporting a vulnerability

Please report vulnerabilities **privately**. Do not open a public issue for a
security problem.

- Preferred: GitHub private vulnerability reporting on this repository
  (Security tab → "Report a vulnerability"), once enabled at public launch.
- Include: affected version, impact, reproduction steps or proof of concept,
  and any suggested fix. Please do not include real API keys or user data.

## Response targets

- Acknowledgement: within 72 hours.
- Initial assessment: within 7 days.
- Fix or mitigation plan: communicated to the reporter before public disclosure.
- Credit: reporters are credited in the release notes unless they ask not to be.

These are best-effort targets for a small open-source project, not an SLA.

## Disclosure

Please give us a reasonable window to fix and release before public disclosure.
We will coordinate timing with you and publish an advisory/changelog entry
describing impact and affected versions after the fix ships.

## Security model reminders

- greatmcp is a library running inside your app. Tool handlers run with your
  app's privileges: scope database/API access and treat tool arguments as
  untrusted input.
- Configure `apiKeyAuth` (or stronger) for every HTTP deployment. Stdio is a
  local, trusted transport — never expose a stdio server to a network.
- Approval gates fail closed, audit logs exclude arguments and secrets, and
  API keys are compared in constant time and never logged.
- OAuth is not shipped yet; do not present API-key auth as user-level identity.
