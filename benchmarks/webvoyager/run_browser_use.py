#!/usr/bin/env python3
"""
Official WebVoyager Runner for `browser-use` v1.0.9 (Apples-to-Apples).

Runs unmodified `browser-use` v1.0.9 `Agent` + `ChatAnthropic("claude-haiku-5-5")` on the
exact same WebVoyager tasks, saving up to the last 3 authentic browser viewport PNG screenshots
for the official blind multimodal WebVoyager evaluator (`judge_webvoyager.py`).
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List

from browser_use import Agent, Browser, ChatAnthropic

WV_DIR = Path(__file__).resolve().parent
REPO_ROOT = WV_DIR.parents[1]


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


def load_pricing(model: str) -> Dict[str, float]:
    try:
        tbl = json.loads((REPO_ROOT / "benchmarks/cyclade-webbench/PRICING_TABLE.json").read_text(encoding="utf-8"))
        clean = model.replace("anthropic/", "")
        if clean in tbl.get("llm_models", {}):
            return tbl["llm_models"][clean]
    except Exception:
        pass
    if "haiku" in model.lower():
        return {"input_per_1m_tokens": 0.10, "output_per_1m_tokens": 0.50}
    return {"input_per_1m_tokens": 3.00, "output_per_1m_tokens": 15.00}


def safe_id(s: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "_", str(s or "task"))


async def run_task(
    task: Dict[str, Any],
    model: str,
    max_steps: int,
    chrome_path: str,
    pricing: Dict[str, float],
    shots_root: Path,
    headful: bool = False,
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    shot_dir = shots_root / safe_id(task["id"])
    shot_dir.mkdir(parents=True, exist_ok=True)
    saved_shots: List[str] = []

    llm = ChatAnthropic(model=model, api_key=os.environ["ANTHROPIC_API_KEY"])
    browser = Browser("chromium", executable_path=chrome_path, headless=not headful, keep_alive=True)

    final_answer = ""
    final_url = task["web"]
    tin = 0
    tout = 0
    cost_usd = 0.0
    n_steps = 0
    error_msg = ""

    try:
        prompt = (
            f"Open {task['web']}. Complete EVERY part of this WebVoyager task on the live website: "
            f"{task['ques']} "
            "Dismiss any blocking cookie banner if present, keep the final relevant result visible in the browser, "
            "and report the exact verified answer concisely."
        )
        agent = Agent(task=prompt, llm=llm, browser=browser, judge=False)
        hist = await asyncio.wait_for(agent.run(max_steps=max_steps), timeout=240.0)

        usage = (hist.usage if hasattr(hist, "usage") and isinstance(hist.usage, dict) else {}) or {}
        tin = int(usage.get("input", 0) or 0)
        tout = int(usage.get("output", 0) or 0)
        cost_usd = round((tin * pricing["input_per_1m_tokens"] + tout * pricing["output_per_1m_tokens"]) / 1_000_000.0, 6)
        final_answer = str(hist.final_result() or "") if hasattr(hist, "final_result") else ""
        if hasattr(hist, "number_of_steps"):
            n_steps = int(hist.number_of_steps() or 0)

        # Save up to last 2 intermediate screenshots captured by browser-use + 1 authentic final CDP screenshot
        try:
            raw_shots = list(hist.screenshots() or []) if hasattr(hist, "screenshots") else []
            non_empty = [s for s in raw_shots if isinstance(s, str) and len(s) > 200]
            for idx, b64 in enumerate(non_empty[-2:], 1):
                p = shot_dir / f"step_{idx:02d}.png"
                p.write_bytes(base64.b64decode(b64))
                saved_shots.append(str(p))
        except Exception:
            pass

        try:
            targets = browser._cdp()("Target.getTargets").get("targetInfos") or []
            pages = [t for t in targets if t.get("type") == "page" and str(t.get("url", "")).startswith("http")]
            if pages:
                final_url = str(pages[-1].get("url") or final_url)
                tid = pages[-1].get("targetId")
                if tid:
                    att = browser._cdp()("Target.attachToTarget", targetId=tid, flatten=True)
                    sid = att.get("sessionId")
                    if sid:
                        shot = browser._cdp()("Page.captureScreenshot", session_id=sid, format="png", fromSurface=True)
                        if shot and shot.get("data"):
                            fp = shot_dir / "final.png"
                            fp.write_bytes(base64.b64decode(shot["data"]))
                            saved_shots.append(str(fp))
        except Exception:
            pass
    except Exception as e:
        error_msg = str(e)
    finally:
        try:
            await asyncio.wait_for(browser.close(), timeout=15.0)
        except Exception:
            pass

    return {
        "id": task["id"],
        "web_name": task["web_name"],
        "web": task["web"],
        "ques": task["ques"],
        "adapter": "browser_use_v1",
        "sdk_version": "browser-use==1.0.9",
        "llm_model": model,
        "input_tokens": tin,
        "output_tokens": tout,
        "cost_usd": cost_usd,
        "bytes_sent_to_cloud": int((tin + tout) * 4),
        "elapsed_ms": int(round((time.perf_counter() - t0) * 1000.0)),
        "llm_turns": n_steps,
        "tool_calls": n_steps,
        "final_url": final_url,
        "final_answer": final_answer,
        "screenshots": saved_shots[-3:],
        "error": error_msg,
    }


async def amain() -> None:
    load_env()
    ap = argparse.ArgumentParser(description="Official WebVoyager Runner for browser-use v1.0.9")
    ap.add_argument("--tasks-json", type=Path, required=True)
    ap.add_argument("--out-jsonl", type=Path, required=True)
    ap.add_argument("--shots-dir", type=Path, required=True)
    ap.add_argument("--model", type=str, default="claude-haiku-5-5")
    ap.add_argument("--max-steps", type=int, default=15)
    ap.add_argument("--chrome", type=str, default="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    ap.add_argument("--offset", type=int, default=0)
    ap.add_argument("--headful", action="store_true", help="Launch headful Chromium window")
    ap.add_argument("--resume", action="store_true")
    args = ap.parse_args()

    ds = json.loads(args.tasks_json.read_text(encoding="utf-8"))
    tasks = ds["tasks"] if isinstance(ds, dict) else ds
    pricing = load_pricing(args.model)
    off = (args.offset % len(tasks)) if tasks else 0
    ordered_tasks = tasks[off:] + tasks[:off] if off else tasks

    done = set()
    if args.resume and args.out_jsonl.exists():
        for ln in args.out_jsonl.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                try:
                    done.add(json.loads(ln)["id"])
                except Exception:
                    pass
    else:
        args.out_jsonl.parent.mkdir(parents=True, exist_ok=True)
        args.out_jsonl.write_text("", encoding="utf-8")

    shots_root = args.shots_dir / "browser_use_v1"
    shots_root.mkdir(parents=True, exist_ok=True)

    for i, task in enumerate(ordered_tasks, 1):
        if task["id"] in done:
            continue
        rec = await run_task(task, args.model, args.max_steps, args.chrome, pricing, shots_root, headful=args.headful)
        with args.out_jsonl.open("a", encoding="utf-8") as fout:
            fout.write(json.dumps(rec, ensure_ascii=False) + "\n")
        print(
            f"  [browser_use_v1|{args.model}] {i:3d}/{len(tasks)} {task['id']:26s} | "
            f"steps={rec['llm_turns']} tok={rec['input_tokens']}+{rec['output_tokens']} "
            f"({rec['elapsed_ms']/1000.0:.1f}s) shots={len(rec['screenshots'])}"
            + (f" ERR={rec['error'][:60]}" if rec["error"] else ""),
            flush=True,
        )


if __name__ == "__main__":
    asyncio.run(amain())
