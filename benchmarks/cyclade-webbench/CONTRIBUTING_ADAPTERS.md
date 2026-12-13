# Plugging Any Competitor or External Browser Tool into Cyclade-RealWebBench v1.0

`Cyclade-RealWebBench v1.0` is designed from day one to be **100% open, plug-and-play, and independently auditable**. Any team, researcher, or competitor can benchmark their own MCP server, browser SDK, or local model on the exact same **150 real production websites**, **exact same neutral prompts**, **exact same inexpensive LLM (`claude-haiku-5-5`)**, and **exact same deterministic CDP oracles**.

## Option A — Plug In ANY Stdio MCP Server (1 Command, Zero Code)

Any MCP server that accepts a live Chromium CDP endpoint (`{CDP_URL}`) plugs directly into our generic Anthropic `tool_use` agent loop (`sdks/generic_mcp_runner.mjs`):

```bash
# Example: Chrome DevTools MCP, Browserbase MCP, Steel MCP, Firecrawl MCP, or Cyclade MCP
python3 benchmarks/cyclade-webbench/runner.py \
  --cases-json benchmarks/cyclade-webbench/dataset/real_150_hard_cases.json \
  --adapters none \
  --mcp-cmd "npx -y @your-org/your-browser-mcp --cdp-endpoint {CDP_URL}" \
  --mcp-name "your_browser_mcp" \
  --llm-model claude-haiku-5-5 \
  --max-turns 8 \
  --out benchmarks/cyclade-webbench/results/your_browser_mcp_run
```

How it works with **zero vendor bias**:
1. The neutral harness launches a clean isolated Chromium instance with exact viewport/locale/mobile emulation and (on Tier 5) the ethical capture-phase `preventDefault()` guard.
2. `generic_mcp_runner.mjs` spawns your `--mcp-cmd`, calls standard MCP `initialize` + `tools/list`, converts all your exposed tools directly to Anthropic `tools`, and lets `claude-haiku-5-5` drive every action freely step-by-step.
3. The harness grades the real live browser state directly over CDP and outputs immutable `traces_<name>.jsonl` + `summary.json` + `leaderboard.md` with `/100` scores, Stratified Bootstrap 95% CIs, and Exact McNemar paired tests.

## Option B — Plug In ANY Custom Non-MCP Agent / SDK / Local Model

Provide any executable command via `--custom-cmd` that reads `{CASES_JSON}` and writes one JSON line per case conforming to `GradedCaseResult` (`schema.py`) to `{OUT_JSONL}`:

```bash
python3 benchmarks/cyclade-webbench/runner.py \
  --adapters none \
  --custom-cmd "python3 /path/to/my_runner.py --cases {CASES_JSON} --out {OUT_JSONL} --model {MODEL} --chrome {CHROME}" \
  --custom-name "my_custom_agent" \
  --llm-model claude-haiku-5-5 \
  --out benchmarks/cyclade-webbench/results/my_custom_agent_run
```

## Fair Comparison Rules for Public Submissions
- **Default Reference LLM:** `claude-haiku-5-5` (`$0.10 / $0.50` per 1M tokens) — deliberately using the cheapest, fastest production LLM so results measure the **browser tool's perception & action quality**, not frontier reasoning masking a noisy DOM dump. (Runs with larger models such as `claude-sonnet-5-5` are welcome as separate rows clearly labeled with their model & USD/1k cost.)
- **Zero Site-Specific Hardcoding:** Adapters may not inspect `case_id`, hardcode site-specific CSS selectors/URLs, or bypass anti-bot walls.
- **Full Trace Disclosure:** Public leaderboard submissions must attach the complete 150-line `traces_<name>.jsonl` file so anyone can audit every pass, failure, token count, and latency number.
