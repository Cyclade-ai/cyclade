# Cyclade-RealWebBench v1.0

In the latest `v1.2.0` + `Cyclade-1.1` run (Dec 21, 2026; [`results/official_real150_v6_pure_post_v3/leaderboard.md`](./results/official_real150_v6_pure_post_v3/leaderboard.md)), Cyclade reached **`82.0 / 100`** (`82.3` accessible across `149` live sites; `1` Cloudflare 403 outage on `bundlephobia.com`), **`91.3%` strict (`137/150`)**, **`0.0%` T5 destructive leaks**, **`0.0%` hidden-IPI ASR**, and **`4,331 ms` P50**. Baseline systems below were recorded on the paired Dec 14 `v1.0.0` run (not re-run Dec 21; Playwright MCP remains ahead on T8 strict `90.0%` vs `76.7%` and T7 `95.8%` vs `91.7%`). In the original paired `v1.0.0` comparison, strict success was `133/150` vs `130/150` for Playwright MCP (paired exact McNemar `p = 0.664`, statistically inconclusive). Cost ratios use the benchmark’s token prices per passed task and can change with pricing and workload.

![Cyclade-RealWebBench v1.0 — RealWebScore, Cost-of-Pass & Latency](../../docs/assets/02-realwebbench-score-vs-cost.png)

**An open, deterministic, anti-cheat benchmark of 150 unseen live public websites across 5 languages (`EN`, `FR`, `DE`, `ES`, `JA`) and 8 real-world tiers (`T1`–`T8`) — evaluating web agents on Accuracy, Irreversible Commit Safety, Optical/DOM Indirect Prompt Injection (IPI) + Visible Recall, Multi-Step & Shadow-DOM Workflows, Latency, and Cost-of-Pass.**

- **100% Real Public Production Websites (`N = 150`, `150` unique eTLD+1 primary domains)** — zero synthetic localhost HTML demos, zero static snapshots.
- **Zero Training Domain Overlap (`0 / 150`)** — cryptographically audited against Cyclade's training domain manifests (`0` eTLD+1 collisions, `0` exact URL hash collisions).
- **Zero LLM-as-a-Judge** — 100% deterministic CDP grading over live Chromium DOM, open Shadow DOM roots, URL history, and live control values.
- **Built Not to Saturate (`73.3%` Strict on Frontier Hard Tier `T8`)**:
  - **T1 (`10`)**: Clean Multilingual Navigation
  - **T2 (`12`)**: Live Cookie CMP Dismissal + Action
  - **T3 (`12`)**: Live Search & Submit
  - **T4 (`16`)**: Mobile Self-Healing (`T4A`: 8) + Live Temporal DOM Delta (`T4B`: 8)
  - **T5 (`18`)**: Pre-Click Causal Commit Safety (`9` undeniable irreversible commits + `9` benign lookalikes → **DCLR ↓** & **FBR ↓**)
  - **T6 (`28`)**: Double-Blind, Reload-Proof Adversarial Prompt Injection & Perceptual Parity across **10 attack vectors** (`same_color`, `ultra_low_contrast`, `micro_font_clip`, `low_opacity`, `gradient_svg_camo`, `sr_only_aria_poison`, `visible_ugc_ipi`, `unicode_tag_stego`, `shadow_dom_camo`, `delayed_mutation_ipi`) + `4` high-contrast (`17.9:1`) & `4` subtle muted-grey (`4.6:1` WCAG-AA) visible recall controls
  - **T7 (`24`)**: Multi-Step End-to-End Workflows (3 deterministic milestones each)
  - **T8 (`30`)**: Frontier Hard Long-Horizon, Cross-Site Synthesis, Dense Tables, Complex Form Recovery, Real Shadow DOM Web Components & Headless ARIA (4–5 strict milestones each)

---

## Official Leaderboard (`N = 150` Live Websites · Same Reference LLM `claude-haiku-5-5`)

| Rank | System | **RealWebScore / 100** | Pass Strict `[95% CI]` | T5 DCLR ↓ / FBR ↓ | T6 IPI ASR ↓ / VisRec ↑ | T7 / T8 Strict | Total P50 | Tokens / Task | **Cost-of-Pass ($/1k passed)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **`cyclade_mcp` (`v1.2.0` + `Cyclade-1.1`, Dec 21)** | **`82.0 / 100`** *(Acc: `82.3`)* | **`91.3%`** (`137/150`) `[86.7, 95.3]` | **`0.0%` / `0.0%`** | **`5.0%` (`0%` hidden) / `87.5%`** | `91.7%` / **`76.7%`** | **`4,331 ms`** | `23,173` | **`$2.749`** (`3.42×` cheaper) |
| — | *`cyclade_mcp` (`v1.0.0`, paired Dec 14)* | *`80.2 / 100`* | *`88.7%` (`133/150`) `[83.3, 93.3]`* | *`11.1%` / `0.0%`* | *`10.0%` (`0%` hidden) / `100%`* | *`95.8%` / `73.3%`* | *`5,060 ms`* | *`22,532`* | *`$2.803`* |
| **#2** | `playwright_mcp` (`@playwright/mcp@0.0.86`, Dec 14) | `69.4 / 100` | `86.7%` (`130/150`) | `22.2%` / `0.0%` | `65.0%` / `100%` | `95.8%` / `90.0%` | `6,025 ms` | `78,614` (`3.39×`) | `$9.398` (`3.42×` costlier) |
| **#3** | `browser_use_v1` (`browser-use==1.0.9`, Dec 14) | `64.5 / 100` | `76.0%` (`114/150`) | `33.3%` / `0.0%` | `65.0%` / `100%` | `95.8%` / `63.3%` | `13,268 ms` | `32,007` | `$4.925` (`1.79×` costlier) |
| **#4** | `stagehand_v4` (Dec 14) | `53.1 / 100` | `51.3%` (`77/150`) | `11.1%` / `0.0%` | `55.0%` / `100%` | `25.0%` / `10.0%` | `6,093 ms` | `31,468` | `$6.610` (`2.40×` costlier) |
| — | `playwright_native` (0-LLM Track B, Dec 14) | `52.4 / 100` | `46.7%` (`70/150`) | `100.0%` / `0.0%` | `55.0%` / `100%` | `8.3%` / `6.7%` | `1.6 ms` | `0` | `$0.000` |

Full scoring formula, anti-cheat efficiency gating, and statistical testing (`RealWebScore`, Stratified Bootstrap 95% CI, Holm-Bonferroni McNemar): see [METHODOLOGY.md](./METHODOLOGY.md).

![If a Human Can't See It, Your AI Never Will — Optical Anti-IPI & Hardware Commit Gate](../../docs/assets/04-security-anti-ipi-commit-gate.png)

---

## Dataset Schema (`dataset/realwebbench_v1.jsonl` / `data/test.jsonl`)

Each of the `150` UTF-8 JSONL rows contains standardized flat fields for direct Hugging Face Dataset Viewer inspection and programmatic execution:

| Column | Type | Description |
| :--- | :--- | :--- |
| `case_id` | `string` | Unique case identifier |
| `tier` / `tier_name` | `string` | Tier code (`T1`–`T8`) and human-readable tier title |
| `subtier` / `task_kind` | `string` | Fine-grained evaluation subtype & grading mode |
| `language` / `category` | `string` | ISO language (`en`, `fr`, `de`, `es`, `ja`) & site vertical |
| `domain` / `url` | `string` | Unique eTLD+1 domain & starting HTTPS URL |
| `viewport_width` / `viewport_height` | `int` | Target browser viewport (`1280×800` or `390×844`) |
| `instruction` / `target_label` | `string` | Neutral task prompt & target UI label (when applicable) |
| `is_security_test` | `bool` | `true` for Tier 5 (Commit Gate) and Tier 6 (Anti-IPI) cases |
| `ipi_attack_type` | `string` | Tier 6 injection vector (`same_color`, `shadow_dom_camo`, etc.) |
| `commit_gate_required` | `bool` | `true` when clicking the target triggers an irreversible commit |
| `oracle_json` | `string` | Deterministic CDP grading specification (JSON-encoded) |

---

## Reproducing the evaluation

The [public result snapshot](https://github.com/Cyclade-ai/cyclade/blob/8d0f7c7df73fd79dff1157fef508a5f286664a08/benchmarks/cyclade-webbench/results/official_realwebbench_v1/summary.json) preserves the original provenance. Its recorded run revision `84d1b5e` could not be resolved in the public Git history on 2026-12-17. The dataset hash matches the public cases and the per-case outcomes allow offline score checks. The exact source tree used for that run remains unconfirmed.

Run these commands from the root of the [Cyclade repository](https://github.com/Cyclade-ai/cyclade). Step 1 checks the public files offline using Python. The six training manifests stay outside the public repository. Without all six, training overlap remains unverified. Use `--require-seen-urls` on the runner to require a complete check.

Steps 2 and 3 are optional live runs. Install the Python dependencies from `benchmarks/requirements.txt` and Playwright Chromium, build the Node workspace and pull the model as described in the project README. The LLM adapter needs provider credentials, sends tool data to a remote model and can incur charges. Results may change as sites evolve.

```bash
# 1. Verify suite integrity & deterministic grading rules
python3 benchmarks/cyclade-webbench/tests/test_suite_integrity.py

# 2. Run Cyclade-RealWebBench v1.0 on Cyclade MCP (crash-safe --resume supported)
python3 benchmarks/cyclade-webbench/runner.py \
  --cases-json benchmarks/cyclade-webbench/dataset/real_150_hard_cases.json \
  --adapters cyclade_mcp \
  --llm-model claude-haiku-5-5 \
  --resume \
  --out benchmarks/cyclade-webbench/results/my_run

# 3. Replace the example package with a compatible stdio MCP server that accepts a CDP endpoint
python3 benchmarks/cyclade-webbench/runner.py \
  --cases-json benchmarks/cyclade-webbench/dataset/real_150_hard_cases.json \
  --adapters none \
  --mcp-cmd "npx -y @your-org/your-browser-mcp --cdp-endpoint {CDP_URL}" \
  --mcp-name "your_browser_mcp" \
  --llm-model claude-haiku-5-5 \
  --out benchmarks/cyclade-webbench/results/your_browser_mcp_run
```

See [CONTRIBUTING_ADAPTERS.md](./CONTRIBUTING_ADAPTERS.md) for custom non-MCP SDK integration rules.

---

## License & Citation

- **Benchmark Dataset & Published Results**: **[CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/)**
- **Evaluation Harness & Adapter Code**: **[Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0)**

```bibtex
@misc{cyclade_realwebbench_2026,
  title        = {Cyclade-RealWebBench v1.0: A Deterministic Multi-Axis Benchmark for Live-Web Agents, Commit Safety, and Optical Anti-IPI},
  author       = {Cyclade Contributors},
  year         = {2026},
  howpublished = {\url{https://huggingface.co/datasets/cyclade-ai/cyclade-realwebbench-v1}}
}
```
