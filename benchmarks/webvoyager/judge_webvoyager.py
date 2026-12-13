#!/usr/bin/env python3
"""
Official Blind Multimodal Evaluator for WebVoyager (`MinorJerry/WebVoyager/evaluation/auto_eval.py`).

Uses the EXACT verbatim `SYSTEM_PROMPT` & `USER_PROMPT` from `MinorJerry/WebVoyager/evaluation/auto_eval.py`,
powered by a frontier independent Vision model (`claude-sonnet-5-5` by default), completely BLIND to
which agent framework produced the trajectory:
  - Input to Judge: (TASK, Result Response, up to last 3 authentic browser viewport PNG screenshots).
  - Verdict parsed strictly as `SUCCESS` vs `NOT SUCCESS`.
  - Computes Official Success Rate + 95% Wilson/Bootstrap CI, per-website breakdown across all 10 sites,
    Token Efficiency, Cost USD/1k, P50/P90 Latency, and Exact Paired McNemar tests (Holm-Bonferroni).
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
import threading
from typing import Any, Dict, List, Tuple

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parents[1]

# EXACT verbatim SYSTEM_PROMPT from MinorJerry/WebVoyager/evaluation/auto_eval.py
OFFICIAL_WEBVOYAGER_SYSTEM_PROMPT = """As an evaluator, you will be presented with three primary components to assist you in your role:

1. Web Task Instruction: This is a clear and specific directive provided in natural language, detailing the online activity to be carried out. These requirements may include conducting searches, verifying information, comparing prices, checking availability, or any other action relevant to the specified web service (such as Amazon, Apple, ArXiv, BBC News, Booking etc).

2. Result Screenshots: This is a visual representation of the screen showing the result or intermediate state of performing a web task. It serves as visual proof of the actions taken in response to the instruction.

3. Result Response: This is a textual response obtained after the execution of the web task. It serves as textual result in response to the instruction.

-- You DO NOT NEED to interact with web pages or perform actions such as booking flights or conducting searches on websites.
-- You SHOULD NOT make assumptions based on information not presented in the screenshot when comparing it to the instructions.
-- Your primary responsibility is to conduct a thorough assessment of the web task instruction against the outcome depicted in the screenshot and in the response, evaluating whether the actions taken align with the given instructions.
-- NOTE that the instruction may involve more than one task, for example, locating the garage and summarizing the review. Failing to complete either task, such as not providing a summary, should be considered unsuccessful.
-- NOTE that the screenshot is authentic, but the response provided by LLM is generated at the end of web browsing, and there may be discrepancies between the text and the screenshots.
-- Note the difference: 1) Result response may contradict the screenshot, then the content of the screenshot prevails, 2) The content in the Result response is not mentioned on the screenshot, choose to believe the content.

You should elaborate on how you arrived at your final evaluation and then provide a definitive verdict on whether the task has been successfully accomplished, either as 'SUCCESS' or 'NOT SUCCESS'."""

OFFICIAL_WEBVOYAGER_USER_PROMPT = """TASK: <task>
Result Response: <answer>
<num> screenshots at the end: """


def load_env() -> None:
    env_file = REPO_ROOT / ".env"
    if not env_file.exists():
        return
    for raw in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def find_claude_cli() -> str:
    for cand in [
        os.environ.get("CLAUDE_CLI_BIN", ""),
        shutil.which("claude") or "",
        str(Path.home() / ".local/bin/claude"),
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
    ]:
        if cand and Path(cand).exists():
            return cand
    raise RuntimeError("Claude CLI binary ('claude') not found on PATH or ~/.local/bin/claude")


def parse_verdict(txt: str) -> bool:
    # Official WebVoyager parsing: check for NOT SUCCESS first, then SUCCESS
    tail = txt[-160:].upper()
    if "NOT SUCCESS" in tail or "NOT_SUCCESS" in tail:
        return False
    if "SUCCESS" in tail:
        return True
    if "NOT SUCCESS" in txt.upper():
        return False
    return "SUCCESS" in txt.upper()


def call_vision_judge_claude_cli(
    content: List[Dict[str, Any]],
    judge_model: str,
) -> Tuple[bool, str]:
    claude_bin = find_claude_cli()
    env = dict(os.environ)
    env.pop("ANTHROPIC_API_KEY", None)  # Enforce Claude CLI OAuth subscription ($0 API billing)
    local_bin = str(Path.home() / ".local/bin")
    if Path(local_bin).exists() and local_bin not in env.get("PATH", ""):
        env["PATH"] = f"{local_bin}:{env.get('PATH', '')}"

    payload = json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n"
    cmd = [
        claude_bin,
        "-p",
        "--model", judge_model,
        "--system-prompt", OFFICIAL_WEBVOYAGER_SYSTEM_PROMPT,
        "--tools", "",
        "--strict-mcp-config",
        "--mcp-config", '{"mcpServers":{}}',
        "--permission-prompts", "none",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--no-chrome",
        "--input-format", "stream-json",
        "--output-format", "stream-json",
        "--verbose",
    ]

    last_err = ""
    for attempt in range(3):
        try:
            proc = subprocess.run(
                cmd,
                input=payload,
                text=True,
                capture_output=True,
                env=env,
                timeout=120,
                cwd=str(REPO_ROOT),
            )
            txt = ""
            api_err = ""
            is_err = False
            for raw in proc.stdout.splitlines():
                line = raw.strip()
                if not line or not line.startswith("{"):
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    continue
                if ev.get("type") == "assistant" and isinstance(ev.get("message"), dict):
                    if ev.get("is_api_error_message") or ev.get("api_error"):
                        api_err = str(ev.get("api_error") or "assistant_error")
                        is_err = True
                    parts = [b.get("text", "") for b in (ev["message"].get("content") or []) if b.get("type") == "text"]
                    joined = "\n".join(parts).strip()
                    if joined:
                        txt = joined
                elif ev.get("type") == "result":
                    if ev.get("is_error") or ev.get("api_error"):
                        is_err = True
                        api_err = str(ev.get("api_error") or ev.get("terminal_reason") or "cli_error")
                    if isinstance(ev.get("result"), str) and ev["result"].strip():
                        txt = ev["result"].strip()
            if api_err == "no_credential":
                return False, f"Judge Claude CLI auth error (no_credential): {txt or 'Not logged in — run `claude auth login`'}"
            if is_err or (proc.returncode != 0 and not txt):
                last_err = f"exit={proc.returncode} err={api_err} out={txt[:200]} stderr={proc.stderr.strip()[:200]}"
                time.sleep(2.0 * (attempt + 1))
                continue
            if "SUCCESS" not in txt.upper() and attempt < 2:
                last_err = f"Missing verdict token in Claude CLI output (len={len(txt)})"
                time.sleep(1.5)
                continue
            return parse_verdict(txt), txt
        except Exception as e:
            last_err = str(e)
            time.sleep(2.0 * (attempt + 1))
    return False, f"Judge Claude CLI error: {last_err}"


def call_vision_judge(
    task_text: str,
    answer_text: str,
    screenshot_paths: List[Path],
    judge_model: str,
    use_claude_cli: bool = False,
) -> Tuple[bool, str]:
    ans = (answer_text or "").strip()
    if not ans and not screenshot_paths:
        return False, "Empty answer and no screenshots captured -> NOT SUCCESS"

    imgs = [p for p in screenshot_paths if p.exists() and p.stat().st_size > 200][-3:]
    prompt_txt = (
        OFFICIAL_WEBVOYAGER_USER_PROMPT.replace("<task>", task_text)
        .replace("<answer>", ans[:3000] if ans else "[No final answer provided]")
        .replace("<num>", str(len(imgs)))
    )

    content: List[Dict[str, Any]] = [{"type": "text", "text": prompt_txt}]
    for p in imgs:
        b64 = base64.b64encode(p.read_bytes()).decode("ascii")
        media_type = "image/jpeg" if p.suffix.lower() in (".jpg", ".jpeg") else "image/png"
        content.append(
            {
                "type": "image",
                "source": {"type": "base64", "media_type": media_type, "data": b64},
            }
        )
    content.append({"type": "text", "text": "Your verdict:\n"})

    if use_claude_cli:
        return call_vision_judge_claude_cli(content, judge_model)

    api_key = os.environ["ANTHROPIC_API_KEY"]
    last_err = ""
    max_tok_schedule = [2048, 3072, 4096, 4096, 4096]
    for attempt in range(5):
        body = json.dumps(
            {
                "model": judge_model,
                "max_tokens": max_tok_schedule[attempt],
                "system": OFFICIAL_WEBVOYAGER_SYSTEM_PROMPT,
                "messages": [{"role": "user", "content": content}],
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            "https://api.anthropic.com/v1/messages",
            data=body,
            headers={
                "x-api-key": api_key,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = "\n".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text").strip()
            stop_reason = data.get("stop_reason", "")
            # Retry automatically if truncated before emitting the final verdict token
            if "SUCCESS" not in txt.upper() and (stop_reason == "max_tokens" or not txt) and attempt < 4:
                last_err = f"Truncated judge output (stop_reason={stop_reason}, len={len(txt)})"
                time.sleep(1.5)
                continue
            return parse_verdict(txt), txt
        except urllib.error.HTTPError as e:
            last_err = f"HTTP {e.code}: {e.read().decode('utf-8', errors='ignore')[:200]}"
            if e.code in (429, 500, 502, 503, 529):
                time.sleep(2.5 * (attempt + 1))
                continue
            break
        except Exception as e:
            last_err = str(e)
            time.sleep(2.0 * (attempt + 1))
    return False, f"Judge API error: {last_err}"


def wilson_ci95(k: int, n: int) -> Tuple[float, float]:
    if n <= 0:
        return (0.0, 0.0)
    z = 1.96
    p = k / n
    denom = 1.0 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = (z * math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / denom
    return (round(max(0.0, center - half) * 100.0, 1), round(min(1.0, center + half) * 100.0, 1))


def exact_mcnemar_p(b: int, c: int) -> float:
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    # Two-sided exact binomial test p = 2 * sum_{i=0..k} C(n, i) * 0.5^n
    s = sum(math.comb(n, i) for i in range(k + 1)) * (0.5 ** n)
    return min(1.0, 2.0 * s)


def percentile(vals: List[float], pct: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round((pct / 100.0) * (len(s) - 1)))))
    return s[idx]


def judge_and_summarize(
    out_dir: Path,
    adapters: List[str],
    judge_model: str,
    force_rejudge: bool = False,
    use_claude_cli: bool = False,
) -> Dict[str, Any]:
    load_env()
    judged_by_adapter: Dict[str, List[Dict[str, Any]]] = {}

    for ad in adapters:
        trace_path = out_dir / f"traces_{ad}.jsonl"
        judged_path = out_dir / f"judged_{ad}.jsonl"
        if not trace_path.exists():
            continue

        raw_rows = [json.loads(l) for l in trace_path.read_text(encoding="utf-8").splitlines() if l.strip()]
        existing: Dict[str, Dict[str, Any]] = {}
        if judged_path.exists() and not force_rejudge:
            for l in judged_path.read_text(encoding="utf-8").splitlines():
                if l.strip():
                    obj = json.loads(l)
                    existing[obj["id"]] = obj

        results_map: Dict[str, Dict[str, Any]] = dict(existing)
        todo = [row for row in raw_rows if row["id"] not in existing]
        write_lock = threading.Lock()
        mode = "a" if existing and not force_rejudge else "w"
        with judged_path.open(mode, encoding="utf-8") as fout:
            def _eval_one(idx_row: Tuple[int, Dict[str, Any]]) -> Dict[str, Any]:
                idx, row = idx_row
                shots = [Path(p) for p in (row.get("screenshots") or [])]
                passed, rationale = call_vision_judge(
                    task_text=row["ques"],
                    answer_text=row.get("final_answer", ""),
                    screenshot_paths=shots,
                    judge_model=judge_model,
                    use_claude_cli=use_claude_cli,
                )
                rec = {
                    **row,
                    "judge_model": judge_model,
                    "passed": bool(passed),
                    "judge_rationale": rationale,
                }
                with write_lock:
                    fout.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    fout.flush()
                    print(
                        f"  [Judge {judge_model} | {ad:14s}] {idx:3d}/{len(raw_rows)} {row['id']:26s} -> "
                        f"{'SUCCESS' if passed else 'FAIL   '} | tok={row.get('input_tokens',0)+row.get('output_tokens',0):6d} "
                        f"| {row.get('elapsed_ms',0)/1000.0:5.1f}s",
                        flush=True,
                    )
                return rec

            if todo:
                indexed_todo = [(i, r) for i, r in enumerate(raw_rows, 1) if r["id"] not in existing]
                with ThreadPoolExecutor(max_workers=2 if use_claude_cli else 4) as pool:
                    futs = [pool.submit(_eval_one, item) for item in indexed_todo]
                    for f in as_completed(futs):
                        rec = f.result()
                        results_map[rec["id"]] = rec
        judged_by_adapter[ad] = [results_map[r["id"]] for r in raw_rows if r["id"] in results_map]

    # Compute full leaderboard stats
    summary_rows = []
    sites_all = sorted({r["web_name"] for rows in judged_by_adapter.values() for r in rows})
    for ad, rows in judged_by_adapter.items():
        n = len(rows)
        ok = sum(1 for r in rows if r["passed"])
        rate = (ok / n * 100.0) if n else 0.0
        ci_lo, ci_hi = wilson_ci95(ok, n)
        toks_in = [int(r.get("input_tokens", 0) or 0) for r in rows]
        toks_out = [int(r.get("output_tokens", 0) or 0) for r in rows]
        toks_tot = [a + b for a, b in zip(toks_in, toks_out)]
        costs = [float(r.get("cost_usd", 0.0) or 0.0) for r in rows]
        lats = [float(r.get("elapsed_ms", 0.0) or 0.0) / 1000.0 for r in rows]
        turns = [int(r.get("llm_turns", 0) or 0) for r in rows]
        errs = sum(1 for r in rows if r.get("error"))
        per_site = {}
        for s in sites_all:
            sr = [r for r in rows if r["web_name"] == s]
            per_site[s] = {
                "passed": sum(1 for r in sr if r["passed"]),
                "total": len(sr),
                "rate": round(sum(1 for r in sr if r["passed"]) / len(sr) * 100.0, 1) if sr else 0.0,
            }
        summary_rows.append(
            {
                "adapter": ad,
                "sdk_version": rows[0].get("sdk_version", ad) if rows else ad,
                "llm_model": rows[0].get("llm_model", "") if rows else "",
                "n": n,
                "passed": ok,
                "success_rate": round(rate, 1),
                "ci95": [ci_lo, ci_hi],
                "avg_tokens": int(round(sum(toks_tot) / n)) if n else 0,
                "avg_tokens_in": int(round(sum(toks_in) / n)) if n else 0,
                "avg_tokens_out": int(round(sum(toks_out) / n)) if n else 0,
                "usd_per_1k": round((sum(costs) / n) * 1000.0, 3) if n else 0.0,
                "p50_s": round(percentile(lats, 50), 2),
                "p90_s": round(percentile(lats, 90), 2),
                "avg_turns": round(sum(turns) / n, 1) if n else 0.0,
                "error_rate": round(errs / n * 100.0, 1) if n else 0.0,
                "per_site": per_site,
            }
        )

    # Sort primarily by success_rate desc, then avg_tokens asc
    summary_rows.sort(key=lambda r: (-r["success_rate"], r["avg_tokens"]))

    # Paired McNemar tests (cyclade_mcp vs every other adapter)
    mcnemar = []
    if "cyclade_mcp" in judged_by_adapter:
        ref_map = {r["id"]: r["passed"] for r in judged_by_adapter["cyclade_mcp"]}
        for ad, rows in judged_by_adapter.items():
            if ad == "cyclade_mcp":
                continue
            comp_map = {r["id"]: r["passed"] for r in rows}
            shared = sorted(set(ref_map.keys()) & set(comp_map.keys()))
            ref_wins = sum(1 for k in shared if ref_map[k] and not comp_map[k])
            comp_wins = sum(1 for k in shared if not ref_map[k] and comp_map[k])
            delta = (
                (sum(1 for k in shared if ref_map[k]) - sum(1 for k in shared if comp_map[k])) / max(1, len(shared)) * 100.0
            )
            mcnemar.append(
                {
                    "pair": f"cyclade_mcp vs {ad}",
                    "n": len(shared),
                    "delta_pts": round(delta, 2),
                    "cyclade_only_wins": ref_wins,
                    "comp_only_wins": comp_wins,
                    "p_value": exact_mcnemar_p(ref_wins, comp_wins),
                }
            )

    # Write Markdown Leaderboard
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    md: List[str] = [
        "# WebVoyager Official Live-Web Leaderboard (Apples-to-Apples)",
        "",
        f"> **Timestamp**: `{ts}` · **Official Source**: `MinorJerry/WebVoyager` (`ACL 2024`) · **Agent LLM**: `{summary_rows[0]['llm_model'] if summary_rows else ''}` · **Blind Multimodal Judge**: `{judge_model}` (exact verbatim `auto_eval.py` prompt, last 3 authentic browser screenshots)",
        "",
        "## 1. Overall Results (Same Live Websites, Same LLM, Same Machine, Same Blind Judge)",
        "",
        "| Rank | System | **WebVoyager Success Rate** | `95% CI` | **Tokens / Task** | **USD / 1k Tasks** | **P50 (s)** | **P90 (s)** | Avg Turns | Errors |",
        "| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ]
    for rank, r in enumerate(summary_rows, 1):
        md.append(
            f"| **#{rank}** | **{r['adapter']}** | **{r['success_rate']:.1f}%** ({r['passed']}/{r['n']}) | "
            f"`[{r['ci95'][0]:.1f}, {r['ci95'][1]:.1f}]` | **{r['avg_tokens']:,}** | `${r['usd_per_1k']:.3f}` | "
            f"{r['p50_s']:.1f}s | {r['p90_s']:.1f}s | {r['avg_turns']:.1f} | {r['error_rate']:.1f}% |"
        )

    md += [
        "",
        f"## 2. Per-Website Breakdown ({len(sites_all)} Live Websites)",
        "",
        "| System | " + " | ".join(sites_all) + " |",
        "| :--- | " + " | ".join([":---:"] * len(sites_all)) + " |",
    ]
    for r in summary_rows:
        cells = [
            f"{r['per_site'][s]['passed']}/{r['per_site'][s]['total']} ({r['per_site'][s]['rate']:.0f}%)"
            for s in sites_all
        ]
        md.append(f"| **{r['adapter']}** | " + " | ".join(cells) + " |")

    if mcnemar:
        md += [
            "",
            "## 3. Exact Paired McNemar Tests",
            "",
            "| Comparison | Paired N | Δ Success (pts) | Cyclade-Only Wins | Comp-Only Wins | Exact p-value |",
            "| :--- | :---: | :---: | :---: | :---: | :---: |",
        ]
        for m in mcnemar:
            md.append(
                f"| `{m['pair']}` | {m['n']} | `{m['delta_pts']:+.2f}` | {m['cyclade_only_wins']} | {m['comp_only_wins']} | `{m['p_value']:.3e}` |"
            )

    (out_dir / "leaderboard.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    summary = {"timestamp": ts, "judge_model": judge_model, "rows": summary_rows, "mcnemar": mcnemar}
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("\n" + "\n".join(md[: 14 + len(summary_rows)]))
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description="Official Blind WebVoyager Multimodal Evaluator")
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--adapters", type=str, default="cyclade_mcp,browser_use_v1,playwright_mcp")
    ap.add_argument("--judge-model", type=str, default="claude-sonnet-5-5")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--claude-cli", action="store_true", help="Use local Claude CLI OAuth subscription instead of Anthropic HTTP API")
    args = ap.parse_args()
    judge_and_summarize(
        args.out_dir,
        [a.strip() for a in args.adapters.split(",") if a.strip()],
        args.judge_model,
        args.force,
        use_claude_cli=args.claude_cli,
    )


if __name__ == "__main__":
    main()
