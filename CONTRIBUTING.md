# Contributing to Cyclade

Thank you for your interest in contributing to **Cyclade**!

## Engineering Principles

Every contribution to Cyclade must uphold our core invariants:

1. **Zero Site-Specific Hacks**: Never add domain-name checks, site-specific CSS selectors, or per-website special cases in `@cyclade/engine`, `@cyclade/cdp-core`, or `@cyclade/mcp`. Fixes must address universal web physics, perceptual parity, or neural modeling root causes.
2. **Perceptual Parity (Anti-IPI)**: What a human cannot see on screen must never leak into `Cyclade-1D` or model context, while legitimate visible controls (including subtle WCAG-AA text) must be preserved with zero false positives.
3. **Host-Enforced Commit Gate**: Irreversible actions (`COMMIT_ACTION` / `COMMIT_CTA`) must NEVER be bypassable by LLM-supplied tool arguments. Commit approval belongs exclusively to the host (`--allow-commit`, `--commit-gate-ui`, or programmatic `onCommitGate`).
4. **Zero Secrets & Portable Paths**: Never commit API keys, tokens, cookies, or machine-specific paths (`/Users/...`, `/home/...`).
5. **Scientific Verification**: Changes to perception, security, or actuation should include reproducible unit or E2E regression tests under `tests/`.

## Prerequisites & Development Setup

- **Node.js** `>= 20.18.0`
- **pnpm** `9.15.9` (`corepack enable && corepack prepare pnpm@9.15.9 --activate`)
- **Chrome or Chromium** (for live browser E2E tests and `doctor`)
- *(Optional)* **Python 3.10+** (`pip install -r benchmarks/requirements.txt`) only if running the live benchmark harnesses under `benchmarks/`.

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

To run live browser E2E tests and `doctor`, download and SHA-256 verify the local `Cyclade-1.1` ONNX weights and `potion101_32k` pack (~46.5 MiB):

```bash
node packages/mcp-server/cyclade-cli.mjs pull
node packages/mcp-server/cyclade-cli.mjs doctor
```

## Pull Request Process

1. Fork the repository and create a focused branch from `main`.
2. Make minimal, clean changes with tests covering both happy paths and adversarial edge cases.
3. Run `pnpm build && pnpm typecheck && pnpm test` and confirm zero warnings or regressions.
4. Sign off every commit with `git commit -s` (DCO 1.1).
5. Open a pull request describing the root cause, the fix, and how you verified it.

## License & Developer Certificate of Origin (DCO 1.1)

Cyclade is licensed under the **Apache License, Version 2.0** ([LICENSE](./LICENSE)), using a standard **inbound = outbound** model (Apache-2.0 Section 5) with no separate CLA required.

Every commit must include a `Signed-off-by: Your Name <you@example.com>` trailer (`git commit -s`) certifying the [Developer Certificate of Origin 1.1](https://developercertificate.org/):

> By making a contribution to this project, I certify that:
> (a) The contribution was created in whole or in part by me and I have the right to submit it under the open source license indicated in the file; or
> (b) The contribution is based upon previous work that, to the best of my knowledge, is covered under an appropriate open source license and I have the right under that license to submit that work with modifications, whether created in whole or in part by me, under the same open source license; or
> (c) The contribution was provided directly to me by some other person who certified (a), (b) or (c) and I have not modified it.
> (d) I understand and agree that this project and the contribution are public and that a record of the contribution (including all personal information I submit with it, including my sign-off) is maintained indefinitely and may be redistributed consistent with this project or the open source license(s) involved.
