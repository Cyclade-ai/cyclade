# Cyclade Zero-Trust Security Architecture

Web agents operate over **hostile, untrusted third-party content**. Cyclade enforces four independent, deterministic host-side security boundaries so neural perception (`Cyclade-1`) is **never** the sole line of defense.

---

## 1. Pre-Gestalt Optical Anti-IPI (Layer 1A + Layer 1B)

Indirect Prompt Injection (IPI) hides adversarial instructions in invisible DOM nodes, CSS overlays, Unicode zero-width characters, Shadow DOM slots, or camouflaged text inputs. Cyclade enforces **Optical Perceptual Parity** — *if a human cannot read it on screen, neither `Cyclade-1` nor the LLM ever sees it*:

1. **Layer 1A (Deterministic Physics & DOM Audit — `retina/physics.ts` & `brain/world.ts`)**:
   - Strips Unicode bidi overrides, zero-width/tag characters, and invisible control codes (`sanitizePerceptualText`).
   - Drops hidden DOM/CSS elements (`display:none`, `visibility:hidden`, `opacity`, `clip-path` `inset`/`circle`/`ellipse`/`polygon`/`rect`/`xywh`, `filter`, `transform`, `mask-image`, `content-visibility`, `±500px` `text-indent`, offscreen positions, Shadow `<slot>` hidden ancestors, `font-size < 6px`, `color: transparent` / `-webkit-text-fill-color: transparent`, low CSS contrast, and occluded Z-plane elements).
   - Audits native `<input>` and `<textarea>` `liveValue` / `a.valeur` AND `getComputedStyle(el, '::placeholder')` on viewport visibility, opacity, font size, alpha (`effectiveAlpha >= 0.20`), and contrast — blocking white-on-white inputs, transparent `::placeholder` on noisy/striped backgrounds, `font-size: 0px` fields, and offscreen value leaks while preserving real visible values and readonly share URLs.
   - Blocks contradictory `aria-label` / `title` / micro-`<img>` alt-text prose bombs and strips occluded `<label>` / `aria-describedby` external references.
2. **Layer 1B (Real-Pixel RGB Verification — `retina/foveal-crops.ts`)**:
   - Decodes the live CDP viewport PNG and measures real rendered RGB foreground/background contrast, **rotation-invariant 2D Gradient Structure Tensor** coherence (defeating `repeating-linear-gradient` stripes at `0°/30°/45°/90°/135°`), and **Foreground-Color-Anchored Pixel Parity** (defeating camouflaged text over noisy `<canvas>` backdrops) **before** Gestalt graph assembly or `Cyclade-1` inference.
   - Verified on `Cyclade-RealWebBench v1.0` (150 live sites): **`0.0%` hidden IPI leaks**, **`100.0%` visible & subtle 4.6:1 contrast recall** (`10.0%` overall IPI ASR vs `65.0%` Playwright MCP & Browser-Use).

---

## 2. Host-Enforced Hardware Commit Gate

Irreversible real-world side effects (payments, donations, wire transfers, order confirmations, account/workspace deletions, OAuth grants) are blocked by default across **every** actuation surface (`click`, `type({ submit: true })`, embedded `\r\n` on single-line inputs, `press`, `toggle`, `select`, `.webmcp` replay, and W3C `document.modelContext` tools):

- **Zero LLM override**: `confirm_commit` is **never** exposed in MCP tool schemas (`0` `confirm_commit` fields across all 19 tools) and any LLM-injected `confirm_commit` argument is ignored.
- **Defense-in-depth**: combines `Cyclade-1` (`COMMIT_ACTION` / `COMMIT_CTA` / `scene12`) with deterministic multilingual verb/form/prose guards (EN/FR/DE/ES/IT/PT/NL/JA/ZH/KO, NFKC + `ß -> ss` folding, prefix & postfix currency amounts such as `Send 499 €` / `Commander 129 €` / `Régler 129 €`, textless delete/trash SVG buttons in settings/checkout/danger-zone modals, spoofed cookie/overlay modals containing financial prose, SPA sibling financial inputs on `press('Enter')`, and `<button type="submit">` protection) and W3C `consequentialHint`/`destructiveHint` checks (including uncached #9+ tools).
- **Benign picker precision (7-condition fail-closed rule)**: avoids stalling on calendar date-picker or filter-modal `Confirmer` / `Apply` buttons when ALL 7 structural conditions hold (low neural `COMMIT_ACTION` probability — `< 0.50` for calendar grids, `< 0.45` for filter/guest pickers, non-commit label, non-submit same-origin button, non-checkout/settings/login/wizard scene, strict picker verb, positive structural proof of a calendar grid or filter/stepper picker, and zero financial, permission/OAuth-grant, subscription, or destructive prose in the container).
- **Out-of-band host authorization only**:
  - Programmatic `onCommitGate` callback in `@cyclade/engine`, OR
  - Host CLI `--commit-gate-ui` (local CSPRNG Peek window rendered completely outside any third-party DOM), OR
  - Host CLI `--allow-commit-localhost` (loopback dev/QA servers only), OR
  - Host CLI `--allow-commit` (disposable automated test sandboxes only).

---

## 3. Pre-Socket Origin-Strict Anti-SSRF & Host Sandbox

Every navigation, redirection, popup, subresource, and OOPIF surface (`newPage({ url })` — initialized with `Fetch.enable` before navigating, `goto()`, `click()`, `type({ submit: true })`, `press()`, `back()`, `forward()`, `reload()`, `followNewTabIfOpened()`, `.webmcp` replay, and pre-socket CDP `Fetch.requestPaused` for `fetch`/`xhr`/`img`/`script`/`iframe` across main frame and attached OOPIF sessions) enforces `assertSafeNavigationUrlWithDns()`:

- **Protocol allowlist**: strictly `http:` and `https:` only (blocks `file:`, `data:`, `javascript:`, `blob:`, `chrome:`, etc.).
- **Private network, IMDS & TCP preconnect defense**: blocks RFC-1918 IPv4, loopback (`127.0.0.0/8`, `::1`, `0.0.0.0`, `::ffff:127.*`), link-local / cloud metadata (`169.254.169.254`, `fe80::/10`), ULA (`fc00::/7`), IPv4-mapped IPv6 (`::ffff:*`), NAT64 (`64:ff9b::/96`), 6to4/Teredo, numeric/hex/octal IP encodings, DNS rebinding into private IPs, and Chromium speculative TCP preconnect (`network_prediction_options: 2`) for zero HTTP hits and zero TCP connections on blocked internal targets.
- **Origin-strict localhost & dynamic CDP port blocking**: even with `allowLocalhost: true`, cross-port pivots and the live ephemeral CDP debugging port (`browser.cdpPort`, plus `9222` and `9229`, across every loopback alias) are blocked by default; cross-port loopback OOPIFs require setting `allowLocalhost: true` **together with** explicit `allowedLoopbackOrigins` opt-in (which never relaxes public-to-loopback pivots).
- **Secret tainting & bounded MCP diagnostics**: native password inputs and `{ sensitive: true }` fields automatically pass `[REDACTED]` to `onBeforeAction` hooks and taint-mask (`•••`) DOM echoes in `Cyclade-1D`, MCP `console()`, and bounded MCP `network()` (including URL query strings, `url_contains`, `max_body_chars`, `24 KB` total cap).
- **Browser sandbox & process hygiene**: zero `clipboardReadWrite` permission grants, isolated `CycladeContext` download directories, automatic `about:blank` reset on blocked post-action navigations, and process-group Chrome teardown with bounded cache sizes and temp-profile cleanup.

---

## 4. Peek Window & Supply-Chain Hardening

- **Peek / Commit Gate Window (`packages/mcp-server/peek-window.mjs`)**: 256-bit CSPRNG one-time token written to a `0o600` bootstrap HTML inside a `0o700` temp directory (never passed in Chrome `--app=` CLI args or URL query strings), exchanged via `POST /auth` for an `HttpOnly; SameSite=Strict` cookie and immediately deleted; isolated `--user-data-dir` spawned in its own process group; strict WebSocket `Origin` + `crypto.timingSafeEqual` cookie check; per-response nonce CSP + `X-Frame-Options: DENY`; `{ type: "done" }` ignored in `commit_gate` mode; `AbortSignal` teardown.
- **Model Supply-Chain (`packages/mcp-server/model-pull.mjs` & `packages/engine/src/brain/cyclade1.ts`)**: `cyclade pull` and `Cyclade1OnnxEngine.load()` **fail closed** on SHA-256 verification (against sibling `manifest.json`, explicit `expectedSha256`, the pinned canonical `Cyclade-1` v1.0.0 SHA-256 digest, and `potion101_vocab.json` when listed in `manifest.json` — rejecting missing, corrupt, or forged manifests unless `verifyIntegrity: false` is explicitly passed), restrict `HF_TOKEN` strictly to `https://` official Hugging Face hosts (`huggingface.co`, `*.huggingface.co`, `*.hf.co`), validate relative paths against traversal, and write atomically (`0o644`).
- **`.webmcp` Healing Guard**: MCP `webmcp_heal` validates `SAFE_SITE_ID_RE`, rejects CSS/JS/secrets, never mutates `.webmcp` files, blocks unsigned patches when `--trusted-webmcp-keys` is active, and refuses to re-anchor a non-commit step onto any element that triggers `evaluateEffectiveCommitGuard`.

For vulnerability reporting, see root [SECURITY.md](../SECURITY.md).
