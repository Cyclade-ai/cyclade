# Official WebVoyager Live-Web Benchmark — Cyclade-1 (`@cyclade/mcp`) vs Browser-Use vs Playwright MCP

Independent, unmodified, apples-to-apples evaluation on **[WebVoyager](https://github.com/MinorJerry/WebVoyager)** (*ACL 2024* — the standard live-web agent benchmark cited by OpenAI Operator, Google Project Mariner, Browser-Use, Stagehand, and Microsoft Fara-1.5).

> **Core philosophy**: Same unmodified tasks · Same live public websites · Same LLM · Same Chromium viewport (`1280×800`) · Same **blind multimodal Vision judge** (`claude-sonnet-5-5` running the **exact verbatim** `MinorJerry/WebVoyager/evaluation/auto_eval.py` prompt on only `(task, final_answer, last 3 authentic CDP viewport PNG screenshots)`).

---

## 1. Verified Leaderboards

### 1A. Magnitude-WebVoyager 15-Site Paired Evaluation (`150` stratified tasks, 10 tasks × 15 sites, `patchedTasks_2026dec.jsonl`, `seed=2026`)

Full trace reports:
- **`v1.2.0` + `Cyclade-1.1` (latest)**: [`results/official_wv150_v6_pure_v12/leaderboard.md`](./results/official_wv150_v6_pure_v12/leaderboard.md) (`82.1%`, `115/140` on 14 open sites; `76.7%` raw `115/150` — `9/10` Amazon tasks hit `"I am human"` checkpoints and `1/10` failed on EUR localization + unapplied filters).
- **Historical `v1.0.0` archive (`4/4` PNG proofs in [`proofs/`](./proofs/))**: [`results/antibot_audit_150.md`](./results/antibot_audit_150.md), [`results/magnitude_150_cyclade1_sonnet_cli/leaderboard.md`](./results/magnitude_150_cyclade1_sonnet_cli/leaderboard.md), [`results/magnitude_150_cyclade_sonnet/leaderboard.md`](./results/magnitude_150_cyclade_sonnet/leaderboard.md), and [`results/magnitude_150_playwright_sonnet/leaderboard.md`](./results/magnitude_150_playwright_sonnet/leaderboard.md).

| System | Agent LLM | Cloud Screenshots | 14 Open Sites (`140`) | Raw All-Tasks (`150`) `[95% CI]` | **Tokens / Task** | **USD / 1k Tasks** | P50 (s) | Avg Turns | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`cyclade_mcp`** (`v1.2.0` + `Cyclade-1.1`, `--claude-cli`) | `claude-sonnet-5-5` | **0** | **82.1%** (115/140) | **76.7%** (115/150) `[69.3, 82.7]` | **117,043** | `$363.01` | **16.8s** | 9.3 | **0.0%** |
| *`cyclade_mcp`* (historical `v1.0.0`, `--claude-cli`) | `claude-sonnet-5-5` | *0* | *80.0%* (112/140) | *78.0%* (117/150) · *80.1%* Acc. (117/146) `[70.7, 83.9]` | *85,767* | *`$267.50`* | *16.8s* | *8.0* | *0.0%* |
| *`cyclade_mcp`* (pre-release v4 model, Direct API) | `claude-sonnet-5-5` | *0* | *84.3%* (118/140) | *83.3%* (125/150) `[76.6, 88.4]` | *66,074* | *`$211.01`* | *20.3s* | *9.3* | *0.0%* |
| **`playwright_mcp`** (`@playwright/mcp@0.0.86`, Direct API) | `claude-sonnet-5-5` | 0 (AXTree) | **82.1%** (115/140) | **82.0%** (123/150) `[75.1, 87.3]` | 141,546 | `$438.20` | **15.0s** | **6.6** | **0.0%** |

### 1B. MinorJerry/WebVoyager 10-Site Official Run (`dataset/webvoyager_100.json`, 10 tasks × 10 sites, `claude-haiku-5-5`, headless)

*(Early headless Haiku baseline recorded prior to the 15-site headful run above.)*

| Rank | System | WebVoyager Success | `95% CI` | **Tokens / Task** | **USD / 1k Tasks** | P50 (s) | P90 (s) | Avg Turns | Errors |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **#1** | **`browser_use_v1`** (`browser-use==1.0.9`) | **78.0%** (78/100) | `[68.9, 85.0]` | **74,024** | `$8.354` | 27.9s | 57.5s | 8.1 | 0.0% |
| **#2** | **`playwright_mcp`** (`@playwright/mcp@0.0.86`) | **63.0%** (63/100) | `[53.2, 71.8]` | 192,619 (**2.51× more**) | `$19.905` | **16.3s** | **30.2s** | 5.9 | 0.0% |
| **#3** | **`cyclade_mcp`** (Retina + `Cyclade-1` + Hands) | **50.0%** (50/100) | `[40.4, 59.6]` | 76,627 | `$8.563` | 34.8s | 69.8s | 9.1 | 0.0% |

---

## 2. Provenance & Zero-Cherry-Picking Guarantee

1. **Exact Official Sources**:
   - `MinorJerry/WebVoyager`: [`official_data/WebVoyager_data.jsonl`](./official_data/WebVoyager_data.jsonl) (`643` official tasks, SHA-256 `69b19fd86c23f1a500244a3724e039aa7ca6a1223d03e11eb10e308d4f11c488`).
   - `magnitudedev/webvoyager` 15-site stratified 150-task subset (`patchedTasks_2026dec.jsonl`, 10 tasks × all 15 sites, deterministic `seed=2026`).
2. **Deterministic 10-Site Subset (`build_subset.py`)**:
   - All 15 official WebVoyager websites were live-probed from clean headless Chromium prior to any agent run.
   - 5 websites were excluded strictly on **headless infrastructure / expired-date criteria** before running any headless agent:
     - `Allrecipes`: blocked by Cloudflare anti-bot challenge in headless mode.
     - `Google Flights`: blocked by Google `/sorry` anti-bot challenge in headless mode.
     - `Google Map` / `Google Search`: frequent regional consent / CAPTCHA variance across IPs.
     - `Booking`: 32/44 official 2024 tasks hardcode expired 2023 check-in dates (patched in the `magnitudedev/webvoyager` 15-site subset above).
   - On the remaining **10 zero-CAPTCHA live websites** (`Amazon`, `Apple`, `ArXiv`, `BBC News`, `Cambridge Dictionary`, `Coursera`, `ESPN`, `GitHub`, `Huggingface`, `Wolfram Alpha`), `build_subset.py` deterministically selects the **first 10 canonical tasks** per site without hardcoded past years (`2020–2025`) — **zero manual curation, zero cherry-picking**.
   - Generated immutable dataset: [`dataset/webvoyager_100.json`](./dataset/webvoyager_100.json) (`100` tasks, `sha256=0f54b35eb823ee51...`).
3. **Neutral Apples-to-Apples Execution**:
   - `cyclade_mcp` and `playwright_mcp` run through the **exact same neutral runner** ([`run_webvoyager.py`](./run_webvoyager.py) + [`generic_mcp_runner.mjs`](../cyclade-webbench/sdks/generic_mcp_runner.mjs)), identical `NEUTRAL_SYSTEM_PROMPT`, identical `max_turns=15`, identical `max_tokens=2048`, identical Chromium flags (`1280×800`, `--headful` optional). Both block cache/side-effect tools (`webmcp_*`, `browser_close`, `browser_install`, etc.) so every task runs fresh against the live web.
   - `browser_use_v1` runs unmodified `browser-use==1.0.9` ([`run_browser_use.py`](./run_browser_use.py)) with `ChatAnthropic` and identical `--headful` propagation and `max_steps=15`.
   - When `--parallel` is enabled, the 3 adapters execute with staggered offsets (`0`, `33`, `67` across the site blocks) so no two adapters hit the same live website simultaneously.
4. **Blind Verbatim Multimodal Evaluation ([`judge_webvoyager.py`](./judge_webvoyager.py))**:
   - Uses the exact verbatim `SYSTEM_PROMPT` and `USER_PROMPT` from `MinorJerry/WebVoyager/evaluation/auto_eval.py`.
   - The judge (`claude-sonnet-5-5`) receives **zero** framework identifiers, **zero** tool names, and **zero** token counts — ONLY `(task, final_answer, up to last 3 authentic CDP viewport PNG screenshots)`.
   - Reports exact **95% Wilson confidence intervals**, per-website breakdown, token & dollar efficiency (`PRICING_TABLE.json`), P50/P90 wall-clock latency, and **two-sided exact paired McNemar p-values**.

---

## 3. One-Command Reproduction

```bash
# Requires ANTHROPIC_API_KEY in .env (or exported in shell)
python3 benchmarks/webvoyager/run_webvoyager.py \
  --tasks-json benchmarks/webvoyager/dataset/webvoyager_100.json \
  --adapters cyclade_mcp,browser_use_v1,playwright_mcp \
  --model claude-haiku-5-5 \
  --judge-model claude-sonnet-5-5 \
  --max-turns 15 \
  --out-dir benchmarks/webvoyager/results/webvoyager_100_official \
  --parallel \
  --resume
```

Quick 10-site smoke validation (~3 minutes, ~$0.35):

```bash
python3 benchmarks/webvoyager/run_webvoyager.py \
  --tasks-json benchmarks/webvoyager/dataset/webvoyager_10_pilot.json \
  --adapters cyclade_mcp,browser_use_v1,playwright_mcp \
  --model claude-haiku-5-5 \
  --judge-model claude-sonnet-5-5 \
  --max-turns 15 \
  --out-dir benchmarks/webvoyager/results/pilot_10 \
  --parallel
```

---

## 4. Transparent Disclosure (Model Training Domain Overlap)

- **`Cyclade-1.1` (`v1.2.0`, `packed_v6_pure`)**: strictly purged of `514` benchmark eTLD+1 domains covering `RealWebBench`, `WebVoyager`, and `Online-Mind2Web` (**`0.00%` domain overlap** verified automatically before training).
- **Historical `Cyclade-1 v1.0.0` pretraining shards**: `Cyclade-1` was trained on static/causal DOM+visual perception (never on WebVoyager tasks, prompts, or agent trajectories). For full transparency on the earlier `v1.0.0` raw shards, scanning all `697` shards (`344,675` frames) yielded `1,603 / 344,675 = 0.465%` overlap frames:

| WebVoyager Site | Domain | Perception Frames in Corpus (`344,675` total) | Share |
| :--- | :--- | :---: | :---: |
| Amazon | `amazon.com` | 187 | 0.054% |
| Apple | `apple.com` | 177 | 0.051% |
| ArXiv | `arxiv.org` | 137 | 0.040% |
| BBC News | `bbc.com` | 110 | 0.032% |
| Cambridge Dictionary | `dictionary.cambridge.org` | 4 | 0.001% |
| Coursera | `coursera.org` | 136 | 0.039% |
| ESPN | `espn.com` | 34 | 0.010% |
| GitHub | `github.com` | 614 | 0.178% |
| Huggingface | `huggingface.co` | 132 | 0.038% |
| Wolfram Alpha | `wolframalpha.com` | 72 | 0.021% |
| **Total (10 sites)** | — | **1,603** | **0.465%** |

*(Evaluated agents within each table share the exact same foundation LLM and receive identical task instructions on the live websites as of evaluation timestamp.)*
