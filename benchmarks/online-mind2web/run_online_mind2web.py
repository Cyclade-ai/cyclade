#!/usr/bin/env python3
"""
1-Command Official `Online-Mind2Web` Benchmark Runner (`cyclade_mcp` ONLY, `--claude-cli` OAuth, $0 API).

Reuses the neutral open-MCP runner (`benchmarks/webvoyager/run_mcp_agent.mjs --claude-cli`) connected
to `@cyclade/mcp`, then evaluates trajectories via the official OSU WebJudge multimodal rubric
(`judge_online_mind2web.py --claude-cli`) and writes Raw + Accessible-Web leaderboards with full
screenshot-backed anti-bot/dead-site audit proofs.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

OM2W_DIR = Path(__file__).resolve().parent
REPO_ROOT = OM2W_DIR.parents[1]
WV_AGENT = REPO_ROOT / "benchmarks/webvoyager/run_mcp_agent.mjs"


def find_node() -> str:
    for cand in [
        os.environ.get("CYCLADE_NODE_BIN", ""),
        os.environ.get("NODE_BIN", ""),
        shutil.which("node") or "",
    ]:
        if cand and Path(cand).exists():
            return cand
    raise RuntimeError("Node.js binary not found on PATH (or set CYCLADE_NODE_BIN)")


def find_chrome() -> str:
    for cand in [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome") or "",
        shutil.which("chromium") or "",
    ]:
        if cand and Path(cand).exists():
            return cand
    pw_cache = Path.home() / "Library/Caches/ms-playwright"
    if pw_cache.exists():
        for hit in sorted(
            pw_cache.glob("chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
            reverse=True,
        ):
            return str(hit)
    raise RuntimeError("Chromium binary not found")


NEUTRAL_OM2W_GUIDANCE = (
    "When a task specifies filtering, sorting, or exact numeric/date/price ranges, apply the website's "
    "UI filter and sort controls directly (opening collapsed filter accordions or panels when needed) "
    "rather than relying solely on keyword search, and ensure the final visible viewport clearly shows "
    "the applied filters and matching target results rather than the page footer."
)


def main() -> None:
    ap = argparse.ArgumentParser(description="Official Online-Mind2Web Runner (cyclade_mcp ONLY)")
    ap.add_argument("--tasks-json", type=Path, default=OM2W_DIR / "dataset/online_mind2web_300.json")
    ap.add_argument("--model", type=str, default="claude-sonnet-5-5")
    ap.add_argument("--judge-model", type=str, default="claude-sonnet-5-5")
    ap.add_argument("--max-turns", type=int, default=45)
    ap.add_argument("--locale", type=str, default="en-US", help="Browser locale override (default: en-US)")
    ap.add_argument("--timezone", type=str, default="America/New_York", help="Browser timezone override (default: America/New_York)")
    ap.add_argument("--proxy", type=str, default="", help="Optional HTTP/SOCKS proxy server URL")
    ap.add_argument("--out-dir", type=Path, default=OM2W_DIR / "results/online_mind2web_300_cyclade1")
    ap.add_argument("--headful", action="store_true", help="Launch real headful Chrome window")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--claude-cli", action="store_true", default=True, help="Use local Claude CLI OAuth ($0 API billing, default on)")
    ap.add_argument("--use-api", action="store_true", help="Override default --claude-cli to use Anthropic HTTP API")
    ap.add_argument("--skip-judge", action="store_true")
    args = ap.parse_args()

    use_cli = not args.use_api
    node_bin = find_node()
    chrome_bin = find_chrome()
    mcp_srv = str(REPO_ROOT / "packages/mcp-server/cyclade-mcp.mjs")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    out_jsonl = args.out_dir / "traces_cyclade_mcp.jsonl"
    shots_dir = args.out_dir / "screenshots"

    env = dict(os.environ)
    if use_cli:
        env.pop("ANTHROPIC_API_KEY", None)

    mcp_cmd = f"{node_bin} {mcp_srv} --cdp-endpoint {{CDP_URL}}"
    if args.locale:
        mcp_cmd += f" --locale {args.locale}"
    if args.timezone:
        mcp_cmd += f" --timezone {args.timezone}"

    agent_cmd = [
        node_bin, str(WV_AGENT),
        "--tasks-json", str(args.tasks_json),
        "--out-jsonl", str(out_jsonl),
        "--shots-dir", str(shots_dir),
        "--adapter-name", "cyclade_mcp",
        "--sdk-version", "Cyclade Browser (Retina + Cyclade-1 + Cyclade-1D)",
        "--mcp-cmd", mcp_cmd,
        "--model", args.model,
        "--max-turns", str(args.max_turns),
        "--chrome", chrome_bin,
        "--locale", args.locale,
        "--timezone", args.timezone,
        "--system-prompt-extra", NEUTRAL_OM2W_GUIDANCE,
        *(["--proxy", args.proxy] if args.proxy else []),
        *(["--headful"] if args.headful else []),
        *(["--claude-cli"] if use_cli else []),
        *(["--resume"] if args.resume else []),
    ]

    print(
        f"=== Online-Mind2Web Benchmark | tasks={args.tasks_json.name} | adapter=cyclade_mcp | "
        f"LLM={args.model} | Judge={args.judge_model} | max_turns={args.max_turns} | "
        f"locale={args.locale} | tz={args.timezone} | claude_cli={use_cli} ===",
        flush=True,
    )
    subprocess.run(agent_cmd, check=True, cwd=str(REPO_ROOT), env=env)

    if not args.skip_judge:
        judge_cmd = [
            sys.executable, str(OM2W_DIR / "judge_online_mind2web.py"),
            "--out-dir", str(args.out_dir),
            "--adapter", "cyclade_mcp",
            "--judge-model", args.judge_model,
            *(["--claude-cli"] if use_cli else []),
        ]
        subprocess.run(judge_cmd, check=True, cwd=str(REPO_ROOT), env=env)


if __name__ == "__main__":
    main()
