# Cyclade Architecture

Cyclade is an **AI-native, local-first browser engine** built directly over Chrome DevTools Protocol (CDP) with zero Electron shell and zero screenshots sent to external cloud APIs. It exposes two equal first-class interfaces:

- **`@cyclade/engine`** — a programmatic "Code-on-CDP" TypeScript SDK (`CycladeBrowser`, `CycladeContext`, `CycladePage`, `.webmcp` compiler/replay).
- **`@cyclade/mcp`** — a 17-tool MCP 2024-11-05 stdio server (`3,086`-char tool schema, `<= 3,200` budget), agent-first CLI (`init`, `pull`, `doctor`, `observe`, `run`, `skills`, `mcp`), and zero-Electron CSPRNG Peek / Commit Gate UI.

---

## 1. Six-Layer Runtime Pipeline

```text
Live Browser (Chromium over WebSocket CDP — Light DOM, open/closed Shadow DOM, iframes, OOPIFs)
   │
   ▼
1. Retina (`@cyclade/engine/retina`)
   • Captures LayoutNG geometry, computed styles, live DOM states, W3C `document.modelContext`,
     and up to 96 foveal 32×32 RGB crops.
   • Runs Layer 1A (Unicode/CSS/opacity/clip/Shadow-slot/Z-occlusion) AND Layer 1B
     (real-pixel RGB contrast on viewport text & input/textarea interiors) BEFORE inference.
   │
   ▼
2. Brain (`@cyclade/engine/brain` — `Cyclade-1` INT8 + `potion101_32k`)
   • 28.5M-param (`28,488,205` ONNX params / `28,441,753` weights) tri-modal spatio-temporal ONNX opset-17 model (`29.7 MiB`, 0 Scatter ops).
   • Runs 100% locally on CPU (`10.86 ms` isolated ONNX inference on Apple M5 Pro, `N=128`, 4 threads; `~95–250 ms` end-to-end `observe()` including Chromium Retina capture & pixel audit).
   • Predicts 10 native heads (`role40`, `scene12`, `region8`, `parent2d`, `reading_score`,
     `state12`, `edge10`, `causal8`, `delta8`, `anchor128`) + `icon_align256` + `CrossTimeMagno`.
   │
   ▼
3. Lens (`@cyclade/engine/lens` — `Cyclade-1D`)
   • Projects the 2D perceptual world into a compact, prompt-cache-stable 1D text view
     with stable `@id` handles, live control states, label/error links, off-screen landmarks
     (`# below_fold: [y=...]`), and `t−1 → t` temporal `Δ` diffs.
   • Emits zero per-second timestamps or volatile latency timings inside prompt text
     (runtime telemetry stays strictly inside MCP `_meta.cyclade`).
   │
   ▼
4. Hands (`@cyclade/engine/hands`) + Host-Enforced Hardware Commit Gate
   • Framework-proof actuation (`click`, `type`, `select`, `toggle`, `press`, `scroll`, `hover`)
     with `causal8`-aware settling.
   • Enforces the host-only Hardware Commit Gate on irreversible payments, donations, orders,
     deletions, and W3C `consequentialHint`/`destructiveHint` native tools.
   │
   ▼
5. Browser, Context & Network (`@cyclade/engine/browser`)
   • Isolated `CycladeContext` profiles (separate cookies/storage/downloads), `page.on()` /
     `browser.on()` events, passive network inspection, typed `CycladeError` hierarchy,
     first-class `locale` / `timezoneId` / `geolocation` / `proxy` (with proxy-only
     `Fetch.authRequired`, exposed on CLI as `--locale` / `--timezone` / `--proxy`), and
     origin-strict Anti-SSRF across every navigation path.
   │
   ▼
6. Declarative `.webmcp` v1 (`@cyclade/engine/webmcp`)
   • Compiles verified `CausalTraceBuffer` sessions into declarative JSON skills
     (zero JS, zero CSS/XPath, zero literal secrets, SHA-256 integrity, Ed25519 signing)
     replayed at 0 LLM tokens via W3C `document.modelContext` (Speed 1) or `Anchor 128-D` (Speed 2).
```

---

## 2. Monorepo Package Graph

| Package | Path | Role |
| :--- | :--- | :--- |
| **`@cyclade/shared-types`** | `packages/shared-types/` | Pure TypeScript contracts, shared geometry/state types, multilingual commit stakes |
| **`@cyclade/cdp-core`** | `packages/cdp-core/` | WebSocket CDP transport, OOPIF session routing, `HeadlessBrowser`, IPv4/IPv6/DNS `net-guard` |
| **`@cyclade/engine`** | `packages/engine/` | Curated public English SDK root + 6 modular subpaths (`retina`, `brain`, `lens`, `hands`, `browser`, `webmcp`) |
| **`@cyclade/mcp`** | `packages/mcp-server/` | MCP stdio server, CLI (`cyclade`), 9-client `auto-config`, fail-closed `model-pull`, CSPRNG `peek-window` |

### Subpath Exports (`@cyclade/engine`)

- `@cyclade/engine` — curated public SDK surface (browsers, contexts, pages, typed errors, `Cyclade1OnnxEngine`, `Potion101JsTokenizer`, `projectWorldTo1D`, Commit Gate, `.webmcp`)
- `@cyclade/engine/retina` — low-level LayoutNG physics, Gestalt graph construction, optical Anti-IPI, foveal crop extraction
- `@cyclade/engine/brain` — ONNX runtime wrapper, `Potion101JsTokenizer`, `CycladeWorld`
- `@cyclade/engine/lens` — `Cyclade-1D` projection
- `@cyclade/engine/hands` — atomic actions, stabilizer, Commit Gate guards
- `@cyclade/engine/browser` — `CycladeBrowser`, `CycladeContext`, `CycladePage`, Anti-SSRF, passive network observer
- `@cyclade/engine/webmcp` — `.webmcp` schema/validator, Ed25519 signing, compiler, `Anchor 128-D` resolver, replay & flow runner

---

## 3. Local Runtime Layout (`~/.cyclade/`)

```text
~/.cyclade/
  models/
    manifest.json                      # Cryptographic SHA-256 release bundle manifest
    cyclade-1-int8.onnx                # Cyclade-1 v1.0.0 INT8 ONNX weights (29.68 MB)
    icon_prototypes.json               # 36-concept 256-D zero-shot icon prototypes
    potion101_32k/
      potion101_vocab.json             # Compact SentencePiece Unigram table (101 languages)
      potion101_32k.safetensors        # FP16 [32768, 256] multilingual text embedding matrix
  webmcp/
    *.webmcp                           # Verified declarative site & multi-site flow skills
```

See [MODEL_CARD.md](../MODEL_CARD.md) for full `Cyclade-1` (`v1.0.0`) specifications, ablations, and benchmarks, [WEBMCP_SPEC.md](./WEBMCP_SPEC.md) for the `.webmcp` v1 specification, and [SECURITY.md](./SECURITY.md) for the Zero-Trust threat model.
