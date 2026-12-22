#!/usr/bin/env python3
"""
Deterministically builds `dataset/webtailbench_v2_609.json` and 4 site-disjoint
balanced shards (`shardA`..`shardD`) from Microsoft's verbatim
`official_data/WebTailBench-v2-rubrics.tsv` (609 tasks, 11 categories, MIT license).
"""
from __future__ import annotations

import csv
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

WTB_DIR = Path(__file__).resolve().parent
TSV_PATH = WTB_DIR / "official_data" / "WebTailBench-v2-rubrics.tsv"
DS_DIR = WTB_DIR / "dataset"

# Canonical Microsoft README display names for the 11 categories
CATEGORY_DISPLAY = {
    "shopping_head": "Shopping",
    "flights": "Flights",
    "hotels_head": "Hotels",
    "restaurants_tail": "Restaurants",
    "things_to_do": "Activities",
    "ticketing": "Ticketing",
    "realestate_complex": "Real-Estate",
    "jobs": "Jobs/Careers",
    "shopping_lists_tail": "Shopping List",
    "price_comparison": "Comparison Shopping",
    "compositional_tasks_v2": "Compositional Tasks",
}


def site_group_key(benchmark: str, tid: str) -> str:
    # Prefix before first underscore usually encodes the primary domain (e.g. amazon_1230, aerlingus_93)
    prefix = tid.split("_")[0].lower() if "_" in tid else tid.lower()
    if prefix in ("apply", "composite", "task", "item", "list", "comp", "price"):
        return f"{benchmark}:{tid}"
    return prefix


def main() -> None:
    DS_DIR.mkdir(parents=True, exist_ok=True)
    raw_bytes = TSV_PATH.read_bytes()
    sha256 = hashlib.sha256(raw_bytes).hexdigest()

    tasks = []
    seen_ids = set()
    with TSV_PATH.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f, delimiter="\t")
        for row in reader:
            bench = (row.get("benchmark") or "").strip()
            raw_id = (row.get("id") or "").strip()
            ques = (row.get("task_summary") or "").strip()
            rubric_raw = (row.get("precomputed_rubric") or "").strip()
            if not bench or not raw_id or not ques:
                continue
            uid = f"{bench}__{raw_id}"
            assert uid not in seen_ids, f"Duplicate task uid: {uid}"
            seen_ids.add(uid)
            rubric = json.loads(rubric_raw)
            tasks.append(
                {
                    "id": uid,
                    "raw_id": raw_id,
                    "benchmark": bench,
                    "category": CATEGORY_DISPLAY.get(bench, bench),
                    "web_name": site_group_key(bench, raw_id),
                    "web": "about:blank",
                    "ques": ques,
                    "precomputed_rubric": rubric,
                }
            )

    assert len(tasks) == 609, f"Expected 609 official WebTailBench v2 tasks, got {len(tasks)}"
    cats = dict(Counter(t["benchmark"] for t in tasks))

    full_doc = {
        "source": "microsoft/WebTailBench (WebTailBench-v2-rubrics.tsv, test_v2)",
        "license": "MIT",
        "sha256": sha256,
        "n_tasks": len(tasks),
        "categories": cats,
        "tasks": tasks,
    }
    (DS_DIR / "webtailbench_v2_609.json").write_text(
        json.dumps(full_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    # Greedy bin-packing by site_group_key into 4 shards so NO two shards hit the same site concurrently
    groups = defaultdict(list)
    for t in tasks:
        groups[t["web_name"]].append(t)
    sorted_groups = sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0]))

    shards: list[list[dict]] = [[], [], [], []]
    for _, grp_tasks in sorted_groups:
        target_idx = min(range(4), key=lambda i: len(shards[i]))
        shards[target_idx].extend(grp_tasks)

    shard_names = ("shardA", "shardB", "shardC", "shardD")
    total_check = 0
    for sname, stasks in zip(shard_names, shards):
        total_check += len(stasks)
        doc = {
            "source": full_doc["source"],
            "sha256": sha256,
            "shard": sname,
            "n_tasks": len(stasks),
            "tasks": stasks,
        }
        (DS_DIR / f"webtailbench_v2_{sname}.json").write_text(
            json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )

    assert total_check == 609
    sizes = ", ".join(f"{n}={len(s)}" for n, s in zip(shard_names, shards))
    print(f"Built webtailbench_v2_609.json (n=609, sha256={sha256[:16]}...) | 4 site-disjoint shards: {sizes}")


if __name__ == "__main__":
    main()
