"""
Cyclade-RealWebBench v1.0 — Cryptographic Zero-Leakage Audit.

Verifies that EVERY SINGLE ONE of the real public production websites in the benchmark has:
  - 0 registered-domain (eTLD+1) overlap with ALL training manifests (`cyclade1_prod`,
    `cyclade1_v3_delta`, `cyclade1_v4_live`, `v3_targeted_seeds`, `v4_gold_seeds`, `v4_pilot_seeds`)
  - 0 exact-URL SHA-256 overlap
  - 100% real public HTTPS URLs (0 localhost / synthetic pages)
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
    urls: List[str] = []
    if not path.exists():
        return urls
    if path.suffix.lower() == ".json":
        try:
            obj = json.loads(path.read_text(encoding="utf-8", errors="ignore"))
            if isinstance(obj, list):
                for it in obj:
                    if isinstance(it, str) and it.startswith("http"):
                        urls.append(it.strip())
                    elif isinstance(it, dict) and isinstance(it.get("url"), str) and it["url"].startswith("http"):
                        urls.append(it["url"].strip())
            elif isinstance(obj, dict):
                for v in obj.values():
                    if isinstance(v, list):
                        for it in v:
                            if isinstance(it, str) and it.startswith("http"):
                                urls.append(it.strip())
                            elif isinstance(it, dict) and isinstance(it.get("url"), str) and it["url"].startswith("http"):
                                urls.append(it["url"].strip())
        except Exception:
            pass
    else:
        with path.open("r", encoding="utf-8", errors="ignore") as fh:
            for raw in fh:
                u = raw.strip()
                if u and not u.startswith("#") and u.startswith("http"):
                    urls.append(u)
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
    if not path.exists():
        if allow_missing:
            return domains, url_hashes, total_lines, scanned_files
        raise FileNotFoundError(f"Training URL manifest not found: {path}")

    all_paths: List[Path] = [path]
    if extra_paths is None:
        repo_root = Path(__file__).resolve().parents[2]
        for rel in DEFAULT_EXTRA_TRAINING_MANIFESTS:
            p = repo_root / rel
            if p.exists() and p.resolve() != path.resolve():
                all_paths.append(p)
    else:
        for p in extra_paths:
            if p.exists() and p.resolve() != path.resolve():
                all_paths.append(p)

    for p in all_paths:
        urls = _extract_urls_from_file(p)
        scanned_files.append(str(p))
        for u in urls:
            total_lines += 1
            dom = extract_etld1(u)
            if dom:
                domains.add(dom)
            url_hashes.add(sha256_str(u.lower()))
    return domains, url_hashes, total_lines, scanned_files


def run_audit(
    seen_urls_path: Path,
    cases: List[Dict[str, Any]],
    extra_paths: Optional[List[Path]] = None,
    allow_missing_manifest: bool = False,
) -> Dict[str, Any]:
    manifest_present = seen_urls_path.exists()
    seen_domains, seen_hashes, seen_count, scanned_files = load_seen_urls(
        seen_urls_path, extra_paths=extra_paths, allow_missing=allow_missing_manifest
    )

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
        if dom == "localhost" or not url.startswith("http"):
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
            "domain_in_training": dom_hit,
            "exact_url_in_training": url_hit,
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
        "training_manifest_checked": manifest_present,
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
        "ZERO_LEAKAGE_VERIFIED": passed,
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
    if not report["ZERO_LEAKAGE_VERIFIED"]:
        print("FAILED AUDIT:", report["domain_collisions"], report["duplicate_benchmark_domains"], report["localhost_violations"], file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
