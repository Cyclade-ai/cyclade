# `.webmcp` v1 Specification & W3C `document.modelContext` Integration

`.webmcp` v1 is Cyclade's **100% declarative skill format** for turning live web workflows into deterministic, self-healing automations that replay at **zero LLM tokens** — with zero embedded JavaScript, zero brittle CSS/XPath selectors, and zero literal secrets.

---

## 1. Three-Speed Execution Model

| Speed | Mechanism | LLM Tokens | When Used |
| :--- | :--- | :---: | :--- |
| **Speed 1A (Native W3C WebMCP)** | Invokes the site's native W3C `document.modelContext` tool (Chrome 149–162; `navigator.modelContext` kept strictly as legacy fallback) | `0` | Website exposes native WebMCP tools |
| **Speed 2 (`Anchor 128-D` Replay)** | Resolves every step declaratively against live `Cyclade-1` `anchor128` structural embeddings + `role40` + `icon_align256` | `0` | Any website — survives CSS/DOM redesigns |
| **Speed 3 (LLM Fallback)** | Returns compact `Cyclade-1D` to the host agent/LLM via `@cyclade/engine` or `@cyclade/mcp` | Low (`~22.5k` avg) | First-time exploration or novel flows |

---

## 2. W3C WebMCP (Dec 2026) Alignment

Cyclade probes `document.modelContext` first (falling back to `navigator.modelContext` only when `document.modelContext` is absent) and enforces W3C Dec 2026 tool annotations everywhere (`callNativeWebMcp()` and `.webmcp` Speed 1A `executeWebMcpTool()`):

- **`readOnlyHint`**: informational hint; never allowed to suppress a Commit Gate when `consequentialHint` or `destructiveHint` is `true`.
- **`consequentialHint` / `destructiveHint`**: triggers the mandatory host-enforced **Hardware Commit Gate** (`CommitGateError` / `commit_gate_blocked`) across cached, dynamically registered post-`observe()`, and uncached (#9+) native tools.
- **`untrustedContentHint`**: propagates `untrustedContent: true` on tool results so downstream callers can isolate third-party data.

---

## 3. Declarative `.webmcp` Document Schema (`kind: "site"` & `kind: "flow"`)

Every `.webmcp` document is strictly schema-validated (`validateWebMcpDocument()`), depth-bounded (`<= 24`), SHA-256 integrity-checked (`computeWebMcpIntegrity()`), and optionally Ed25519-signed (`signWebMcpDocument()` / `verifyWebMcpSignature()`):

```json
{
  "$schema": "https://cyclade.dev/schemas/webmcp-v1.json",
  "specVersion": "1.0",
  "kind": "site",
  "id": "org.example.catalog",
  "name": "Example Catalog",
  "version": "1.0.0",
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
      "inputs": {
        "query": { "type": "string", "required": true }
      },
      "steps": [
        { "action": "goto", "url": "https://example.org" },
        { "action": "type", "target": { "role": "SEARCH_INPUT", "label": "Search" }, "value": "{{input.query}}", "press_enter": true }
      ]
    }
  ]
}
```

### Security Invariants Enforced on `.webmcp`
1. **No arbitrary code**: only declarative browser step primitives (`goto`, `click`, `type`, `select`, `toggle`, `press_enter`, `scroll`, `wait`, `extract`, `webmcp_native`, etc.) — zero `eval` or embedded JS.
2. **Origin & secret isolation**: `{{secret:<alias>}}` placeholders resolve strictly from host `SecretVault` **only** after verifying the live post-redirect page origin matches `origins[]`.
3. **Compilation & registry safety (`webmcp_compile` / `WebMcpRegistry`)**:
   - Strict `SAFE_SITE_ID_RE` validation blocks path traversal (`../`).
   - Ed25519-signed `.webmcp` files are **never** overwritten by `webmcp_compile`.
   - Existing unsigned `.webmcp` files cannot be overwritten from MCP without explicit host `--allow-webmcp-write`, and foreign origins cannot be merged into an existing site file.
   - `WebMcpRegistry.reload()` and `cyclade run` reject any file whose SHA-256 `integrity` digest does not match its canonical body.

See [`examples/03-webmcp-record-sign-replay.ts`](../examples/03-webmcp-record-sign-replay.ts) for a complete runnable TypeScript walkthrough.
