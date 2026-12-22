# Cyclade AI Agent & Developer Playbook

This playbook distills lessons from live field testing across complex production sites (Booking, SNCF Connect, GitHub, Amazon, Airbnb, Wikipedia, SPAs, and ERPs) so **both AI agents and human engineers** get reliable, low-token results on the first try.

---

If Cyclade is already connected, use its tools directly. For a new local installation, follow the [quick start](../README.md#quick-start). If you are automating setup, require `ready: true` from the JSON report. A preview never establishes readiness. Only register a client the user has selected.

## 1. The Golden Decision Tree

Always choose the simplest reliable mechanism:

1. **Does a verified `.webmcp` skill already exist for this site?**
   - Call `webmcp_list` first (zero browser launch, instant).
   - If a verified skill matches the task and permissions, call `webmcp_run`. Replay runs locally without a model call. The agent still processes tool arguments and results.
2. **Need a reusable skill on a site with URL query parameters (search, listings, filters)?**
   - **Use a URL template** when a public search URL is stable. A `.webmcp` skill with `entry.url: "https://site/search?q={{input.query}}"` and a filtered `extract` can avoid opening a search palette. Check the destination and results when the site changes.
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
- **Distinguish handles from labels.** Use `"@2"` for the third node in the current view. The SDK also accepts the number `2`. A string such as `"2"` targets an exact visible label, useful for calendars. For repeated labels, SDK callers can pass `{ strict: true }` to see the candidates and then choose a region or a zero-based `nth` in visual order.
  - On MCP `AMBIGUOUS_TARGET`, check the role, pane and row before choosing a current handle. Ask for clarification if the context cannot identify the intended control.
- **Check whether navigation made progress.** When `find` reports `No more matches`, change the query or pass `occurrence: 1` to restart. For scrolling, check the SDK's `moved` and `scrollScope` or MCP's `# scroll`. A stationary pane may be at its boundary even when the document can still scroll.
- **Check the response to each form action.** If the header reports `@6:ERROR_APPEARED` or `@6:ERROR_CHANGED`, inspect the current `@6` token for the message or reason. Correct the field using information the user supplied. A subsequent `STATE_UNLOCKED` means a control became available. Verify the actual outcome separately before reporting success.
  - `between_reads` flags a later update. Check the current outcome before retrying. `possible_STATE_UNLOCKED(remount)` means the application replaced a control. Verify the new handle, label and state before proceeding.
  - Check SDK `ok` or MCP `isError` first. A failed operation may already have changed the page. A rewritten input or an unverified editor value stops automatic Enter. Pass `text: ""` explicitly to clear a field.
  - For several visible public inputs, [edit a checked set](./CYCLADE_1D.md#editing-several-public-fields) using `type` with `fields`. Add `open` only for a trusted exact form URL when you know the record, labels and initial values. It loads a new document and may discard unsaved changes. Inspect the validation indices on the receipt. An interrupted edit can leave partial changes. Read fresh values before continuing.
  - Use the full option label or a unique value for `select`. An ambiguous match, a disabled option, or an unconfirmed selection can fail. A typed search query alone does not confirm the selection.
  - For uploads, target the file input, its label, or a widget containing or explicitly linked to one file input. A nearby unrelated button cannot stand in for the file control.
- **Corporate intranets & self-signed TLS:**
  - RFC-1918 / `*.local` / `*.internal` targets are blocked by default until the host opts in with `--allow-private-origins "https://erp.corp.local,10.20.0.0/16"` (recommended) or `--allow-private-network` (plus `--ignore-https-errors` for internal CAs). Remember that public pages can **never** pivot to private intranet hosts, and Tier 0 IMDS / loopback stay strictly isolated.
- **Stop immediately on `# anti_bot: blocked (...)`:**
  - Do **not** retry `goto` in a loop, reload repeatedly, or try to solve CAPTCHAs. Inform the user clearly that the site presented an anti-bot/WAF challenge.
- **Respect `⚡COMMIT` and `[COMMIT_GATE_BLOCKED]`:**
  - Report the blocked step and the observed state. A risk prediction may be wrong. Only the host can approve the gesture through `--commit-gate-ui` or `onCommitGate`. Never retry by changing the target, pressing Enter or supplying `confirm_commit: true`.
- **Use `network` for structured SPA data — with filters:**
  - Instead of scraping giant DOM lists, call `network({ url_contains: "/api/", limit: 5, max_body_chars: 4096 })` (or `errors_only: true` for QA debugging). Responses are automatically bounded (`<= 24 KB`) and secret-redacted.
- **Avoid redundant `observe()` calls:**
  - A successful browser action normally includes the updated `Cyclade-1D` view. With an object in `until`, MCP returns only a check result. Use `observe()` if you need current handles after a check or if a view has become stale.
  - For a known delayed result, pass `until` on the action, e.g. `click({"target":"@17","until":"Queue is ready"})`. Use the exact visible text of one element, without sensitive data. Use `wait({"until":"Queue is ready","ms":2000})` if the action already happened. Inspect the returned view. A timeout never authorizes another submission. See [waiting for visible results](./CYCLADE_1D.md#waiting-for-visible-results).
  - For a known record, [check the row and column together](./CYCLADE_1D.md#checking-a-record). For example, `click({"target":{"key":"Ref","row":"TK-1","column":"Action","value":"Inspect"},"until":{"cells":[{"key":"Ref","row":"TK-1","column":"Status","value":"Seen"}]}})`. An object in `until` requests a receipt only. If the record is ambiguous or has changed, stop and inspect before choosing any action.
  - If the initial status matters, [check a change in place](./CYCLADE_1D.md#checking-a-change-in-place). Put `"change":["Status","Open","Seen"]` inside the same target and omit `until`. Only use `target.open` for a known, authorized destination. Stop on a mismatch. Never use a plain click to bypass this check.
  - Missing and ambiguous targets can return a refreshed view inside the error. Use its current handles and verify the full row before choosing a target.
  - On a dense page, give `goto` a short `focus` such as `"Inspecter TK-4223"` to get the relevant row on the first read. `observe` also accepts `focus`. The optional MCP `max_chars` sets the 1D text budget. Verify the entire reference and its adjacent handle. The view can omit rows.
  - If you know the next field, request it [in the action reply](./CYCLADE_1D.md#focusing-the-reply-to-an-action). For example, `click({"target":"Check levels","until":"Stock checked","focus":"Store 179 level"})`. Verify the result and the current handle. Leave `focus` and `max_chars` out of object checks, checked row transitions and multi-field edits.
  - Use a decimal point for native number inputs. Inspect any validation error after typing. On failure check the current value and any autosave before taking another action.
- **Search inputs that change while typing**
  - For a known public search form, use separate actions from the start. Type with `submit: false` and observe again. Autocomplete can replace the original field. Check the focused input, the exact query and the intended search destination before one Enter. Verify the article or result afterwards. See the [SDK example](../examples/05-reactive-search.ts).
  - If a combined action already returned `SUBMISSION_CHANGED`, stop and inspect what happened. Never send Enter as a fallback for a refused action.
- **A label is present but its control has no visible handle**
  - Check scroll position and overlays. A larger text budget or `focus` cannot bring a control onto the screen. Scroll the relevant pane, observe again and require a visible handle with matching context. If identity is uncertain, stop. A matching name alone cannot authorize an action.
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
     - for repeated table controls, the intended identifier appears in [the row binding](./WEBMCP_SPEC.md#learning-and-repairing-a-table-action) of each relevant step,
     - every `inputSchema` parameter is actually referenced in `entry.url` or `steps[]`,
     - no literal secrets exist (`{{secret:*}}` only).
4. **Test-run with a *different* input (`webmcp_run`) & verify values:**
   - Replay with brand-new arguments (e.g., `origin: "Bordeaux"`, `destination: "Marseille"`).
   - Check `status`, `outputs`, `steps[]` scores/margins, and `warnings[]`. Verify the extracted strings are real target items — not empty arrays, menu chrome, or star counts!
5. **Heal drift cleanly (`webmcp_heal`), then seal or Ed25519 sign:**
   - Check the failed step and previous side effects. For `row_missing` or `row_ambiguous`, verify the requested reference and visible records. Never lower thresholds or patch a different row to force a result.
   - For a changed control, verify the record and action from a current view. With authorization, call `webmcp_heal({ site_id, patch_key, handle: "@14" })` using the exact `healRequest.patchKey` and current handle. Check `verifiedInView`. Confirm that required inputs remain dynamic and verify a different safe input before sharing the patch.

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
