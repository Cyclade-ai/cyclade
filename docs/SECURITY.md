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

## 3. 4-Tier Pre-Socket Origin-Strict Anti-SSRF & Corporate Intranet Opt-In

Every navigation, redirection, popup, subresource, `.webmcp` replay, and OOPIF surface (`newPage({ url })` — initialized with `Fetch.enable` before navigating, `goto()`, `click()`, `type({ submit: true })`, `press()`, `back()`, `forward()`, `reload()`, `followNewTabIfOpened()`, `runWebMcp()` / `runWebMcpFlow()`, and pre-socket CDP `Fetch.requestPaused` for `fetch`/`xhr`/`img`/`script`/`iframe` across main frame and attached OOPIF sessions) enforces `assertSafeNavigationUrlWithDns()` under a strict 4-tier Zero-Trust model:

- **Protocol allowlist**: strictly `http:` and `https:` only (blocks `file:`, `data:`, `javascript:`, `blob:`, `chrome:`, etc.), plus Chromium speculative TCP preconnect disabled (`network_prediction_options: 2`) for zero HTTP hits and zero TCP connections on blocked targets.
- **Tier 0 — Cloud IMDS, Reserved & Debugger Ports (PERMANENTLY BLOCKED, never relaxable)**: evaluated *before* any wildcard or intranet allowlist. Always blocks `169.254.0.0/16`, `100.100.100.200`, `0.0.0.0/8`, `224.0.0.0/4+`, `fe80::/10`, `fd00:ec2::254`, `::`, `metadata`, `metadata.google.internal`, `metadata.goog`, `instance-data`, `instance-data.ec2.internal`, `metadata.ec2.internal`, `metadata.azure.internal`, `metadata.nic.internal`, `metadata.tencentyun.com`, `metadata.*.internal`/`metadata.*.local`, all IPv4-mapped (`::ffff:*`), NAT64 (`64:ff9b::/96`), 6to4/Teredo, octal/hex/decimal, and trailing-dot encodings, as well as local debugger ports (`9222`, `9229`, and the live ephemeral `browser.cdpPort`) — including over WebSocket / WebTransport connections.
- **Tier 1 — Loopback (`127.0.0.0/8`, `::1`, `localhost`)**: blocked by default; unlocked *only* by explicit `allowLocalhost: true` (`--allow-localhost`), and **never** unlocked by `allowPrivateNetwork: true`. Cross-port loopback pivots and OOPIFs additionally require explicit `allowedLoopbackOrigins` opt-in (which never relaxes public-to-loopback pivots).
- **Tier 2 — Corporate Intranets (RFC-1918 `10/8`, `172.16/12`, `192.168/16`, ULA `fc00::/7`, `*.local`, `*.internal`)**: blocked by default; enterprise users opt in explicitly via least-privilege `allowedPrivateOrigins` (`--allow-private-origins <csv>` / `CYCLADE_ALLOWED_PRIVATE_ORIGINS`, accepting exact origins like `https://erp.corp:8443`, strict dot-boundary suffixes like `*.corp.local`, and narrow IPv4 CIDRs like `10.20.0.0/16` while rejecting broad/reserved CIDRs like `0.0.0.0/0`, `127.0.0.0/8`, `169.254.0.0/16`) or broad `allowPrivateNetwork: true` (`--allow-private-network` / `CYCLADE_ALLOW_PRIVATE_NETWORK=1`).
  - **Public → Private Anti-Pivot & DNS Rebinding Defense**: even when `allowPrivateNetwork: true` or `allowedPrivateOrigins` is active, a public internet page (`https://external.example`) **cannot** navigate, redirect, or open HTTP/WebSocket subresources on private intranet targets (`http://10.0.1.5`). Mixed public + private/loopback DNS responses and DNS timeouts fail closed, public TTL caching is capped at `<= 5s`, and public (`DNS_PUBLIC_SAFE_CACHE`) vs. private (`DNS_PRIVATE_HOST_CACHE`) DNS caches are strictly segregated.
- **Tier 3 — Public Internet + Per-Context Self-Signed Corporate TLS & `HTTP_PROXY` Safety**:
  - Internal corporate CAs / self-signed certificates opt in explicitly via `ignoreHTTPSErrors: true` (`--ignore-https-errors` / `CYCLADE_IGNORE_HTTPS_ERRORS=1`), wired via per-context `Security.setIgnoreCertificateErrors({ ignore })` across `newPage()` (auto-isolated when overriding a strict browser), `newContext()`, `browser.attachPopup()` popups, `connectPage()`, and OOPIF auto-attach, and inherited automatically by `.webmcp` replays via `page.getNavigationSecurityPolicy()`.
  - Local CDP WebSocket transport (`agent: false`) and loopback `/json/list` discovery (`node:http`) bypass corporate `HTTP_PROXY`/`HTTPS_PROXY` so outbound enterprise proxies never break local browser control.
- **Secret tainting & bounded MCP diagnostics**: native password inputs and `{ sensitive: true }` fields automatically pass `[REDACTED]` to `onBeforeAction` hooks and taint-mask (`•••`) DOM echoes in `Cyclade-1D`, MCP `console()`, and bounded MCP `network()` (including URL query strings, `url_contains`, `max_body_chars`, `24 KB` total cap).
- **Browser sandbox & process hygiene**: zero `clipboardReadWrite` permission grants, isolated `CycladeContext` download directories, automatic `about:blank` reset on blocked post-action navigations, process-group Chrome teardown (`taskkill /PID <pid> /T /F` on Windows; PowerShell `Get-CimInstance Win32_Process` in `cyclade clean` — zero `wmic`), bounded cache sizes, and NTFS `EBUSY`-resilient temp-profile cleanup.

---

## 4. Peek Window & Supply-Chain Hardening

- **Peek / Commit Gate Window (`packages/mcp-server/peek-window.mjs`)**: 256-bit CSPRNG one-time token written to a `0o600` bootstrap HTML inside a `0o700` temp directory (never passed in Chrome `--app=` CLI args or URL query strings), exchanged via `POST /auth` for an `HttpOnly; SameSite=Strict` cookie and immediately deleted; isolated `--user-data-dir` spawned in its own process group; strict WebSocket `Origin` + `crypto.timingSafeEqual` cookie check; per-response nonce CSP + `X-Frame-Options: DENY`; `{ type: "done" }` ignored in `commit_gate` mode; `AbortSignal` teardown.
- **Model Supply-Chain (`packages/mcp-server/model-pull.mjs` & `packages/engine/src/brain/cyclade1.ts`)**: `cyclade pull` and `Cyclade1OnnxEngine.load()` **fail closed** on SHA-256 verification (against sibling `manifest.json`, explicit `expectedSha256`, the pinned canonical `Cyclade-1` v1.0.0 SHA-256 digest, and `potion101_vocab.json` when listed in `manifest.json` — rejecting missing, corrupt, or forged manifests unless `verifyIntegrity: false` is explicitly passed), restrict `HF_TOKEN` strictly to `https://` official Hugging Face hosts (`huggingface.co`, `*.huggingface.co`, `*.hf.co`), validate relative paths against traversal, and write atomically (`0o644`).
- **`.webmcp` Healing Guard**: MCP `webmcp_heal` validates `SAFE_SITE_ID_RE`, rejects CSS/JS/secrets, never mutates `.webmcp` files, blocks unsigned patches when `--trusted-webmcp-keys` is active, and refuses to re-anchor a non-commit step onto any element that triggers `evaluateEffectiveCommitGuard`.

For vulnerability reporting, see root [SECURITY.md](../SECURITY.md).
