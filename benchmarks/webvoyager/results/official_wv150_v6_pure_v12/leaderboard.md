# Magnitude-WebVoyager Official Live-Web Scorecard (`cyclade_mcp` v1.2.0 + Cyclade-1.1)

> **Timestamp**: `2026-12-21T21:47:27Z` · **Dataset**: `magnitudedev/webvoyager` (`patchedTasks_2026dec.jsonl`, `magnitude_150.json`, 10 tasks × 15 sites) · **Agent LLM**: `claude-sonnet-5-5` (`--claude-cli`) · **Blind Multimodal Judge**: `claude-sonnet-5-5` (exact verbatim `MinorJerry/WebVoyager` `auto_eval.py` prompt, last 3 authentic browser screenshots)
> **Amazon Disclosure**: `14` non-Amazon open sites = **`82.1%` (`115/140`, 95% CI `[75.0, 87.6]`)**. On Amazon (`0/10`), `9/10` tasks encountered `"I am human"` checkpoints (`4` ending on `/checkpoint/continue`, `5` blocking mid-task) and `1/10` (`Amazon--14`) failed on EUR currency localization + unapplied filters.

## 1. Overall Results (Single-System Run — see `benchmarks/webvoyager/README.md` for `v1.0.0` & Playwright MCP rows)

| System | **14 Open Sites (`140`)** | **Raw All-Tasks (`150`)** | `Raw 95% CI` | **Tokens / Task** | **USD / 1k Tasks** | **P50 (s)** | **P90 (s)** | Avg Turns | Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp (`v1.2.0` + `Cyclade-1.1`)** | **82.1%** (115/140) | **76.7%** (115/150) | `[69.3, 82.7]` | **117,043** | `$363.012` | 16.8s | 43.9s | 9.3 | 0.0% |

## 2. Per-Website Breakdown (15 Live Websites)

| System | Allrecipes | Amazon | Apple | ArXiv | BBC News | Booking | Cambridge Dictionary | Coursera | ESPN | GitHub | Google Flights | Google Map | Google Search | Huggingface | Wolfram Alpha |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **cyclade_mcp** | 8/10 (80%) | 0/10 (0%) | 8/10 (80%) | 8/10 (80%) | 7/10 (70%) | 10/10 (100%) | 9/10 (90%) | 8/10 (80%) | 8/10 (80%) | 7/10 (70%) | 8/10 (80%) | 9/10 (90%) | 7/10 (70%) | 10/10 (100%) | 8/10 (80%) |
