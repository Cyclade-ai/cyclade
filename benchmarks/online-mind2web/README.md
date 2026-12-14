# Online-Mind2Web Live-Web Benchmark (`cyclade_mcp` + Official OSU WebJudge)

Independent live-web evaluation harness for **[OSU-NLP-Group/Online-Mind2Web](https://github.com/OSU-NLP-Group/Online-Mind2Web)** (`300` live tasks across `136` real websites), using the official OSU **WebJudge** multimodal criteria and strict auditable **Raw All-Tasks vs Accessible-Web** reporting.

---

## 1. Fetch & Shard Official Dataset (`300` Tasks -> 3 Site-Disjoint Shards)

`osunlp/Online-Mind2Web` is a gated dataset on Hugging Face (`gated: auto`):

1. Accept the dataset terms at `https://huggingface.co/datasets/osunlp/Online-Mind2Web`.
2. Export `HF_TOKEN` (or run `huggingface-cli login`).
3. Download and generate 3 strictly site-disjoint shards (`shardA`, `shardB`, `shardC`):

```bash
python3 benchmarks/online-mind2web/fetch_dataset.py
```

---

## 2. Run 3 Parallel Site-Disjoint Shards (`--claude-cli`, `$0` API Billing)

Ensure Claude CLI OAuth is signed in (`claude auth status`) and `ANTHROPIC_API_KEY` is unset:

```bash
unset ANTHROPIC_API_KEY
for SHARD in shardA shardB shardC; do
  python3 benchmarks/online-mind2web/run_online_mind2web.py \
    --tasks-json benchmarks/online-mind2web/dataset/online_mind2web_300_${SHARD}.json \
    --model claude-sonnet-5-5 \
    --judge-model claude-sonnet-5-5 \
    --headful --max-turns 25 --resume \
    --out-dir benchmarks/online-mind2web/results/official_om2w_300_cyclade1/${SHARD} &
done
wait
```

Published results & all `28` tracked PNG exclusion proofs: [`results/official_om2w_300_cyclade1/leaderboard.md`](./results/official_om2w_300_cyclade1/leaderboard.md), [`results/official_om2w_300_cyclade1/antibot_audit.md`](./results/official_om2w_300_cyclade1/antibot_audit.md), and [`proofs/`](./proofs/).

---

## 3. Strict Auditable Anti-Bot / Dead-Site Reporting (`antibot_audit.py`)

Following OSU's own Label-2 (`Not Executable` — CAPTCHAs / inaccessible sites) distinction, every raw task is preserved untouched in `judged_cyclade_mcp.jsonl`, and `judge_online_mind2web.py` / `antibot_audit.py` report **both** metrics side-by-side:

1. **Raw All-Tasks Pass Rate**: `passed / N`
2. **Accessible-Web Pass Rate**: `passed / (N - N_antibot_or_dead)` — excluding **only** failed tasks with verifiable checkpoint URL, CAPTCHA/WAF block, or network/HTTP-404/5xx evidence backed by saved PNG screenshot proof.

Audit any judged JSONL set with identical rules across systems:

```bash
python3 benchmarks/online-mind2web/antibot_audit.py \
  --input "cyclade_mcp (CLI)=benchmarks/webvoyager/results/magnitude_150_cyclade1_sonnet_cli/judged_cyclade_mcp.jsonl" \
  --input "cyclade_mcp (Direct API)=benchmarks/webvoyager/results/magnitude_150_cyclade_sonnet/judged_cyclade_mcp.jsonl" \
  --input "playwright_mcp (API)=benchmarks/webvoyager/results/magnitude_150_playwright_sonnet/judged_playwright_mcp.jsonl" \
  --out-md benchmarks/webvoyager/results/antibot_audit_150.md \
  --out-json benchmarks/webvoyager/results/antibot_audit_150.json
```
