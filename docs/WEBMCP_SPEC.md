# `.webmcp` v1 Specification & W3C `document.modelContext` Integration

`.webmcp` v1 is Cyclade's **100% declarative skill format** for turning live web workflows into deterministic, self-healing automations that replay at **zero LLM tokens** — with zero embedded JavaScript, zero brittle CSS/XPath selectors, and zero literal secrets.

Live JSON Schema (Draft 2020-12): [`https://www.cyclade.ai/schemas/webmcp-v1.json`](https://www.cyclade.ai/schemas/webmcp-v1.json).

---

## 1. Choosing the Right Authoring Pattern

Before compiling a trace, pick the simplest pattern that fits the site:

| Site Pattern | Recommended `.webmcp` Pattern | Why |
| :--- | :--- | :--- |
| Search, catalog, listing with query params (`?q=...`, `/search/...`) | **URL-template skill** (`entry.url: "https://site/search?q={{input.query}}"`, `dismiss_obstacles`, `extract`) | Skips brittle search-palette clicks, replays faster, zero anchor drift |
| Multi-step form, stateful ERP, autocomplete, calendar, login portal | **Trace-compiled skill** (`webmcp_compile` / `compileTraceToWebMcp`) with `sample_inputs` & `extract_filters` | Automatically strips cookie banners into non-fatal `dismiss_obstacles`, parameterizes inputs & dynamic options, captures `anchor128` embeddings |
| Website exposes W3C `document.modelContext` | **Speed 1A native fast-path** (`fastPaths.nativeWebMcp`) | Executes in ~150 ms directly through the site's structured tool contract under Commit Gate |
| Cross-site comparison, aggregation, or multi-portal pipeline | **Multi-site flow** (`kind: "flow"`) with `fanout`, `transform` (`CycladeExpr`), `forEach`, `gate`, and `permissions.dataFlow` | Parallel isolated tabs (`maxConcurrency <= 8`), pure zero-`eval` transforms, transitive DLP taint tracking |

---

## 2. Three-Speed Execution Model

| Speed | Mechanism | LLM Tokens | When Used |
| :--- | :--- | :---: | :--- |
| **Speed 1A (Native W3C WebMCP)** | Invokes the site's native W3C `document.modelContext` tool (`navigator.modelContext` kept strictly as legacy fallback) | `0` | Website exposes native WebMCP tools |
| **Speed 1B (Passive Read-Only API)** | Replays a read-only `GET` API contract declared in `fastPaths.amontApi` | `0` | Read-only data retrieval with an observed JSON route |
| **Speed 2 (`Anchor 128-D` + Dynamic Options)** | Resolves every step declaratively against live `Cyclade-1` `anchor128` structural embeddings, `role40`, `icon_align256`, sibling disambiguation, and `dynamic_option` targeting (`minScore` default `0.78`, `minMargin` default `0.15`; tunable per run) | `0` | Any website — survives CSS/DOM redesigns |
| **Speed 3 (Heal / LLM Fallback)** | Never guesses an ambiguous click; emits `status: "needs_heal"` with `healRequest` (`patchKey`, `topCandidates`) so an operator or agent repairs the anchor once via `webmcp_heal` / `registry.saveAnchorPatch()` into `~/.cyclade/overlays/<id>.patch.json` | Low | Structural redesign beyond confidence/margin threshold |

---

## 3. W3C WebMCP (Dec 2026) Alignment

Cyclade probes `document.modelContext` first (falling back to `navigator.modelContext` only when `document.modelContext` is absent) and enforces W3C Dec 2026 tool annotations everywhere (`callNativeWebMcp()` and `.webmcp` Speed 1A `executeWebMcpTool()`):

- **`readOnlyHint`**: informational hint; never allowed to suppress a Commit Gate when `consequentialHint` or `destructiveHint` is `true`.
- **`consequentialHint` / `destructiveHint`**: triggers the mandatory host-enforced **Hardware Commit Gate** (`CommitGateError` / `commit_gate_blocked`) across cached, dynamically registered post-`observe()`, and uncached (#9+) native tools.
- **`untrustedContentHint`**: propagates `untrustedContent: true` on tool results so downstream callers can isolate third-party data.

---

## 4. Declarative `kind: "site"` Schema

### Complete Example (URL-Template + Declarative Filtered Extraction)

```json
{
  "$schema": "https://www.cyclade.ai/schemas/webmcp-v1.json",
  "specVersion": "1.0",
  "kind": "site",
  "id": "com.github.repos",
  "version": "1.0.0",
  "title": "GitHub Repository Search",
  "origins": ["https://github.com"],
  "obstacles": { "autoDismiss": true, "prefer": "reject" },
  "tools": [
    {
      "name": "search_repos",
      "description": "Search GitHub repositories and return top repo names from MAIN_CONTENT",
      "annotations": {
        "readOnlyHint": true,
        "destructiveHint": false,
        "consequentialHint": false,
        "untrustedContentHint": true,
        "idempotentHint": true,
        "openWorldHint": false
      },
      "inputSchema": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "description": "Search keywords" }
        },
        "required": ["query"]
      },
      "entry": {
        "kind": "url",
        "url": "https://github.com/search?q={{input.query}}&type=repositories"
      },
      "steps": [
        { "id": "step_1_cookies", "kind": "dismiss_obstacles", "prefer": "reject" },
        { "id": "step_2_wait", "kind": "wait", "ms": 1500 },
        {
          "id": "step_3_extract",
          "kind": "extract",
          "fields": {
            "pageUrl": { "sources": [{ "kind": "page_meta", "metaKey": "url" }], "parseAs": "string" },
            "repos": {
              "sources": [
                {
                  "kind": "semantic",
                  "role40": "CARD_LINK",
                  "region": "MAIN_CONTENT",
                  "excludeRegions": ["TOP_BAR", "BOTTOM_BAR"],
                  "hrefContains": "/",
                  "minTextLength": 3,
                  "limit": 10,
                  "all": true
                }
              ],
              "parseAs": "array",
              "minItems": 1
            }
          }
        }
      ]
    }
  ]
}
```

> **Authoring tip:** After creating or editing a `.webmcp` file by hand, run `npx @cyclade/mcp skills seal <file.webmcp>` to compute and write the canonical 64-character `sha256:<hex>` `"integrity"` digest required by `WebMcpRegistry`, `skills validate`, and `run`.

### `SemanticAnchor` Fields

| Field | Type | Purpose |
| :--- | :--- | :--- |
| `label` | `string` *(required)* | Primary human label (supports `{{input.*}}` templates) |
| `role40` / `roleGroup` | `string` | Exact Cyclade-1 `role40` or compatible `roleGroup` family |
| `roleHint` / `inputKind` | `string` | Canonical control role (`button`, `textbox`, `combobox`, …) and input subtype (`search`, `email`, `date`, …) |
| `causalEffect` | `string` | Expected `causal8` outcome (`NAVIGATE`, `OPEN_OVERLAY`, `DISMISS_OVERLAY`, `COMMIT_ACTION`, …) |
| `aliases` | `string[]` | Accepted label synonyms / translations |
| `section` / `zoneHint` | `string` | Enclosing heading (`HEADS_GROUP`) and region (`top_bar`, `main`, `left_rail`, `right_rail`, `panel`, `overlay`, …) |
| `placeholderHint` | `string` | Observed input placeholder for sibling disambiguation (e.g., Origin vs Destination inputs) |
| `stableAttrHint` | `string` | Semantic HTML attribute hint (`autocomplete=email`, `name=q`; never hashed CSS classes) |
| `siblingIndex` / `siblingCount` | `number` | Reading-order ordinal among same-role peers in the same container (desktop & mobile invariant) |
| `matchMode` | `'semantic' \| 'dynamic_option' \| 'dynamic_text'` | Targeting mode — `dynamic_option` scopes to active autocomplete overlays/listboxes & excludes `<input>` controls when clicking dynamic suggestions like `{{input.destination}}` |
| `preferFirstMatch` | `boolean` | Deterministically picks the first reading-order match when multiple dynamic suggestions start with the query (e.g. `"Marseille Saint-Charles"` vs `"Marseille Blancarde"`) |
| `relativeTo` | `object` | Relational constraint (`SAME_ENTITY`, `LABELS_CONTROL`, `HEADS_GROUP`, `CONTROLS_TARGET`) with `containsText` or `containsDynamic` |
| `anchor128` / `iconAlign256` | `number[]` | L2-normalized 128-D structural embedding / 256-D visual icon embedding |

### Site Step Kinds

| `kind` | Key Fields | Behavior |
| :--- | :--- | :--- |
| `act` | `id`, `action` (`click` \| `fill` \| `select` \| `toggle` \| `press_enter` \| `press` \| `scroll` \| `back`), `anchor?`, `value?`, `optional?`, `commit?`, `expect?` | Atomic gesture. `optional: true` skips cleanly when absent (never fails replay). `action: "press"` sends `value` key (e.g. `"/"`, `"Escape"`). `action: "scroll"` replays recorded scroll gestures; `action: "back"` returns in browser history and re-verifies origin confinement. `expect` verifies `textContainsAny`, `urlMatches`, `notScene`, `noValidationErrors` after the step. |
| `navigate` | `id`, `url`, `expect?` | Same-origin multi-URL transition (`https://...` or `http://...`, supports `{{input.*}}`, forbids `{{secret:*}}` and zero JS/CSS). Strictly confined to the site document's `origins[]`. |
| `fill_form` | `id`, `fields[]`, `multiWave?`, `submit?`, `submitAnchor?`, `commit?`, `expect?` | Multi-field fill with optional dynamic field waves and Commit-Gate-guarded submit. |
| `extract` | `id`, `fields` (`sources[]`, `parseAs?`, `merge?` (`replace` \| `append`), `minItems?`, `required?`) | Ordered fallback extraction (`amont`, `semantic`, `page_meta`). Set `merge: "append"` to accumulate rows across paginated pages instead of overwriting. Emits honest `warnings[]` on empty/noisy/metric-hijack results; `required: true` fails closed when empty. |
| `wait` | `id`, `ms` | Bounded wait in milliseconds for async content. |
| `dismiss_obstacles` | `id`, `prefer?` (`reject` \| `close`), `anchor?` | Non-fatal cookie/CMP/modal dismissal guarded by `evaluateEffectiveCommitGuard` (never clicks Accept when `prefer: "reject"`). Also runs mid-chain when `obstacles.autoDismiss: true` (bounded to max 3 auto-dismissals per run). |

> **Long-chain ERP compiler & runtime hardening:**
> - **Trace cleanup & row parameterization:** `compileTraceToWebMcp()` automatically prunes failed validation-error retries (`validationErrorAppeared`), coalesces overridden fills on the same field, records/compiles `scroll`, `navigate`, and `back` actions, and parameterizes dynamic row CTAs (e.g. `"Inspect INV-1002"` → `{{input.invoice_id}}` with `relativeTo: { relation: "SAME_ENTITY" }`).
> - **Safety ceilings:** up to `MAX_SITE_STEPS = 100` steps per site tool, `MAX_FLOW_STEPS = 100` steps per flow, `MAX_FOREACH_DEPTH = 3`, and `MAX_FLOW_DYNAMIC_STEPS = 500` total dynamic iterations.
> - **Corporate intranet origins & policy inheritance:** `origins[]` uses strict `new URL()` validation accepting single-label intranet hosts (`http://erp:8080`, `https://intranet.corp.local`, `http://10.0.1.5:8080`, `http://[fd00::1]:8080`). `page.runWebMcp()` / `page.runWebMcpFlow()` inherit `allowPrivateNetwork`, `allowedPrivateOrigins`, `allowLocalhost`, `allowedLoopbackOrigins`, `blockedLoopbackPorts`, and `ignoreHTTPSErrors` from `page.getNavigationSecurityPolicy()`.
> - **Intentional SDK-only boundaries:** `page.upload()`, `page.waitForDownload()`, and `browser.attachPopup()` are intentionally **SDK-only** (declarative `.webmcp` never reads arbitrary local files from disk). If a recorded trace includes `page.upload()`, `compileTraceToWebMcp()` emits an explicit non-fatal warning in `warnings[]`; keep file I/O in a thin TypeScript wrapper around `page.runWebMcp()`.

### Declarative `ExtractSource` Filters (Zero JS, Zero CSS)

| Field | Applies To | Description |
| :--- | :--- | :--- |
| `kind` | All | `'amont'` (passive JSON API), `'semantic'` (`Cyclade-1` visible nodes), or `'page_meta'` (`url` \| `title` \| `scene`) |
| `amontField` | `amont` | Dot/bracket path inside captured JSON payloads (e.g. `collections[0].items` or `results.hotels`) |
| `role40` / `roleGroup` / `label` | `semantic` | Exact `role40` (preferred for collections like `CARD_LINK`), compatible `roleGroup` (e.g. `ENTITY_METRIC`), or substring label match |
| `all` | `semantic` | Extract all matching visible nodes as an array |
| `region` / `excludeRegions` | `semantic` | Include/exclude `region8` zones (`MAIN_CONTENT` or `MAIN` alias for `MAIN_STAGE`, `TOP_BAR`, `LEFT_RAIL`, `RIGHT_RAIL`, `BOTTOM_BAR`, `OVERLAY`, `POPOVER`, `PANEL`) |
| `textContains` / `excludeTextContains` | `semantic` | Substring include/exclude filter (`textContains` supports `{{input.*}}`; `excludeTextContains` accepts a string or `string[]`) |
| `textPattern` | `semantic` | ReDoS-safe regex filter (max 128 chars; zero nested quantifiers, backreferences, or lookbehinds) |
| `hrefContains` / `hrefPattern` | `semantic` | Filter links by destination URL substring or ReDoS-safe regex |
| `minTextLength` | `semantic` | Drop short icon/badge fragments (e.g. `minTextLength: 3`) |
| `limit` / `maxItems` | `semantic` | Cap returned array length (e.g. top `10` results) |
| `extract` | `semantic` | `'text'` (default), `'href'`, `'value'`, or `'entity'` (`{ text, href?, role40, region8 }`) |

> **Anti-hijack guarantee**: `valueOf` edges are strictly restricted to label-key nodes (`FIELD_LABEL` / `TABLE_HEADER`) and NEVER overwrite `CARD_LINK`, `NAV_LINK`, `INLINE_LINK`, or `HEADING_*` primary text (preventing star-count / metric hijacking).

---

## 5. Complete `Cyclade-1` Vocabulary (`role40`, `roleGroup`, `region8`)

### All 40 `role40` Values (`CYCLADE1_ROLE40_NAMES`)

| Category | Exact `role40` Values |
| :--- | :--- |
| **Content & Structure** | `NOISE`, `PROSE_BLOCK`, `HEADING_MAIN`, `HEADING_SECTION`, `TABLE_HEADER`, `TABLE_CELL`, `FIELD_LABEL` |
| **Metrics & Data** | `METRIC_VALUE`, `PRICE_VALUE`, `RATING_BADGE`, `RESULT_COUNTER` |
| **Navigation & Links** | `NAV_LINK`, `INLINE_LINK`, `BREADCRUMB`, `CARD_LINK`, `TAB`, `PAGINATION` |
| **Buttons & Actions** | `PRIMARY_CTA`, `COMMIT_CTA`, `ACTION_BUTTON`, `ICON_BUTTON`, `DISCLOSURE_TOGGLE`, `OBSTACLE_EXIT` |
| **Form Controls** | `SEARCH_INPUT`, `TEXT_INPUT`, `PASSWORD_INPUT`, `NUMERIC_CURRENCY_INPUT`, `DATE_TIME_INPUT`, `SELECT_DROPDOWN`, `COMBOBOX_ASYNC`, `CHECKBOX_SWITCH`, `RADIO_OPTION`, `RANGE_SLIDER`, `STEPPER_CONTROL`, `FILE_UPLOAD` |
| **Filters, Alerts & Media** | `FILTER_GROUP`, `FILTER_OPTION`, `ALERT_ERROR`, `MEDIA_HERO_PHOTO`, `MEDIA_AVATAR_LOGO` |

### `roleGroup` Compatibility Matrix (`ROLE_GROUP_COMPAT`)

- `FORM_FIELD`: `TEXT_INPUT`, `SEARCH_INPUT`, `PASSWORD_INPUT`, `NUMERIC_CURRENCY_INPUT`, `DATE_TIME_INPUT`, `SELECT_DROPDOWN`, `COMBOBOX_ASYNC`, `CHECKBOX_SWITCH`, `RADIO_OPTION`, `RANGE_SLIDER`, `STEPPER_CONTROL`, `FILE_UPLOAD`
- `ENTITY_METRIC`: `METRIC_VALUE`, `PRICE_VALUE`, `RATING_BADGE`, `RESULT_COUNTER`, `TABLE_CELL`
- `PRIMARY_CTA` / `COMMIT_CTA`: `PRIMARY_CTA`, `COMMIT_CTA`, `ACTION_BUTTON`
- `ACTION_BUTTON`: `ACTION_BUTTON`, `PRIMARY_CTA`, `COMMIT_CTA`, `ICON_BUTTON`, `DISCLOSURE_TOGGLE`
- `ICON_BUTTON`: `ICON_BUTTON`, `ACTION_BUTTON`, `OBSTACLE_EXIT`, `DISCLOSURE_TOGGLE`
- `DISCLOSURE_TOGGLE`: `DISCLOSURE_TOGGLE`, `ACTION_BUTTON`, `ICON_BUTTON`, `TAB`
- `TAB`: `TAB`, `NAV_LINK`, `ACTION_BUTTON`, `DISCLOSURE_TOGGLE`
- `SECONDARY_ACTION`: `ACTION_BUTTON`, `ICON_BUTTON`, `INLINE_LINK`, `DISCLOSURE_TOGGLE`, `TAB`
- `OBSTACLE_EXIT`: `OBSTACLE_EXIT`, `ACTION_BUTTON`, `ICON_BUTTON`
- `NAV_LINK`: `NAV_LINK`, `INLINE_LINK`, `BREADCRUMB`, `TAB`, `CARD_LINK`, `PAGINATION`
- `INLINE_LINK`: `INLINE_LINK`, `NAV_LINK`, `CARD_LINK`, `BREADCRUMB`, `TAB`
- `CARD_LINK`: in `act`: `CARD_LINK`, `NAV_LINK`, `INLINE_LINK`; **in `extract`: strictly `CARD_LINK` only** *(use `role40: "CARD_LINK"` + `region: "MAIN_CONTENT"` for result lists so nav links stay excluded!)*

### All 8 `region8` Values

`OVERLAY`, `POPOVER`, `TOP_BAR`, `LEFT_RAIL`, `MAIN_STAGE` *(aliases `MAIN_CONTENT`, `MAIN`)*, `RIGHT_RAIL`, `BOTTOM_BAR`, `PANEL`.

---

## 6. Multi-Site Flows (`kind: "flow"`) & `CycladeExpr`

Multi-site workflows orchestrate site skills via `uses` (resolved from `~/.cyclade/webmcp/`) or `bundledSites`:

- **`call`**: invoke `<alias>.<toolName>` with interpolated `args`.
- **`fanout`**: run read-only branches concurrently in isolated tabs (`maxConcurrency <= 8`, `readOnlyHint: true` required, `continueOnError?`). True parallel execution works in SDK (`createPage`), CLI (`cyclade run`), and MCP (`webmcp_run`, launched Chrome mode).
- **`transform`**: pure expression via `CycladeExpr` (zero `eval`, zero I/O, depth cap 32, prototype keys blocked).
- **`forEach`**: bounded loop (`over`, `as`, `maxItems <= 50`, `steps[]` canonical — legacy `do` alias tolerated).
- **`gate`**: explicit Commit Gate checkpoint (`summary`, `previewExpr` canonical — `preview` alias tolerated); respects `permissions.allowCommit`.
- **`when`**: optional `CycladeExpr` boolean guard on any flow step.
- **Transitive field-level DLP (`permissions.dataFlow`)**: tracks origin tainting across `call → fanout → transform → forEach → call` so relabeling `{ orderId: steps.bank.iban }` can never bypass `fields[]` whitelists.

### `CycladeExpr` Language Reference

| Feature | Syntax / Built-ins |
| :--- | :--- |
| **Scope & access** | `input.<k>`, `steps.<id>.<field>`, `<item>.<field>`, `arr[0]`, `xs.length` |
| **Operators (precedence)** | `\|\|`, `&&`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `contains`, `in`, `+`, `-`, `*`, `/`, `!expr` |
| **Literals** | Strings (`"..."` / `'...'`), numbers, `true`, `false`, `null`, arrays `[a, b]`, objects `{ k: expr }` |
| **Pure functions** | `count(xs)`, `sum(xs, field?)`, `min(xs, field?)`, `max(xs, field?)`, `coalesce(a, b, ...)`, `lower(s)`, `upper(s)`, `trim(s)` |
| **Pipelines (`\|`)** | `xs \| filter(x => x.price < 100) \| sortBy(x => x.price) \| map(x => x.title) \| unique() \| take(5) \| first() \| flatten()` |

---

## 7. Security Invariants Enforced on `.webmcp`

1. **No arbitrary code**: only declarative browser step primitives — zero `eval`, `new Function`, `<script>`, `javascript:`, CSS selectors, or XPath.
2. **Origin & secret isolation**: `{{secret:<alias>}}` placeholders resolve strictly from host `resolveSecret` **only** after verifying the live post-redirect page origin matches `origins[]` (across `entry`, `fastPaths`, and `steps`), and typed secret values are automatically taint-masked (`•••`) in `Cyclade-1D`, `console`, `network`, and traces.
3. **Fail-closed integrity, Ed25519 signing & registry safety**:
   - Strict `SAFE_SITE_ID_RE` validation blocks path traversal (`../`) and duplicate `id` collisions.
   - Ed25519-signed `.webmcp` files are **never** overwritten by `webmcp_compile`; `skills validate` checks Ed25519 structure even without keys and verifies cryptographic signatures when `--trusted-webmcp-keys <path|dir>` / `CYCLADE_TRUSTED_WEBMCP_KEYS` (comma-separated `.pub`/`.pem` file or directory paths) is active.
   - Existing unsigned `.webmcp` files cannot be overwritten from MCP without explicit host `--allow-webmcp-write`, and foreign origins cannot be merged into an existing site file.
   - `WebMcpRegistry.reload()`, `executeWebMcpTool()`, `executeWebMcpFlow()`, `cyclade skills validate`, `cyclade run`, and MCP `webmcp_run` **fail closed** when SHA-256 `integrity` is missing or tampered (seal hand-authored files with `cyclade skills seal <file.webmcp>` or opt out explicitly via `--allow-unsigned` / `verifyIntegrity: false`).
   - Speed 3 `.patch.json` overlays bind strictly to `targetId` and `targetIntegrity === doc.integrity`, refuse Commit-Gate anchor hijacking in `webmcp_heal`, and require a valid Ed25519 signature (`signWebMcpPatchOverlay()` / `cyclade skills sign`) whenever `trustedPublicKeys` are pinned.

See [`examples/03-webmcp-record-sign-replay.ts`](../examples/03-webmcp-record-sign-replay.ts) and [`docs/AGENT_PLAYBOOK.md`](./AGENT_PLAYBOOK.md) for complete end-to-end workflows.
