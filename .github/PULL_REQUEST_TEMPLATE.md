## Summary

<!-- Explain the root cause, what changed, and why it is a universal fix. -->

## Related issue

<!-- e.g. Fixes #123 -->

## Verification

<!-- Paste exact commands run and observed results (e.g. pnpm build, pnpm typecheck, pnpm test, new regression test). -->

## Contributor checklist

- [ ] **Zero site-specific hacks**: No domain checks, site-specific CSS selectors, or per-website special cases.
- [ ] **Security invariants preserved**: Optical Anti-IPI parity, host-only Hardware Commit Gate (no `confirm_commit` exposed to LLM), and origin-strict Anti-SSRF remain intact.
- [ ] **No secrets or personal paths**: No API keys, cookies, tokens, or `/Users/...` / `/home/...` paths committed.
- [ ] **Verified locally**: `pnpm build && pnpm typecheck && pnpm test` pass cleanly, with unit or regression tests covering this change.
- [ ] **DCO 1.1 sign-off**: Every commit includes a `Signed-off-by:` trailer (`git commit -s`) certifying the [CONTRIBUTING.md](../CONTRIBUTING.md) Developer Certificate of Origin (Apache-2.0 inbound = outbound).
