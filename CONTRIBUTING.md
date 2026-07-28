# Contributing to PyreLine

Thank you for helping improve PyreLine.

## Before opening a change

- Use GitHub issues for reproducible bugs and bounded feature proposals.
- Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
- Keep pull requests focused and avoid committing API Keys, `.env` files, `.xinhuo/`, generated databases, build output, or private workspace content.
- Preserve compatibility identifiers such as `@xinhuo/*` and `.xinhuo/` unless a reviewed migration explicitly changes them.

## Development

PyreLine requires Node.js 22+ and pnpm 10+.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

Add focused tests for behavior changes. User-visible copy must remain available in both Chinese and English through the existing i18n catalog.

## Pull requests

Explain what changed, why it changed, its user impact, and how it was verified. By intentionally submitting a contribution for inclusion in PyreLine, you agree that the contribution is provided under the Apache License 2.0 as described in Section 5 of that license, unless you explicitly state otherwise in writing.
