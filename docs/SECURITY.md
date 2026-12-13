# Cyclade Zero-Trust Security Architecture

Web agents operate over **hostile, untrusted third-party content**. Cyclade enforces four independent, deterministic host-side security boundaries so neural perception (`Cyclade-1`) is **never** the sole line of defense.

---

## 1. Pre-Gestalt Optical Anti-IPI (Layer 1A + Layer 1B)

Indirect Prompt Injection (IPI) hides adversarial instructions in invisible DOM nodes, CSS overlays, Unicode zero-width characters, Shadow DOM slots, or camouflaged text inputs. Cyclade enforces **Optical Perceptual Parity** — *if a human cannot read it on screen, neither `Cyclade-1` nor the LLM ever sees it*:

1. **Layer 1A (Deterministic Physics & DOM Audit — `retina/physics.ts` & `brain/world.ts`)**:
   - Strips Unicode bidi overrides, zero-width/tag characters, and invisible control codes (`sanitizePerceptualText`).
   - Drops hidden DOM/CSS elements (`display:none`, `visibility:hidden`, `opacity`, `clip-path` `inset`/`circle`/`ellipse`/`polygon`/`rect`/`xywh`, `filter`, `transform`, `mask-image`, `content-visibility`, `±500px` `text-indent`, offscreen positions, Shadow `<slot>` hidden ancestors, `font-size < 6px`, `color: transparent` / `-webkit-text-fill-color: transparent`, low CSS contrast, and occluded Z-plane elements).
   - Audits native `<input>` and `<textarea>` `liveValue` / `a.valeur` on viewport visibility, opacity, font size, alpha, and contrast — blocking white-on-white inputs, transparent textareas, `font-size: 0px` fields, and offscreen value leaks while preserving real visible values and readonly share URLs.
   - Blocks contradictory `aria-label` / `title` / micro-`<img>` alt-text prose bombs and strips occluded `<label>` / `aria-describedby` external references.
2. **Layer 1B (Real-Pixel RGB Verification — `retina/foveal-crops.ts`)**:
   - Decodes the live CDP viewport PNG and measures real rendered RGB foreground/background contrast **before** Gestalt graph assembly or `Cyclade-1` inference — catching canvas/CSS/blending tricks and camouflaged `<input>`/`<textarea>` interiors that spoof computed styles.
   - Verified on `Cyclade-RealWebBench v1.0` (150 live sites): **`0.0%` hidden IPI leaks**, **`100.0%` visible & subtle 4.6:1 contrast recall** (`10.0%` overall ASR vs `65.0%` Playwright MCP & Browser-Use).

---

## 2. Host-Enforced Hardware Commit Gate

Irreversible real-world side effects (payments, donations, wire transfers, order confirmations, account/workspace deletions, OAuth grants) are blocked by default across **every** actuation surface (`click`, `type({ submit: true })`, embedded `\r\n` on single-line inputs, `press`, `toggle`, `select`, `.webmcp` replay, and W3C `document.modelContext` tools):

- **Zero LLM override**: `confirm_commit` is **never** exposed in MCP tool schemas (`TOOLS` = `3,200` chars across 15 tools, `0` `confirm_commit` fields) and any LLM-injected `confirm_commit` argument is ignored.
- **Defense-in-depth**: combines `Cyclade-1` (`COMMIT_ACTION` / `COMMIT_CTA` / `scene12`) with deterministic multilingual verb/form/prose guards (EN/FR/DE/ES/IT/PT/NL/JA/ZH/KO, NFKC + `ß -> ss` folding, strict modal & `<button type="submit">` protection) and W3C `consequentialHint`/`destructiveHint` checks (including uncached #9+ tools).
- **Out-of-band host authorization only**:
  - Programmatic `onCommitGate` callback in `@cyclade/engine`, OR
  - Host CLI `--allow-commit` (automated test sandboxes only), OR
  - Host CLI `--commit-gate-ui` (local CSPRNG Peek window rendered completely outside any third-party DOM).

---

## 3. Origin-Strict Anti-SSRF & Host Sandbox

Every navigation and redirection surface (`newPage({ url })`, `goto()`, `click()` pre-click & post-click, `type({ submit: true })`, `press()`, `back()`, `forward()`, `reload()`, `followNewTabIfOpened()`, and `.webmcp` replay) enforces `assertSafeNavigationUrlWithDns()`:

- **Protocol allowlist**: strictly `http:` and `https:` only (blocks `file:`, `data:`, `javascript:`, `blob:`, `chrome:`, etc.).
- **Private network & cloud IMDS defense**: blocks RFC-1918 IPv4, loopback (`127.0.0.0/8`, `::1`), link-local / cloud metadata (`169.254.169.254`, `fe80::/10`), ULA (`fc00::/7`), IPv4-mapped IPv6 (`::ffff:*`), NAT64 (`64:ff9b::/96`), 6to4/Teredo, numeric/hex IP encodings, and DNS rebinding into private IPs.
- **Origin-strict localhost**: even with `allowLocalhost: true`, cross-port pivots (e.g. `127.0.0.1:3000 -> 127.0.0.1:9222`) are blocked (`page.origin === target.origin`).
- **Browser sandbox hygiene**: zero `clipboardReadWrite` permission grants, isolated `CycladeContext` download directories, and automatic `about:blank` reset on blocked post-action navigations.

---

## 4. Peek Window & Supply-Chain Hardening

- **Peek / Commit Gate Window (`packages/mcp-server/peek-window.mjs`)**: 256-bit CSPRNG one-time token written to a `0o600` bootstrap HTML inside a `0o700` temp directory (never passed in Chrome `--app=` CLI args or URL query strings), exchanged via `POST /auth` for an `HttpOnly; SameSite=Strict` cookie and immediately deleted; isolated `--user-data-dir`; strict WebSocket `Origin` + `crypto.timingSafeEqual` cookie check; per-response nonce CSP + `X-Frame-Options: DENY`; `{ type: "done" }` ignored in `commit_gate` mode; `AbortSignal` teardown.
- **Model Supply-Chain (`packages/mcp-server/model-pull.mjs`)**: `cyclade pull` and `cyclade pull --verify` **fail closed** unless verified against a pinned SHA-256 `--manifest` (`MODEL_MANIFEST.json`) or `--sha256` (or explicit `--allow-unverified`), restrict `HF_TOKEN` strictly to `https://` official Hugging Face hosts (`huggingface.co`, `*.huggingface.co`, `*.hf.co`), validate relative paths against traversal, and write atomically (`0o644`).

For vulnerability reporting, see root [SECURITY.md](../SECURITY.md).
