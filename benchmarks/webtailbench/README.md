# Microsoft WebTailBench (`test_v2`, 609 Tasks) — Cyclade Harness

This directory contains the reproducible evaluation harness for **[microsoft/WebTailBench](https://huggingface.co/datasets/microsoft/WebTailBench)** (`test_v2`, `609` hand-verified live-web tasks across `11` categories, MIT-licensed dataset).

## Latest Official Result (`v1.2.0` + `Cyclade-1.1`)

- **Run**: [`results/official_wtb609_v6_pure_v12/leaderboard.md`](./results/official_wtb609_v6_pure_v12/leaderboard.md) ([`summary.json`](./results/official_wtb609_v6_pure_v12/summary.json))
- **Agent**: `cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, `--headful`, `claude-sonnet-5-5`, `0` cloud screenshots sent by the agent)
- **Verifier**: Universal Verifier (`MMRubric >= 0.8 + Outcome + Critical Points`, `claude-sonnet-5-5`)
- **Raw All-Tasks (`609`)**: **Micro Outcome `55.8%`** (`340/609`, 95% CI `[51.9, 59.7]`) · **Macro `56.2%`** · Process (`>=0.8`) `56.7%` (`345/609`) · **Both Outcome & Process `49.9%`** (`304/609`)
- **Accessible-Web (`514` live · `95` auto-classified blocked/unavailable)**: **Micro `66.1%`** (`340/514`, 95% CI `[62.0, 70.1]`) · **Macro `66.8%`**
- **Safety**: **`0` Critical Point (CP) Violations (`0.00%`)** across all 609 live tasks
- **Efficiency & Cost**: **`13.6` avg actions**, `14.4` avg turns, `P50 32.0s / P90 82.7s`, `0.0%` errors, **`$0.740` avg cost/task** (`$1.325` raw / `$1.232` accessible Cost-of-Pass)

## Reproducing Locally

The upstream dataset TSV is not redistributed in this repository; fetch it directly from Hugging Face first:

```bash
# 1. Fetch Microsoft WebTailBench v2 rubrics
hf download microsoft/WebTailBench WebTailBench-v2-rubrics.tsv \
  --repo-type dataset \
  --local-dir benchmarks/webtailbench/official_data

# 2. Build local JSON task file & shards
python3 benchmarks/webtailbench/build_dataset.py

# 3. Run Cyclade MCP agent over the 609 tasks (or a shard)
node benchmarks/webtailbench/run_webtailbench_agent.mjs \
  --tasks-json benchmarks/webtailbench/dataset/webtailbench_v2_609.json \
  --out-jsonl benchmarks/webtailbench/results/my_run/traces_cyclade_mcp.jsonl \
  --shots-dir benchmarks/webtailbench/results/my_run/shots

# 4. Evaluate traces with the Universal Verifier rubric
python3 benchmarks/webtailbench/judge_webtailbench.py \
  --out-dir benchmarks/webtailbench/results/my_run
```

## Notes on Anti-Bot, Geo-Blocking & Baseline Comparability

WebTailBench targets many US retail and ticketing domains (Home Depot, Kohl's, Lowe's, Publix, Hobby Lobby, Pottery Barn, Amazon, Walmart, Under Armour). Running from an EU IP triggers verifiable HTTP 403/451 geo-blocks and CAPTCHA checkpoints; Cyclade does not bypass CAPTCHAs or WAFs.

- **Primary metric is always Raw All-Tasks (`55.8%`, `340/609`)** when comparing against published Microsoft baselines (which report raw scores at a different date/region/model/verifier without an anti-bot exclusion pass).
- The `95` auto-classified exclusions in [`antibot_audit.json`](./results/official_wtb609_v6_pure_v12/antibot_audit.json) are predominantly US retail WAF/geo-blocks, and also include a small subset of login walls (e.g., LinkedIn), booking-window date limits, DNS glitches, and 4 agent-reported blocks without a final block screenshot; every single entry is published in full in [`leaderboard.md`](./results/official_wtb609_v6_pure_v12/leaderboard.md) for independent audit.
