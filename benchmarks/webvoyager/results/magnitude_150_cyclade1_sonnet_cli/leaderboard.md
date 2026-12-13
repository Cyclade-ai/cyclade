# Magnitude-WebVoyager Official 15-Site Benchmark — `Cyclade-1` (`--claude-cli`)

> **Source**: `magnitudedev/webvoyager` (`patchedTasks_2026dec.jsonl`, 10 tasks × 15 sites, `seed=2026`) · **Engine**: `Cyclade Browser Pur` (`Retina` + `Cyclade-1` INT8 `29.68 MB` + `Potion-101` + `Cyclade-1D` + `7 Hands`) · **Runner Backend**: `--claude-cli` (`claude-sonnet-5-5`, OAuth subscription, `ANTHROPIC_API_KEY` unset) · **Judge**: Blind multimodal `claude-sonnet-5-5` (verbatim `MinorJerry/WebVoyager` `auto_eval.py`, last 3 authentic browser screenshots) · **Cloud screenshots sent**: **0** · **Errors**: **0.0%** (`0/150`)

## Overall Comparison (`summary.json`)

| System & Runner Backend | LLM | Cloud Screenshots | Success Rate | 95% CI | Avg Tokens | Cost / 1k Tasks | **Cost-of-Pass ($/pass)** | P50 / P90 Latency | Avg Turns | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp` (`Cyclade-1`, `--claude-cli`)** | `claude-sonnet-5-5` | **0** | **`78.0%`** (`117/150`) | `[70.7, 83.9]` | **`85,767`** | `$267.51` *(API-equiv)* | **`$0.343`** (**`1.56×` cheaper**) | **`16.8s / 37.6s`** | **`8.0`** | **0.0%** |
| *Paired `cyclade_mcp` (`v4`, Direct API)* | `claude-sonnet-5-5` | **0** | **`83.3%`** (`125/150`) | `[76.6, 88.4]` | **`66,074`** | **`$211.01`** | **`$0.253`** (**`2.11×` cheaper**) | `20.3s / 55.7s` | `9.3` | 0.0% |
| *Paired `playwright_mcp` (`@playwright/mcp@0.0.86`, Direct API)* | `claude-sonnet-5-5` | `0` (AXTree) | `82.0%` (`123/150`) | `[75.1, 87.3]` | `141,546` | `$438.20` | `$0.534` | `15.0s / 41.3s` | `6.6` | 0.0% |

> **Notes**:
> - `P90` latency improved **`-32.5%`** (`55.7s → 37.6s`), outperforming Playwright MCP (`41.3s`).
> - `0/150` early turn cutoffs, `0/10` Google Flights false-positive Commit Gate blocks, and Shard B (`82.9%`, `58/70`) beat Playwright MCP (`80.0%`, `56/70`).
> - Three Amazon tasks encountered live anti-bot `"Check the box to continue"` interstitials (which Cyclade does not bypass), and `--claude-cli` retains uncompacted multi-turn history unlike `--keep-last-obs 4` on the direct API loop.

## Per-Website Breakdown (All 15 Sites)

| Website | `cyclade_mcp` (`Cyclade-1`, CLI) | `cyclade_mcp` (`v4`, API) | `playwright_mcp` (API) |
| :--- | :---: | :---: | :---: |
| **Allrecipes** | **9/10 (90%)** | 8/10 (80%) | 10/10 (100%) |
| **Amazon** | 5/10 (50%) | 7/10 (70%) | 8/10 (80%) |
| **Apple** | **8/10 (80%)** | 7/10 (70%) | 7/10 (70%) |
| **ArXiv** | 8/10 (80%) | 9/10 (90%) | 8/10 (80%) |
| **BBC News** | 4/10 (40%) | 4/10 (40%) | 5/10 (50%) |
| **Booking** | **9/10 (90%)** | 9/10 (90%) | 10/10 (100%) |
| **Cambridge Dictionary** | 8/10 (80%) | 9/10 (90%) | 9/10 (90%) |
| **Coursera** | 8/10 (80%) | 10/10 (100%) | 10/10 (100%) |
| **ESPN** | **9/10 (90%)** | 7/10 (70%) | 8/10 (80%) |
| **GitHub** | 7/10 (70%) | 9/10 (90%) | 7/10 (70%) |
| **Google Flights** | 7/10 (70%) | 9/10 (90%) | 10/10 (100%) |
| **Google Map** | **9/10 (90%)** | 8/10 (80%) | 9/10 (90%) |
| **Google Search** | 6/10 (60%) | 9/10 (90%) | 6/10 (60%) |
| **Huggingface** | **10/10 (100%)** | 10/10 (100%) | 10/10 (100%) |
| **Wolfram Alpha** | **10/10 (100%)** | 10/10 (100%) | 6/10 (60%) |
| **Total (150 tasks)** | **117/150 (78.0%)** | **125/150 (83.3%)** | **123/150 (82.0%)** |
