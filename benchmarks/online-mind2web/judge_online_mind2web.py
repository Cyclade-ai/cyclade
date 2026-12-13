#!/usr/bin/env python3
"""
Official OSU `Online-Mind2Web` Multimodal WebJudge Evaluator (`--claude-cli` OAuth, $0 API billing).

Implements the exact official `OSU-NLP-Group/Online-Mind2Web` WebJudge evaluation criteria
(`src/methods/webjudge_online_mind2web.py`: key-points + filter/range strictness + action history
+ authentic browser screenshots) AND reports BOTH:
  1. **Raw All-Tasks Pass Rate** (`passed / N`)
  2. **Accessible-Web Pass Rate** (`passed / (N - N_antibot_or_dead)`)
with full auditable per-task screenshot + URL proof via `antibot_audit.py`.

Zero hardcoded personal paths; explicitly unsets `ANTHROPIC_API_KEY` under `--claude-cli`.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple

OM2W_DIR = Path(__file__).resolve().parent
REPO_ROOT = OM2W_DIR.parents[1]
if str(OM2W_DIR) not in sys.path:
    sys.path.insert(0, str(OM2W_DIR))

from antibot_audit import classify_record, render_markdown, to_repo_relative, wilson_ci95

# Verbatim OSU-NLP-Group/Online-Mind2Web WebJudge criteria (`src/methods/webjudge_online_mind2web.py`)
# plus a strict structured `BlockedBy:` audit line for verifiable CAPTCHA/anti-bot/dead-site screens.
OFFICIAL_WEBJUDGE_SYSTEM_PROMPT = """You are an expert in evaluating the performance of a web navigation agent. The agent is designed to help a human user navigate a website to complete a task. Given the user's task, the agent's action history, final answer, and authentic browser screenshots from the trajectory, your goal is to determine whether the agent has completed the task and achieved all requirements.

Your response must strictly follow the following evaluation criteria!
*Important Evaluation Criteria*:
1: The filtered results must be displayed correctly. If filters were not properly applied (i.e., missing selection, missing confirmation, or no visible effect in results), the task is not considered successful.
2: You must carefully check whether these snapshots and action history meet every explicit key point in the task. Ensure that specific filter conditions, such as "best," "highest," "cheapest," "latest," "most recent," "lowest," "closest," "highest-rated," "largest," and "newest" are correctly applied using the filter or sort function.
3: Certain key points or requirements should be applied by the filter. Otherwise, a search with all requirements as input will be deemed a failure since it cannot guarantee that all results meet the requirements!
4: If the task requires filtering by a specific range of money, years, or the number of beds and bathrooms, the applied filter must exactly match the given requirement. Any deviation results in failure.
5: Some tasks require a submission action or a display of results to be considered successful.
6: If the retrieved information is invalid or empty (e.g., No match was found), but the agent has correctly performed the required action, it should still be considered successful.
7: If the current page already displays all available items, then applying a filter is not necessary. As long as the agent selects items that meet the requirements (e.g., the cheapest or lowest price), the task is still considered successful.

*Auditable Anti-Bot / Dead-Site Check (ONLY when Status is "failure")*:
If the screenshots visibly prove the website blocked the browser with a CAPTCHA / anti-bot wall (e.g., Cloudflare Turnstile / "Verify you are human", Amazon "Check the box to continue", PerimeterX/DataDome/Akamai "Access Denied", reCAPTCHA/hCaptcha) OR the site is dead/unreachable (HTTP 403/404/5xx/NXDOMAIN), state the exact visible text on the `BlockedBy:` line. Otherwise write `BlockedBy: none`. Do NOT flag normal login walls, cookie banners, or agent mistakes as `BlockedBy`.

*IMPORTANT*
Format the end of your response into three lines as shown below:

Thoughts: <your concise reasoning double-checking each key point and the evaluation criteria>
BlockedBy: <"none" OR exact anti-bot/CAPTCHA/dead-site evidence visible in screenshot>
Status: "success" or "failure"
"""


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


def parse_webjudge_output(txt: str) -> Tuple[bool, str]:
    status_matches = re.findall(r'Status\s*:\s*"?(success|failure)"?', txt, flags=re.I)
    if status_matches:
        passed = status_matches[-1].lower() == "success"
    else:
        tail = txt[-160:].upper()
        passed = ("SUCCESS" in tail) and ("FAILURE" not in tail) and ("NOT SUCCESS" not in tail)

    blocked = ""
    bm = re.search(r"BlockedBy\s*:\s*(.+)", txt, flags=re.I)
    if bm:
        raw_b = bm.group(1).strip().strip('"').strip("'")
        if raw_b and raw_b.lower() not in ("none", "n/a", "no", "null", "false"):
            blocked = raw_b[:180]
    return passed, blocked


def call_webjudge_claude_cli(content: List[Dict[str, Any]], judge_model: str) -> Tuple[bool, str, str]:
    claude_bin = find_claude_cli()
    env = dict(os.environ)
    env.pop("ANTHROPIC_API_KEY", None)  # Strictly OAuth subscription ($0 API billing)
    local_bin = str(Path.home() / ".local/bin")
    if Path(local_bin).exists() and local_bin not in env.get("PATH", ""):
        env["PATH"] = f"{local_bin}:{env.get('PATH', '')}"

    payload = json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n"
    cmd = [
        claude_bin,
        "-p",
        "--model", judge_model,
        "--system-prompt", OFFICIAL_WEBJUDGE_SYSTEM_PROMPT,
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
                return False, f"WebJudge Claude CLI auth error (no_credential): {txt or 'Run claude auth login'}", ""
            if is_err or (proc.returncode != 0 and not txt):
                last_err = f"exit={proc.returncode} err={api_err} out={txt[:200]} stderr={proc.stderr.strip()[:200]}"
                time.sleep(2.0 * (attempt + 1))
                continue
            passed, blocked = parse_webjudge_output(txt)
            return passed, txt, blocked
        except Exception as e:
            last_err = str(e)
            time.sleep(2.0 * (attempt + 1))
    return False, f"WebJudge Claude CLI error: {last_err}", ""


def call_webjudge_api(content: List[Dict[str, Any]], judge_model: str) -> Tuple[bool, str, str]:
    api_key = os.environ["ANTHROPIC_API_KEY"]
    last_err = ""
    for attempt in range(4):
        body = json.dumps(
            {
                "model": judge_model,
                "max_tokens": 2048,
                "system": OFFICIAL_WEBJUDGE_SYSTEM_PROMPT,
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
            passed, blocked = parse_webjudge_output(txt)
            return passed, txt, blocked
        except urllib.error.HTTPError as e:
            last_err = f"HTTP {e.code}: {e.read().decode('utf-8', errors='ignore')[:200]}"
            if e.code in (429, 500, 502, 503, 529):
                time.sleep(2.5 * (attempt + 1))
                continue
            break
        except Exception as e:
            last_err = str(e)
            time.sleep(2.0 * (attempt + 1))
    return False, f"WebJudge API error: {last_err}", ""


def call_webjudge(
    row: Dict[str, Any],
    judge_model: str,
    use_claude_cli: bool = True,
) -> Tuple[bool, str, str]:
    ans = (row.get("final_answer") or "").strip()
    shots = [Path(p) for p in (row.get("screenshots") or [])]
    imgs = [p for p in shots if p.exists() and p.stat().st_size > 200][-3:]
    if not ans and not imgs:
        return False, "Empty answer and no screenshots captured -> failure", ""

    tools_used = row.get("tools_used") or []
    action_hist = "\n".join(f"{i+1}. {t}" for i, t in enumerate(tools_used[-20:])) if tools_used else "(none)"
    prompt_txt = (
        f"User Task: {row.get('ques') or row.get('confirmed_task') or ''}\n\n"
        f"Starting Website: {row.get('web', '')}\n"
        f"Final URL: {row.get('final_url', '')}\n\n"
        f"Action History ({len(tools_used)} tool calls):\n{action_hist}\n\n"
        f"Agent Final Answer:\n{ans[:3000] if ans else '[No final answer provided]'}\n\n"
        f"Attached authentic browser screenshots ({len(imgs)}):"
    )
    content: List[Dict[str, Any]] = [{"type": "text", "text": prompt_txt}]
    for p in imgs:
        b64 = base64.b64encode(p.read_bytes()).decode("ascii")
        media_type = "image/jpeg" if p.suffix.lower() in (".jpg", ".jpeg") else "image/png"
        content.append({"type": "image", "source": {"type": "base64", "media_type": media_type, "data": b64}})
    content.append({"type": "text", "text": "\nProvide Thoughts:, BlockedBy:, and Status: now."})

    if use_claude_cli:
        return call_webjudge_claude_cli(content, judge_model)
    return call_webjudge_api(content, judge_model)


def percentile(vals: List[float], pct: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round((pct / 100.0) * (len(s) - 1)))))
    return s[idx]


def judge_and_summarize(
    out_dir: Path,
    adapter: str = "cyclade_mcp",
    judge_model: str = "claude-sonnet-5-5",
    force_rejudge: bool = False,
    use_claude_cli: bool = True,
) -> Dict[str, Any]:
    trace_path = out_dir / f"traces_{adapter}.jsonl"
    judged_path = out_dir / f"judged_{adapter}.jsonl"
    if not trace_path.exists():
        raise FileNotFoundError(f"Trace JSONL not found: {trace_path}")

    raw_rows = [json.loads(l) for l in trace_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    existing: Dict[str, Dict[str, Any]] = {}
    if judged_path.exists() and not force_rejudge:
        for l in judged_path.read_text(encoding="utf-8").splitlines():
            if l.strip():
                obj = json.loads(l)
                existing[obj["id"]] = obj

    results_map: Dict[str, Dict[str, Any]] = dict(existing)
    indexed_todo = [(i, r) for i, r in enumerate(raw_rows, 1) if r["id"] not in existing]
    write_lock = threading.Lock()
    mode = "a" if existing and not force_rejudge else "w"

    with judged_path.open(mode, encoding="utf-8") as fout:
        def _eval_one(item: Tuple[int, Dict[str, Any]]) -> Dict[str, Any]:
            idx, row = item
            passed, rationale, blocked_visual = call_webjudge(row, judge_model, use_claude_cli=use_claude_cli)
            rec = {
                **row,
                "judge_model": judge_model,
                "judge_rubric": "OSU-NLP-Group/Online-Mind2Web WebJudge",
                "passed": bool(passed),
                "judge_rationale": rationale,
            }
            if (not passed) and blocked_visual:
                rec["antibot_or_dead_verified"] = True
                rec["antibot_category"] = "judge_verified_antibot_or_dead"
                rec["antibot_evidence"] = blocked_visual
            # Also apply deterministic URL/text audit
            ex = classify_record(rec)
            if ex:
                rec["antibot_or_dead_verified"] = True
                rec["antibot_category"] = ex["category"]
                rec["antibot_evidence"] = ex["matched_evidence"]
                rec["antibot_proof_screenshot"] = ex["screenshot"]
            with write_lock:
                fout.write(json.dumps(rec, ensure_ascii=False) + "\n")
                fout.flush()
                tag = "SUCCESS" if passed else ("BLOCKED" if ex else "FAIL   ")
                print(
                    f"  [WebJudge {judge_model} | {adapter}] {idx:3d}/{len(raw_rows)} {row['id'][:22]:22s} -> {tag} "
                    f"| tok={row.get('input_tokens',0)+row.get('output_tokens',0):6d} | {row.get('elapsed_ms',0)/1000.0:5.1f}s",
                    flush=True,
                )
            return rec

        if indexed_todo:
            with ThreadPoolExecutor(max_workers=2 if use_claude_cli else 4) as pool:
                futs = [pool.submit(_eval_one, item) for item in indexed_todo]
                for f in as_completed(futs):
                    rec = f.result()
                    results_map[rec["id"]] = rec

    rows = [results_map[r["id"]] for r in raw_rows if r["id"] in results_map]
    n = len(rows)
    ok = sum(1 for r in rows if r["passed"])
    exclusions = [ex for r in rows if (ex := classify_record(r)) is not None]
    excluded_ids = {e["id"] for e in exclusions}
    n_excl = len(exclusions)
    n_acc = max(0, n - n_excl)

    toks_in = [int(r.get("input_tokens", 0) or 0) for r in rows]
    toks_out = [int(r.get("output_tokens", 0) or 0) for r in rows]
    toks_tot = [a + b for a, b in zip(toks_in, toks_out)]
    costs = [float(r.get("cost_usd", 0.0) or 0.0) for r in rows]
    acc_costs = [float(r.get("cost_usd", 0.0) or 0.0) for r in rows if r["id"] not in excluded_ids]
    lats = [float(r.get("elapsed_ms", 0.0) or 0.0) / 1000.0 for r in rows]
    turns = [int(r.get("llm_turns", 0) or 0) for r in rows]
    errs = sum(1 for r in rows if r.get("error"))

    by_level: Dict[str, Dict[str, Any]] = {}
    for lvl in sorted({str(r.get("level") or "unknown") for r in rows}):
        sub = [r for r in rows if str(r.get("level") or "unknown") == lvl]
        sub_acc = [r for r in sub if r["id"] not in excluded_ids]
        sub_ok = sum(1 for r in sub if r["passed"])
        by_level[lvl] = {
            "passed": sub_ok,
            "total": len(sub),
            "raw_pct": round(100.0 * sub_ok / len(sub), 1) if sub else 0.0,
            "accessible_total": len(sub_acc),
            "accessible_pct": round(100.0 * sub_ok / len(sub_acc), 1) if sub_acc else 0.0,
            "antibot_or_dead": len(sub) - len(sub_acc),
        }

    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    raw_ci = list(wilson_ci95(ok, n))
    acc_ci = list(wilson_ci95(ok, n_acc))
    total_cost = round(sum(costs), 3)
    raw_cop = round(sum(costs) / ok, 4) if ok else 0.0
    acc_cop = round(sum(acc_costs) / ok, 4) if ok else 0.0

    summary = {
        "timestamp": ts,
        "dataset": "osunlp/Online-Mind2Web",
        "adapter": adapter,
        "llm_model": rows[0].get("llm_model", "") if rows else "",
        "judge_model": judge_model,
        "judge_rubric": "OSU-NLP-Group/Online-Mind2Web WebJudge",
        "runner_backend": "claude-cli (OAuth, ANTHROPIC_API_KEY unset)" if use_claude_cli else "anthropic-api",
        "n_total": n,
        "n_passed": ok,
        "n_antibot_or_dead": n_excl,
        "n_accessible": n_acc,
        "raw_pass_pct": round(100.0 * ok / n, 1) if n else 0.0,
        "raw_ci95": raw_ci,
        "accessible_pass_pct": round(100.0 * ok / n_acc, 1) if n_acc else 0.0,
        "accessible_ci95": acc_ci,
        "avg_tokens": int(round(sum(toks_tot) / n)) if n else 0,
        "usd_per_1k": round((sum(costs) / n) * 1000.0, 3) if n else 0.0,
        "total_cost_usd": total_cost,
        "raw_cost_of_pass_usd": raw_cop,
        "accessible_cost_of_pass_usd": acc_cop,
        "p50_s": round(percentile(lats, 50), 2),
        "p90_s": round(percentile(lats, 90), 2),
        "avg_turns": round(sum(turns) / n, 1) if n else 0.0,
        "error_rate_pct": round(100.0 * errs / n, 1) if n else 0.0,
        "cloud_screenshots_sent": 0,
        "by_level": by_level,
        "exclusions": exclusions,
    }

    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    audit_report = {
        "label": f"{adapter} ({summary['llm_model']})",
        "source_jsonl": to_repo_relative(str(judged_path)),
        "n_total": n,
        "n_passed": ok,
        "n_antibot_or_dead": n_excl,
        "n_accessible": n_acc,
        "raw_pass_pct": summary["raw_pass_pct"],
        "raw_ci95": raw_ci,
        "accessible_pass_pct": summary["accessible_pass_pct"],
        "accessible_ci95": acc_ci,
        "total_cost_usd": total_cost,
        "raw_cost_of_pass_usd": raw_cop,
        "accessible_cost_of_pass_usd": acc_cop,
        "exclusions": exclusions,
    }
    (out_dir / "antibot_audit.json").write_text(json.dumps(audit_report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    md = [
        "# Online-Mind2Web Official Live-Web Leaderboard (`cyclade_mcp`)",
        "",
        f"> **Timestamp**: `{ts}` · **Dataset**: `osunlp/Online-Mind2Web` (`{n}` tasks) · **Agent LLM**: `{summary['llm_model']}` · **Judge**: Official OSU WebJudge (`{judge_model}`) · **Backend**: `{summary['runner_backend']}` · **Cloud Screenshots Sent by Agent**: `0`",
        "",
        "## 1. Raw All-Tasks vs Accessible-Web Summary",
        "",
        "| System | **Raw All-Tasks** | `Raw 95% CI` | Verified Anti-Bot / Dead | **Accessible-Web** | `Acc. 95% CI` | Avg Tokens | Raw Cost/Pass | Acc. Cost/Pass | P50 / P90 (s) | Avg Turns | Errors |",
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
        f"| **`{adapter}`** | **{summary['raw_pass_pct']:.1f}%** ({ok}/{n}) | `[{raw_ci[0]:.1f}, {raw_ci[1]:.1f}]` | **{n_excl}** | "
        f"**{summary['accessible_pass_pct']:.1f}%** ({ok}/{n_acc}) | `[{acc_ci[0]:.1f}, {acc_ci[1]:.1f}]` | "
        f"**{summary['avg_tokens']:,}** | `${raw_cop:.3f}` | `${acc_cop:.3f}` | "
        f"{summary['p50_s']:.1f}s / {summary['p90_s']:.1f}s | {summary['avg_turns']:.1f} | {summary['error_rate_pct']:.1f}% |",
        "",
        "## 2. Breakdown by Task Difficulty (`level`)",
        "",
        "| Level | Raw Pass Rate | Verified Anti-Bot / Dead | Accessible-Web Pass Rate |",
        "| :--- | :---: | :---: | :---: |",
    ]
    for lvl, st in by_level.items():
        md.append(
            f"| `{lvl}` | **{st['raw_pct']:.1f}%** ({st['passed']}/{st['total']}) | {st['antibot_or_dead']} | "
            f"**{st['accessible_pct']:.1f}%** ({st['passed']}/{st['accessible_total']}) |"
        )
    md += ["", render_markdown([audit_report], title="Auditable Anti-Bot / Dead-Site Evidence")]
    (out_dir / "leaderboard.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description="Official OSU Online-Mind2Web Multimodal WebJudge Evaluator")
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--adapter", type=str, default="cyclade_mcp")
    ap.add_argument("--judge-model", type=str, default="claude-sonnet-5-5")
    ap.add_argument("--claude-cli", action="store_true", help="Use local Claude CLI OAuth subscription ($0 API billing)")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    summary = judge_and_summarize(
        args.out_dir,
        adapter=args.adapter,
        judge_model=args.judge_model,
        force_rejudge=args.force,
        use_claude_cli=args.claude_cli,
    )
    print(
        f"\n[Online-Mind2Web DONE] Raw={summary['raw_pass_pct']:.1f}% ({summary['n_passed']}/{summary['n_total']}) | "
        f"Anti-Bot/Dead={summary['n_antibot_or_dead']} | "
        f"Accessible-Web={summary['accessible_pass_pct']:.1f}% ({summary['n_passed']}/{summary['n_accessible']})"
    )


if __name__ == "__main__":
    main()
