# Security policy

How to report a vulnerability in FlintTrade, what is in scope, and response targets. For security researchers and users.

## Supported versions

FlintTrade is pre-release (`v0.0.1`). Security fixes land on `main` and in the latest release.

| Version | Supported |
|---|---|
| v0.0.1 (`main`) | Yes |

Runtime floors come from the `[requirements]` table in `flint.toml`: Python `>=3.14` (target 3.14), Node `>=22.23.4` (target 24), Ubuntu 26.04 LTS (target 26.04).

## Reporting a vulnerability

Report privately. Public issues must not contain vulnerability details.

- **Primary:** [open a private GitHub Security Advisory](https://github.com/navaneeshnagarajan/FlintTrade/security/advisories/new). Maintainers triage and fix in private, then publish the advisory with the patch.
- **Fallback:** open a regular issue titled `[SECURITY]` with no technical detail and ask a maintainer to contact you privately.

## What to include

- The issue and the affected component or endpoint.
- Steps to reproduce, ideally a minimal test case.
- The FlintTrade version and the operating system tested.
- Whether it needs no authentication, a signed-in session, or a specific Mode (Practice or Live). Connected (read) is a broker status and Example is sample data.
- Logs or screenshots, with broker credentials, account identifiers and order identifiers redacted.

## Response targets

| Stage | Target |
|---|---|
| Acknowledgement | 7 days |
| Triage outcome (accepted, declined, needs more information) | 14 days |
| Fix or status update | 30 days |
| Public disclosure | Up to 90 days from the confirmed report |

If a report gets no response within these windows, open a second Security Advisory that references the first.

## Scope

In scope: the FlintTrade codebase. That covers `packages/`, `scripts/`, the workflows under `.github/`, the build configuration (Docker, Makefile, `pyproject.toml`, `flint.toml`) and the documentation under `docs/` and the repo root.

Explicitly in scope: the Mode system (Practice and Live), authentication (JWT and API key), the order-safety proxy, the strategy executor, and any code that touches broker credentials or order execution.

## Out of scope

- Vulnerabilities in third-party Python or Node dependencies. Report them upstream; the relevant `pyproject.toml` or `package.json` names the version.
- Misconfiguration, such as committing `.env` files with live credentials, exposing the backend port to the internet, or running the broker gateway without TLS.
- Modified forks. Support covers unmodified FlintTrade.

## Credit

Reporters who want credit are named, or listed by handle, under a "Security" subheading in the next release's [`CHANGELOG.md`](CHANGELOG.md). Say in the report if you prefer to stay anonymous.

## Safe harbour

The project takes no legal action against anyone who:

- reports privately through the channels above,
- acts in good faith and avoids privacy violations, service disruption, data destruction and degraded service for others,
- allows reasonable time for a fix before any public discussion.

## Published advisories

Published advisories: [GitHub Security Advisories](https://github.com/navaneeshnagarajan/FlintTrade/security/advisories).
