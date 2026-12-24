# Cyclade Architecture

Cyclade is an **AI-native, local-first browser engine** built directly over Chrome DevTools Protocol (CDP) with zero Electron shell, zero background daemon, and zero screenshots sent to external cloud APIs. It exposes two equal first-class interfaces:

- **`@cyclade/engine`** — a programmatic "Code-on-CDP" TypeScript SDK (`CycladeBrowser`, `CycladeContext`, `CycladePage`, `.webmcp` compiler/replay/flow engine).
- **`@cyclade/mcp`** — a 19-tool MCP `2024-11-05` stdio server (`<= 6,000`-char tool schema + handshake `instructions`), agent-first CLI (`setup`, `agent-skill`, `init`, `pull`, `doctor`, `clean`, `observe`, `peek`, `run`, `skills`, `mcp`), and zero-Electron CSPRNG Peek / Commit Gate UI.

---

## 1. Six-Layer Runtime Pipeline

```text
Live Browser (Chromium over WebSocket CDP — Light DOM, open/closed Shadow DOM, iframes, OOPIFs)
   │
   ▼
1. Retina (`@cyclade/engine/retina`)
   • Captures LayoutNG geometry, computed styles, live DOM states, W3C `document.modelContext`,
     and up to 80 foveal 32×32 RGB crops (tag-agnostic icon + semantic non-interactive crops).
   • Runs Layer 1A (Unicode/CSS/opacity/clip/Shadow-slot/Z-occlusion/::placeholder) AND Layer 1B
     (real-pixel RGB contrast, 2D structure-tensor stripe coherence, foreground-anchored canvas
     parity on viewport text & input/textarea interiors) BEFORE inference.
   │
   ▼
2. Brain (`@cyclade/engine/brain` — `Cyclade-1.1` INT8 + `potion101_32k`)
   • 28.4M learned weights (28,441,753 PyTorch / 28,399,769 ONNX weights + 88,436 INT8 quant
     metadata = 28,488,205 ONNX initializers) tri-modal spatio-temporal ONNX opset-17 model
     (`29.7 MiB`, 0 Scatter ops, fail-closed SHA-256 verification on ONNX & `682 KiB` pruned vocab).
   • Runs 100% locally on CPU (`11.58 ms` isolated ONNX inference on Apple M5 Pro, `N=128`,
     4 threads; `~95–250 ms` end-to-end `observe()` including Chromium Retina capture & pixel audit).
   • Predicts 10 native heads (`role40`, `scene12`, `region8`, `parent2d`, `reading_score`,
     `state12`, `edge10`, `causal8`, `delta8`, `anchor128`) + `icon_align256` + `CrossTimeMagno`.
   • Evaluates purely observational `world.pageSignals` (`httpStatus`, `antiBot`, `consentWall`)
     without ever faking or overriding `scene12`.
   │
   ▼
3. Lens (`@cyclade/engine/lens` — `Cyclade-1D`)
   • Projects the 2D perceptual world into a compact, prompt-cache-stable 1D text view
     with viewport-scoped `@id` handles, live control states, label/error links, off-screen
     landmarks (`# above_fold` / `# below_fold: [y=...]`), honest `# anti_bot` headers,
     and `t−1 → t` temporal `Δ` diffs.
   • Emits zero per-second timestamps or volatile latency timings inside prompt text
     (runtime telemetry stays strictly inside MCP `_meta.cyclade`).
   │
   ▼
4. Hands (`@cyclade/engine/hands`) + Host-Enforced Hardware Commit Gate
   • Framework-proof actuation (`click`, `type`, `select`, `toggle`, `press`, `scroll`, `hover`,
     `upload`) with causal & async-fetch settling (including React range sliders, exit-animation
     settling on overlays, SPA history `back()`, and empty-view hydration guards).
   • Enforces the host-only Hardware Commit Gate on irreversible payments (prefix & postfix
     currencies), donations, orders, deletions (incl. unnamed trash icons, recognized by outline),
     and W3C `consequentialHint`/`destructiveHint` native tools — with fail-closed 7-condition
     precision for benign date/filter pickers.
   │
   ▼
5. Browser, Context & Network (`@cyclade/engine/browser`)
   • Isolated `CycladeContext` profiles (separate cookies/storage/downloads), multi-tab &
     `browser.attachPopup()`, caller-owned singleton `CycladeBrowser.launch({ engine })`,
     `page.on()` / `browser.on()` events, passive `200–599` JSON capture, typed `CycladeError`
     hierarchy, first-class `locale` / `timezoneId` / `geolocation` / `proxy`, and pre-socket
     origin-strict Anti-SSRF across navigations, redirects, subresources, and OOPIFs.
   │
   ▼
6. Declarative `.webmcp` v1 (`@cyclade/engine/webmcp`)
   • Compiles verified `CausalTraceBuffer` sessions (with causal pruning, non-fatal obstacle
     steps, 4-surface `{{input.*}}` parameterization, zero dead params, and declarative
     region/text/href/limit `ExtractSource` filters) into declarative JSON skills
     (zero JS, zero CSS/XPath, zero literal secrets, SHA-256 integrity, Ed25519 signing)
     replayed at 0 LLM tokens via W3C `document.modelContext` (Speed 1), `Anchor 128-D` +
     dynamic option resolution (Speed 2), and local `.patch.json` healing overlays (Speed 3).
```

---

## 2. Monorepo Package Graph

| Package | Path | Role |
| :--- | :--- | :--- |
| **`@cyclade/shared-types`** | `packages/shared-types/` | Pure TypeScript contracts, shared geometry/state types, multilingual commit stakes |
| **`@cyclade/cdp-core`** | `packages/cdp-core/` | WebSocket CDP transport, OOPIF session routing, `HeadlessBrowser` (process-group teardown, anti-bloat cache bounds, `.cyclade-owner.json`, `cleanupAllHeadlessSync`, `inspectStaleChromeResources`, `cleanupStaleChromeResources`), IPv4/IPv6/DNS `net-guard` |
| **`@cyclade/engine`** | `packages/engine/` | Curated public English SDK root + 6 modular subpaths (`retina`, `brain`, `lens`, `hands`, `browser`, `webmcp`) |
| **`@cyclade/mcp`** | `packages/mcp-server/` | 19-tool MCP stdio server (in-process via CLI, `SIGHUP`/`EPIPE`/ppid-watchdog), CLI (`setup`, `agent-skill`, `init`, `pull`, `doctor`, `clean`, `observe`, `peek`, `run`, `skills`, `mcp`), 9-client `auto-config`, fail-closed `model-pull`, CSPRNG `peek-window` |

### Subpath Exports (`@cyclade/engine`)

Importing pure subpaths (`lens`, `retina`, `webmcp`) never loads `onnxruntime-node` (`0` native `.node` modules loaded until `Cyclade1OnnxEngine.load()` runs):

- `@cyclade/engine` — curated public SDK surface (browsers, contexts, pages, typed errors, `Cyclade1OnnxEngine`, `Potion101JsTokenizer`, `projectWorldTo1D`, Commit Gate, `.webmcp`)
- `@cyclade/engine/retina` — low-level LayoutNG physics, Gestalt graph construction, optical Anti-IPI, foveal crop extraction
- `@cyclade/engine/brain` — ONNX runtime wrapper, `Potion101JsTokenizer`, `CycladeWorld`, `PageSignals`
- `@cyclade/engine/lens` — `Cyclade-1D` projection
- `@cyclade/engine/hands` — atomic actions, stabilizer, Commit Gate guards
- `@cyclade/engine/browser` — `CycladeBrowser`, `CycladeContext`, `CycladePage`, Anti-SSRF, passive network observer
- `@cyclade/engine/webmcp` — `.webmcp` schema/validator, Ed25519 signing, compiler, `Anchor 128-D` resolver, replay & flow runner, `CycladeExpr`

---

## 3. Process Model & Local Runtime Layout (`~/.cyclade/`)

Cyclade intentionally has **no persistent background daemon**:
- **MCP clients** spawn `cyclade mcp` over stdio per session; closing stdin, `SIGTERM`, `SIGINT`, `SIGHUP`, `EPIPE`, or parent process exit terminates the Chromium process group and deletes temporary profiles synchronously.
- **Persistent browser reuse** is opt-in via `--cdp-endpoint http://127.0.0.1:9222` (attach to your own Chromium) or `CycladeBrowser.launch({ engine })` in Node.js (share one `Cyclade1OnnxEngine` across browsers/contexts to keep container RSS within 2 GiB).
- **Maintenance**: run `cyclade doctor` or `cyclade clean --dry-run` to inspect or safely reap any orphaned `ppid === 1` Chromium processes and stale temp profiles (`cyclade-chrome-*`, `cyclade-dl-*`, `cyclade-peek-*`, legacy `prof_cyc_*`).

```text
~/.cyclade/                            # Override with CYCLADE_HOME
  models/                              # Mount :ro in Docker/K8s containers
    manifest.json                      # Cryptographic SHA-256 release bundle manifest (0644)
    cyclade-1-int8.onnx                # Cyclade-1.1 (v1.1) INT8 ONNX weights (29.69 MiB)
    icon_prototypes.json               # 81-concept 256-D zero-shot icon prototypes
    potion101_32k/
      potion101_vocab.json             # Pruned SentencePiece Unigram table (682 KiB, 101 languages)
      potion101_32k.safetensors        # FP16 [32768, 256] multilingual text embedding matrix
  webmcp/                              # Verified declarative site & multi-site flow skills
    <site-id>.webmcp
  overlays/                            # Writable: Speed 3 local anchor patches (targetIntegrity-bound)
    <site-id>.patch.json
```

See [docs/CYCLADE_1D.md](./CYCLADE_1D.md) for the `Cyclade-1D` symbol guide, [docs/AGENT_PLAYBOOK.md](./AGENT_PLAYBOOK.md) for the AI operating manual, [MODEL_CARD.md](../MODEL_CARD.md) for `Cyclade-1` (`v1.1`) specs and ablations, [docs/WEBMCP_SPEC.md](./WEBMCP_SPEC.md) for the `.webmcp` v1 specification, and [docs/SECURITY.md](./SECURITY.md) for the Zero-Trust threat model.
