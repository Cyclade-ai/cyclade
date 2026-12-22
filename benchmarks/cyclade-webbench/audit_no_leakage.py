"""
Cyclade-RealWebBench v1.0 — Cryptographic Zero-Leakage Audit.

Checks the benchmark inputs and, when all manifests are available, tests for:
  - 0 registered-domain (eTLD+1) overlap with ALL training manifests (`cyclade1_prod`,
    `cyclade1_v3_delta`, `cyclade1_v4_live`, `v3_targeted_seeds`, `v4_gold_seeds`, `v4_pilot_seeds`)
  - 0 exact-URL SHA-256 overlap
  - HTTPS URLs with non-localhost domain names
  - 100% unique registered domains (no repeated domain across tiers)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urlparse

MULTI_PART_TLDS = {
    "co.uk", "org.uk", "ac.uk", "gov.uk", "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
    "com.au", "com.br", "com.mx", "co.kr", "com.cn", "com.tw", "com.hk", "co.nz",
    "com.sg", "co.in", "com.ar", "com.tr", "co.za", "asso.fr", "gouv.fr",
}

DEFAULT_EXTRA_TRAINING_MANIFESTS = (
    "data/cyclade1_v3_delta/seen_urls.txt",
    "data/cyclade1_v4_live/seen_urls.txt",
    "data/v3_targeted_seeds.json",
    "data/v4_gold_seeds.json",
    "data/v4_pilot_seeds.json",
)


def extract_etld1(url: str) -> str:
    host = (urlparse(url).hostname or "").lower().strip(".")
    if not host:
        return ""
    if host in ("localhost", "127.0.0.1", "::1"):
        return "localhost"
    parts = host.split(".")
    if len(parts) <= 2:
        return host
    tail2 = ".".join(parts[-2:])
    if tail2 in MULTI_PART_TLDS and len(parts) >= 3:
        return ".".join(parts[-3:])
    return tail2


def sha256_str(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def _extract_urls_from_file(path: Path) -> List[str]:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        entries = json.loads(text)
        if isinstance(entries, dict):
            entries = [item for group in entries.values() if isinstance(group, list) for item in group]
        if not isinstance(entries, list):
            raise ValueError(f"Expected a list of training URLs in {path}")
    else:
        entries = [line for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")]

    urls: List[str] = []
    for entry in entries:
        url = entry.get("url") if isinstance(entry, dict) else entry
        if not isinstance(url, str) or urlparse(url.strip()).scheme not in {"http", "https"}:
            raise ValueError(f"Invalid training URL in {path}")
        urls.append(url.strip())
    return urls


def load_seen_urls(
    path: Path,
    extra_paths: Optional[List[Path]] = None,
    allow_missing: bool = False,
) -> Tuple[Set[str], Set[str], int, List[str]]:
    domains: Set[str] = set()
    url_hashes: Set[str] = set()
    total_lines = 0
    scanned_files: List[str] = []
    for p in _manifest_paths(path, extra_paths):
        if not p.is_file():
            if allow_missing:
                continue
            raise FileNotFoundError(f"Training URL manifest not found: {p}")
        urls = _extract_urls_from_file(p)
        if not urls or any(not extract_etld1(url) for url in urls):
            raise ValueError(f"Empty or invalid training URL manifest: {p}")
        scanned_files.append(str(p))
        for u in urls:
            total_lines += 1
            dom = extract_etld1(u)
            if dom:
                domains.add(dom)
            url_hashes.add(sha256_str(u.lower()))
    return domains, url_hashes, total_lines, scanned_files


def _manifest_paths(primary: Path, extra_paths: Optional[List[Path]]) -> List[Path]:
    if extra_paths is None:
        root = Path(__file__).resolve().parents[2]
        extra_paths = [root / name for name in DEFAULT_EXTRA_TRAINING_MANIFESTS]
    return list(dict.fromkeys(p.resolve() for p in [primary, *extra_paths]))


def run_audit(
    seen_urls_path: Path,
    cases: List[Dict[str, Any]],
    extra_paths: Optional[List[Path]] = None,
    allow_missing_manifest: bool = False,
) -> Dict[str, Any]:
    manifest_present = seen_urls_path.is_file()
    seen_domains, seen_hashes, seen_count, scanned_files = load_seen_urls(
        seen_urls_path, extra_paths=extra_paths, allow_missing=allow_missing_manifest
    )
    complete = len(scanned_files) == len(_manifest_paths(seen_urls_path, extra_paths))

    checks: List[Dict[str, Any]] = []
    domain_collisions: List[str] = []
    url_collisions: List[str] = []
    duplicate_benchmark_domains: List[str] = []
    localhost_violations: List[str] = []
    unique_doms: Set[str] = set()

    for item in cases:
        sp = item.get("spec", item)
        url = str(sp["url"])
        dom = extract_etld1(url)
        uhash = sha256_str(url.lower())
        if not dom or dom == "localhost" or urlparse(url).scheme != "https":
            localhost_violations.append(url)
        dom_hit = dom in seen_domains
        url_hit = uhash in seen_hashes
        if dom_hit:
            domain_collisions.append(dom)
        if url_hit:
            url_collisions.append(url)
        if dom in unique_doms:
            duplicate_benchmark_domains.append(dom)
        unique_doms.add(dom)
        checks.append({
            "case_id": sp["case_id"],
            "tier": sp.get("tier", ""),
            "language": sp.get("language", ""),
            "url": url,
            "etld1": dom,
            "url_sha256": uhash,
            "domain_in_training": dom_hit if complete or dom_hit else None,
            "exact_url_in_training": url_hit if complete or url_hit else None,
        })

    passed = (
        len(domain_collisions) == 0
        and len(url_collisions) == 0
        and len(localhost_violations) == 0
        and len(duplicate_benchmark_domains) == 0
        and len(checks) > 0
    )
    return {
        "benchmark": "Cyclade-RealWebBench v1.0",
        "audited_at_utc": datetime.now(timezone.utc).isoformat(),
        "seen_urls_file": str(seen_urls_path),
        "training_manifest_checked": complete,
        "scanned_training_manifests": scanned_files,
        "seen_urls_file_sha256": (
            sha256_str(seen_urls_path.read_text(encoding="utf-8", errors="ignore"))
            if manifest_present
            else "unavailable_clean_clone"
        ),
        "training_urls_scanned": seen_count,
        "training_unique_etld1_domains": len(seen_domains),
        "benchmark_real_cases": len(checks),
        "benchmark_unique_etld1_domains": len(unique_doms),
        "duplicate_benchmark_domains": duplicate_benchmark_domains,
        "localhost_violations": localhost_violations,
        "domain_collisions": domain_collisions,
        "exact_url_collisions": url_collisions,
        "audit_passed": passed,
        "ZERO_LEAKAGE_VERIFIED": passed and complete,
        "checks": checks,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Cryptographic Zero-Leakage Audit for Cyclade-RealWebBench v1.0")
    ap.add_argument("--cases", type=Path, default=Path("benchmarks/cyclade-webbench/dataset/real_150_hard_cases.json"))
    ap.add_argument("--seen-urls", type=Path, default=Path("data/cyclade1_prod/seen_urls.txt"))
    ap.add_argument("--out", type=Path, default=Path("benchmarks/cyclade-webbench/results/leakage_audit_realwebbench_v1.json"))
    ap.add_argument("--allow-missing-manifest", action="store_true", help="Allow clean clones without local data/ training manifests")
    args = ap.parse_args()

    cases = json.loads(args.cases.read_text(encoding="utf-8"))
    report = run_audit(args.seen_urls, cases, allow_missing_manifest=args.allow_missing_manifest)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(
        f"[LEAKAGE AUDIT v1.0] manifests={len(report['scanned_training_manifests'])} "
        f"scanned={report['training_urls_scanned']} train URLs "
        f"({report['training_unique_etld1_domains']} domains) | "
        f"real_cases={report['benchmark_real_cases']} (unique_domains={report['benchmark_unique_etld1_domains']}) | "
        f"domain_collisions={len(report['domain_collisions'])} | "
        f"dup_bench_domains={len(report['duplicate_benchmark_domains'])} | "
        f"ZERO_LEAKAGE_VERIFIED={report['ZERO_LEAKAGE_VERIFIED']}"
    )
    if not report["audit_passed"]:
        print("FAILED AUDIT:", report["domain_collisions"], report["duplicate_benchmark_domains"], report["localhost_violations"], file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
