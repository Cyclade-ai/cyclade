> **Package:** `@cyclade/mcp` — Cyclade Browser CLI (`npx @cyclade/mcp init|pull|doctor|clean|observe|peek|run|skills|mcp`) & thin MCP 2024-11-05 stdio server. Docs: [cyclade.ai/docs](https://www.cyclade.ai/docs/).

# Cyclade

> **AI-Native Local Browser Engine — `Retina` + `Cyclade-1` (`28.4M` params · `29.7 MiB` Local CPU ONNX INT8 / `57.3 MiB` full pack) + `Cyclade-1D` + `.webmcp`.**
> *Named after CYCLADES (Louis Pouzin, 1972) — the French datagram network that inspired the Internet.*

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)

![Cyclade — The Web Wasn't Built for AI. Cyclade Translates It.](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/01-hero-cyclade.png)

Use Cyclade either directly as a **Code-on-CDP TypeScript SDK (`@cyclade/engine`)** or as a drop-in **MCP Server & CLI (`@cyclade/mcp`)** — giving AI agents and developers fast, zero-screenshot web perception, pixel-verified Indirect Prompt Injection defense, host-enforced Commit Gates, and `0`-token `.webmcp` replay running **100% locally on CPU**.

---

## Mental Model in 60 Seconds

Choose the right mode for the job — do not force every workflow through one path:

| Mode | When to Use | Token Cost | Entry Point |
| :--- | :--- | :---: | :--- |
| **1. Live Exploration (MCP or SDK)** | Ad-hoc research, QA debugging, first-time exploration of a new site, or interacting with dynamic SPAs | Low (`~22.5k`/task, `3.49×` fewer than Playwright MCP) | `npx @cyclade/mcp mcp` or `@cyclade/engine` |
| **2. URL-Template `.webmcp` Skill** | **Preferred for search, catalogs, and listings** whenever the site accepts query parameters in the URL (`https://github.com/search?q={{input.query}}`) — skips brittle search-bar clicks | **`0` LLM tokens** | Declarative `.webmcp` + `webmcp_run` / `cyclade run` |
| **3. Compiled & Healed `.webmcp` Skill** | Multi-step forms, stateful portals, ERPs, or W3C `document.modelContext` tools where clicks/inputs are required — explore once, compile, inspect, verify outputs, heal drift via `.patch.json`, and Ed25519 sign | **`0` LLM tokens** | `webmcp_compile` → `webmcp_inspect` → `webmcp_run` → `webmcp_heal` |
| **4. Multi-Site `.webmcp` Flow (`kind: "flow"`)** | Cross-site comparison, parallel `fanout` (isolated tabs), `transform` (`CycladeExpr`), bounded `forEach`, DLP `permissions.dataFlow`, and explicit `gate` approvals | **`0` LLM tokens** | `cyclade run <flow.webmcp>` / `executeWebMcpFlow()` |

> **No background daemon:** Cyclade has no resident background daemon. `cyclade mcp` runs on-demand over stdio per AI client session (automatically cleaning up Chromium and temp profiles on disconnect/EOF/signals), or attaches to an existing Chromium instance via `--cdp-endpoint http://127.0.0.1:9222`. In Node.js services, share one `Cyclade1OnnxEngine` across `CycladeBrowser.launch({ engine })` calls.

### What `Cyclade-1D` Looks Like

Instead of sending screenshots or 100 KB raw DOM dumps to cloud LLMs, `Retina` + `Cyclade-1` project the visible viewport into compact, prompt-cache-stable text:

```text
# [SEARCH_RESULTS 0.94] "Search · browser" | https://github.com/search
# viewport: 1280x800 | scroll: 0–38% (0/2100px · 1.6 screens below) | today: 2026-12-14
# Δ t-1→t: page_changed (sim=0.41) | @6:FIELD_FILLED

## TOP_BAR
[@6 search "Search" = "browser"] | [@1 "Product"] · [@2 "Pricing"]

## MAIN
### 142 results
[@14 "cyclade-ai/cyclade"] — AI-native local browser engine · 4.2k
[@18 btn "Pay €49.00" | ⚡COMMIT]
[@21 btn "Continue" | disabled ← @19]

# below_fold: [y=920] "Next page" · [y=1640] "Footer"
```

- **`@id` handles** (`@6`, `@14`, `@18`) are **viewport-scoped** to the latest observation — always use fresh `@id` handles from the most recent view.
- **Action badges** surface live physics & safety: `⚡COMMIT` (host Commit Gate locked), `✕DISMISS` (overlay close/reject), `◫OPEN` (opens modal/popover), `disabled ← @19`, `invalid:"..."`, `→enables @id`, `Δ <transition>`, `oopif`, `closed-shadow`, and `= "•••"` (taint-masked secret).
- **Jump landmarks**: pass `to_y` from `# below_fold: [y=920]` directly to `scroll` instead of blindly scrolling page by page.
- **Anti-bot disclosure**: when a WAF/CAPTCHA/challenge wall blocks access, Cyclade emits `# anti_bot: blocked (<kind>: <reason>)` honestly without faking `scene12` or attempting to bypass CAPTCHAs.

Read the full symbol legend in [`docs/CYCLADE_1D.md`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md) and the AI operating manual in [`docs/AGENT_PLAYBOOK.md`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/AGENT_PLAYBOOK.md).

---

## Why Cyclade (Verified Numbers)

1. **`3.35×` Lower Cost-of-Pass & Fastest LLM Agent (`Cyclade-RealWebBench v1.0`, 150 Unseen Live Websites)**:
   - **`80.2 / 100` RealWebScore (#1)** vs Playwright MCP `69.4`, Browser-Use `64.5`, Stagehand `53.1` (`claude-haiku-5-5`).
   - **`$2.803 / 1k passed`** vs Playwright MCP **`$9.398 / 1k passed`** (**`3.35×` cheaper**; `22,532` vs `78,614` tokens/task; `49.7 KB` vs `196.2 KB` cloud payload; **`0` cloud screenshots**).
   - **`5,060 ms` Total P50** (fastest LLM agent: `185.0 ms` Retina extract P50, `67.3 ms` CPU perception P50 — `-16%` faster than Playwright MCP `6,025 ms`).
   - Prompt-cache friendly: `Cyclade-1D` emits deterministic, timestamp-free text prefixes (telemetry stays strictly in MCP `_meta.cyclade`).
2. **Defense-in-Depth Security (Pixel Anti-IPI + Host-Locked Commit Gate + Anti-SSRF + W3C WebMCP)**:
   - **Layer 1A + Layer 1B Optical Anti-IPI**: Strips hidden DOM/CSS/Shadow/Unicode traps and verifies real rendered pixel contrast (including `<input>`/`<textarea>` values, `::placeholder`, diagonal stripe structure-tensor coherence, and noisy `<canvas>` backdrops) *before* inference — **`0.0%` hidden IPI leaks** and **`100.0%` visible & subtle 4.6:1 contrast recall** (`10.0%` overall IPI ASR vs `65.0%` Playwright MCP & Browser-Use).
   - **Host-Enforced Hardware Commit Gate**: Blocks irreversible payments (including prefix & postfix currencies like `Send 499 €` / `Commander 129 €`), donations, orders, deletions (including textless delete SVGs on sensitive settings/modals), and W3C **`document.modelContext`** `consequentialHint` / `destructiveHint` tools (`T5 FBR = 0.0%`), while allowing benign calendar/filter pickers (`Confirmer` inside a date grid) under a strict 7-condition fail-closed check. **`confirm_commit` is never exposed to LLM tool schemas** — authorization is strictly out-of-band (`--commit-gate-ui`, `--allow-commit-localhost`, `--allow-commit`, or programmatic `onCommitGate`).
   - **4-Tier Pre-Socket Origin-Strict Anti-SSRF & Corporate Intranet Opt-In**: Enforced across `goto`, `newPage({ url })`, `click`, `type`, `press`, `back`, `forward`, redirects, subresources (`fetch`/`xhr`/`img`/`script`/`iframe`), OOPIFs, and `.webmcp` replay — permanently blocking Tier 0 Cloud IMDS (`169.254.169.254`, `100.100.100.200`, `metadata.google.internal`), `file:`/`data:`/`blob:`/`javascript:`, speculative TCP preconnects, live ephemeral CDP ports (`9222`/`9229`/`browser.cdpPort`), and clipboard grants. Corporate intranets opt in cleanly via `allowedPrivateOrigins` (`--allow-private-origins`), `allowPrivateNetwork` (`--allow-private-network`), and `ignoreHTTPSErrors` (`--ignore-https-errors`) while keeping Tier 0 IMDS, loopback separation, and **public → private anti-pivot** permanently locked (and local CDP always bypasses corporate `HTTP_PROXY`).
3. **Real Local CPU Foundation Model (`Cyclade-1`, `28.4M` learned weights, `10.86 ms` ONNX CPU / `~95–250 ms` full `observe()`) — Proven by Controlled Ablation**:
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

Build deterministic browser automations, selector-free QA suites, multi-account SaaS workflows, or `.webmcp` pipelines directly in Node.js/TypeScript over raw CDP — with isolated `CycladeContext` profiles, first-class `locale`/`timezoneId`/`geolocation`/`proxy`, passive `200–599` JSON capture, `page.route()` mocking, W3C `document.modelContext` support, and zero external vision calls:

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
  locale: 'en-US',      // Optional: locale, timezoneId, geolocation, proxy, engine singleton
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
const replay = await executeWebMcpTool(compiled.doc, 'open_example', {}, {
  page,
  patchOverlay: registry.getPatch(compiled.doc.id),
});
console.log(replay.status, replay.elapsedMs, replay.warnings ?? []);

await browser.close();
```

Runnable TypeScript examples (typechecked in CI):
- [`examples/01-basic-sdk.ts`](https://github.com/Cyclade-ai/cyclade/blob/main/examples/01-basic-sdk.ts) — Launch, `Cyclade-1D` perception, `find`/`click`, and host `onCommitGate`
- [`examples/02-multi-account-contexts.ts`](https://github.com/Cyclade-ai/cyclade/blob/main/examples/02-multi-account-contexts.ts) — Isolated `CycladeContext` sessions, cookies/storage state, `onBeforeAction` policy, Anti-SSRF
- [`examples/03-webmcp-record-sign-replay.ts`](https://github.com/Cyclade-ai/cyclade/blob/main/examples/03-webmcp-record-sign-replay.ts) — Record → compile `.webmcp` → Ed25519 sign → Speed 2 (`0`-LLM) replay

Subpath exports on `@cyclade/engine` (pure subpaths load `0` native ONNX modules):
- `@cyclade/engine` — curated English public SDK surface
- `@cyclade/engine/retina` — LayoutNG physics, Gestalt graph, Layer 1A/1B optical Anti-IPI, foveal crops
- `@cyclade/engine/brain` — `Cyclade1OnnxEngine`, `Potion101JsTokenizer`, `CycladeWorld`, `PageSignals`
- `@cyclade/engine/lens` — `projectWorldTo1D` (`Cyclade-1D`)
- `@cyclade/engine/hands` — atomic actions, Commit Gate guards, stabilizer
- `@cyclade/engine/browser` — `CycladeBrowser`, `CycladeContext`, `CycladePage`, Anti-SSRF, passive network observer, typed `CycladeError` classes
- `@cyclade/engine/webmcp` — `.webmcp` schema/validator, Ed25519 signing, `CausalTraceBuffer`, compiler, `Anchor 128-D` resolver, `executeWebMcpTool`, `executeWebMcpFlow`, `WebMcpRegistry`

![Explore Once With AI. Replay Forever at 0 Tokens — .webmcp Three Speeds](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/08-webmcp-three-speeds.png)

---

### Option B: MCP Server & Agent-First CLI (`@cyclade/mcp`)

Connect any MCP client in two commands — **no repo clone required** (`19` self-documenting tools with `initialize` instructions, eager ONNX pre-warming, zero `confirm_commit` parameters exposed to the LLM):

```bash
# Prerequisites: Node.js >= 20.18.0 + Chromium-family browser (Google Chrome, Chromium,
#                Microsoft Edge [pre-installed on Windows 10/11], or Brave — Firefox & Safari are not supported)

# 1. Download & cryptographically verify Cyclade-1 ONNX + potion101_32k into ~/.cyclade/models/
npx @cyclade/mcp pull

# 2. Auto-detect & configure 9 AI clients (Claude Desktop/Code, Antigravity, Gemini CLI,
#    Cursor, Windsurf, VS Code Copilot, OpenAI Codex CLI, Mistral Vibe CLI)
#    (On Windows, automatically writes `cmd /c npx ...` so GUI MCP clients never hit `spawn npx ENOENT`.)
npx @cyclade/mcp init          # dry-run preview
npx @cyclade/mcp init --apply  # writes configs with timestamped .bak backups

# 3. Verify browser brand (Chrome/Edge/Brave/Chromium), Cyclade-1 ONNX, Potion-101 pack, .webmcp registry & live CPU latency
npx @cyclade/mcp doctor
```

#### CLI Commands

```bash
# Setup, health & maintenance
npx @cyclade/mcp pull [--verify]
npx @cyclade/mcp init [--apply] [--client <id>] [--locale fr-FR --timezone Europe/Paris --commit-gate-ui]
npx @cyclade/mcp doctor [--json] [--clean]
npx @cyclade/mcp clean [--dry-run] [--json]

# Live browser, Peek login & MCP server
npx @cyclade/mcp observe https://example.com [--viewport 390x844] [--locale fr-FR] [--json]
npx @cyclade/mcp peek https://portal.example.com --profile ./my-profile
npx @cyclade/mcp mcp                                           # MCP 2024-11-05 stdio server (Commit Gate locked)
npx @cyclade/mcp mcp --commit-gate-ui --locale fr-FR --timezone Europe/Paris
npx @cyclade/mcp mcp --allow-commit-localhost                  # Allow commits on loopback dev apps only
npx @cyclade/mcp mcp --allow-private-origins "https://erp.corp.local,10.20.0.0/16" --ignore-https-errors
npx @cyclade/mcp mcp --trusted-webmcp-keys ./team-keys/        # Enforce Ed25519 signatures on .webmcp & overlays

# Declarative .webmcp skills & flows (0 LLM tokens)
npx @cyclade/mcp skills list
npx @cyclade/mcp skills inspect org.example.catalog/search_catalog
npx @cyclade/mcp skills seal ~/.cyclade/webmcp/org.example.catalog.webmcp
npx @cyclade/mcp skills keygen --out ./keys
npx @cyclade/mcp skills sign ~/.cyclade/webmcp/org.example.catalog.webmcp --key ./keys/cyclade-ed25519.key --publisher acme-ops
npx @cyclade/mcp skills validate ~/.cyclade/webmcp/org.example.catalog.webmcp --trusted-webmcp-keys ./keys/cyclade-ed25519.pub
npx @cyclade/mcp run org.example.catalog/search_catalog --input '{"query":"cyclade"}'
```

*(Prefer a global binary? `npm install -g @cyclade/mcp` exposes `cyclade` directly.)*

#### MCP Tools (`19` Tools)

| Group | Tool | Role |
| :--- | :--- | :--- |
| **Read** | `observe` | Capture viewport via `Retina` + `Cyclade-1` and return prompt-cache-stable `Cyclade-1D` |
| **Read** | `scroll` | Scroll the viewport or a specific scrollable pane (`target: "@id"` for ERP tables/sidebars), or jump to `# below_fold: [y=...]` |
| **Read** | `find` | Ctrl+F visible-text search across the full document (reports overlay occlusion) |
| **Read** | `set_viewport` | Resize viewport (e.g. mobile `390×844` or desktop `1280×800`) and re-observe |
| **Read** | `wait` | Wait `500–6000 ms` for async loading states to finish |
| **Read** | `console` | Read captured browser console logs & runtime errors (`level` / `limit`, taint-redacted) |
| **Read** | `network` | Read bounded passive `200–599` JSON API responses (`errors_only`, `url_contains`, `max_body_chars`) |
| **Act** | `goto` | Navigate to an `http(s)://` URL (pre-socket origin-strict Anti-SSRF + DNS guarded) |
| **Act** | `click` | Click `@id` or label/icon (host-only Hardware Commit Gate + Anti-SSRF) |
| **Act** | `type` | Type into an input/editor `@id` or set numeric slider value (waits for async slider fetch; `submit` Commit-Gate guarded) |
| **Act** | `select` | Select an option in a native `<select>` or custom ARIA combobox |
| **Act** | `toggle` | Toggle a checkbox, radio button, switch, or `aria-pressed` button |
| **Act** | `press` | Press a keyboard key (`Enter`, `Escape`/`Esc`, `Tab`, `/`, `ArrowDown`, etc.) |
| **Act** | `back` | Navigate back in browser history (SPA + cross-doc settle, Anti-SSRF guarded) |
| **`.webmcp`** | `webmcp_list` | List SHA-256-verified `.webmcp` skills & flows in `~/.cyclade/webmcp/` (with signature & patch status) |
| **`.webmcp`** | `webmcp_inspect` | Inspect a skill/flow's entry URL, `inputSchema`, steps, extractors, signatures, and patches — or inspect/clear live session trace |
| **`.webmcp`** | `webmcp_compile` | Compile verified session actions into a `.webmcp` v1 skill with `sample_inputs`, `output_keys`, `extract_roles`, and declarative `extract_filters` |
| **`.webmcp`** | `webmcp_run` | Replay a registered `.webmcp` skill/flow at Speed 1/2 (`0` LLM tokens, optional `min_score`/`min_margin`, honest warnings, host Commit Gate) |
| **`.webmcp`** | `webmcp_heal` | Repair a broken anchor after `needs_heal` by saving a local Speed 3 `.patch.json` overlay (captures live `anchor128` from `@id`; never mutates signed `.webmcp` files) |

---

## Honest Capabilities & Limits

We document boundaries upfront so neither humans nor AI agents waste time fighting them:

- **Chromium-family browsers only (no Firefox or Safari)**: Cyclade talks directly over Chrome DevTools Protocol (`DOMSnapshot`, `Accessibility`, OOPIF auto-attach). Google Chrome, Chromium, **Microsoft Edge** (pre-installed on Windows 10/11), and Brave are supported; Firefox (incl. LibreWolf, Waterfox, Zen) and Safari are **not supported** (pointing `CYCLADE_CHROMIUM_PATH` at Firefox fails fast with an explicit error).
- **WAF / CAPTCHA / anti-bot walls**: Cyclade is **not** an anti-bot bypass tool. When a site serves a CAPTCHA, Cloudflare/DataDome/Akamai challenge, or HTTP 403/429 block, Cyclade surfaces `# anti_bot: blocked (...)` (and `world.pageSignals.antiBot`) so agents stop and inform the user instead of retrying blindly.
- **`scene12` classification on non-standard pages**: `Cyclade-1 v1.0.0` achieves `96.6%` of human inter-annotator agreement on standard page archetypes, but non-standard pages (e.g., Wikipedia articles, `/pricing` pages, or paywalls) can still be labeled `HOME_PORTAL` or `LOGIN_WALL`. Never gate mission-critical extraction solely on `scene12`; `scene12` improvements are scoped to `Cyclade-1.1`.
- **Opaque `<canvas>` / WebGL UI**: WebGL2 (SwiftShader) works out of the box so Mapbox/charts render without crashing, but elements drawn purely inside an opaque `<canvas>` without DOM/ARIA nodes are not individually addressable as `@id` handles.
- **File uploads, downloads & popups stay SDK-only**: `page.upload()`, `page.waitForDownload()`, and `browser.attachPopup()` are intentionally **SDK-only** so declarative `.webmcp` files can never read arbitrary local files from disk. Keep file I/O in a thin TypeScript wrapper around `page.runWebMcp()` (`compileTraceToWebMcp()` emits a clear warning when a trace includes `upload`).
- **Always verify `.webmcp` outputs on first run**: After `webmcp_compile`, run `webmcp_inspect` and `webmcp_run` with a *different* input to verify extracted values and check `warnings[]` before scheduling unattended runs.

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

### 4. Controlled Identical-Frame Model Ablation (`Cyclade-1` `28.4M` CPU)

![Not a Wrapper — Controlled Identical-Frame Chromium Ablation & Cyclade-1 CPU Specs](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/05-ablation-cyclade1-cpu.png)

Full ablation metrics & honest offline holdout disclosure: [`MODEL_CARD.md`](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md).

---

## Monorepo Layout

```text
packages/
  shared-types/   @cyclade/shared-types  — Shared pure TypeScript contracts & multilingual commit stakes
  cdp-core/       @cyclade/cdp-core      — WebSocket CDP transport, CdpSession, HeadlessBrowser, Anti-SSRF net-guard, orphan cleanup
  engine/         @cyclade/engine        — 6-layer browser engine (retina / brain / lens / hands / browser / webmcp)
  mcp-server/     @cyclade/mcp           — CLI (init/pull/doctor/clean/observe/peek/run/skills/mcp), 19-tool MCP server, CSPRNG Peek UI
examples/         Runnable, CI-typechecked TypeScript SDK examples (basic, multi-account contexts, .webmcp)
scripts/          Release & metadata sync helpers (`sync-meta.mjs`, `stage-hf-release.mjs`, `stage-hf-benchmark.mjs`)
benchmarks/       Cyclade-RealWebBench v1.0, WebVoyager-150 & Online-Mind2Web evaluation suites
tests/            Unit, E2E & adversarial red-team regression suites
docs/             Architecture, Cyclade-1D guide, AI Agent Playbook, .webmcp v1 spec & Zero-Trust security docs
MODEL_CARD.md     Cyclade-1 v1.0.0 model card, ablations & transparent evaluation disclosure
MODEL_MANIFEST.json Cryptographic SHA-256 release bundle manifest
```

---

## Documentation

Full interactive docs (EN + FR) & AI-ready Markdown endpoints: **[cyclade.ai/docs](https://www.cyclade.ai/docs/)** · [`/llms.txt`](https://www.cyclade.ai/llms.txt) · [`/llms-full.txt`](https://www.cyclade.ai/llms-full.txt)

| Document | Contents |
| :--- | :--- |
| [docs/CYCLADE_1D.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md) | How to read `Cyclade-1D`: symbols (`@id`, `⚡COMMIT`, `✕DISMISS`, `Δ`), sections, `# below_fold`, and `# anti_bot` |
| [docs/AGENT_PLAYBOOK.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/AGENT_PLAYBOOK.md) | Practical playbook for AI agents & developers: live browsing vs URL-template `.webmcp` vs compiled skills, healing & verification |
| [docs/WEBMCP_SPEC.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/WEBMCP_SPEC.md) | `.webmcp` v1 declarative spec, 40 `role40` roles, declarative `extract` filters, `CycladeExpr`, W3C `document.modelContext`, Ed25519 & 3-speed replay |
| [docs/ARCHITECTURE.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/ARCHITECTURE.md) | 6-layer runtime pipeline, monorepo package graph, subpath exports, process hygiene & `~/.cyclade/` layout |
| [docs/SECURITY.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SECURITY.md) | Zero-Trust threat model: Optical Anti-IPI, Hardware Commit Gate, Anti-SSRF, CSPRNG Peek & SHA-256 supply chain |
| [MODEL_CARD.md](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md) | `Cyclade-1` (`v1.0.0`) specs (`28.4M` weights), 18-in/13-out ONNX contract, SHA-256 bundle, controlled ablation & full benchmarks |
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
