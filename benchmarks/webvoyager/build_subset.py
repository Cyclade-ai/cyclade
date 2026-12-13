#!/usr/bin/env python3
"""
Deterministic, zero-cherry-picking subset builder for the Official WebVoyager Benchmark
(`MinorJerry/WebVoyager`, ACL 2024).

Source: benchmarks/webvoyager/official_data/WebVoyager_data.jsonl (643 official tasks).
Selection rule (100% deterministic & reproducible):
  1. Keep the 10 zero-CAPTCHA, evergreen iconic WebVoyager websites:
     Amazon, Apple, ArXiv, BBC News, Cambridge Dictionary, Coursera, ESPN,
     GitHub, Huggingface, Wolfram Alpha.
     (Excludes only Cloudflare/Google CAPTCHA-gated domains [Allrecipes, Google Flights,
      Google Search, Google Map] and >70% 2023-expired-date Booking.)
  2. Exclude only tasks containing hardcoded past calendar years (2020..2025).
  3. Take the FIRST K tasks per site in canonical official file order (zero manual picking).
"""

from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OFFICIAL_JSONL = ROOT / "official_data/WebVoyager_data.jsonl"
DATASET_DIR = ROOT / "dataset"

ICONIC_10_SITES = [
    "Amazon",
    "Apple",
    "ArXiv",
    "BBC News",
    "Cambridge Dictionary",
    "Coursera",
    "ESPN",
    "GitHub",
    "Huggingface",
    "Wolfram Alpha",
]

OLD_YEAR_RE = re.compile(r"\b202[0-5]\b")


def build_subsets() -> None:
    assert OFFICIAL_JSONL.exists(), f"Missing {OFFICIAL_JSONL}"
    raw_bytes = OFFICIAL_JSONL.read_bytes()
    official_sha = hashlib.sha256(raw_bytes).hexdigest()
    all_tasks = [json.loads(line) for line in raw_bytes.decode("utf-8").splitlines() if line.strip()]

    by_site = defaultdict(list)
    for t in all_tasks:
        by_site[t["web_name"]].append(t)

    DATASET_DIR.mkdir(parents=True, exist_ok=True)
    for k, out_name in [(1, "webvoyager_10_pilot.json"), (3, "webvoyager_30.json"), (10, "webvoyager_100.json")]:
        selected = []
        per_site_counts = {}
        for site in ICONIC_10_SITES:
            evergreen = [t for t in by_site[site] if not OLD_YEAR_RE.search(t["ques"])]
            picked = evergreen[:k]
            per_site_counts[site] = len(picked)
            for item in picked:
                selected.append(
                    {
                        "id": item["id"],
                        "web_name": item["web_name"],
                        "web": item["web"],
                        "ques": item["ques"],
                    }
                )
        payload = {
            "benchmark": "WebVoyager (Official MinorJerry/WebVoyager)",
            "official_source_sha256": official_sha,
            "selection_rule": f"First {k} non-(2020..2025)-hardcoded tasks per site across 10 zero-CAPTCHA iconic sites (canonical file order, zero cherry-picking)",
            "sites": ICONIC_10_SITES,
            "per_site_counts": per_site_counts,
            "total_tasks": len(selected),
            "tasks": selected,
        }
        out_path = DATASET_DIR / out_name
        out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        sub_sha = hashlib.sha256(out_path.read_bytes()).hexdigest()[:16]
        print(f"Built {out_path.name:24s} | tasks={len(selected):3d} | sha256={sub_sha}")


if __name__ == "__main__":
    build_subsets()
