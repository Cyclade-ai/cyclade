#!/usr/bin/env python3
"""
1-Command Official WebVoyager Benchmark Orchestrator (Cyclade vs Browser-Use vs Playwright MCP).

Runs all requested agents apples-to-apples on the exact same official MinorJerry/WebVoyager tasks,
then executes the exact verbatim official WebVoyager blind multimodal judge (`claude-sonnet-5-5`)
and writes `leaderboard.md` + `summary.json`.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

WV_DIR = Path(__file__).resolve().parent
REPO_ROOT = WV_DIR.parents[1]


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
    # Playwright bundled Chromium fallback
    pw_cache = Path.home() / "Library/Caches/ms-playwright"
    if pw_cache.exists():
        for hit in sorted(pw_cache.glob("chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"), reverse=True):
            return str(hit)
    raise RuntimeError("Chromium binary not found")


def main() -> None:
    ap = argparse.ArgumentParser(description="Official WebVoyager Live-Web Benchmark Orchestrator")
    ap.add_argument("--tasks-json", type=Path, default=WV_DIR / "dataset/webvoyager_100.json")
    ap.add_argument("--adapters", type=str, default="cyclade_mcp,browser_use_v1,playwright_mcp")
    ap.add_argument("--model", type=str, default="claude-haiku-5-5")
    ap.add_argument("--judge-model", type=str, default="claude-sonnet-5-5")
    ap.add_argument("--max-turns", type=int, default=15)
    ap.add_argument("--out-dir", type=Path, default=WV_DIR / "results/webvoyager_100")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--headful", action="store_true", help="Launch real headful Chrome window (same as magnitudedev/webvoyager)")
    ap.add_argument("--keep-last-obs", type=int, default=0, help="Compact tool observations older than last N turns (0=keep all)")
    ap.add_argument("--parallel", action="store_true", help="Run adapters in parallel with staggered site offsets (zero same-site collision)")
    ap.add_argument("--claude-cli", action="store_true", help="Use local Claude CLI OAuth subscription instead of Anthropic HTTP API (unsets ANTHROPIC_API_KEY)")
    ap.add_argument("--skip-judge", action="store_true")
    args = ap.parse_args()

    node_bin = find_node()
    chrome_bin = find_chrome()
    py_bu = str(REPO_ROOT / "benchmarks/cyclade-webbench/sdks/.venv/bin/python")
    mcp_srv = str(REPO_ROOT / "packages/mcp-server/cyclade-mcp.mjs")
    adapters = [a.strip() for a in args.adapters.split(",") if a.strip()]
    args.out_dir.mkdir(parents=True, exist_ok=True)
    shots_dir = args.out_dir / "screenshots"
    res_flag = ["--resume"] if args.resume else []
    headful_flag = ["--headful"] if args.headful else []
    cli_flag = ["--claude-cli"] if args.claude_cli else []
    obs_flag = ["--keep-last-obs", str(args.keep_last_obs)] if args.keep_last_obs > 0 else []

    print(f"=== Official WebVoyager Benchmark | tasks={args.tasks_json.name} | adapters={adapters} | LLM={args.model} | Judge={args.judge_model} | parallel={args.parallel} ===", flush=True)

    cmds = []
    for idx, ad in enumerate(adapters):
        out_jsonl = args.out_dir / f"traces_{ad}.jsonl"
        stagger = (idx * 33) if args.parallel else 0
        if ad == "cyclade_mcp":
            cmd = [
                node_bin, str(WV_DIR / "run_mcp_agent.mjs"),
                "--tasks-json", str(args.tasks_json),
                "--out-jsonl", str(out_jsonl),
                "--shots-dir", str(shots_dir),
                "--adapter-name", "cyclade_mcp",
                "--sdk-version", "Cyclade Browser (Cyclade-1 + Cyclade-1D)",
                "--mcp-cmd", f"{node_bin} {mcp_srv} --cdp-endpoint {{CDP_URL}}",
                "--model", args.model,
                "--max-turns", str(args.max_turns),
                "--chrome", chrome_bin,
                "--offset", str(stagger),
                *headful_flag,
                *cli_flag,
                *obs_flag,
                *res_flag,
            ]
        elif ad == "playwright_mcp":
            cmd = [
                node_bin, str(WV_DIR / "run_mcp_agent.mjs"),
                "--tasks-json", str(args.tasks_json),
                "--out-jsonl", str(out_jsonl),
                "--shots-dir", str(shots_dir),
                "--adapter-name", "playwright_mcp",
                "--sdk-version", "@playwright/mcp@0.0.86",
                "--model", args.model,
                "--max-turns", str(args.max_turns),
                "--chrome", chrome_bin,
                "--offset", str(stagger),
                *headful_flag,
                *cli_flag,
                *obs_flag,
                *res_flag,
            ]
        elif ad == "browser_use_v1":
            cmd = [
                py_bu, str(WV_DIR / "run_browser_use.py"),
                "--tasks-json", str(args.tasks_json),
                "--out-jsonl", str(out_jsonl),
                "--shots-dir", str(shots_dir),
                "--model", args.model,
                "--max-steps", str(args.max_turns),
                "--chrome", chrome_bin,
                "--offset", str(stagger),
                *headful_flag,
                *res_flag,
            ]
        else:
            raise ValueError(f"Unknown adapter: {ad}")
        cmds.append((ad, cmd))

    if args.parallel and len(cmds) > 1:
        procs = []
        for ad, cmd in cmds:
            print(f"  [spawn] {ad} -> {' '.join(cmd[:4])} ...", flush=True)
            procs.append((ad, subprocess.Popen(cmd, cwd=str(REPO_ROOT))))
        failed = []
        for ad, p in procs:
            rc = p.wait()
            if rc != 0:
                failed.append((ad, rc))
        if failed:
            raise RuntimeError(f"Adapter subprocesses failed: {failed}")
    else:
        for ad, cmd in cmds:
            print(f"\n--- Running adapter: {ad} (model={args.model}, max_turns={args.max_turns}) ---", flush=True)
            subprocess.run(cmd, check=True, cwd=str(REPO_ROOT))

    if not args.skip_judge:
        print(f"\n--- Running Official Blind Multimodal WebVoyager Judge ({args.judge_model}) ---", flush=True)
        subprocess.run(
            [
                sys.executable, str(WV_DIR / "judge_webvoyager.py"),
                "--out-dir", str(args.out_dir),
                "--adapters", ",".join(adapters),
                "--judge-model", args.judge_model,
                *cli_flag,
            ],
            check=True,
            cwd=str(REPO_ROOT),
        )


if __name__ == "__main__":
    main()
