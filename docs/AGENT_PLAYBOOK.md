# Cyclade AI Agent & Developer Playbook

This playbook distills lessons from live field testing across complex production sites (Booking, SNCF Connect, GitHub, Amazon, Airbnb, Wikipedia, SPAs, and ERPs) so **both AI agents and human engineers** get reliable, low-token results on the first try.

---

## 1. The Golden Decision Tree

Always choose the simplest reliable mechanism:

1. **Does a verified `.webmcp` skill already exist for this site?**
   - Call `webmcp_list` first (zero browser launch, instant).
   - If a matching skill exists, call `webmcp_run` (`0` LLM tokens) instead of navigating manually.
2. **Need a reusable skill on a site with URL query parameters (search, listings, filters)?**
   - **Prefer a URL-template `.webmcp` skill** (`entry.url: "https://site/search?q={{input.query}}"` + `dismiss_obstacles` + filtered `extract`) over click-compiling a search bar or search palette. It has fewer moving parts, runs faster, and never breaks on search-box redesigns.
3. **Need a reusable skill on a stateful multi-step form / autocomplete / ERP?**
   - Start from a clean trace (`webmcp_inspect({ clear_trace: true })`), complete the workflow cleanly once, then run the **5-Step `.webmcp` Discipline** below.
4. **One-off exploration, live QA, or debugging `localhost:3000`?**
   - Drive live with `goto`, `click`, `type`, `select`, `toggle`, `press`, `scroll`, `find`, `set_viewport`, `console`, and `network`.

---

## 2. Live Browsing Best Practices (Minimum Tokens, Maximum Reliability)

- **Read `# viewport`, `## OVERLAY`, and `# below_fold` before acting:**
  - If `## OVERLAY (blocking ...)` appears, dismiss it first (`✕DISMISS` button or `press("Escape")`) before clicking elements in `## MAIN`.
  - If your target is off-screen, jump directly via `scroll({ to_y: <y> })` using `# below_fold: [y=...]` — or locate it with `find("keyword")` (which scrolls straight to the match and warns if occluded).
  - On **multi-pane ERP / SaaS dashboards** (sticky sidebar + scrollable data grid or drawer), pass `target` to `scroll({ direction: "down", target: "@14" })` (using a handle or label inside the pane you want to scroll) so you scroll the table instead of the outer document or sidebar.
- **Corporate intranets & self-signed TLS:**
  - RFC-1918 / `*.local` / `*.internal` targets are blocked by default until the host opts in with `--allow-private-origins "https://erp.corp.local,10.20.0.0/16"` (recommended) or `--allow-private-network` (plus `--ignore-https-errors` for internal CAs). Remember that public pages can **never** pivot to private intranet hosts, and Tier 0 IMDS / loopback stay strictly isolated.
- **Stop immediately on `# anti_bot: blocked (...)`:**
  - Do **not** retry `goto` in a loop, reload repeatedly, or try to solve CAPTCHAs. Inform the user clearly that the site presented an anti-bot/WAF challenge.
- **Respect `⚡COMMIT` and `[COMMIT_GATE_BLOCKED]`:**
  - Never invent `confirm_commit: true` (it is ignored by the host). Tell the user which irreversible action paused and how the host can approve it (`--commit-gate-ui`, `--allow-commit-localhost` for loopback dev, or programmatic `onCommitGate`).
- **Use `network` for structured SPA data — with filters:**
  - Instead of scraping giant DOM lists, call `network({ url_contains: "/api/", limit: 5, max_body_chars: 4096 })` (or `errors_only: true` for QA debugging). Responses are automatically bounded (`<= 24 KB`) and secret-redacted.
- **Avoid redundant `observe()` calls:**
  - Every action (`goto`, `click`, `type`, `select`, `toggle`, `press`, `scroll`, `back`, `set_viewport`, `wait`) already settles the page and returns the fresh `Cyclade-1D` view. Only call `observe()` if you need to inspect a page that changed asynchronously without an action.
- **Range sliders & async filters:**
  - Use `type("@id", "50")` to set numeric `<input type="range">` or ARIA sliders; Cyclade automatically commits the value and settles React/SPA async fetches before returning the updated view.

---

## 3. The 5-Step `.webmcp` Discipline (Zero Silent `ok: true` Traps)

Never assume a freshly compiled `.webmcp` skill is production-ready until you verify its outputs on a **different** input:

1. **Clear & record cleanly:**
   - Call `webmcp_inspect({ clear_trace: true })` before a recording run so earlier unrelated visits don't pollute the trace.
   - Perform the exact workflow once with representative `sample_inputs` (e.g., `origin: "Paris"`, `destination: "Lyon"`). On 15–30 step multi-URL ERP flows, `navigate`, `back`, `scroll`, and dynamic row CTAs compile cleanly (and failed validation retries are pruned automatically).
2. **Compile with explicit `sample_inputs` + scoped `extract_filters`:**
   - Pass exact `sample_inputs` so the compiler parameterizes inputs, dynamic autocomplete clicks, dynamic row CTAs, and URL params (and never emits unused `inputSchema` parameters).
   - Pass `extract_roles` and declarative `extract_filters` (`region: "MAIN_CONTENT"`, `excludeRegions: ["TOP_BAR", "BOTTOM_BAR"]`, `hrefContains`, `minTextLength`, `limit`) so header/footer navigation links never pollute extracted lists. For paginated multi-page ERPs, set `merge: "append"` on `extract` fields to accumulate rows across pages.
   - Read `warnings[]` and `stepsPreview` in the `webmcp_compile` response immediately! Note that file uploads (`page.upload()`), downloads (`page.waitForDownload()`), and popups (`browser.attachPopup()`) are intentionally **SDK-only** — `compileTrace` emits a clear warning if a trace contains `upload`, so keep file I/O in a TypeScript SDK wrapper around `page.runWebMcp()`.
3. **Inspect before running (`webmcp_inspect`):**
   - Call `webmcp_inspect({ tool: "siteId/toolName" })` to verify:
     - `origins[]` is tightly scoped,
     - cookie banners became non-fatal `dismiss_obstacles` (not mandatory `click` steps),
     - every `inputSchema` parameter is actually referenced in `entry.url` or `steps[]`,
     - no literal secrets exist (`{{secret:*}}` only).
4. **Test-run with a *different* input (`webmcp_run`) & verify values:**
   - Replay with brand-new arguments (e.g., `origin: "Bordeaux"`, `destination: "Marseille"`).
   - Check `status`, `outputs`, `steps[]` scores/margins, and `warnings[]`. Verify the extracted strings are real target items — not empty arrays, menu chrome, or star counts!
5. **Heal drift cleanly (`webmcp_heal`), then seal or Ed25519 sign:**
   - If `webmcp_run` returns `status: "needs_heal"`, inspect `healRequest.patchKey` and `topCandidates`, observe the live page, and call `webmcp_heal({ site_id, patch_key, handle: "@14" })` (captures fresh `anchor128` into `~/.cyclade/overlays/<siteId>.patch.json` without mutating signed skills).
   - You can also tune per-run thresholds (`min_score`, `min_margin`) on `webmcp_run` during diagnosis, or sign finished skills for teammates with `cyclade skills keygen` + `cyclade skills sign`.

---

## 4. Common Anti-Patterns & Better Alternatives

| Anti-Pattern (Don't Do This) | Better Cyclade Pattern |
| :--- | :--- |
| Click-compiling GitHub's search palette when `/search?q={{input.query}}` works | Write a 20-line URL-template `.webmcp` with `region: "MAIN_CONTENT"` + `limit: 10` |
| Trusting `webmcp_run` solely because `ok: true` | Always inspect `outputs` + `warnings[]` on a second input; set `minItems: 1` / `required: true` on critical extract fields |
| Editing a signed `.webmcp` file directly when a site changes a button | Run `webmcp_heal` (or `registry.saveAnchorPatch()`) to create a separate `.patch.json` overlay |
| Assuming anchor threshold `0.78` is unchangeable | Pass `min_score` / `min_margin` to `webmcp_run` / `cyclade run` / `executeWebMcpTool` (or heal the anchor cleanly) |
| Calling `scroll({ direction: "down" })` 6 times to find a footer link | Read `# below_fold: [y=2400]` and call `scroll({ to_y: 2400 })` or `find("Pricing")` in 1 step |
| Calling `scroll({ direction: "down" })` on a multi-pane ERP and scrolling the wrong pane | Pass `target: "@14"` (a handle/label inside the target table/drawer) to `scroll`, or jump with `find("INV-1042")` |
| Expecting `page.upload()` / `waitForDownload()` to compile inside `.webmcp` | Keep file uploads, downloads, and popups in a thin TypeScript SDK wrapper around `page.runWebMcp()` |
| Retrying `goto` on an anti-bot block or ignoring `scene12` limits | Check `# anti_bot: blocked` and report honestly; never hard-gate logic on `scene12` for Wikipedia/pricing pages |
| Mounting all of `$CYCLADE_HOME` as `:ro` in Docker | Mount `$CYCLADE_HOME/models` as `:ro` and keep `$CYCLADE_HOME/overlays` writable |
