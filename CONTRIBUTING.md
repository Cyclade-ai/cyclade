# Contributing to Cyclade

Thank you for your interest in contributing to **Cyclade**!

## Engineering Principles

Every contribution to Cyclade must uphold our core invariants:

1. **Zero Site-Specific Hacks**: Never add domain-name checks, site-specific CSS selectors, or per-website special cases in `@cyclade/engine`, `@cyclade/cdp-core`, or `@cyclade/mcp`. Fixes must address universal web physics, perceptual parity, or neural modeling root causes.
2. **Perceptual Parity (Anti-IPI)**: What a human cannot see on screen must never leak into `Cyclade-1D` or model context, while legitimate visible controls (including subtle WCAG-AA text) must be preserved with zero false positives.
3. **Host-Enforced Commit Gate**: Irreversible actions (`COMMIT_ACTION` / `COMMIT_CTA`) must NEVER be bypassable by LLM-supplied tool arguments. Commit approval belongs exclusively to the host (`--allow-commit`, `--commit-gate-ui`, or programmatic `onCommitGate`).
4. **Zero Secrets & Portable Paths**: Never commit API keys, tokens, cookies, or machine-specific paths (`/Users/...`, `/home/...`).
5. **Scientific Verification**: Changes to perception, security, or actuation should include reproducible unit or E2E regression tests under `tests/`.

## Development Setup

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Check your local Chromium, `Cyclade-1` ONNX weights, and `potion101_32k` runtime pack:

```bash
node packages/mcp-server/cyclade-cli.mjs doctor
```

## Pull Request Process

1. Fork the repository and create a focused branch from `main`.
2. Make minimal, clean changes with tests covering both happy paths and adversarial edge cases.
3. Run `pnpm build && pnpm typecheck && pnpm test` and confirm zero warnings or regressions.
4. Open a pull request describing the root cause, the fix, and how you verified it.

## Contributor License Agreement (CLA)

By submitting a Contribution (pull request, patch, issue comment containing code, or model/dataset contribution) to the Cyclade repository, You agree that:

1. **Right to Contribute**: You have the legal authority to grant the licenses described below, and your Contribution is your original work (or properly licensed third-party material clearly attributed in `NOTICE`).
2. **Apache-2.0 Inbound License**: Consistent with Section 5 of the [Apache License, Version 2.0](./LICENSE), your Contribution is licensed to the Cyclade project and its maintainers under the Apache License, Version 2.0 (including its copyright and patent grants).
3. **Dual-Licensing / Maintainer Rights**: You grant the Cyclade project maintainers a perpetual, worldwide, non-exclusive, royalty-free, irrevocable copyright and patent license to reproduce, prepare derivative works of, publicly display, publicly perform, sublicense, and distribute your Contribution under Apache-2.0 and/or commercial or enterprise licenses for future Cyclade Cloud, Registry, and Enterprise offerings, while keeping the open-source v1 repository freely available under Apache-2.0.
4. **Sign-Off**: Please include a `Signed-off-by: Your Name <you@example.com>` line in commit messages (`git commit -s`) certifying compliance with this Contributor License Agreement.
