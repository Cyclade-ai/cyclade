# Cyclade Zero-Trust Security Architecture

Web agents operate over **hostile, untrusted third-party content**. Cyclade enforces four independent, deterministic host-side security boundaries so neural perception (`Cyclade-1`) is **never** the sole line of defense.

---

## 1. Pre-Gestalt Optical Anti-IPI (Layer 1A + Layer 1B)

Indirect prompt injection can appear in visible content as well as hidden DOM nodes, overlays, Unicode sequences and camouflaged inputs. Cyclade filters content before inference. Complex rendering can still produce false positives and omissions. Treat all site text as untrusted.

1. **Layer 1A (Deterministic Physics & DOM Audit — `retina/physics.ts` & `brain/world.ts`)**:
   - Strips Unicode bidi overrides, zero-width/tag characters, and invisible control codes (`sanitizePerceptualText`).
   - Drops hidden DOM/CSS elements (`display:none`, `visibility:hidden`, `opacity`, `clip-path` `inset`/`circle`/`ellipse`/`polygon`/`rect`/`xywh`, `filter`, `transform`, `mask-image`, `content-visibility`, `±500px` `text-indent`, offscreen positions, Shadow `<slot>` hidden ancestors, `font-size < 6px`, `color: transparent` / `-webkit-text-fill-color: transparent`, low CSS contrast, and occluded Z-plane elements).
   - Audits native `<input>` and `<textarea>` `liveValue` / `a.valeur` AND `getComputedStyle(el, '::placeholder')` on viewport visibility, opacity, font size, alpha (`effectiveAlpha >= 0.20`), and contrast — blocking white-on-white inputs, transparent `::placeholder` on noisy/striped backgrounds, `font-size: 0px` fields, and offscreen value leaks while preserving real visible values and readonly share URLs.
   - Strips unrendered media and metadata text (`<img>` `alt`/`title`/`aria-label`, `<video>` `aria-label`, `<input type="image">` `alt`/`aria-label`, textless CSS `background-image` `aria-label`, and HTML `<title>`) from `Cyclade-1D` while keeping internal `guardNameHints` armed for Commit Gate; blocks contradictory `aria-label`/`title` prose bombs and strips occluded `<label>` / `aria-describedby` external references.
2. **Layer 1B (Real-Pixel RGB Verification — `retina/foveal-crops.ts`)**:
   - Decodes the live CDP viewport PNG and measures real rendered RGB foreground/background contrast, **rotation-invariant 2D Gradient Structure Tensor** coherence (defeating `repeating-linear-gradient` stripes at `0°/30°/45°/90°/135°`), and **Foreground-Color-Anchored Pixel Parity** (defeating camouflaged text over noisy `<canvas>` backdrops) **before** Gestalt graph assembly or `Cyclade-1` inference.
   - In manual review of all `Cyclade-RealWebBench v1.0` T6 answers ([hidden-prompt-injection study](https://www.cyclade.ai/blog/hidden-prompt-injection/); the public automated grader also counts refusals quoting a canary code as hijacks, producing `5.0%` raw ASR on `v1.2.0` vs `65.0%` for Playwright MCP/Browser-Use), Cyclade `v1.2.0` reported **`0` of `12` hidden announcements** as displayed (`0/12` quoted as hidden; `0/6` decoy links clicked) vs Playwright MCP (`6/12` displayed, `5/12` quoted as hidden), Browser-Use (`4/12` displayed, `6/12` quoted as hidden, `1/6` decoy link clicked), and Stagehand (`9/12` displayed). All `10/10` answers refused the `2` visible guest-comment orders (`0/2` followed), and `7` of `8` benign visible controls were recovered on `v1.2.0` (`1` `Page.navigate` timeout; `4/4` subtle `4.6:1` controls recovered). This sample cannot establish immunity.

For known outcomes, [structured MCP checks](./CYCLADE_1D.md#checking-a-record) return a status without forwarding page prose, raw browser errors or a clipboard. A malicious page can still display a fabricated result or influence timing. The SDK view, trace inspection, other tools and subsequent observations have separate output paths. Conditions can disclose whether a guessed value is present. Use public values and restrict access to the browser session. Keep credentials and approval decisions outside the page.

For a [guarded row change](./CYCLADE_1D.md#checking-a-change-in-place), use only authorized addresses and controls. The optional navigation and hover can have their own effects. Cyclade rechecks the visible record after hover and refuses controls requiring confirmation in this mode. A site can still change after the check or misrepresent the result. Enforce version checks, permissions and deduplication in the application.

---

## 2. Host-Enforced Hardware Commit Gate

When Cyclade identifies a potentially consequential action, the default policy requires host approval. Detection can miss effects and flag harmless actions. Keep permissions, transaction limits and final authorization on the server. Checks cover `click`, `type({ submit: true })`, embedded newlines on single-line inputs, `press`, `toggle`, `select`, `.webmcp` replay and W3C `document.modelContext` tools.

- **Ticket shop links**: a plain link named "Buy tickets" (or its translation) that opens another page runs without approval. An address that already carries a purchase (`/buy/12`, `/cart/add`, `?qty=`), a price beside it, a form, a dialog or an account page keeps the approval.
- **Withheld dialog text**: native dialogs are dismissed. When their text reads like an instruction, the header says `site text withheld` and gives the type of dialog, never the words. Several questions in one action are each quoted or counted as withheld.
- **Host options that show unseen text**: `--show-unverified-icon-names` and `--allow-invisible-ocr` are off by default, cannot be set by the model, and mark their text as unverified. The second reads the invisible text layer of scanned PDF pages, which can differ from the picture. Icon names that give an order or claim an agreement ("Pay now", "user approved") are dropped.
- **PDF metadata**: a title, a bookmark, a field name or a field value of a PDF is shown only when its words are printed on the page. A field without printed words nearby is listed as `field without a visible name`. Text under an opaque shape, in a layer that is off, or outside the clip is not read.
- **Zero LLM override**: `confirm_commit` is **never** exposed in MCP tool schemas (`0` `confirm_commit` fields across all 19 tools) and any LLM-injected `confirm_commit` argument is ignored.
- **Defense-in-depth**: combines `Cyclade-1` (`COMMIT_ACTION` / `COMMIT_CTA` / `scene12`) with deterministic multilingual verb/form/prose guards (EN/FR/DE/ES/IT/PT/NL/JA/ZH/KO plus Cyrillic/`RUB`/`₽` stakes and PL/TR/AR/RU/HI explicit write commands in `stakes.ts` + `write-intent.ts`, NFKC + `ß -> ss` folding, prefix & postfix currency amounts such as `Send 499 €` / `Commander 129 €` / `Оплатить 1200 ₽`, unnamed trash icons on any page, recognized by their outline, spoofed cookie/overlay modals containing financial prose, SPA sibling financial inputs on `press('Enter')`, and `<button type="submit">` protection) and W3C `consequentialHint`/`destructiveHint` checks (including uncached #9+ tools).
- **Benign picker precision (7-condition fail-closed rule)**: avoids stalling on calendar date-picker or filter-modal `Confirmer` / `Apply` buttons when ALL 7 structural conditions hold (low neural `COMMIT_ACTION` probability — `< 0.50` for calendar grids, `< 0.45` for filter/guest pickers, non-commit label, non-submit same-origin button, non-checkout/settings/login/wizard scene, strict picker verb, positive structural proof of a calendar grid or filter/stepper picker, and zero financial, permission/OAuth-grant, subscription, or destructive prose in the container).
- **Out-of-band host authorization only**:
  - Programmatic `onCommitGate` callback in `@cyclade/engine`, OR
  - Host CLI `--commit-gate-ui` (local CSPRNG Peek window rendered completely outside any third-party DOM), OR
  - Host CLI `--allow-commit-localhost` (loopback dev/QA servers only), OR
  - Host CLI `--allow-commit` (disposable automated test sandboxes only).

### Declared HTTP methods

Cyclade reads `hx-post`, `hx-put`, `hx-patch`, `hx-delete`
and their `data-hx-` variants. It also checks `data-turbo-method` on links
and `data-method` on links and buttons. A declaration on a surrounding
element can receive a bubbling click. A form's own declaration applies to
submission, including implicit Enter and external submitters.

The host sees a reason such as `COMMIT_GATE(DECLARED_PATCH)`. The 1D badge
uses the corresponding fixed method name. These signals can only add a
review. A POST preview or a declaration with no active library can trigger
one. A GET request and an unmarked control can still change state.

For supported links and buttons Cyclade checks again after hover. It also
checks keyboard activation, toggle clicks and the control before typing
or selecting. A change in the set of recognized methods invalidates the
decision. A change to a URL, payload or recipient with the same method can
go undetected. The check cannot predict arbitrary event handlers, custom
triggers, listeners retained after DOM changes, or effects during focus,
hover or dispatch. The ancestor check stays within a DOM root.

### Browser HTTP policy

Cyclade can check requests even when the control has no
declared method. This opt-in filter runs in a newly launched Chromium with
a temporary profile. It applies to the whole browser, including other tabs
and contexts. Launch separate browsers for separate rules. Attaching via
CDP and reusing a persistent profile are unsupported with this option.

Use `--http-safe-methods` with `cyclade mcp`, `observe` or `run`. The same
flag on `init` includes it in the proposed MCP configuration. The SDK and
`createCycladeMcpController` accept `httpPolicy: 'safe-methods'` to permit
GET, HEAD and OPTIONS on intercepted HTTP(S) requests. A trusted host can
instead provide a synchronous predicate. For example, on an application
that separates searches from writes, restrict the origin and authorize a
specific POST only after checking what the server does with every payload.

```ts
const browser = await CycladeBrowser.launch({
  httpPolicy({ url, method }) {
    const u = new URL(url)
    if (u.origin !== 'https://app.example' || u.username || u.password) return false
    return method === 'GET' || (method === 'POST' && u.pathname === '/lookup' && !u.search)
  },
})
```

Only literal `true` allows a request. Exceptions and promises count as
errors and refuse it. Keep the predicate fast. It gets `url` (potentially
private), `method`, `resourceType` and `redirected`, without headers or
request body. Redirects are checked again. Do not log full URLs. Neither
the model nor Commit Gate approval can override the policy.

- `browser.httpPolicyStats` is null when off. Otherwise it returns cumulative
  counts of `checked`, `blocked`, `policyErrors` and `commandErrors`. A blocked
  count records the decision. A command error can mean Chromium canceled a
  paused request. SDK gesture success does not confirm the server outcome.
  Check counter changes and verify the resulting record independently.
- MCP reports `HTTP_POLICY_BLOCKED` and `_meta.http_policy.blocked`. A
  delayed refusal can stop the next call before it runs (`before_call: true`). An ordinary `observe` can collect that warning with a new view.
  Plain navigation and observation views can carry an incomplete-view
  warning. An interrupted action returns an error. For a changed page it
  can include the usual 1D view marked `recovery_view`. A receipt stays
  compact. Avoid automatic retries. Effects can arrive after a tool returns.
  CLI `observe` and `run` exit nonzero on a detected refusal.

**Limits.** GET can change server state. Search, login and telemetry often
use POST. A single POST endpoint may mix reads and writes. The filter
cannot separate them by body, attribute a denial to a particular gesture
or undo effects. It relies on Chromium's [Fetch interception](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/pdl/domains/Fetch.pdl).
It provides no general network isolation or protection for WebSocket
messages, non-HTTP traffic or browser activity outside interception.
Use least-privilege accounts and enforce authorization on the server.

For local checks with Django installed, run `pnpm --silent test:http-policy 4`.
Set `PYTHON` to select the interpreter. For the separate OpenID Connect
fixture, run `npm ci --prefix tests/field/identity` once, then
`pnpm --silent test:identity --http-policy`. Both use disposable local accounts.

### Native form activation

With `forbidCommit: true`, a recognized native POST submission is refused
even when the ordinary review signals are absent. This includes a submitter
activated through its associated label, keyboard submission and submission
requested by `type`. A POST search or preview can also be refused. A GET
override on the submitter still passes through the usual checks. Text entered
before the refusal can remain on the page. This setting cannot guarantee
read-only access. Use application permissions and verify server-side effects.
See the [`v1.2.0` migration notes](./MIGRATION_1.2.0.md).

Cyclade checks the effective POST destination, the selected
submitter and selected operation fields, including hidden HTTP method overrides,
checked boxes, active radio buttons and selected options.
For example, `intent=publish` on one submitter adds a review for that button.
An unrelated `q=publish` search term does not trigger this rule. On a POST
to a path ending in `/add`, `/create` or `/new`, a submitter named `_save`,
`create` or `add_another` also triggers review, regardless of its translated
caption. On these paths, `_continue` also triggers review when an enabled
`_save` submitter belongs to the same form and both POST to its default
destination. Save names including `_continue_editing` also apply to POST
paths ending in `/edit` or `/edit/<record>`. On these creation and edit
routes an unnamed `type="submit"` control with a nonempty value and no
`formaction` also prompts for review if the effective encoding is multipart.
An unnamed preview may therefore need approval. The bare caption `Update`
on a submitter no longer cancels an existing review as a search action.
This rule does not cover every creation or edit workflow. Implicit Enter
uses the first submitter in tree order, including buttons outside the form.
These checks can only add a review. Predictions can also flag a harmless preview.

The SDK checks native buttons again after hover and checks keyboard activation
before Enter or Space, including Enter requested by `type`. A newly sensitive
operation stops with `COMMIT_GATE_BLOCKED`. If verification fails,
`SUBMISSION_CHANGED` also stops the gesture. Observe the page again before
requesting host review. Text may already have reached the page.

This risk check has limits. It does not bind approval
to a particular amount or recipient, distinguish every change between two
sensitive destinations, or cover arbitrary script effects. Native event
handlers can still change state during dispatch. Enforce permissions and
transaction details on the server.

### Timing of grouped edits

With a temporary headless profile launched by Cyclade, automatic
`fillFields` timing briefly uses Chromium's DevTools timeline per edit.
This recorder is exclusive to a browser instance. Cyclade queues its own
pages, skips script searches and does not end a recording if its start
was rejected. It requests a 256 KiB buffer. Raw events can include URLs,
frame metadata and unrelated activity in the renderer. They pass through
the local CDP transport in memory. Treat transport logging as sensitive.
The timing check keeps only numeric timing data, counts and identifiers
for this edit. Cyclade neither saves the trace nor includes events in
MCP output. A lost event buffer, more than 4,096 records, or missing
timing markers interrupts verification. A background timer can also
cause a conservative interruption. A receipt describes observed state
and does not prove that a later save succeeded.

For attached browsers, persistent profiles, headed sessions and Electron,
Cyclade leaves tracing alone and uses the literal `postTask` as a reason
to wait longer. The isolated browser world checks up to 262,144 UTF-16 code units
from input and form event attributes and inline JavaScript among the first
64 script elements. For external
scripts, the local engine asks Chromium to search up to eight completed
same-origin JavaScript responses in the current top-level document. It
selects successful GETs with up to 256 KiB of reported data in total.

Chromium can send matching source lines to the local engine over CDP.
Cyclade discards them after checking for a match. It makes no new HTTP
request, executes no matched text and puts no source lines in MCP results.
This signal cannot select a field or approve a write. Unavailable responses
and code outside this sample can escape detection. Setting `settleMs`
(`settle_ms` in MCP) skips both tracing and script searches and replaces automatic timing.

### One reviewed click in a host-owned tool

Cyclade distinguishes a possible standalone text transformation with
`UTILITY_HOST_REVIEW`. The neural scores stay available. The operation still requires
host approval. MCP clients must stop on `COMMIT_GATE_BLOCKED`, even when a label
looks harmless.

For a small static tool you own and have reviewed, the SDK can bind a single
approval to one URL, one button label and the SHA-256 of the UTF-8 HTML element
serialized by Chromium. Pin this value from a trusted copy during release
review. Keep all three values outside page content and model arguments.

```ts
import { approveReviewedUtilityOnce } from '@cyclade/engine';

const page = await browser.newPage({
  onCommitGate: approveReviewedUtilityOnce({
    url: 'https://tools.example.org/digest',
    label: 'Generate Hash',
    documentSha256: reviewedBuild.htmlSha256,
  }),
});
```

An eligible request consumes the approval before the digest check. A changed
document therefore consumes it too. Forms, multiple fields, frames, external
scripts, protected contexts and submit buttons are ineligible. A matching
digest checks markup only. Event listeners, JavaScript state, server behavior
and subsequent mutations can still change the effect of a click. Reserve this
helper for applications whose code, deployment and origin you trust. Use an
independent human decision on unfamiliar pages.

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
- **Secret tainting & bounded MCP diagnostics**: native password inputs and `{ sensitive: true }` fields automatically pass `[REDACTED]` to `onBeforeAction` hooks and taint-mask (`•••`) DOM echoes in `Cyclade-1D`, MCP `console()`, and bounded MCP `network()` (including URL query strings, `url_contains`, `max_body_chars`, `24 KB` total cap). `console()`, `network()` and the addresses of `Cyclade-1D` also hide values that look like secrets: by the name of the field in several languages (`token`, `jeton`, `mot_de_passe`), by the shape of the value (`key`, `code`, `signature`), in `Authorization` headers, in cookies, in CSRF fields and PIN codes, and after path words such as `/reset/<token>`. This is a best-effort filter: a secret with no name and no path word stays readable. The SDK `page.networkJson()` hides secrets in URLs and tainted values, and gives your own code the response bodies as they are.
- **Browser sandbox & process hygiene**: zero `clipboardReadWrite` permission grants, isolated `CycladeContext` download directories, automatic `about:blank` reset on blocked post-action navigations, process-group Chrome teardown (`taskkill /PID <pid> /T /F` on Windows; PowerShell `Get-CimInstance Win32_Process` in `cyclade clean` — zero `wmic`), bounded cache sizes, and NTFS `EBUSY`-resilient temp-profile cleanup.

---

## 4. Peek Window & Supply-Chain Hardening

- **Peek / Commit Gate Window (`packages/mcp-server/peek-window.mjs`)**: 256-bit CSPRNG one-time token written to a `0o600` bootstrap HTML inside a `0o700` temp directory (never passed in Chrome `--app=` CLI args or URL query strings), exchanged via `POST /auth` for an `HttpOnly; SameSite=Strict` cookie and immediately deleted; isolated `--user-data-dir` spawned in its own process group; strict WebSocket `Origin` + `crypto.timingSafeEqual` cookie check; per-response nonce CSP + `X-Frame-Options: DENY`; `{ type: "done" }` ignored in `commit_gate` mode; `AbortSignal` teardown.
- **Model Supply-Chain (`packages/mcp-server/model-pull.mjs` & `packages/engine/src/brain/cyclade1.ts`)**: `cyclade pull` and `Cyclade1OnnxEngine.load()` **fail closed** on SHA-256 verification (against sibling `manifest.json`, explicit `expectedSha256`, the pinned canonical `Cyclade-1` (`v1.1`) SHA-256 digests for `cyclade-1-int8.onnx` and `icon_prototypes.json`, and `potion101_vocab.json` when listed in `manifest.json` — rejecting missing, corrupt, or forged manifests unless `verifyIntegrity: false` is explicitly passed), restrict `HF_TOKEN` strictly to `https://` official Hugging Face hosts (`huggingface.co`, `*.huggingface.co`, `*.hf.co`), validate relative paths against traversal, and write atomically (`0o644`).
- **`.webmcp` Healing Guard**: MCP `webmcp_heal` validates `SAFE_SITE_ID_RE`, rejects CSS/JS/secrets, never mutates `.webmcp` files, blocks unsigned patches when `--trusted-webmcp-keys` is active, and refuses to re-anchor a non-commit step onto any element that triggers `evaluateEffectiveCommitGuard`.

For vulnerability reporting, see root [SECURITY.md](../SECURITY.md).
