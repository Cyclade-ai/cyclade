#!/usr/bin/env python3
"""
Download & Shard the Official `osunlp/Online-Mind2Web` Dataset (300 Tasks, 136 Live Websites).

`osunlp/Online-Mind2Web` is a gated Hugging Face dataset (`gated: auto`). To fetch it:
  1. Accept the dataset terms at https://huggingface.co/datasets/osunlp/Online-Mind2Web
  2. Export `HF_TOKEN` (or run `huggingface-cli login` so `~/.cache/huggingface/token` exists)
  3. Run: `python3 benchmarks/online-mind2web/fetch_dataset.py`

Produces:
  - `dataset/online_mind2web_300.json` (all 300 official tasks, normalized for `run_mcp_agent.mjs`)
  - `dataset/online_mind2web_300_shard{A,B,C}.json` (3 strictly site-disjoint shards for parallel runs)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import urlparse

OM2W_DIR = Path(__file__).resolve().parent
DEFAULT_OUT_DIR = OM2W_DIR / "dataset"
HF_RAW_URL = "https://huggingface.co/datasets/osunlp/Online-Mind2Web/resolve/main/Online_Mind2Web.json"


def resolve_hf_token(cli_token: str = "") -> str:
    if cli_token:
        return cli_token.strip()
    for env_key in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"):
        val = (os.environ.get(env_key) or "").strip()
        if val:
            return val
    cache_tok = Path.home() / ".cache" / "huggingface" / "token"
    if cache_tok.exists():
        return cache_tok.read_text(encoding="utf-8", errors="ignore").strip()
    return ""


def load_raw_records(local_file: Path | None, token: str) -> List[Dict[str, Any]]:
    if local_file:
        text = local_file.read_text(encoding="utf-8")
    else:
        headers = {"User-Agent": "cyclade-benchmark/1.0"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(HF_RAW_URL, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                text = resp.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                print(
                    "ERROR: Hugging Face returned HTTP "
                    f"{e.code} for gated dataset `osunlp/Online-Mind2Web`.\n"
                    "  1. Accept access at: https://huggingface.co/datasets/osunlp/Online-Mind2Web\n"
                    "  2. Set HF_TOKEN (or run `huggingface-cli login`) and re-run this script,\n"
                    "     or pass `--local-file /path/to/Online_Mind2Web.json`.",
                    file=sys.stderr,
                )
                sys.exit(2)
            raise

    stripped = text.strip()
    if stripped.startswith("["):
        data = json.loads(stripped)
        if not isinstance(data, list):
            raise ValueError("Expected JSON array in Online_Mind2Web.json")
        return data
    return [json.loads(line) for line in stripped.splitlines() if line.strip()]


def normalize_and_shard(raw_rows: List[Dict[str, Any]], out_dir: Path, n_shards: int = 3) -> Dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    tasks: List[Dict[str, Any]] = []
    by_host: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    levels: Dict[str, int] = defaultdict(int)

    for idx, r in enumerate(raw_rows):
        tid = str(r.get("task_id") or r.get("id") or f"om2w_{idx:03d}").strip()
        website = str(r.get("website") or r.get("web") or "").strip()
        if website and not website.startswith(("http://", "https://")):
            website = "https://" + website
        host = (urlparse(website).hostname or "unknown").lower().removeprefix("www.")
        ques = str(r.get("confirmed_task") or r.get("ques") or r.get("task") or "").strip()
        level = str(r.get("level") or "unknown").strip().lower()
        ref_len = r.get("reference_length")
        rec = {
            "id": tid,
            "task_id": tid,
            "web_name": host,
            "web": website,
            "ques": ques,
            "confirmed_task": ques,
            "level": level,
            **({"reference_length": int(ref_len)} if ref_len is not None else {}),
        }
        tasks.append(rec)
        by_host[host].append(rec)
        levels[level] += 1

    raw_bytes = json.dumps(tasks, sort_keys=True, ensure_ascii=False).encode("utf-8")
    meta = {
        "dataset": "osunlp/Online-Mind2Web",
        "split": "test",
        "n_tasks": len(tasks),
        "n_sites": len(by_host),
        "levels": dict(sorted(levels.items())),
        "sha256": hashlib.sha256(raw_bytes).hexdigest(),
        "source_url": "https://huggingface.co/datasets/osunlp/Online-Mind2Web",
    }

    full_path = out_dir / f"online_mind2web_{len(tasks)}.json"
    full_path.write_text(json.dumps({**meta, "tasks": tasks}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Greedy bin-pack site groups into N strictly site-disjoint shards (zero same-site collision in parallel)
    shards: List[List[Dict[str, Any]]] = [[] for _ in range(n_shards)]
    shard_hosts: List[set[str]] = [set() for _ in range(n_shards)]
    for host, group in sorted(by_host.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        best = min(range(n_shards), key=lambda i: len(shards[i]))
        shards[best].extend(group)
        shard_hosts[best].add(host)

    # Assert strict site disjointness
    for i in range(n_shards):
        for j in range(i + 1, n_shards):
            overlap = shard_hosts[i] & shard_hosts[j]
            assert not overlap, f"Shard host overlap: {overlap}"

    shard_names = [chr(ord("A") + i) for i in range(n_shards)]
    shard_info = {}
    for sname, sh, sh_hosts in zip(shard_names, shards, shard_hosts):
        sp = out_dir / f"online_mind2web_{len(tasks)}_shard{sname}.json"
        sp.write_text(
            json.dumps(
                {**meta, "shard": f"shard{sname}", "n_tasks": len(sh), "n_sites": len(sh_hosts), "tasks": sh},
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        shard_info[f"shard{sname}"] = {"path": str(sp), "n_tasks": len(sh), "n_sites": len(sh_hosts)}

    return {"meta": meta, "full_path": str(full_path), "shards": shard_info}


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch & shard official osunlp/Online-Mind2Web (300 tasks)")
    ap.add_argument("--local-file", type=Path, default=None, help="Optional local Online_Mind2Web.json path")
    ap.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--shards", type=int, default=3)
    ap.add_argument("--hf-token", type=str, default="")
    args = ap.parse_args()

    token = resolve_hf_token(args.hf_token)
    rows = load_raw_records(args.local_file, token)
    res = normalize_and_shard(rows, args.out_dir, n_shards=args.shards)
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
