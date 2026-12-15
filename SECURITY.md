# Security policy

my-transit-live is a static site and open-source SDKs; it has no user accounts or
server-side application database. Do not include secrets, private data or access
tokens in issues, fixtures, workflow logs or pull requests.

## Reporting

Use GitHub's private vulnerability reporting for this repository
(Security → Report a vulnerability). Include affected version/commit, impact and
a minimal reproduction. Do not open a public issue for an unpatched
vulnerability. If private reporting is unavailable, contact the repository
maintainers through a non-public channel before disclosure.

## Scope and controls

In scope: SDK parsing/HTTP security, unsafe archive handling, path traversal,
prototype pollution in runtime validation, GitHub workflow permission escalation,
publishing token exposure, or malicious data injected into rendered pages.

- Upstream feeds are untrusted input. Text is rendered through React escaping;
  do not introduce unsanitized HTML or `dangerouslySetInnerHTML`.
- Static GTFS archives are checked for unsafe paths before indexing. Do not extract
  untrusted archives to disk without validation.
- Workflows use least privilege and pin third-party actions to reviewed commits.
  Only the data publication job receives `contents: write`; only release jobs get
  OIDC token permission.
- No telemetry, ads or third-party analytics scripts are required.
- Dependency reports are triaged; do not commit real API keys to fix a build.

This is a volunteer open-source project, not a commercial SLA or emergency
service. Never rely on this dashboard for personal safety or a guaranteed trip.
