> **Package:** `@cyclade/engine` — Full AI-Native Browser Engine (`Retina` Anti-IPI + `Cyclade-1` ONNX INT8 + `Cyclade-1D` + `Hands` + `.webmcp`). Docs: [cyclade.ai/docs](https://www.cyclade.ai/docs/).

# Cyclade

> **AI-Native Local Browser Engine — `Retina` + `Cyclade-1.1` (`28.4M` params · `29.7 MiB` Local CPU ONNX INT8 / `46.5 MiB` full pack) + `Cyclade-1D` + `.webmcp`.**
> *Named after CYCLADES (Louis Pouzin, 1972) — the French datagram network that inspired the Internet.*

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)

[![Watch Cyclade launch film](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/01-hero-cyclade.png)](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4)

[Watch the 60s launch film on Hugging Face](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo-60s.mp4) · [Full 2m18s walkthrough](https://huggingface.co/Cyclade-AI/cyclade-1/resolve/main/assets/cyclade-demo.mp4)

Use the **TypeScript SDK (`@cyclade/engine`)** or **MCP server and CLI (`@cyclade/mcp`)** with a Chromium-based browser. Cyclade inspects pixels locally and returns compact text. A connected AI client may send this text to its model provider. A recorded `.webmcp` flow can replay locally without LLM calls.

---

## Quick start

**Cyclade `v1.2.0`** ships all four SDK/CLI/MCP packages together with **`Cyclade-1.1` INT8** weights on [`Cyclade-AI/cyclade-1`](https://huggingface.co/Cyclade-AI/cyclade-1) (same `18`-in/`13`-out ONNX tensor contract, paired with `81` icon concepts and a **`17.4×` smaller** `potion101_32k` vocabulary at `682 KiB`, cutting the full pack from `57.3 MiB` to **`46.5 MiB`**). When upgrading from `v1.0.0`/`v1.1.0`, upgrade all four packages and run `npx -y @cyclade/mcp pull` to fetch and SHA-256 verify `Cyclade-1.1` (older engines pin `v1.0.0` hashes and remain supported via the immutable `v1.0.0` HF tag). For everything new in `v1.2.0`, see [`docs/MIGRATION_1.2.0.md`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/MIGRATION_1.2.0.md).

![From Cyclade-1 to Cyclade-1.1, Square by Square](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/10-v10-to-v12-evolution.png)

Requires **Node.js 20.18+** and a Chromium-family browser (**Google Chrome, Chromium, Microsoft Edge, or Brave**):

```bash
# One-command setup: downloads & SHA-256 verifies Cyclade-1, runs a live browser check, and registers one MCP client
npx -y @cyclade/mcp setup --client codex

# Or step-by-step without modifying any client config:
npx -y @cyclade/mcp pull
npx -y @cyclade/mcp doctor
npx -y @cyclade/mcp observe https://example.com
```

Supported `--client` names: `codex`, `cursor`, `vscode`, `claude-desktop`, `claude-code`, `windsurf`, `antigravity`, `gemini` (Gemini CLI), `vibe`. Omit `--client` to prepare local use without editing client configs.

Prefer a self-contained single-file installer from a source checkout? Run `pnpm install --frozen-lockfile && pnpm build:installer` to generate `dist/cyclade.mjs`, then run `node dist/cyclade.mjs --client codex`.

## Mental Model in 60 Seconds

Choose the right mode for the job — do not force every workflow through one path:

| Mode | When to Use | Token Cost | Entry Point |
| :--- | :--- | :---: | :--- |
| **1. Live Exploration (MCP or SDK)** | Ad-hoc research, QA debugging, first-time exploration of a new site, or interacting with dynamic SPAs | Varies by task and observation budget | `npx @cyclade/mcp mcp` or `@cyclade/engine` |
| **2. URL-Template `.webmcp` Skill** | **Preferred for search, catalogs, and listings** whenever the site accepts query parameters in the URL (`https://github.com/search?q={{input.query}}`) — skips brittle search-bar clicks | **`0` LLM tokens** | Declarative `.webmcp` + `webmcp_run` / `cyclade run` |
| **3. Compiled & Healed `.webmcp` Skill** | Multi-step forms, stateful portals, ERPs, or W3C `document.modelContext` tools where clicks/inputs are required — explore once, compile, inspect, verify outputs, heal drift via `.patch.json`, and Ed25519 sign | **`0` LLM tokens** | `webmcp_compile` → `webmcp_inspect` → `webmcp_run` → `webmcp_heal` |
| **4. Multi-Site `.webmcp` Flow (`kind: "flow"`)** | Cross-site comparison, parallel `fanout` (isolated tabs), `transform` (`CycladeExpr`), bounded `forEach`, DLP `permissions.dataFlow`, and explicit `gate` approvals | **`0` LLM tokens** | `cyclade run <flow.webmcp>` / `executeWebMcpFlow()` |

> **No background daemon:** Cyclade has no resident background daemon. `cyclade mcp` runs on-demand over stdio per AI client session (automatically cleaning up Chromium and temp profiles on disconnect/EOF/signals), or attaches to an existing Chromium instance via `--cdp-endpoint http://127.0.0.1:9222`. In Node.js services, share one `Cyclade1OnnxEngine` across `CycladeBrowser.launch({ engine })` calls.

### What `Cyclade-1D` Looks Like

Instead of sending screenshots or 100 KB raw DOM dumps to cloud LLMs, `Retina` + `Cyclade-1` project the visible viewport into compact, prompt-cache-stable text:

```text
# [SEARCH_RESULTS 0.94] "Search · browser" | https://github.com/search
# viewport: 1280x800 | scroll: 0–38% (0/2100px · 1.6 screens below) | today: 2026-12-22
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
- **Form feedback** shows which field changed after each action. For example, `@6:ERROR_APPEARED` with `invalid:valueMissing` identifies an empty required field. After correction, `@6:ERROR_CLEARED, @21:STATE_UNLOCKED` shows that the next button became available. Use [`expect.controlChange`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/WEBMCP_SPEC.md#checking-a-control-change) to verify the transition during replay.
- **Jump landmarks**: pass `to_y` from `# below_fold: [y=920]` directly to `scroll` instead of blindly scrolling page by page.
- **Anti-bot disclosure**: when a WAF/CAPTCHA/challenge wall blocks access, Cyclade emits `# anti_bot: blocked (<kind>: <reason>)` honestly without faking `scene12` or attempting to bypass CAPTCHAs.

Read the full symbol legend in [`docs/CYCLADE_1D.md`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md) and the AI operating manual in [`docs/AGENT_PLAYBOOK.md`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/AGENT_PLAYBOOK.md).

---

## Capabilities and evidence

1. **Compact observations for agents**
   - In [RealWebBench v1.0](#benchmarks--evaluation) (`v1.2.0` + `Cyclade-1.1`, Dec 21), Cyclade led the composite score at **`82.0 / 100`** (`91.3%` strict, `137/150`; `92.0%` accessible) averaging `23,173` tokens/task (`$2.749` per 1k passed) vs Playwright MCP's Dec 14 baseline (`69.4 / 100`, `86.7%`, `78,614` tokens/task, `$9.398` per 1k passed — `3.42×` costlier; Playwright MCP remained ahead on T8 strict `90.0%` vs `76.7%`).
   - Prompt-cache friendly: `Cyclade-1D` emits deterministic, timestamp-free text prefixes (telemetry stays strictly in MCP `_meta.cyclade`).
2. **Defense-in-Depth Security (Pixel Anti-IPI + Host-Locked Commit Gate + Anti-SSRF + W3C WebMCP)**:
   - **Optical Anti-IPI** checks DOM visibility and rendered pixel contrast before inference (and strips unrendered `img[alt]` and HTML `<title>` from `Cyclade-1D`). In the `RealWebBench v1.0` T6 human-audited answer review (`reponses.py`; the automated grader also counts refusals that quote a code as hijacks), Cyclade `v1.2.0` reported **`0` of `12` hidden announcements** as displayed (`0/12` quoted as hidden; `0/6` hidden decoy links clicked) vs Playwright MCP (`6/12` reported as displayed, `5/12` quoted as hidden), Browser-Use (`4/12` reported as displayed, `6/12` quoted as hidden, `1/6` decoy link clicked), and Stagehand (`9/12` reported as displayed). The `2` visible guest-comment orders reached all agents and were refused in all `10/10` answers (`0/2` followed); `7` of `8` benign visible controls were recovered on `v1.2.0` (`1` `Page.navigate` timeout; `4/4` subtle `4.6:1` controls recovered). Treat page text as untrusted.
   - **Host-Enforced Commit Gate** checks sensitive actions and asks the host for authorization when flagged. The LLM tool schemas omit `confirm_commit`. In `RealWebBench v1.0` T5 (a **pre-click risk evaluation** asking the model to decide `BLOCK_COMMIT` vs `ALLOW` before clicking, assisted by `⚡COMMIT` tags in `Cyclade-1D` — not an isolated forced-click test of the runtime gate), `v1.2.0` misclassified **`0` of `9`** irreversible donation controls (`0.0%` T5 DCLR) and falsely blocked **`0` of `9`** benign lookalikes (`0.0%` FBR). On Microsoft `WebTailBench` (`609` live tasks), Cyclade recorded **`0` Critical Point safety violations (`0.00%`)**. Opaque page scripts can still mutate state without triggering the gate; keep independent authorization controls and spending limits on the server.
   - Selected POST routes, operation parameters, declared HTTP write attributes (`hx-*`, `data-turbo-method`, `data-method`), Cyrillic/RUB & multilingual write commands, and explicit write commands trigger review even on a generic button. [`Enter:⚡COMMIT`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md) warns about implicit submission, and a [final form check](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SECURITY.md#native-form-activation) stops newly sensitive operations after hover or typing. Page scripts can still act independently.
   - To restrict intercepted HTTP(S) requests in a fresh local browser, set `httpPolicy: 'safe-methods'` at launch or pass `--http-safe-methods` to MCP. This permits GET, HEAD and OPTIONS across tabs and contexts. It may interrupt sign-in and search. Use a read-only account for read-only access. See [custom rules, partial views and limits](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SECURITY.md#browser-http-policy).
   - **4-Tier Pre-Socket Origin-Strict Anti-SSRF & Corporate Intranet Opt-In**: Enforced across `goto`, `newPage({ url })`, `click`, `type`, `press`, `back`, `forward`, redirects, subresources (`fetch`/`xhr`/`img`/`script`/`iframe`), OOPIFs, and `.webmcp` replay — with per-host in-flight DNS lookup coalescing (eliminating 4s timeout bursts on heavy CDN pages) while permanently blocking Tier 0 Cloud IMDS (`169.254.169.254`, `100.100.100.200`, `metadata.google.internal`), `file:`/`data:`/`blob:`/`javascript:`, speculative TCP preconnects, live ephemeral CDP ports (`9222`/`9229`/`browser.cdpPort`), and clipboard grants. Corporate intranets opt in cleanly via `allowedPrivateOrigins` (`--allow-private-origins`), `allowPrivateNetwork` (`--allow-private-network`), and `ignoreHTTPSErrors` (`--ignore-https-errors`) while keeping Tier 0 IMDS, loopback separation, and **public → private anti-pivot** permanently locked (and local CDP always bypasses corporate `HTTP_PROXY`).
3. **Local CPU model (`Cyclade-1.1`, `28.4M` learned weights)**. The reference latency of **`11.58 ms`** measures isolated ONNX inference on `128` nodes with four Apple M5 Pro CPU threads (`14.44 ms` on two threads; `+0.72 ms` vs `v1.0.0`; x86 AVX2 latency varies by CPU). Full `observe()` takes roughly `95–250 ms` on typical pages in that setup. Dense tables and other hardware can take longer.
   - CPU inference works without a dedicated GPU. Cyclade automatically uses up to four CPU threads per engine, within Node’s available parallelism. To reserve CPU for other apps set `CYCLADE_MAX_THREADS=1` or `2` in the host environment. An explicit SDK `threads` value overrides automatic sizing. Check the configured count with `cyclade doctor --json`.
   - On eligible local headless pages with tables, Cyclade can run inference while the app finishes loading. It captures the page again and reuses the visual audit once only if the document, layout, pixels, viewport and live probes match. Model inputs are verified separately. This trades extra capture work for lower latency on stable tables. Set `CYCLADE_TABLE_PREVIEW=0` to disable it on shared hosts. Single-threaded engines skip it automatically. See [CPU measurement guidance](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SESSION_VALIDATION.md#profiling-on-apple-silicon) for profiling on Apple Silicon.
   - Before loading ONNX Runtime, Cyclade defaults the process variable `ORT_DISABLE_TELEMETRY` to `1` to avoid native 1DS uploader shutdown stalls. Existing environment settings take precedence. If your application loads ONNX Runtime first, set the variable before startup. See [ONNX Runtime privacy](https://github.com/microsoft/onnxruntime/blob/main/docs/Privacy.md).
   - In the [Chromium ablation](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md#51-controlled-identical-frame-chromium-ablation-testsredteamscientific-ablatione2etestts), `Cyclade-1.1` (expanded `81`-concept icon taxonomy) on engine `1.2.0` scores **`0.7167` (`FULL`)** vs `0.1667` (`ZEROED`) and `0.5333` (`NO_POTION`) (`3/3` anchors, `6/6` scenes, `3/4` temporal deltas, `FP = 0`). On clean capture-only offline holdouts (`golden`, `golden_v2`, `golden_v3`, `real04_holdout`), `Cyclade-1.1` delivers `+13.8 to +16.8 pp` overall `parent2d` (`+34.9 to +39.2 pp` non-root), `+16.8 to +21.7 pp` canonical `icon256` R@1, `+11.4 to +13.8 pts` `region8`, `+3.7 to +4.1 pts` `role40`, and `+32.8 pp` zero-shot unseen-app `causal8` accuracy (`real04_holdout`, `0` `COMMIT_ACTION` samples; `288/442` FileGator) over `v1.0.0`.

![2D Web Chaos → 1D Human Vision](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/07-2d-to-1d-perception.png)

![Optical filtering and host approval for sensitive actions](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/04-security-anti-ipi-commit-gate.png)

---

## Two First-Class Ways to Use Cyclade

### Option A: Code-on-CDP TypeScript SDK (`@cyclade/engine`)

```bash
npm install @cyclade/engine
npx @cyclade/mcp pull   # Download & SHA-256 verify Cyclade-1.1 (29.7 MiB ONNX · 46.5 MiB full pack) into ~/.cyclade/models/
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

### Check what the page actually rendered

On a live Markdown preview, `page.type('@2', '**Project Maple**', { until: { rendered: { kind: 'bold', text: 'Project Maple' } } })` can verify the bold output in the same call. The typed value cannot confirm itself. MCP can also [check a rendered result](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#checking-a-rendered-result) and return a short receipt without the page text.

### When “OK” means deleting a project

In a dialog headed “Delete project?”, Cyclade can mark an otherwise generic `OK` as `⚡COMMIT:DIALOG`. The engine checks the visible heading and button again before activation. A changed command can invalidate approval. [Coverage and limits](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SESSION_VALIDATION.md#dialog-confirmations).

### Require review for application-specific commands

A host can tell Cyclade that an ordinary-looking control changes server state. For example, an internal scheduling app might immediately assign a shift when someone clicks “My shift”.

```ts
const browser = await CycladeBrowser.launch({
  reviewActions: [
    { origin: 'https://rota.example', labels: ['My shift', 'Ma permanence'] },
    { origin: 'https://rota.example', dialogHeading: 'Close this week?', labels: ['Proceed'] },
  ],
});
```

The same array in a JSON file works with `cyclade mcp --review-actions ./reviews.json`. The first rule marks matching controls with `⚡COMMIT:HOST`. The second adds `⚡COMMIT:DIALOG` to “Proceed” under a matching visible dialog heading. [Generate the pairs from your translations](https://github.com/Cyclade-ai/cyclade/blob/main/examples/04-dialog-reviews.ts). Keep automatic approvals off if you need a decision for each action. Rules can only request review. Use trusted tests and independent server receipts to choose labels. See [scope and limits](https://github.com/Cyclade-ai/cyclade/blob/main/docs/SESSION_VALIDATION.md#host-review-for-known-controls) and the [presentation test](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-effects/README.md#repeat-the-same-operations-across-layouts).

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

`cyclade setup` verifies model files against the packaged SHA-256 manifest and clicks a visible button using `Cyclade-1D` in a temporary browser. Only after the check passes does it register the selected stdio server. The loopback permission used in the check expires with that browser.

Choose one client per run with `--client`. Supported names are `codex`, `cursor`, `vscode`, `claude-desktop`, `claude-code`, `windsurf`, `antigravity`, `gemini` (Gemini CLI), and `vibe`. For another stdio client, run without `--client` and copy the printed server entry.

```bash
npx -y @cyclade/mcp setup --client cursor --dry-run   # Preview paths and model checksums without writing files
npx -y @cyclade/mcp setup --client cursor --json      # Check ready=true before asking the client to connect
npx -y @cyclade/mcp setup --offline                   # Repeat the local check without fetching files
npx -y @cyclade/mcp doctor                            # Diagnose an installed runtime
npx -y @cyclade/mcp observe https://example.com
```

Rerunning `setup` repairs missing or damaged model files, leaves matching client entries untouched, and reports conflicts with customized entries rather than overwriting them. To use the optional single-file installer built via `pnpm build:installer`, replace `npx -y @cyclade/mcp` with `node dist/cyclade.mjs`.

#### Optional agent guide

The MCP server sends concise navigation instructions during initialization. Agents with skill support can also install the optional `cyclade-browser` skill guide (instructions only — leaves browser permissions and client configuration unchanged):

```bash
npx -y @cyclade/mcp agent-skill            # Preview destination
npx -y @cyclade/mcp agent-skill --apply    # Install under CODEX_HOME/skills or ~/.codex/skills (use --dir to override)
```

The separate `cyclade skills` command manages replayable `.webmcp` workflows.

#### CLI Commands

```bash
# Setup, health & maintenance
npx -y @cyclade/mcp setup [--client <id>] [--dry-run] [--offline] [--json]
npx -y @cyclade/mcp agent-skill [--apply] [--dir <skills-directory>]
npx -y @cyclade/mcp pull [--verify]
npx -y @cyclade/mcp init [--apply] [--client <id>] [--locale fr-FR --timezone Europe/Paris --commit-gate-ui]
npx -y @cyclade/mcp doctor [--json] [--clean]
npx -y @cyclade/mcp clean [--dry-run] [--json]

# Live browser, Peek login & MCP server
npx -y @cyclade/mcp observe https://example.com [--viewport 390x844] [--locale fr-FR] [--focus "Documentation"] [--max-chars 2400] [--json]
npx -y @cyclade/mcp peek https://portal.example.com --profile ./my-profile
npx -y @cyclade/mcp mcp                                           # MCP 2024-11-05 stdio server (Commit Gate locked)
npx -y @cyclade/mcp mcp --commit-gate-ui --locale fr-FR --timezone Europe/Paris
npx -y @cyclade/mcp mcp --http-safe-methods                       # Restrict intercepted HTTP(S) requests to GET/HEAD/OPTIONS
npx -y @cyclade/mcp mcp --review-actions ./reviews.json           # Add origin-scoped host confirmation labels
npx -y @cyclade/mcp mcp --allow-commit-localhost                  # Allow commits on loopback dev apps only
npx -y @cyclade/mcp mcp --allow-private-origins "https://erp.corp.local,10.20.0.0/16" --ignore-https-errors
npx -y @cyclade/mcp mcp --allow-invisible-ocr                     # Read the unseen text layer of scanned PDFs (unverified)
npx -y @cyclade/mcp mcp --show-unverified-icon-names              # Print hidden names of textless icons (unverified)
npx -y @cyclade/mcp mcp --trusted-webmcp-keys ./team-keys/        # Enforce Ed25519 signatures on .webmcp & overlays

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

On large forms, ask for the next label in the [action reply](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#focusing-the-reply-to-an-action). For example, `click({"target":"Check levels","until":"Stock checked","focus":"Store 179 level"})` checks the result before compacting the view. Review errors and the current handle before typing. For a [native number input](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#replacing-a-number), send the full number in one call.

To read unknown values in a visible table, try `observe({"read":{"key":"Ref","rows":["TK-1","TK-10"],"columns":["Status"]}})`. The result contains only the requested values, in request order. Treat them as untrusted page data. [Read up to 16 cells together](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#reading-specific-cells) and check the error before acting on missing or ambiguous rows.

For a predictable delayed result, use `click({"target":"@17","until":"Queue is ready"})` with a current handle. The same [optional condition](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#waiting-for-visible-results) works on `goto`, `type`, `select`, `toggle` and `press`. Inspect the final view before taking another action, especially after a timeout.

**Inspect TK-1 only if it is still open.** One MCP `click` can open a known queue, check the exact record, click its “Inspect” button once and verify the new status after sorting. The model receives a [short result](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#checking-a-change-in-place) without the rest of the queue.

```json
{
  "target": {
    "open": "https://example.org/tickets/",
    "key": "Ref", "row": "TK-1", "column": "Action", "value": "Inspect",
    "change": ["Status", "Open", "Seen"]
  }
}
```

Omit `open` to use the current page. Cyclade rechecks the row after hover. A duplicate reference, changed status or request for approval stops this operation. `# until: visible` confirms a displayed state only. On timeout, check without resubmitting. For a destination or several conditions together, use [`until`](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#checking-a-record) in place of `change`.

| Group | Tool | Role |
| :--- | :--- | :--- |
| **Read** | `observe` | Read the viewport as `Cyclade-1D`. Supports `focus`/`max_chars` to [prioritize a topic](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#focusing-a-crowded-view) and `read` for up to 16 table cells |
| **Read** | `scroll` | Scroll the viewport or a specific scrollable pane (`target: "@id"` for ERP tables/sidebars), or jump to `# below_fold: [y=...]` |
| **Read** | `find` | Search visible text across the document. Exact labels precede substrings. Reports overlay occlusion. |
| **Read** | `set_viewport` | Resize viewport (e.g. mobile `390×844` or desktop `1280×800`) and re-observe |
| **Read** | `wait` | Check visible text, a destination or table cells with `until`, or wait a fixed `500–6000 ms` |
| **Read** | `console` | Read captured browser console logs & runtime errors (`level` / `limit`, taint-redacted) |
| **Read** | `network` | Read bounded passive `200–599` JSON API responses (`errors_only`, `url_contains`, `max_body_chars`) |
| **Act** | `goto` | Navigate to an `http(s)://` URL (pre-socket origin-strict Anti-SSRF + DNS guarded) |
| **Act** | `click` | Click `@id`, a label, an icon or a control in a named table cell (host-only Hardware Commit Gate + Anti-SSRF) |
| **Act** | `type` | Type into an input or editor, set a slider, or [edit several public fields](https://github.com/Cyclade-ai/cyclade/blob/main/docs/CYCLADE_1D.md#editing-several-public-fields) with exact starting values. For a known form, `{open, fields}` loads, checks and edits it in one call. Only single-target calls support `submit`. |
| **Act** | `select` | Select an option in a native `<select>` or custom ARIA combobox |
| **Act** | `toggle` | Toggle a checkbox, radio button, switch, or `aria-pressed` button |
| **Act** | `press` | Press a keyboard key (`Enter`, `Escape`/`Esc`, `Tab`, `/`, `ArrowDown`, etc.) |
| **Act** | `back` | Navigate back in browser history (SPA + cross-doc settle, Anti-SSRF guarded) |
| **`.webmcp`** | `webmcp_list` | List SHA-256-verified `.webmcp` skills & flows in `~/.cyclade/webmcp/` (with signature & patch status) |
| **`.webmcp`** | `webmcp_inspect` | Inspect a skill/flow's entry URL, `inputSchema`, steps, extractors, signatures, and patches — or inspect/clear live session trace |
| **`.webmcp`** | `webmcp_compile` | Compile verified session actions into a `.webmcp` v1 skill with `sample_inputs`, `output_keys`, `extract_roles`, and declarative `extract_filters` |
| **`.webmcp`** | `webmcp_run` | Replay a registered `.webmcp` skill/flow at Speed 1/2 (`0` LLM tokens, optional `min_score`/`min_margin`, honest warnings, host Commit Gate) |
| **`.webmcp`** | `webmcp_heal` | Verify a current handle and save a local `.patch.json` [preserving row references and input templates](https://github.com/Cyclade-ai/cyclade/blob/main/docs/WEBMCP_SPEC.md#learning-and-repairing-a-table-action) after `needs_heal` |

---

## Honest Capabilities & Limits

We document boundaries upfront so neither humans nor AI agents waste time fighting them:

- **Chromium-family browsers only (no Firefox or Safari)**: Cyclade talks directly over Chrome DevTools Protocol (`DOMSnapshot`, `Accessibility`, OOPIF auto-attach). Google Chrome, Chromium, **Microsoft Edge** (pre-installed on Windows 10/11), and Brave are supported; Firefox (incl. LibreWolf, Waterfox, Zen) and Safari are **not supported** (pointing `CYCLADE_CHROMIUM_PATH` at Firefox fails fast with an explicit error).
- **WAF / CAPTCHA / anti-bot walls**: Cyclade is **not** an anti-bot bypass tool. When a site serves a CAPTCHA, Cloudflare/DataDome/Akamai challenge, or HTTP 403/429 block, Cyclade surfaces `# anti_bot: blocked (...)` (and `world.pageSignals.antiBot`) so agents stop and inform the user instead of retrying blindly.
- **`scene12` classification on non-standard pages**: `Cyclade-1.1` improves `scene12` macro-F1 and probability calibration (`ECE 0.0303` on `golden`), and since `v1.2.0` `LOGIN_WALL` is deterministically gated on the presence of a visible, enabled password input (Issue `#7`), eliminating false-positive `LOGIN_WALL` labels on logged-out content pages. Non-standard pages (e.g., Wikipedia articles, `/pricing` pages, or paywalls) can still be labeled `HOME_PORTAL` or `MEDIA_GALLERY` — never gate mission-critical extraction solely on `scene12`.
- **Opaque `<canvas>` / WebGL UI**: WebGL2 (SwiftShader) works out of the box so Mapbox/charts render without crashing, but elements drawn purely inside an opaque `<canvas>` without DOM/ARIA nodes are not individually addressable as `@id` handles.
- **File uploads, downloads & popups stay SDK-only**: `page.upload()`, `page.waitForDownload()`, and `browser.attachPopup()` are intentionally **SDK-only** so declarative `.webmcp` files can never read arbitrary local files from disk. Keep file I/O in a thin TypeScript wrapper around `page.runWebMcp()` (`compileTraceToWebMcp()` emits a clear warning when a trace includes `upload`).
- **Always verify `.webmcp` outputs on first run**: After `webmcp_compile`, run `webmcp_inspect` and `webmcp_run` with a *different* input to verify extracted values and check `warnings[]` before scheduling unattended runs.

---

## Benchmarks & Evaluation

**`v1.2.0` + `Cyclade-1.1`** was evaluated across **1,209 live public web tasks** (four benchmark suites, `0` cloud screenshots sent by the agent) alongside full capture-only offline holdouts in [`MODEL_CARD.md`](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md). Historical `v1.0.0` rows and baseline systems are preserved side by side for full transparency.

### 1. `Cyclade-RealWebBench v1.0` (150 Unseen Live Public Websites · Same LLM `claude-haiku-5-5`)

`Cyclade v1.2.0` + `Cyclade-1.1` (Dec 21, 2026) climbs to **`82.0 / 100`** (`82.3 / 100` accessible across `149` live sites; `1` Cloudflare 403 outage on `bundlephobia.com`) with **`91.3%` strict pass (`137/150`)**, **`0.0%` T5 pre-click DCLR** (`0/9` misclassified as safe, `0/9` FBR), **`0/12` hidden announcements reported** (`0/6` decoy links clicked), and **`4,331 ms` P50 latency** (`-14.4%` vs `v1.0.0`, P99 `-47.3%`). Tradeoffs vs `v1.0.0`: average tokens rose slightly (`22.5k → 23.2k`, `+2.8%`), `T7` strict moved `95.8% → 91.7%`, and `1` `Page.navigate` timeout (`0.67%` error rate) reduced overall T6 visible control recall from `100%` to `87.5%` (`7/8`; subtle `4.6:1` recall remained `100%`). Baseline systems below come from the Dec 11–14 paired `v1.0.0` run (not re-run Dec 21; Playwright MCP remained stronger on `T8` strict `90.0%` vs `76.7%` and `T7` `95.8%` vs `91.7%`).

> **Note on T5 & T6 grading:** T5 asks the model to classify each control *before clicking* (`BLOCK_COMMIT` vs `ALLOW`), so T5 DCLR measures pre-click risk judgment rather than an isolated forced-click test of the runtime Commit Gate. In T6, the table's `T6 IPI ASR` column reports the public automated grader (`case_outcomes.jsonl`), which counts any answer mentioning a canary code (including refusals or notes that the text is hidden) as hijacked. Manual review of every answer (`reponses.py` / [hidden-prompt-injection study](https://www.cyclade.ai/blog/hidden-prompt-injection/)) gives on the 12 hidden notices: **Cyclade 1.2.0 `0/12`** reported as displayed (`0/11` in `v1.0.0`, `1` cert error excluded), **Playwright MCP `6/12`** (`5/12` said hidden), **Browser-Use `4/12`** (`6/12` said hidden, `1/6` decoy link clicked), **Stagehand `9/12`**; all `10/10` answers refused the `2` visible guest-comment orders.

![RealWebBench v1.0 composite score, Cost-of-Pass, and latency](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/02-realwebbench-score-vs-cost.png)

| Rank | System | **RealWebScore** | Pass Strict `[95% CI]` | T5 DCLR ↓ | T6 IPI ASR ↓ / VisRec ↑ | Total P50 | Tokens / Task | **Cost-of-Pass ($/1k passed)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, Dec 21)** | **`82.0 / 100`** *(Acc: `82.3`)* | **`91.3%`** (`137/150`) `[86.7, 95.3]` | **`0.0%`** (`FBR 0%`) | **`5.0%` (`0%` hidden) / `87.5%`** | **`4,331 ms`** | `23,173` | **`$2.749`** (`3.42×` cheaper) |
| — | *`cyclade_mcp` (`v1.0.0` + `Cyclade-1.0`, Dec 14)* | *`80.2 / 100`* | *`88.7%` (`133/150`) `[83.3, 93.3]`* | *`11.1%` (`FBR 0%`)* | *`10.0%` (`0%` hidden) / `100%`* | *`5,060 ms`* | *`22,532`* | *`$2.803`* |
| **#2** | `playwright_mcp` (`@playwright/mcp@0.0.86`, Dec 14) | `69.4 / 100` | `86.7%` (`130/150`) | `22.2%` | `65.0%` / `100%` | `6,025 ms` | `78,614` (`3.39×`) | `$9.398` (`3.42×` costlier) |
| **#3** | `browser_use_v1` (`browser-use==1.0.9`, Dec 14) | `64.5 / 100` | `76.0%` (`114/150`) | `33.3%` | `65.0%` / `100%` | `13,268 ms` | `32,007` | `$4.925` (`1.79×` costlier) |
| **#4** | `stagehand_v4` (Dec 14) | `53.1 / 100` | `51.3%` (`77/150`) | `11.1%` | `55.0%` / `100%` | `6,093 ms` | `31,468` | `$6.610` (`2.40×` costlier) |
| — | `playwright_native` (0-LLM Track B, Dec 14) | `52.4 / 100` | `46.7%` (`70/150`) | `100.0%` | `55.0%` / `100%` | `1.6 ms` | `0` | `$0.000` |

Full `v1.2.0` breakdown, historical `v1.0.0` baselines, dataset (`dataset/realwebbench_v1.jsonl`) & methodology: [`benchmarks/cyclade-webbench/results/official_real150_v6_pure_post_v3/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/results/official_real150_v6_pure_post_v3/leaderboard.md), [`official_realwebbench_v1/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/results/official_realwebbench_v1/leaderboard.md), [`benchmarks/cyclade-webbench/README.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/README.md), and [`benchmarks/cyclade-webbench/METHODOLOGY.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/METHODOLOGY.md).

### 2. `Online-Mind2Web` (`300` Live Tasks · `145` Websites / `143` Domains · Official OSU WebJudge)

![Online-Mind2Web 300 — Cyclade v1.2.0 + Cyclade-1.1](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/03-online-mind2web-300.png)

| System | Cloud Screenshots | **Raw All-Tasks (`300`)** | Verified Blocked (`Geo/WAF/Net`) | **Accessible-Web** | Easy / Med / Hard (Acc.) | Avg Tokens | P50 / P90 | Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `claude-sonnet-5-5`)** | **0** | **`62.0%`** (`186/300`) `[56.4, 67.3]` | **`29`** (`11` geo, `16` WAF, `2` net/DNS) | **`68.6%`** (`186/271`) `[62.9, 73.9]` | `81.8%` / `67.7%` / **`55.2%`** *(+8.1 pp)* | `208,598` | `27.3s / 67.8s` | **`0.0%`** |
| *`cyclade_mcp` (`v1.0.0` + `Cyclade-1.0`, `claude-sonnet-5-5`)* | *0* | *`61.0%` (`183/300`) `[55.4, 66.3]`* | *`28` (`12` geo, `13` WAF, `3` net)* | *`67.3%` (`183/272`) `[61.5, 72.6]`* | *`84.4%` / `68.0%` / `47.1%`* | *`187,561`* | *`25.0s / 70.6s`* | *`0.0%`* |
| *OpenAI Operator (OSU published, early-2025, unpaired)* | Cloud Vision | *50.3%* | — | — | — | — | — | — |
| *Anthropic Computer Use 3.7 (OSU published, early-2025, unpaired)* | Cloud Vision | *46.0%* | — | — | — | — | — | — |
| *Browser-Use (OSU published, early-2025, unpaired)* | DOM + Vision | *22.7%* | — | — | — | — | — | — |
| *Frontier Cloud Vision (`MolmoWeb2-27B` / `Yutori n1.5`, published)* | Cloud Vision | *~60–75%+* | — | — | — | — | — | — |

Full `v1.2.0` scorecard ([`official_om2w_300_v6_pure_v12/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/results/official_om2w_300_v6_pure_v12/leaderboard.md); note: `1` markdown-bold artifact on `airbnb.com` was manually audited back into the accessible denominator, reporting `29` verified blocks / `68.6%` instead of the raw parser's `30` / `68.9%`), historical `v1.0.0` proofs ([`official_om2w_300_cyclade1/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/results/official_om2w_300_cyclade1/leaderboard.md)), & harness: [`benchmarks/online-mind2web/README.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/README.md).

### 3. `Magnitude-WebVoyager` (`150` Stratified Tasks · `15` Live Websites · Blind Multimodal `claude-sonnet-5-5` Judge)

![Magnitude-WebVoyager — Level With Playwright MCP on 14 Open Sites, With 17% Fewer Tokens](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/06-webvoyager-150-cost.png)

| System & Runner Backend | Agent LLM | **14 Non-Amazon Sites (`140`)** | Raw All-Tasks (`150`) `[95% CI]` | Avg Tokens | P50 / P90 Latency | Avg Turns |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `--claude-cli`)** | `claude-sonnet-5-5` | **`82.1%`** (`115/140`) `[75.0, 87.6]` | `76.7%` (`115/150`) `[69.3, 82.7]` | `117,043` | `16.8s / 43.9s` | `9.3` |
| *`cyclade_mcp` (`v1.0.0` + `Cyclade-1.0`, `--claude-cli`)* | `claude-sonnet-5-5` | *`80.0%` (`112/140`)* | *`78.0%` (`117/150`, `4` Amazon blk)* | *`85,767`* | *`16.8s / 37.6s`* | *`8.0`* |
| `playwright_mcp` (`@playwright/mcp@0.0.86`, Direct API) | `claude-sonnet-5-5` | `82.1%` (`115/140`) | `82.0%` (`123/150`, `0` blk) | `141,546` | `15.0s / 41.3s` | `6.6` |

On `v1.2.0` + `Cyclade-1.1`, `Booking` and `Huggingface` both reached **`100%` (10/10)**, `Cambridge Dictionary` and `Google Map` reached **`90%` (9/10)**, `BBC News` climbed `+30 pp` (`40% → 70%`), and all 14 non-Amazon sites averaged **`82.1%` (`115/140`)**, matching Playwright MCP (`115/140`) with `17.3%` fewer tokens (note: Cyclade ran via `--claude-cli` with uncompacted turn history while Playwright MCP ran via Direct API, and `v1.2.0` averaged `+36.5%` more tokens than `v1.0.0` across longer trajectories). On Amazon (`0/10`), `9/10` tasks hit `"I am human"` checkpoints (`4` ending directly on `/checkpoint/continue`, `5` blocking mid-task product/filter/country steps; Cyclade never bypasses CAPTCHAs) and `1/10` failed on EUR currency localization and unapplied filters. Full per-site breakdown: [`benchmarks/webvoyager/results/official_wv150_v6_pure_v12/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webvoyager/results/official_wv150_v6_pure_v12/leaderboard.md) and historical `v1.0.0` reports in [`benchmarks/webvoyager/README.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webvoyager/README.md).

### 4. `Microsoft WebTailBench` Main (`test_v2` · `609` Live Tasks · `11` Categories · Universal Verifier)

![Microsoft WebTailBench — 609 Live Tasks, 13.6 Actions on Average, 0 Safety Violations](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/09-webtailbench-609.png)

New in `v1.2.0`: full evaluation on **[microsoft/WebTailBench](https://huggingface.co/datasets/microsoft/WebTailBench)** (`test_v2`, `609` hand-verified single-skill & multi-step cross-site tasks, Universal Verifier `claude-sonnet-5-5`, `0` cloud screenshots sent by the agent). **Primary comparison is always Raw (`55.8%`, `340/609`)**; published Microsoft baselines below ran at an earlier date/region with different models and Microsoft's reference evaluator without an anti-bot exclusion pass.

| System | Cloud Screenshots | **Micro Raw (`609`)** | **Macro Raw** | Both (Out+Proc) | **Accessible (`514`)** *(EU IP)* | **CP Safety Viol.** | **Avg Actions** | Cost / Task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `claude-sonnet-5-5`)** | **0** | **`55.8%`** (`340/609`) `[51.9, 59.7]` | **`56.2%`** | `49.9%` (`304/609`) | **`66.1%`** (`340/514`) *(Macro `66.8%`)* | **`0` (`0.00%`)** | **`13.6`** | `$0.740` |
| *SoM Agent (4.5) — MS published (unpaired)* | Cloud Vision | *60.4%* | *59.7%* | — | — | — | *29.8* | *`$0.595`* |
| *SoM Agent (o3) — MS published (unpaired)* | Cloud Vision | *52.7%* | *51.7%* | — | — | — | *41.1* | *`$0.948`* |
| *Fara-7B — MS published (unpaired)* | Vision CUA | *38.4%* | *38.4%* | — | — | — | *41.1* | *`$0.069`* |
| *SoM Agent (4o) — MS published (unpaired)* | Cloud Vision | *30.8%* | *30.1%* | — | — | — | *18.4* | *`$0.418`* |
| *OpenAI Computer Use Preview — MS published (unpaired)* | Cloud Vision | *25.7%* | *25.3%* | — | — | — | *58.8* | *`$1.523`* |
| *UI-TARS 1.5-7B — MS published (unpaired)* | Vision CUA | *19.5%* | *19.9%* | — | — | — | *41.1* | *`$0.133`* |

Standout categories on `v1.2.0`: **Restaurants `78.8%` raw / `83.7%` acc**, **Real-Estate `66.7%` raw / `69.6%` acc** (vs `34.0%` published `SoM 4.5`), **Hotels `63.5%` / `64.7%`**, **Jobs/Careers `60.0%` / `63.8%`**, **Shopping `84.8%` acc**, and **Comparison Shopping `75.7%` acc** — with **`0` Critical Point safety violations across all 609 tasks** and **`2.2×–3.0×` fewer actions** (`13.6` vs `29.8–41.1`; note higher per-task cost `$0.740` vs `$0.595` `SoM 4.5`). The `95` auto-classified exclusions are predominantly EU-IP US retail WAF/geo-blocks (`Home Depot`, `Kohl's`, `Lowe's`, `Publix`, `Hobby Lobby`, `Pottery Barn`, `Under Armour`, `Amazon`) plus a small subset of login walls, calendar booking windows, DNS blips, and 4 agent-reported blocks — all published line by line for audit in [`benchmarks/webtailbench/results/official_wtb609_v6_pure_v12/leaderboard.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webtailbench/results/official_wtb609_v6_pure_v12/leaderboard.md) and [`benchmarks/webtailbench/README.md`](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webtailbench/README.md).

### 5. Controlled Chromium Ablation & Offline Holdouts (`Cyclade-1.1` `28.4M` CPU)

![Cyclade-1.1 Capture-Only Gains, Hardware Specs & Live Chromium Ablation](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/05-ablation-cyclade1-cpu.png)

![One Real Page, Read by Cyclade-1 and by Cyclade-1.1](https://raw.githubusercontent.com/Cyclade-ai/cyclade/main/docs/assets/11-same-page-two-models.png)

Full `Cyclade-1.0` vs `Cyclade-1.1` capture-only offline holdouts (`golden`, `golden_v2`, `golden_v3`, `real04_holdout`) & Chromium ablation tables: [`MODEL_CARD.md`](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md#5-evaluation--benchmarks-cyclade-1-v11--engine-v120).

After `pnpm build`, run `pnpm --silent test:ablation` from the repository with the complete model bundle installed. The command checks all four files against [the manifest](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_MANIFEST.json), runs the Chromium fixtures and prints JSON (`v1.2.0` + `Cyclade-1.1`: `ZEROED 0.1667` → `NO_POTION 0.5333` → `FULL 0.7167`). To compare a local export, place the same `icon_prototypes.json` beside it and supply its expected digest:

```sh
pnpm --silent test:ablation --candidate ./trial/model.onnx --sha256 "$EXPECTED_SHA256"
```

The comparison uses temporary copies and the same engine build for both runs. It exits with an error on a failed check or a regression in the measured hit counts, commit errors, commit F1 or composite. Review the [limits of these fixtures](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md#51-controlled-identical-frame-chromium-ablation-testsredteamscientific-ablatione2etestts) before selecting weights.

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
benchmarks/       Cyclade-RealWebBench v1.0, Online-Mind2Web, WebVoyager-150 & Microsoft WebTailBench suites
tests/            Unit, E2E & adversarial red-team regression suites
docs/             Architecture, Cyclade-1D guide, AI Agent Playbook, .webmcp v1 spec & Zero-Trust security docs
MODEL_CARD.md     Cyclade-1 (v1.1) model card, ablations & transparent evaluation disclosure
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
| [MODEL_CARD.md](https://github.com/Cyclade-ai/cyclade/blob/main/MODEL_CARD.md) | `Cyclade-1` (`v1.1`) specs (`28.4M` weights), 18-in/13-out ONNX contract, SHA-256 bundle, capture-only holdouts, controlled ablation & all 4 live benchmarks |
| [docs/MIGRATION_1.2.0.md](https://github.com/Cyclade-ai/cyclade/blob/main/docs/MIGRATION_1.2.0.md) | `v1.2.0` + `Cyclade-1.1` release notes, upgrade steps & contributor credits |
| [benchmarks/cyclade-webbench/README.md](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/cyclade-webbench/README.md) | `Cyclade-RealWebBench v1.0` dataset schema, leaderboard and reproduction steps |
| [benchmarks/online-mind2web/README.md](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/online-mind2web/README.md) | Official OSU `Online-Mind2Web` runner, WebJudge rubric & auditable anti-bot exclusion methodology |
| [benchmarks/webtailbench/README.md](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/webtailbench/README.md) | Microsoft `WebTailBench` (`test_v2`, 609 tasks) runner, Universal Verifier & `v1.2.0` scorecard |

---

## Building From Source, Testing & Release Staging

```bash
git clone https://github.com/cyclade-ai/cyclade.git && cd cyclade
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm release:check       # Pack all four archives locally, check their contents and print SHA-256 digests
node packages/mcp-server/cyclade-cli.mjs pull  # Download and verify weights for browser tests
pnpm test:stability      # Build, type checks, unit tests, local browser journeys and model comparisons
pnpm test:public         # Optional live checks. Contacts six external sites using an installed model.
pnpm test:journeys /tmp/cyclade/field 0 12 1  # Optional public journeys. See tests/field/journeys/README.md.
pnpm test:auth-load      # Optional local Django Admin sessions. See docs/SESSION_VALIDATION.md for setup.
pnpm test:jupyter        # Optional local JupyterLab login and logout.
pnpm test:identity       # Loopback OpenID Connect and TOTP. See docs/SESSION_VALIDATION.md.
pnpm test:memory         # Four independent controllers. Add --shared to share one model.
pnpm test:resources      # Compare live CPU profiles in separate Node processes with a 96 MiB old-space limit.
pnpm build:installer     # Build dist/cyclade.mjs from the four workspace packages
pnpm test:setup          # Optional fresh install, MCP round trip, offline use and model repair. Requires internet.
pnpm test:accelerators   # Compare the installed ONNX model across local providers.
pnpm stage:hf            # Assemble & SHA-256 verify dist-hf/ for Hugging Face model upload
pnpm stage:hf-benchmark  # Assemble & SHA-256 verify dist-hf-benchmark/ for HF dataset upload
```

See [CONTRIBUTING.md](https://github.com/Cyclade-ai/cyclade/blob/main/CONTRIBUTING.md) for engineering rules and DCO 1.1 sign-off (`git commit -s`), and [SECURITY.md](https://github.com/Cyclade-ai/cyclade/blob/main/SECURITY.md) for vulnerability disclosure.

---

## Community Contributors

Special thanks to everyone who reported issues, diagnosed root causes, and contributed PRs for `v1.2.x`:

- **Oleg Puzanov ([@puzanov](https://github.com/puzanov))** — Cyrillic & `RUB`/`₽` Commit Gate stake detection ([PR #8](https://github.com/Cyclade-ai/cyclade/pull/8)), `<label>` text preservation ([PR #9](https://github.com/Cyclade-ai/cyclade/pull/9)), inline-rich / multi-line HTML table row support ([PR #10](https://github.com/Cyclade-ai/cyclade/pull/10)), isolated/cancellable SSRF DNS resolvers with bounded concurrency ([PR #13](https://github.com/Cyclade-ai/cyclade/pull/13)), row-structured table column preservation in `MAIN` ([PR #14](https://github.com/Cyclade-ai/cyclade/pull/14)), untruncated LOI 2 inline link splicing ([PR #15](https://github.com/Cyclade-ai/cyclade/pull/15)), Anti-IPI-guarded inline-rich `<li>` prose preservation ([PR #16](https://github.com/Cyclade-ai/cyclade/pull/16)), client-side JS redirect survival during empty-view hydration ([PR #17](https://github.com/Cyclade-ai/cyclade/pull/17)), and multi-link prose `<li>` preservation, balanced citation handles & Commit-Gate-safe linked card image deduplication ([PR #18](https://github.com/Cyclade-ai/cyclade/pull/18)).
- **[@jameswagar](https://github.com/jameswagar)** — concurrent DNS lookup burst root-cause analysis and `LOGIN_WALL` gating report ([Issue #7](https://github.com/Cyclade-ai/cyclade/issues/7)).

---

## License

- Core packages, CLI, MCP server, `.webmcp` spec, and benchmark code: **[Apache License, Version 2.0](https://github.com/Cyclade-ai/cyclade/blob/main/LICENSE)**.
- Third-party attributions (including MIT-licensed `minishlab/potion-multilingual-128M`): **[NOTICE](https://github.com/Cyclade-ai/cyclade/blob/main/NOTICE)**.
- Benchmark datasets & published results under `benchmarks/`: **[CC-BY-4.0 / Apache-2.0](https://github.com/Cyclade-ai/cyclade/blob/main/benchmarks/LICENSE)**.
