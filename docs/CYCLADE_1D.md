# Reading `Cyclade-1D` — Complete Symbol & Layout Guide

`Cyclade-1D` is the compact, deterministic, prompt-cache-stable 1D text representation emitted by `Retina` + `Cyclade-1` (`Lens`, Layer 3). Every browser action (`observe`, `goto`, `click`, `type`, `scroll`, `find`, `back`, `set_viewport`) returns a fresh `Cyclade-1D` view of the **currently visible viewport**.

Understanding every header, section, and badge prevents the most common human and AI mistakes.

---

## 1. Anatomy of a Real `Cyclade-1D` View

```text
# [SEARCH_RESULTS 0.94] "Search · cyclade" | https://github.com/search
# viewport: 1280x800 | scroll: 0–38% (0/2100px · 1.6 screens below) | today: 2026-12-14
# Δ t-1→t: page_changed (sim=0.41) | @6:FIELD_FILLED
# native_webmcp: search_repositories

## OVERLAY (blocking — 42 background elements hidden; dismiss first)
We use cookies to improve your experience.
[@0 btn "Reject all" | ✕DISMISS] · [@1 btn "Accept all"]

## TOP_BAR
[@6 search "Search" = "cyclade"] | [@2 "Product"] · [@3 "Pricing"]

## MAIN
### 142 results
[@14 "cyclade-ai/cyclade"] — AI-native local browser engine · 4.2k
[@18 btn "Place order — 49 €" | ⚡COMMIT]
[@21 btn "Continue" | disabled ← @19]
[@22 input "Email"* ph="you@company.com" | invalid:"Enter a valid email"]
[@23 input "API Key" = "•••"]
[@24 slider "Radius" = "20 km" (5..100)]

## LEFT_RAIL
[@30 checkbox "Verified" | checked] · [@31 checkbox "Remote" | unchecked]
(+12 more filters — use find("...") or scroll)

## BOTTOM_BAR
[@40 "Terms"] · [@41 "Privacy"] (+8 more)

# above_fold: [y=120] "Filters"
# below_fold: [y=920] "Next page" · [y=1640] "Footer"
```

---

## 2. Header Lines (`# ...`)

| Header | Meaning | How to Act on It |
| :--- | :--- | :--- |
| `# [SCENE12 conf] "Title" \| https://origin/path` | Neural `scene12` archetype + confidence, sanitized title, and query-stripped display URL (query strings/fragments stripped from header against steganographic IPI) | Useful orientation hint — **never** rely on `scene12` alone for mission-critical branching (non-standard pages like Wikipedia or `/pricing` may score `HOME_PORTAL`) |
| `# viewport: WxH \| scroll: A–B% (y/Hpx · N screens below) \| today: YYYY-MM-DD [\| LOADING]` | Current CSS viewport, scroll window, date, and optional `LOADING` indicator | Call `wait` **only** when `LOADING` or a spinner is active; use `scroll` when content is below the fold |
| `# Δ t-1→t: ...` | `CrossTimeMagno` temporal diff (`page_changed`, `same_page`, `sim=...`, changed `@id:DELTA8`, or `no_visible_change`) | If `no_visible_change` fires, your last action had no DOM effect — inspect disabled states, overlays, or validation errors instead of repeating the same click |
| `# anti_bot: blocked (<kind>: <reason>)` | Purely observational WAF / CAPTCHA / HTTP 403/429 challenge wall (`world.pageSignals.antiBot`, paired with `_meta.cyclade.anti_bot: true`) | **Stop immediately** and report the access wall to the user; never retry blindly or attempt CAPTCHA bypass |
| `# consent_wall` | Cookie/consent overlay detected (`world.pageSignals.consentWall`) | Dismiss via `✕DISMISS` or `press("Escape")` before interacting with `## MAIN` |
| `# copied_to_clipboard: "..."` | Emitted in MCP when a copy-to-clipboard action succeeded | Use the returned text directly instead of re-reading the page |
| `[BLOCKED: @id "..." is disabled ...]` | Returned by `click`/`type` when the target is disabled (often lists the prerequisite `@id` that unlocks it) | Interact with the prerequisite control (`disabled ← @id`) instead of retrying the blocked button |
| `# native_webmcp: tool1, tool2` | Site exposes native W3C `document.modelContext` tools | Can be invoked at Speed 1A (~150 ms, 0 LLM) via SDK `page.callNativeWebMcp()` or `.webmcp` `fastPaths.nativeWebMcp` |
| `# above_fold: [y=...] "..."` / `# below_fold: [y=...] "..."` | Off-screen salient landmarks ranked by `Cyclade-1` `reading_score` | Jump directly in 1 call with `scroll({ to_y: 920 })` instead of scrolling blindly page by page |

---

## 3. Layout Sections (`## ...`)

`Cyclade-1D` partitions visible elements into human spatial bands (combining `Cyclade-1` `region8` with 2D whitespace rivers):

1. **`## OVERLAY` / `## OVERLAY / POPOVER`**: Topmost `zPlane >= 1` modals, cookie banners, autocomplete dropdowns, and dialogs (ordered by highest z-index first). When marked `(blocking — N background elements hidden; dismiss first)`, dismiss it (`✕DISMISS` or `press("Escape")`) before interacting with `## MAIN`.
2. **`## TOP_BAR`**: Compact 1–2 line header navigation & top search controls.
3. **`## MAIN`**: Primary content in true 2D reading order (XY-Cut + 2D table detection + inline prose link splicing `[@47 REST]`).
4. **`## LEFT_RAIL` / `## RIGHT_RAIL`**: Sidebars and filter rails (preserves 100% of checked filters and folds long runs of unchecked checkboxes with `(+N more filters — use find("...") or scroll)`).
5. **`## BOTTOM_BAR`**: Compact footer links.

> **Budget priority**: When a huge page exceeds `maxChars` (default `12,000`), Cyclade drops `BOTTOM_BAR`, `RIGHT_RAIL`, and `LEFT_RAIL` *before* truncating `# header`, `## OVERLAY`, `## MAIN`, or `# below_fold`.

---

## 4. Element Tokens & Badges (`[@id ...]`)

### Crucial Rule: `@id` Handles Are Viewport-Scoped

Every `@id` (`@0`, `@14`, `@22`) is the index of that node in the **current** `CycladeWorld` snapshot. After scrolling, navigating, opening a modal, or resizing the viewport (`set_viewport`), `@id` numbers are reassigned. Always read `@id` from the **most recent** `Cyclade-1D` output (or target by visible label / `SemanticAnchor` in `.webmcp`).

### Control Kinds

| Syntax | Meaning | Primary Tool |
| :--- | :--- | :--- |
| `[@14 "Repo name"]` | Link (`<a>`) | `click("@14")` |
| `[@18 btn "Submit"]` | Button (`<button>`, `role="button"`) | `click("@18")` |
| `[@11 tab "Settings" \| selected]` | Tab control (`role="tab"`) | `click("@11")` |
| `[@6 search "Search" = "val"]` / `input` / `password` / `date` / `time` | Search, text/email, password (`•••`), or date/time input (`*` = required) | `type("@6", "text")` |
| `[@9 textarea "Notes"]` / `[@9 editor "Reply"]` | Multi-line textarea or rich `contenteditable` editor | `type("@9", "...")` |
| `[@8 select "Country" = "France"]` / `combobox` | Native `<select>` or async ARIA combobox (`COMBOBOX_ASYNC`) | `select("@8", "France")` or `type()` + click suggestion |
| `[@15 file "Upload PDF"]` | File upload input (`<input type="file">`) | SDK `page.upload("@15", path)` |
| `[@30 checkbox "Verified" \| checked]` / `radio` | Boolean checkbox, radio, or switch | `toggle("@30", true)` |
| `[@24 slider "Radius" = "20 km" (5..100)]` | Range slider with optional `(min..max)` bounds | `type("@24", "50")` |
| `[@7 icon:search]` | Textless icon button matched zero-shot via `icon_align256` | `click("@7")` |

### Status, Safety & Physics Badges (`| badge1 · badge2`)

| Badge | Meaning |
| :--- | :--- |
| `⚡COMMIT` | Action is guarded by the host **Hardware Commit Gate** (payment, order, deletion, OAuth grant). In MCP, clicking returns `[COMMIT_GATE_BLOCKED]` unless host enabled `--commit-gate-ui`, `--allow-commit-localhost` (on loopback), or `--allow-commit`. |
| `✕DISMISS` | Overlay close or cookie-reject button (`OBSTACLE_EXIT` / `DISMISS_OVERLAY`). |
| `◫OPEN` | Clicking opens a modal, dropdown, or search palette (`OPEN_OVERLAY`). |
| `disabled` / `disabled ← @19` | Control is disabled; if `← @19` is shown, filling/toggling `@19` unlocks it. |
| `→enables @21` / `→reveals @25` | Interacting with this control enables or reveals the referenced handle. |
| `invalid` / `invalid:"msg"` | Form validation error attached via `ERROR_OF_CONTROL` or DOM validity. |
| `checked` / `unchecked` / `selected` | Live boolean/selection state. |
| `expanded` / `collapsed` | Accordion, disclosure, or combobox open state. |
| `loading` | Control is busy / loading (`state12.loading`). |
| `Δ FIELD_FILLED` (etc.) | Temporal `delta8` transition since the previous turn (`FIELD_FILLED`, `VALUE_REFORMATTED`, `STATE_UNLOCKED`, `STATE_LOCKED`, `ERROR_APPEARED`, `ERROR_CLEARED`, `NODE_REVEALED`). |
| `oopif` / `closed-shadow` | Element lives inside a cross-origin iframe (OOPIF) or Closed Shadow DOM (handled transparently by Cyclade). |
| `= "•••"` | Password or `{ sensitive: true }` / `{{secret:*}}` field — value is taint-masked across `Cyclade-1D`, `console`, `network`, and traces. |

---

## 5. Runtime Telemetry (`_meta.cyclade`)

To preserve LLM prompt caching, volatile per-call timings are **never** printed inside `Cyclade-1D` text. Instead, MCP attaches `_meta.cyclade`:

```json
{
  "capture_ms": 42.15,
  "model_perception_ms": 10.86,
  "scene12": "SEARCH_RESULTS",
  "potion_loaded": true,
  "http_status": 200
}
```

Optional flag keys are emitted **only when triggered** (never as `false`):
- `anti_bot: true`, `anti_bot_kind`, `anti_bot_reason` — emitted alongside `# anti_bot: blocked (...)` whenever an access wall is detected (`[ACCESS_RESTRICTED]` is used only as a fallback when `# anti_bot:` is absent from the response text).
- `commit_gate_blocked: true` — emitted alongside `isError: true` when the Hardware Commit Gate halts an irreversible action.
