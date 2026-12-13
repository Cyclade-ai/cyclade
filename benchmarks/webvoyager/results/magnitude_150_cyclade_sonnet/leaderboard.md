# Magnitude-WebVoyager Official 15-Site Benchmark (150 Stratified Tasks)

> **Source**: `magnitudedev/webvoyager` (`patchedTasks_2026dec.jsonl`, 10 tasks × 15 sites, `seed=2026`) · **Judge**: Blind multimodal `claude-sonnet-5-5` (verbatim `MinorJerry/WebVoyager` `auto_eval.py`, last 3 authentic browser screenshots) · **Cloud screenshots sent by Cyclade**: **0**

## Overall Comparison

| System | LLM | Cloud Screenshots | Success Rate | 95% CI | Avg Tokens | Cost / 1k Tasks | P50 Latency | Avg Turns | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Cyclade Browser (`cyclade_mcp`, Line 2)** | `claude-sonnet-5-5` | **0** | **83.3%** (125/150) | `[76.6, 88.4]` | **66,074** | `$211.01` | **20.3s** | **9.3** | **0.0%** |
| **Playwright MCP (paired 15-site run)** | `claude-sonnet-5-5` | **0** (AXTree) | **82.0%** (123/150) | `[75.1, 87.3]` | 141,546 (**2.14× more**) | `$438.20` (**2.08× more**) | **15.0s** | **6.6** | **0.0%** |
| **Cyclade Browser (`cyclade_mcp`, Line 1)** | `claude-haiku-5-5` | **0** | **78.0%** (117/150) | `[70.7, 83.9]` | **91,892** | **`$9.90`** | **27.9s** | **11.0** | **0.0%** |
| *Magnitude (published SOTA)* | `Claude Sonnet 4` | Full Retina 2× | *93.9%* (554/590) | — | — | — | — | — | — |
| *Browser-Use (published)* | `GPT-4o` | DOM + Screenshots | *89.1%* | — | — | — | — | — | — |
| *OpenAI Operator (published)* | `CUA` | Full Vision | *87.0%* | — | — | — | — | — | — |
| *Skyvern (published)* | Multi-LLM Vision | Full Vision | *85.9%* | — | — | — | — | — | — |
| *Playwright MCP (our 10-site Haiku run)* | `claude-haiku-5-5` | 0 (AXTree) | *63.0%* (63/100) | `[53.2, 71.8]` | 192,619 | `$19.905` | 16.3s | 5.9 | 0.0% |

## Per-Website Breakdown (All 15 Sites — Paired Apples-to-Apples)

| Website | Cyclade (`Haiku 5.5`, 0 img) | Cyclade (`Sonnet 5.5`, 0 img) | Playwright MCP (`Sonnet 5.5`, 0 img) | Cyclade vs PW (`Sonnet`) |
| :--- | :---: | :---: | :---: | :---: |
| **Allrecipes** | 8/10 (80%) | 8/10 (80%) | **10/10 (100%)** | -2 |
| **Amazon** | 7/10 (70%) | 7/10 (70%) | **8/10 (80%)** | -1 |
| **Apple** | 7/10 (70%) | 7/10 (70%) | 7/10 (70%) | 0 |
| **ArXiv** | 9/10 (90%) | **9/10 (90%)** | 8/10 (80%) | +1 |
| **BBC News** | **6/10 (60%)** | 4/10 (40%) | 5/10 (50%) | -1 |
| **Booking** | 9/10 (90%) | 9/10 (90%) | **10/10 (100%)** | -1 |
| **Cambridge Dictionary** | 9/10 (90%) | 9/10 (90%) | 9/10 (90%) | 0 |
| **Coursera** | 8/10 (80%) | **10/10 (100%)** | **10/10 (100%)** | 0 |
| **ESPN** | 7/10 (70%) | 7/10 (70%) | **8/10 (80%)** | -1 |
| **GitHub** | 6/10 (60%) | **9/10 (90%)** | 7/10 (70%) | +2 |
| **Google Flights** | 7/10 (70%) | 9/10 (90%) | **10/10 (100%)** | -1 |
| **Google Map** | 8/10 (80%) | 8/10 (80%) | **9/10 (90%)** | -1 |
| **Google Search** | 8/10 (80%) | **9/10 (90%)** | 6/10 (60%) | +3 |
| **Huggingface** | 9/10 (90%) | **10/10 (100%)** | **10/10 (100%)** | 0 |
| **Wolfram Alpha** | 9/10 (90%) | **10/10 (100%)** | 6/10 (60%) | +4 |
| **Total (150 tasks)** | **117/150 (78.0%)** | **125/150 (83.3%)** | **123/150 (82.0%)** | **+2 (+1.3 pts)** |
