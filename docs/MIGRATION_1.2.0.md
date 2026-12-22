# Cyclade `v1.2.0` — Release & Migration Notes

All four packages (`@cyclade/shared-types`, `@cyclade/cdp-core`, `@cyclade/engine`, and `@cyclade/mcp`) ship together at **`1.2.0`** alongside the fine-tuned **`Cyclade-1.1` INT8** model weights on the same Hugging Face repository ([`Cyclade-AI/cyclade-1`](https://huggingface.co/Cyclade-AI/cyclade-1), tag `v1.1.0`; immutable `v1.0.0` tag preserved for `v1.0`/`v1.1` users) and a **`17.4×` smaller** `potion101_32k` runtime vocabulary (`11.56 MiB → 682.0 KiB`, cutting the full bundle from `57.3 MiB` to **`46.5 MiB`**).

---

## What Changed Since `v1.1.0`

| Area | Improvement | Operational Note |
| :--- | :--- | :--- |
| **`Cyclade-1.1` model (`28.4M` INT8, HF tag `v1.1.0`)** | Same `29.7 MiB` ONNX opset-17 contract (`18` inputs / `13` outputs, `0` Scatter ops) retrained on a strictly zero-leakage capture-only corpus (`0` injected supervised graph edges) with hybrid linear-`y` + left-edge `x1` 2D-RoPE, `81` canonical UI icon concepts (up from `36`), independent Gestalt & icon-tag modality dropout, and 3-head temperature calibration. Closes the capture-only `parent2d` gap (`70.4% → 84.1%` overall / `42.7% → 77.6%` non-root on `golden`), raises `icon256` canonical R@1 (`52.7% → 74.4%`), `region8` (`+11.4 pts`), `edge10` (`+6.7 pts`), `delta8` (`+5.7 pts`), `role40` (`+3.8 pts`), and unseen-app `causal8` (`40.9% → 73.7%` on `real04_holdout`, `0` commit samples). | Upgrade all four `@cyclade/*@1.2.0` packages and run `npx -y @cyclade/mcp@1.2.0 pull` to fetch and SHA-256 verify `Cyclade-1.1` (`46.5 MiB` total; older engines pin `v1.0.0` hashes). |
| **Pruned `potion101_32k` vocabulary & Retina parity** | Pruned `potion101_vocab.json` from `11.56 MiB` to **`682.0 KiB`** (`32,766` active pieces, `100.0%` Python ↔ Node.js parity), expanded foveal crops to `M <= 80` (including tag-agnostic icon and semantic non-interactive crops), and added 5 cross-`zPlane` physical candidate edge rules (`0` evictions in `K=12`). | `cyclade pull --verify` checks all 4 manifest entries fail-closed against `MODEL_MANIFEST.json`. |
| **Engine alignment & cleanup (`Brain` / `Lens` / `Hands` / `WebMCP`)** | Aligned `world.ts` (`W3C DOM → Cyclade-1.1 neural edge10 → Gestalt fallback`), `project1d.ts` (`region8` thresholds, borderless multi-column boundary law, native `<a href>` link protection, visual-viewport mobile overlay & sticky-ad handling), `hands.ts` (scoped `PROTECTED_TOOL_CONTEXT`, React combobox/shadow-`<select>`/contenteditable reliability), and `anchor-resolver.ts` (`FILTER_OPTION`/`FILTER_GROUP` compatibility + symmetric native-role sanitization). | Keeps `Cyclade-1D` deterministic and prompt-cache friendly while reducing legacy heuristic overrides. |
| **Complex tables, `<label>` fidelity & Cyrillic/RUB Commit Gate (PRs `#8`, `#9`, `#10`)** | Preserves multi-level headers, inline-rich and multi-line HTML table rows (`<th>`/`<td>`, PR `#10`), preserves `<label>` text on form controls (PR `#9`), extends Commit Gate stake detection to Cyrillic verbs and `RUB` / `₽` amounts (PR `#8`), and adds `page.readCells()` / MCP `observe({ read })` / `goto({ url, read })` (up to 16 visible cells in order). | Re-observe if a row key is missing, ambiguous, or changed after sorting. |
| **Form & control fidelity** | Improved label/input association, native numeric replacement, comboboxes, ARIA/shadow checkboxes (`mixed` state), live validation issues (`invalid:valueMissing`), and `controlChanges` (`ERROR_APPEARED`, `ERROR_CLEARED`, `STATE_UNLOCKED`, `FIELD_REVEALED`). | Always use fresh `@id` handles from the latest view. Multi-field `type({ fields })` is strictly for 2–8 public text/number fields without `submit`. |
| **Action verification & compact replies** | `focus` and `max_chars` compact dense views on `observe`, `goto`, and action tools. `until` supports visible text, URL, painted `rendered` elements, and up to 8 `cells` checks in a single call. `click` supports guarded row transitions via `target.change`. | On timeout, verify page state before repeating a gesture; the action may already have occurred. |
| **Host write governance & HTTP policy** | Added opt-in browser-wide `httpPolicy: 'safe-methods'` / custom predicate (`--http-safe-methods`), host-configured `reviewActions` / `--review-actions`, dialog confirmation governance (`⚡COMMIT:DIALOG`, `⚡COMMIT:HOST`), declared HTTP write attributes (`hx-*`, `data-turbo-method`, `data-method`), isolated-world live pre-dispatch verification (`SUBMISSION_CHANGED`), and multilingual write/resource command checks. | Safe-methods mode can block POST search or login flows; absence of `⚡COMMIT` never guarantees read-only behavior. Enforce permissions on the server. |
| **DNS burst coalescing & `LOGIN_WALL` gating (Issue `#7`)** | Coalesced concurrent in-flight DNS lookups per host in `assertSafeNavigationUrlWithDns()` so heavy pages issuing 50–120 parallel CDN requests (e.g. `github.com/torvalds/linux`) no longer congest the resolver into a 4s fail-closed timeout; gated `LOGIN_WALL` in `perceiveCycladeWorld()` on the presence of a visible, enabled password input. | Preserves all 4-tier Anti-SSRF fail-closed guarantees, 4s DNS timeout, and strict per-caller intranet policy isolation. |
| **Setup, packaging & security dependencies (PRs `#11`, `#12`)** | Added `cyclade setup`, `cyclade agent-skill`, verified release packing (`pnpm release:check`), optional portable single-file installer (`pnpm build:installer` → `dist/cyclade.mjs`), `ObservationReuse`, `PieceIndex` worker-thread tokenizer loading, `CYCLADE_MAX_THREADS`, Apple Silicon SME `--cpu-prof` guard, updated Antigravity MCP config path (`~/.gemini/config/mcp_config.json`), and upgraded `ws` to `^8.23.4` (fixing two remote DoS advisories, PR `#12`) and `tsx` to `^4.23.16` (PR `#11`). | Pass `incremental: false` when comparing cold observations; set `CYCLADE_TABLE_PREVIEW=0` on shared hosts if speculative table pre-capture is not desired. |

---

## Patch v1.2.1

All four packages (`@cyclade/shared-types`, `@cyclade/cdp-core`, `@cyclade/engine`, and `@cyclade/mcp`) ship together at **`1.2.1`**. The **`Cyclade-1.1`** model weights on Hugging Face ([`Cyclade-AI/cyclade-1`](https://huggingface.co/Cyclade-AI/cyclade-1), tag `v1.1.0`) are **unchanged** — users already on `v1.2.0` do **not** need to re-pull model weights (users upgrading from `v1.0.x` or `v1.1.x` should run `npx -y @cyclade/mcp@1.2.1 pull`).

### Security Hardening (2 P0 + Supply Chain)
- **Commit Gate & `webmcp_heal` guard**: Blocks multilingual standalone destructive actions (`"Delete permanently"`, `"Supprimer définitivement"`, `"Endgültig löschen"`, `"Eliminar permanentemente"`, etc.) under `⚡COMMIT` and closes the `webmcp_heal` Commit Gate bypass.
- **Optical Anti-IPI Layer 1B**: Tightens stealth-white PNG `alt`, low-contrast ghost text, solid light tile, and empty `contenteditable` stripping while preserving readable (`>= 4.5:1`) controls.
- **Model supply-chain integrity**: `Cyclade1OnnxEngine.load()` enforces canonical SHA-256 verification for `potion101_vocab.json` and `potion101_32k.safetensors` fail-closed against tampered or forged local artifacts.

### Stability, Browser, `.webmcp` & MCP Fixes (14 P1)
- **CDP, tables, dialogs & mobile**: Recovers from wedged/timed-out navigations via `Page.stopLoading` + `Fetch.` `SANS_SONDE_RE` handling; standardizes English CDP/`BlockedClickError` diagnostics; improves reversible banner dismissal exemptions while keeping donate/payment actions locked; restores wide `overflow:hidden; text-overflow:ellipsis` links (e.g., GitHub commit cells) without false `⚡COMMIT` tags; adds multi-level `<thead>` support to `readCells()` and `RowChangeTarget`; fixes mobile `390x844` below-fold accounting, native `<dialog>.showModal()` occlusion (`⚡COMMIT:DIALOG` / `CommitGateError(DIALOG_ACTION)`), and failed `select()` `pendingAction` cleanup.
- **`.webmcp` & TypeScript SDK**: Resolves `exactOptionalPropertyTypes` (`TS2375`) incompatibility on `CycladePage → WebMcpReplayPage`, enforces URL-template `inputSchema.required` fail-closed, repairs `SAME_ROW` sibling-row healing, disambiguates sibling radio groups by `name`, and reports `STEP_COMMIT` reasons.
- **MCP, CLI & packaging**: Expands `tools/list` JSON Schemas (`<= 6000` chars, `0` `confirm_commit`) to expose `click.target` object/`target.change`, `type.fields`, `observe.read`, `until`, `network.*`, and `webmcp_*`; upgrades TOML `init --apply` for `codex-cli`/`mistral-vibe` (including CRLF/BOM), short client aliases, and `--json` error reporting; updates `goto` URL/scheme guidance, rewrites npm package `README.md` hero video links cleanly (`0` broken `user-attachments` URLs), and adds Microsoft `WebTailBench` attribution to `benchmarks/LICENSE`.

---

## Upgrading from `v1.0.0` or `v1.1.0`

1. **Upgrade all four packages together** (`@cyclade/shared-types@1.2.0`, `@cyclade/cdp-core@1.2.0`, `@cyclade/engine@1.2.0`, `@cyclade/mcp@1.2.0`). Keep your lockfile, client configuration, and `MODEL_MANIFEST.json` pinned.
2. **Pull and verify the `Cyclade-1.1` drop-in weights** (`29.7 MiB` ONNX INT8 · `46.5 MiB` full pack):
   ```bash
   npx -y @cyclade/mcp@1.2.0 pull
   npx -y @cyclade/mcp@1.2.0 pull --verify
   npx -y @cyclade/mcp@1.2.0 doctor --json
   ```
   *(If upgrading an existing agent setup, `npx -y @cyclade/mcp@1.2.0 setup --dry-run` previews any changes without modifying client configs.)*
3. **Check `.webmcp` workflows**: `.webmcp` stays on schema v1 (with additive `SAME_ROW` anchor constraints and `expect.controlChange`). Missing inputs or ambiguous targets now fail closed instead of picking an arbitrary match.
4. **Keep host-side controls authoritative**: when adopting `--http-safe-methods` or `--review-actions`, verify both blocked and allowed paths with disposable test accounts. See [`SECURITY.md`](./SECURITY.md) and [`SESSION_VALIDATION.md`](./SESSION_VALIDATION.md).

---

## Credits

- **Oleg Puzanov ([@puzanov](https://github.com/puzanov))** — Cyrillic & `RUB`/`₽` Commit Gate stake detection ([PR #8](https://github.com/Cyclade-ai/cyclade/pull/8)), `<label>` text preservation ([PR #9](https://github.com/Cyclade-ai/cyclade/pull/9)), and inline-rich / multi-line HTML table row support ([PR #10](https://github.com/Cyclade-ai/cyclade/pull/10)).
- **[@jameswagar](https://github.com/jameswagar)** — reported and diagnosed concurrent DNS guard timeouts on heavy CDN-backed pages and false-positive `LOGIN_WALL` labels without password inputs ([Issue #7](https://github.com/Cyclade-ai/cyclade/issues/7)).
