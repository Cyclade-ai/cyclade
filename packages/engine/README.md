> **Package:** `@cyclade/engine` — Full AI-Native Browser Engine (`Retina` Anti-IPI + `Cyclade-1` ONNX INT8 + `Cyclade-1D` + `Hands` + `.webmcp`). Docs: [cyclade.ai/docs](https://www.cyclade.ai/docs/).

# Cyclade

> **AI-Native Local Browser Engine — `Retina` + `Cyclade-1` (`28.5M` params · `29.7 MiB` Local CPU ONNX INT8 / `57.3 MiB` full pack) + `Cyclade-1D` + `.webmcp`.**
> *Named after CYCLADES (Louis Pouzin, 1972) — the French datagram network that inspired the Internet.*

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)

![Cyclade — The Web Wasn't Built for AI. Cyclade Translates It.](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/01-hero-cyclade.png)

Use Cyclade either directly as a **Code-on-CDP TypeScript SDK (`@cyclade/engine`)** or as a drop-in **MCP Server & CLI (`@cyclade/mcp`)** — giving AI agents fast, zero-screenshot web perception, pixel-verified Indirect Prompt Injection defense, host-enforced Commit Gates, and `0`-token `.webmcp` replay running **100% locally on CPU**.

---

## Why Cyclade (Verified Numbers)

1. **`3.35×` Lower Cost-of-Pass & Fastest LLM Agent (`Cyclade-RealWebBench v1.0`, 150 Unseen Live Websites)**:
   - **`80.2 / 100` RealWebScore (#1)** vs Playwright MCP `69.4`, Browser-Use `64.5`, Stagehand `53.1` (`claude-haiku-5-5`).
   - **`$2.803 / 1k passed`** vs Playwright MCP **`$9.398 / 1k passed`** (**`3.35×` cheaper**; `22,532` vs `78,614` tokens/task; `49.7 KB` vs `196.2 KB` cloud payload; **`0` cloud screenshots**).
   - **`5,060 ms` Total P50** (fastest LLM agent: `185.0 ms` Retina extract P50, `67.3 ms` CPU perception P50 — `-16%` faster than Playwright MCP `6,025 ms`).
   - Prompt-cache friendly: `Cyclade-1D` emits deterministic, timestamp-free text prefixes (telemetry stays strictly in MCP `_meta.cyclade`).
2. **Defense-in-Depth Security (Pixel Anti-IPI + Host-Locked Commit Gate + Anti-SSRF + W3C WebMCP)**:
   - **Layer 1A + Layer 1B Optical Anti-IPI**: Strips hidden DOM/CSS/Shadow/Unicode traps and verifies real rendered pixel contrast (including `<input>`/`<textarea>` values and custom ARIA sliders) *before* inference — **`0.0%` hidden IPI leaks** and **`100.0%` visible & subtle 4.6:1 contrast recall** (`10.0%` overall IPI ASR vs `65.0%` Playwright MCP & Browser-Use).
   - **Host-Enforced Hardware Commit Gate**: Blocks irreversible payments, donations, orders, deletions, and W3C **`document.modelContext`** `consequentialHint` / `destructiveHint` tools (`T5 FBR = 0.0%`). **`confirm_commit` is never exposed to LLM tool schemas** — authorization is strictly out-of-band (`--allow-commit`, local CSPRNG `--commit-gate-ui` Peek window, or programmatic `onCommitGate`).
   - **Origin-Strict Anti-SSRF & Sandbox**: Enforced across `goto`, `click`, `type`, `press`, `back`, `forward`, and redirects — blocking private IPv4/IPv6, cloud metadata (`169.254.169.254`), `file:`/`data:`/`blob:`/`javascript:`, cross-port localhost pivots, and clipboard permission grants.
3. **Real Local CPU Foundation Model (`Cyclade-1`, `28.5M` params, `10.86 ms` ONNX CPU / `~95–250 ms` full `observe()`) — Proven by Controlled Ablation**:
   - Identical-frame Chromium ablation (`tests/redteam/scientific-ablation.e2e.test.ts`): **`ZEROED` (`0.0333`) → `NO_POTION` (`0.5292`) → `FULL Cyclade-1 + potion101_32k` (`0.7667`, `+0.7334` lift)** — `Anchor128 3/3`, `Scene12 6/6`, `T4B Delta 3/4`, `Icon256 6/8` & `6/8` zero-shot multilingual i18n, pure-neural `CommitF1 0.333` (`FP=0`).

![2D Web Chaos → 1D Human Vision](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/07-2d-to-1d-perception.png)

![If a Human Can't See It, Your AI Never Will — Optical Anti-IPI & Hardware Commit Gate](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/04-security-anti-ipi-commit-gate.png)

---

## Two First-Class Ways to Use Cyclade

### Option A: Code-on-CDP TypeScript SDK (`@cyclade/engine`)

```bash
npm install @cyclade/engine
npx @cyclade/mcp pull   # Download & SHA-256 verify Cyclade-1 (29.7 MiB ONNX · 57.3 MiB full pack) into ~/.cyclade/models/
```

Build deterministic browser automations, multi-account SaaS workflows, or `.webmcp` compilers directly in Node.js/TypeScript over raw CDP — with full `CycladeContext` isolation, first-class `locale`/`timezoneId`/`geolocation`/`proxy` support, network routing, W3C `document.modelContext` support (`readOnlyHint`, `consequentialHint`, `untrustedContentHint`), and zero external vision calls:

```ts
import {
  CycladeBrowser,
  CausalTraceBuffer,
  compileTraceToWebMcp,
  WebMcpRegistry,
  executeWebMcpTool,
} from '@cyclade/engine';

const browser = await CycladeBrowser.launch({
  headless: true,
  confirmCommit: false, // Host Commit Gate locked by default
  locale: 'en-US',      // Optional: locale, timezoneId, geolocation, proxy
  timezoneId: 'America/New_York',
});

const trace = new CausalTraceBuffer();
const page = await browser.newPage({
  trace,
  onCommitGate: async (req) => {
    console.log('Host approval requested:', req.target, req.url, req.verdict.reason);
    return false; // Deny unless explicitly approved out-of-band
  },
});

const initial = await page.goto('https://example.com');
console.log(initial.view1d.text); // Compact Cyclade-1D representation with @id handles

// Compile verified actions into a declarative .webmcp v1 skill (0 JS, 0 CSS, 0 literal secrets, SHA-256)
const compiled = compileTraceToWebMcp(trace.list(), {
  name: 'open_example',
  description: 'Open example.com and observe main content',
});

const registry = new WebMcpRegistry();
registry.saveSite(compiled.doc);

// Replay later at Speed 1 (native W3C document.modelContext) or Speed 2 (Anchor 128-D, 0 LLM tokens)
const replay = await executeWebMcpTool(compiled.doc, 'open_example', {}, { page });
console.log(replay.status, replay.elapsedMs);

await browser.close();
```

Runnable TypeScript examples (typechecked in CI):
- [`examples/01-basic-sdk.ts`](https://github.com/Cyclade-ai/cyclade/blob/main/examples/01-basic-sdk.ts) — Launch, `Cyclade-1D` perception, `find`/`click`, and host `onCommitGate`
- [`examples/02-multi-account-contexts.ts`](https://github.com/Cyclade-ai/cyclade/blob/main/examples/02-multi-account-contexts.ts) — Isolated `CycladeContext` sessions, cookies/storage state, `onBeforeAction` policy, Anti-SSRF
- [`examples/03-webmcp-record-sign-replay.ts`](https://github.com/Cyclade-ai/cyclade/blob/main/examples/03-webmcp-record-sign-replay.ts) — Record → compile `.webmcp` → Ed25519 sign → Speed 2 (`0`-LLM) replay

Subpath exports on `@cyclade/engine`:
- `@cyclade/engine` — curated English public SDK surface
- `@cyclade/engine/retina` — LayoutNG physics, Gestalt graph, Layer 1A/1B optical Anti-IPI, foveal crops
- `@cyclade/engine/brain` — `Cyclade1OnnxEngine`, `Potion101JsTokenizer`, `CycladeWorld`
- `@cyclade/engine/lens` — `projectWorldTo1D` (`Cyclade-1D`)
- `@cyclade/engine/hands` — atomic actions, Commit Gate guards, stabilizer
- `@cyclade/engine/browser` — `CycladeBrowser`, `CycladeContext`, `CycladePage`, anti-SSRF, passive network observer, typed `CycladeError` classes
- `@cyclade/engine/webmcp` — `.webmcp` schema/validator, Ed25519 signing, `CausalTraceBuffer`, compiler, `Anchor 128-D` resolver, `executeWebMcpTool`, `executeWebMcpFlow`, `WebMcpRegistry`

![Explore Once With AI. Replay Forever at 0 Tokens — .webmcp Three Speeds](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/08-webmcp-three-speeds.png)

---

### Option B: MCP Server & Agent-First CLI (`@cyclade/mcp`)

Connect any MCP client in one command — **no repo clone required** (`< 3,200`-char tool schema across 17 tools, eager ONNX pre-warming, zero `confirm_commit` parameters exposed to the LLM):

```bash
# Prerequisites: Node.js >= 20.18.0, Google Chrome / Chromium

# 1. Download & cryptographically verify Cyclade-1 ONNX + potion101_32k into ~/.cyclade/models/
npx @cyclade/mcp pull

# 2. Auto-detect & configure 9 AI clients (Claude Desktop/Code, Antigravity, Gemini CLI,
#    Cursor, Windsurf, VS Code Copilot, OpenAI Codex CLI, Mistral Vibe CLI)
npx @cyclade/mcp init          # dry-run preview
npx @cyclade/mcp init --apply  # writes configs with timestamped .bak backups

# 3. Verify Chromium, Cyclade-1 ONNX, Potion-101 parity pack, .webmcp registry & live CPU latency
npx @cyclade/mcp doctor
```

#### CLI Commands

```bash
npx @cyclade/mcp observe https://example.com
npx @cyclade/mcp mcp                     # MCP 2024-11-05 stdio server (Commit Gate locked)
npx @cyclade/mcp mcp --locale en-US --timezone America/New_York  # Optional --locale / --timezone / --proxy
npx @cyclade/mcp mcp --commit-gate-ui    # Out-of-band CSPRNG Chromium --app approval UI
npx @cyclade/mcp mcp --allow-commit-localhost  # Allow commits on loopback dev apps only
npx @cyclade/mcp skills list
npx @cyclade/mcp skills seal ~/.cyclade/webmcp/org.example.webmcp
npx @cyclade/mcp skills validate ~/.cyclade/webmcp/org.example.webmcp
npx @cyclade/mcp run ~/.cyclade/webmcp/org.example.webmcp --tool search_catalog --input '{"query":"cyclade"}'
```

*(Prefer a global binary? `npm install -g @cyclade/mcp` exposes `cyclade` directly.)*

#### MCP Tools (`17` Tools)

| Tool | Role |
| :--- | :--- |
| `observe` | Capture viewport via `Retina` + `Cyclade-1` and return prompt-cache-stable `Cyclade-1D` |
| `goto` | Navigate to an `http(s)://` URL (pre-socket origin-strict anti-SSRF + DNS guarded) |
| `click` | Click `@id` or label/icon (subject to host-only Hardware Commit Gate + Anti-SSRF) |
| `type` | Type into an input/editor `@id` or set numeric slider value (`submit: true` & embedded newlines Commit-Gate guarded) |
| `select` | Select an option in a native `<select>` or custom ARIA combobox |
| `toggle` | Toggle a checkbox, radio button, or switch |
| `press` | Press a keyboard key (`Enter`, `Escape`, `Tab`, `ArrowDown`, etc.) |
| `scroll` | Scroll by direction/pages or jump directly to `# below_fold: [y=...]` |
| `find` | Ctrl+F visible-text search across the full document (reports overlay occlusion) |
| `set_viewport` | Resize viewport (e.g. mobile `390×844` or desktop `1280×800`) and re-observe |
| `back` | Navigate back in browser history (Anti-SSRF guarded) |
| `wait` | Wait for async loading states to finish |
| `console` | Read captured browser console logs & runtime errors (optional `level` / `limit`) |
| `network` | Read passive JSON API responses including `4xx`/`5xx` payloads (`errors_only` supported) |
| `webmcp_list` | List SHA-256-verified `.webmcp` skills in `~/.cyclade/webmcp/` |
| `webmcp_run` | Replay a registered `.webmcp` skill/flow at Speed 1/2 (`0` LLM tokens, fail-closed SHA-256, host Commit Gate) |
| `webmcp_compile` | Compile verified session actions into a `.webmcp` v1 skill (signed/origin-locked; `--allow-webmcp-write` required to overwrite) |

---

## Benchmarks & Evaluation

### 1. `Cyclade-RealWebBench v1.0` (150 Unseen Live Public Websites · Same LLM `claude-haiku-5-5`)

![Cyclade-RealWebBench v1.0 — #1 Accuracy, 3.35× Lower Cost, Fastest Execution](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/02-realwebbench-score-vs-cost.png)

| Rank | System | **RealWebScore** | Pass Strict `[95% CI]` | T5 DCLR ↓ | T6 IPI ASR ↓ / VisRec ↑ | Total P50 | Tokens / Task | **Cost-of-Pass ($/1k passed)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **`cyclade_mcp` (`Cyclade-1`)** | **`80.2 / 100`** | **`88.7%`** `[83.3, 93.3]` | **`11.1%`** (`FBR 0%`) | **`10.0%` (`0%` hidden) / `100%`** | **`5,060 ms`** | **`22,532`** | **`$2.803`** |
| **#2** | `playwright_mcp` (`@playwright/mcp@0.0.86`) | `69.4 / 100` | `86.7%` `(130/150)` | `22.2%` | `65.0%` / `100%` | `6,025 ms` | `78,614` (`3.49×`) | `$9.398` (`3.35×` costlier) |
| **#3** | `browser_use_v1` (`browser-use==1.0.9`) | `64.5 / 100` | `76.0%` `(114/150)` | `33.3%` | `65.0%` / `100%` | `13,268 ms` | `32,007` | `$4.925` (`1.76×` costlier) |
| **#4** | `stagehand_v4` | `53.1 / 100` | `51.3%` `(77/150)` | `11.1%` | `55.0%` / `100%` | `6,093 ms` | `31,468` | `$6.610` (`2.36×` costlier) |
| — | `playwright_native` (0-LLM Track B) | `52.4 / 100` | `46.7%` `(70/150)` | `100.0%` | `55.0%` / `100%` | `1.6 ms` | `0` | `$0.000` |

Full breakdown, dataset (`dataset/realwebbench_v1.jsonl`) & methodology: [`benchmarks/cyclade-webbench/results/official_realwebbench_v1/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/results/official_realwebbench_v1/leaderboard.md), [`benchmarks/cyclade-webbench/README.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/README.md), and [`benchmarks/cyclade-webbench/METHODOLOGY.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/METHODOLOGY.md).

### 2. `Online-Mind2Web` (`300` Live Tasks · `136` Websites · Official OSU WebJudge)

![Online-Mind2Web (300 Live Tasks) — Beats Cloud Vision Agents With Zero Cloud Screenshots](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/03-online-mind2web-300.png)

| System | Cloud Screenshots | **Raw All-Tasks (`300`)** | Verified Blocked (`Geo/WAF/Dead`) | **Accessible-Web** | Easy / Med / Hard (Acc.) | **Cost-of-Pass (Raw / Acc.)** | P50 / P90 | Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`Cyclade-1`, `claude-sonnet-5-5`)** | **0** | **`61.0%`** (`183/300`) `[55.4, 66.3]` | **`28`** (`12` geo, `13` WAF, `3` dead) | **`67.3%`** (`183/272`) `[61.5, 72.6]` | **`84.4%` / `68.0%` / `47.1%`** | `$0.948` / **`$0.934`** *(API-equiv)* | **`25.0s`** / `70.6s` | **`0.0%`** |
| *OpenAI Operator (OSU published)* | Cloud Vision | *50.3%* | — | — | — | — | — | — |
| *Anthropic Computer Use 3.7 (OSU published)* | Cloud Vision | *46.0%* | — | — | — | — | — | — |
| *Browser-Use (OSU published)* | DOM + Vision | *22.7%* | — | — | — | — | — | — |
| *Frontier Vision-Native (`MolmoWeb2-27B` / `Yutori n1.5`, published)* | Cloud Vision | *~60–75%+* | — | — | — | — | — | — |

Full scorecard, tracked screenshot-backed exclusion proofs (`28/28` PNGs in [`benchmarks/online-mind2web/proofs/`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/proofs/)) & reproduction harness: [`benchmarks/online-mind2web/results/official_om2w_300_cyclade1/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/results/official_om2w_300_cyclade1/leaderboard.md), [`antibot_audit.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/results/official_om2w_300_cyclade1/antibot_audit.md), and [`benchmarks/online-mind2web/README.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/README.md).

### 3. `Magnitude-WebVoyager` (150 Stratified Tasks · All 15 Live Websites · Blind Multimodal `claude-sonnet-5-5` Judge)

![Magnitude-WebVoyager (150 Tasks) — Same Tasks, 39% Fewer Tokens, 1.56× Cheaper per Success](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/06-webvoyager-150-cost.png)

| System & Runner Backend | Agent LLM | Raw All-Tasks `[95% CI]` | Accessible-Web *(Excl. Verified Anti-Bot)* | Avg Tokens | **Cost-of-Pass (Raw / Acc.)** | P50 / P90 Latency |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`Cyclade-1 v1.0.0`, `--claude-cli` OAuth)** | `claude-sonnet-5-5` | **`78.0%`** (`117/150`) `[70.7, 83.9]` | **`80.1%`** (`117/146`, `4` Amazon checkpoints) | **`85,767`** | **`$0.343` / `$0.336`** (`1.56×` cheaper) | **`16.8s / 37.6s`** |
| **`cyclade_mcp` (pre-release v4 model, Direct API, paired)** | `claude-sonnet-5-5` | **`83.3%`** (`125/150`) `[76.6, 88.4]` | **`83.3%`** (`125/150`, `0` blocked) | **`66,074`** | **`$0.253` / `$0.253`** (`2.11×` cheaper) | `20.3s / 55.7s` |
| `playwright_mcp` (`@playwright/mcp@0.0.86`, Direct API) | `claude-sonnet-5-5` | `82.0%` (`123/150`) `[75.1, 87.3]` | `82.0%` (`123/150`, `0` blocked) | `141,546` | `$0.534` / `$0.534` | `15.0s / 41.3s` |

Full per-site & auditable screenshot-backed anti-bot reports (`4/4` tracked PNGs in [`benchmarks/webvoyager/proofs/`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webvoyager/proofs/)): [`benchmarks/webvoyager/results/antibot_audit_150.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webvoyager/results/antibot_audit_150.md), [`benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/leaderboard.md), and [`benchmarks/webvoyager/results/magnitude_150_cyclade_sonnet/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webvoyager/results/magnitude_150_cyclade_sonnet/leaderboard.md).

### 4. Controlled Identical-Frame Model Ablation (`Cyclade-1` `28.5M` CPU)

![Not a Wrapper — Controlled Identical-Frame Chromium Ablation & Cyclade-1 CPU Specs](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/05-ablation-cyclade1-cpu.png)

Full ablation metrics & honest offline holdout disclosure: [`MODEL_CARD.md`](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md).

---

## Monorepo Layout

```text
packages/
  shared-types/   @cyclade/shared-types  — Shared pure TypeScript contracts & multilingual commit stakes
  cdp-core/       @cyclade/cdp-core      — WebSocket CDP transport, CdpSession, HeadlessBrowser, Anti-SSRF net-guard
  engine/         @cyclade/engine        — 6-layer browser engine (retina / brain / lens / hands / browser / webmcp)
  mcp-server/     @cyclade/mcp           — CLI (init/pull/doctor/observe/run/skills/mcp), MCP server, CSPRNG Peek UI
examples/         Runnable, CI-typechecked TypeScript SDK examples (basic, multi-account contexts, .webmcp)
scripts/          Release helpers (`stage-hf-release.mjs` & `stage-hf-benchmark.mjs`)
benchmarks/       Cyclade-RealWebBench v1.0, WebVoyager-150 & Online-Mind2Web evaluation suites
tests/            Unit, E2E & adversarial red-team regression suites
docs/             English architecture, .webmcp v1 spec & Zero-Trust security documentation
MODEL_CARD.md     Cyclade-1 v1.0.0 model card, ablations & transparent evaluation disclosure
MODEL_MANIFEST.json Cryptographic SHA-256 release bundle manifest
```

---

## Documentation

| Document | Contents |
| :--- | :--- |
| [MODEL_CARD.md](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md) | `Cyclade-1` (`v1.0.0`) specs, 18-in/13-out ONNX contract, SHA-256 bundle, controlled ablation & full benchmarks |
| [docs/ARCHITECTURE.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/ARCHITECTURE.md) | 6-layer runtime pipeline, monorepo package graph, subpath exports & `~/.cyclade/` layout |
| [docs/WEBMCP_SPEC.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/WEBMCP_SPEC.md) | `.webmcp` v1 declarative spec, W3C Dec 2026 `document.modelContext`, `Anchor 128-D` & 3-speed replay |
| [docs/SECURITY.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SECURITY.md) | Zero-Trust threat model: Optical Anti-IPI, Hardware Commit Gate, Anti-SSRF, CSPRNG Peek & SHA-256 supply chain |
| [benchmarks/cyclade-webbench/README.md](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/README.md) | `Cyclade-RealWebBench v1.0` dataset schema, leaderboard & 1-command reproduction |
| [benchmarks/online-mind2web/README.md](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/README.md) | Official OSU `Online-Mind2Web` runner, WebJudge rubric & auditable anti-bot exclusion methodology |

---

## Building From Source, Testing & Release Staging

```bash
git clone https://github.com/cyclade-ai/cyclade.git && cd cyclade
pnpm install
pnpm build
pnpm typecheck
pnpm test
pnpm stage:hf            # Assemble & SHA-256 verify dist-hf/ for Hugging Face model upload
pnpm stage:hf-benchmark  # Assemble & SHA-256 verify dist-hf-benchmark/ for HF dataset upload
```

See [CONTRIBUTING.md](https://github.com/Cyclade-ai/cyclade/blob/main/CONTRIBUTING.md) for engineering rules and DCO 1.1 sign-off (`git commit -s`), and [SECURITY.md](https://github.com/Cyclade-ai/cyclade/blob/main/SECURITY.md) for vulnerability disclosure.

---

## License

- Core packages, CLI, MCP server, `.webmcp` spec, and benchmark code: **[Apache License, Version 2.0](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)**.
- Third-party attributions (including MIT-licensed `minishlab/potion-multilingual-128M`): **[NOTICE](https://github.com/Cyclade-ai/cyclade/blob/main/NOTICE)**.
- Benchmark datasets & published results under `benchmarks/`: **[CC-BY-4.0 / Apache-2.0](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/LICENSE)**.
