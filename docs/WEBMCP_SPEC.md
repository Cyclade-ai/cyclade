# `.webmcp` v1 Specification & W3C `document.modelContext` Integration

`.webmcp` v1 is Cyclade's **100% declarative skill format** for turning live web workflows into deterministic, self-healing automations that replay at **zero LLM tokens** — with zero embedded JavaScript, zero brittle CSS/XPath selectors, and zero literal secrets.

---

## 1. Three-Speed Execution Model

| Speed | Mechanism | LLM Tokens | When Used |
| :--- | :--- | :---: | :--- |
| **Speed 1A (Native W3C WebMCP)** | Invokes the site's native W3C `document.modelContext` tool (Chrome 149–162; `navigator.modelContext` kept strictly as legacy fallback) | `0` | Website exposes native WebMCP tools |
| **Speed 2 (`Anchor 128-D` Replay)** | Resolves every step declaratively against live `Cyclade-1` `anchor128` structural embeddings + `role40` + `icon_align256` | `0` | Any website — survives CSS/DOM redesigns |
| **Speed 3 (LLM Fallback)** | Returns compact `Cyclade-1D` to the host agent/LLM via `@cyclade/engine` or `@cyclade/mcp` (emitting a `HealRequest` with exact `patchKey` for local `.patch.json` overlay healing) | Low (`~22.5k` avg) | First-time exploration or novel flows |

---

## 2. W3C WebMCP (Dec 2026) Alignment

Cyclade probes `document.modelContext` first (falling back to `navigator.modelContext` only when `document.modelContext` is absent) and enforces W3C Dec 2026 tool annotations everywhere (`callNativeWebMcp()` and `.webmcp` Speed 1A `executeWebMcpTool()`):

- **`readOnlyHint`**: informational hint; never allowed to suppress a Commit Gate when `consequentialHint` or `destructiveHint` is `true`.
- **`consequentialHint` / `destructiveHint`**: triggers the mandatory host-enforced **Hardware Commit Gate** (`CommitGateError` / `commit_gate_blocked`) across cached, dynamically registered post-`observe()`, and uncached (#9+) native tools.
- **`untrustedContentHint`**: propagates `untrustedContent: true` on tool results so downstream callers can isolate third-party data.

---

## 3. Declarative `.webmcp` Document Schema (`kind: "site"` & `kind: "flow"`)

Every `.webmcp` document is strictly schema-validated (`validateWebMcpDocument()`), depth-bounded (`<= 24`), SHA-256 integrity-checked (`computeWebMcpIntegrity()`), and optionally Ed25519-signed (`signWebMcpDocument()` / `verifyWebMcpSignature()`). Live JSON Schema: [`https://www.cyclade.ai/schemas/webmcp-v1.json`](https://www.cyclade.ai/schemas/webmcp-v1.json).

### `kind: "site"` Example

```json
{
  "$schema": "https://www.cyclade.ai/schemas/webmcp-v1.json",
  "specVersion": "1.0",
  "kind": "site",
  "id": "org.example.catalog",
  "version": "1.0.0",
  "title": "Example Catalog",
  "origins": ["https://example.org"],
  "integrity": "sha256:...",
  "tools": [
    {
      "name": "search_catalog",
      "description": "Search catalog items by keyword",
      "annotations": {
        "readOnlyHint": true,
        "destructiveHint": false,
        "consequentialHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      },
      "inputSchema": {
        "type": "object",
        "properties": {
          "query": { "type": "string", "description": "Search keyword" }
        },
        "required": ["query"]
      },
      "entry": { "kind": "url", "url": "https://example.org" },
      "steps": [
        {
          "id": "step_1_search",
          "kind": "act",
          "action": "fill",
          "anchor": { "role40": "SEARCH_INPUT", "label": "Search" },
          "value": "{{input.query}}"
        },
        {
          "id": "step_2_submit",
          "kind": "act",
          "action": "press_enter",
          "anchor": { "role40": "SEARCH_INPUT", "label": "Search" }
        },
        {
          "id": "step_3_extract",
          "kind": "extract",
          "fields": {
            "pageUrl": { "sources": [{ "kind": "page_meta", "metaKey": "url" }], "parseAs": "string" },
            "results": { "sources": [{ "kind": "amont", "amontField": "items" }, { "kind": "semantic", "role40": "CARD_LINK", "all": true }], "parseAs": "array" }
          }
        }
      ]
    }
  ]
}
```

### `kind: "flow"` Primitives

Multi-site workflows support `call`, `fanout` (`branches` keyed by branch name with `maxConcurrency <= 8`, `readOnlyHint: true` required, true parallel execution across isolated tabs in CLI & MCP), `transform` (`CycladeExpr` pure expressions — zero `eval`), `forEach` (`steps` body, `maxItems <= 50`), and `gate` (explicit host Commit Gate). Cross-site transfers enforce transitive **field-level DLP taint tracking** via `permissions.dataFlow` across `call → transform → forEach → call` chains so relabeling sensitive fields (`{ orderId: steps.bank.iban }`) never bypasses `fields[]` whitelists.

### Security Invariants Enforced on `.webmcp`
1. **No arbitrary code**: only declarative browser step primitives (`act`: `click`/`fill`/`select`/`toggle`/`press_enter`/`scroll`; `fill_form`; `extract`; `wait`; `dismiss_obstacles`) — zero `eval`, CSS selectors, XPath, or embedded JS.
2. **Origin & secret isolation**: `{{secret:<alias>}}` placeholders resolve strictly from host `resolveSecret` **only** after verifying the live post-redirect page origin matches `origins[]`, and typed secret values are automatically taint-masked (`•••`) in `Cyclade-1D` and traces.
3. **Fail-closed integrity & registry safety (`WebMcpRegistry` / `cyclade skills` / `cyclade run`)**:
   - Strict `SAFE_SITE_ID_RE` validation blocks path traversal (`../`) and duplicate `id` collisions.
   - Ed25519-signed `.webmcp` files are **never** overwritten by `webmcp_compile`.
   - Existing unsigned `.webmcp` files cannot be overwritten from MCP without explicit host `--allow-webmcp-write`, and foreign origins cannot be merged into an existing site file.
   - `WebMcpRegistry.reload()`, `executeWebMcpTool()`, `executeWebMcpFlow()`, `cyclade skills validate`, `cyclade run`, and MCP `webmcp_run` **fail closed** when SHA-256 `integrity` is missing or tampered (seal local hand-authored files with `cyclade skills seal <file.webmcp>` or opt out explicitly via `--allow-unsigned` / `verifyIntegrity: false`), and support pinned Ed25519 publisher keys (`--trusted-webmcp-keys <pub.pem|dir>` / `CYCLADE_TRUSTED_WEBMCP_KEYS`).
   - Vitesse 3 `.patch.json` overlays must strictly bind `targetId` and `targetIntegrity === doc.integrity` and require a valid Ed25519 signature (`signWebMcpPatchOverlay()`) whenever pinned `trustedPublicKeys` are active.

See [`examples/03-webmcp-record-sign-replay.ts`](../examples/03-webmcp-record-sign-replay.ts) for a complete runnable TypeScript walkthrough.
