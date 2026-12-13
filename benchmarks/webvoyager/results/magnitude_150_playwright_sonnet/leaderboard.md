# Magnitude-WebVoyager Official 15-Site Benchmark — Playwright MCP Baseline (150 Stratified Tasks)

> **Source**: `magnitudedev/webvoyager` (`patchedTasks_2026dec.jsonl`, 10 tasks × 15 sites, `seed=2026`) · **Engine**: `@playwright/mcp@0.0.86` (Official Microsoft Playwright MCP Accessibility Snapshot) · **Agent LLM**: `claude-sonnet-5-5` · **Judge**: Blind multimodal `claude-sonnet-5-5` (verbatim `MinorJerry/WebVoyager` `auto_eval.py`, last 3 authentic browser screenshots) · **Cloud screenshots sent**: **0**

## Overall Summary (`summary.json`)

| System | LLM | Cloud Screenshots | Success Rate | 95% CI | Avg Tokens | Cost / 1k Tasks | Total Cost (150) | P50 Latency | P90 Latency | Avg Turns | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Playwright MCP (`@playwright/mcp@0.0.86`)** | `claude-sonnet-5-5` | **0** (AXTree) | **82.0%** (123/150) | `[75.1, 87.3]` | **141,546** | `$438.20` | `$65.73` | **15.0s** | **41.3s** | **6.6** | **0.0%** |
| *Paired Cyclade (`magnitude_150_cyclade_sonnet`)* | `claude-sonnet-5-5` | **0** (Retina + `Cyclade-1`) | **83.3%** (125/150) | `[76.6, 88.4]` | **66,074** (**2.14× fewer**) | `$211.01` (**2.08× cheaper**) | `$31.65` | 20.3s | 55.7s | 9.3 | 0.0% |

## Per-Website Breakdown (All 15 Sites)

| Website | Playwright MCP (`Sonnet 5.5`, 0 img) | Paired Cyclade (`Sonnet 5.5`, 0 img) |
| :--- | :---: | :---: |
| **Allrecipes** | 10/10 (100%) | 8/10 (80%) |
| **Amazon** | 8/10 (80%) | 7/10 (70%) |
| **Apple** | 7/10 (70%) | 7/10 (70%) |
| **ArXiv** | 8/10 (80%) | 9/10 (90%) |
| **BBC News** | 5/10 (50%) | 4/10 (40%) |
| **Booking** | 10/10 (100%) | 9/10 (90%) |
| **Cambridge Dictionary** | 9/10 (90%) | 9/10 (90%) |
| **Coursera** | 10/10 (100%) | 10/10 (100%) |
| **ESPN** | 8/10 (80%) | 7/10 (70%) |
| **GitHub** | 7/10 (70%) | 9/10 (90%) |
| **Google Flights** | 10/10 (100%) | 9/10 (90%) |
| **Google Map** | 9/10 (90%) | 8/10 (80%) |
| **Google Search** | 6/10 (60%) | 9/10 (90%) |
| **Huggingface** | 10/10 (100%) | 10/10 (100%) |
| **Wolfram Alpha** | 6/10 (60%) | 10/10 (100%) |
| **Total (150 tasks)** | **123/150 (82.0%)** | **125/150 (83.3%)** |
