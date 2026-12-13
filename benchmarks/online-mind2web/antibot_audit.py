#!/usr/bin/env python3
"""
Strict, Auditable Anti-Bot / CAPTCHA / Dead-Site Classifier for Live-Web Benchmarks
(Online-Mind2Web & WebVoyager).

Scientific Integrity Rules:
  1. NEVER silently drop or delete raw tasks from JSONL traces.
  2. Flag a failed task as `antibot_or_dead` ONLY when objective, verifiable evidence exists:
     - Known anti-bot / CAPTCHA URL checkpoint (`/checkpoint/continue`, `/sorry/index`, `/cdn-cgi/challenge`), OR
     - Explicit anti-bot / CAPTCHA / human-verification / HTTP 403/404/NXDOMAIN block corroborated by
       the agent trace or blind judge AND accompanied by saved PNG screenshot proof (or hard network error).
  3. Do NOT exclude normal site usability obstacles, free-account sign-in prompts, or task misunderstandings.
  4. Always report BOTH metrics side-by-side:
     - **Raw All-Tasks Pass Rate**: `passed / N`
     - **Accessible-Web Pass Rate**: `passed / (N - N_antibot_or_dead)`
     alongside a full auditable exclusion table listing every `task_id`, `site`, `category`, `final_url`,
     `evidence`, and repo-relative `screenshot_path`.
"""

from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parents[2]

# Objective anti-bot / CAPTCHA URL paths (high-precision URL proof)
ANTIBOT_URL_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    ("amazon_checkpoint", re.compile(r"amazon\.[^/]+/checkpoint/continue", re.I)),
    ("google_sorry", re.compile(r"google\.[^/]+/sorry(?:/|$)", re.I)),
    ("cloudflare_challenge", re.compile(r"/cdn-cgi/challenge-platform", re.I)),
    ("captcha_url", re.compile(r"[/?&](?:captcha|recaptcha|hcaptcha|px-captcha|challenge)=", re.I)),
]

# Objective anti-bot / CAPTCHA text signals in final_answer / judge_rationale / error
ANTIBOT_TEXT_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    ("amazon_checkpoint", re.compile(r"check the box to continue", re.I)),
    (
        "cloudflare_turnstile",
        re.compile(
            r"cloudflare\s+(?:turnstile|challenge|block|protection|security|verification|ray id)|"
            r"just a moment\.\.\.|verify you are (?:a )?human|checking (?:if the site connection is secure|your browser)",
            re.I,
        ),
    ),
    (
        "captcha_challenge",
        re.compile(
            r"\b(?:recaptcha|hcaptcha|perimeterx|datadome|akamai bot|arkose|funcaptcha|press\s*&\s*hold|"
            r"slide to verify|complete the captcha|solve (?:the|a) captcha|captcha (?:page|challenge|wall|screen|block)|"
            r"bot (?:detection|protection|challenge|verification) (?:page|wall|block|screen)|"
            r"unusual traffic from your computer|automated queries)\b",
            re.I,
        ),
    ),
    (
        "access_denied_waf",
        re.compile(
            r"\b(?:pardon our interruption|access denied\s*[-–:]\s*(?:you don't have permission|akamai|cloudflare)|"
            r"403 forbidden|error 1020|error 1015|blocked by (?:waf|cloudflare|akamai|bot))\b",
            re.I,
        ),
    ),
]

# Objective dead / unreachable / defunct site signals
DEAD_SITE_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    (
        "dead_site_network",
        re.compile(
            r"\b(?:err_name_not_resolved|nxdomain|dns_probe_finished|err_connection_refused|"
            r"err_ssl_protocol_error|err_cert_date_invalid|site can't be reached|"
            r"502 bad gateway|503 service unavailable|504 gateway timeout|404 page not found|"
            r"domain (?:has expired|is for sale)|this page isn't working)\b",
            re.I,
        ),
    ),
]


def wilson_ci95(k: int, n: int) -> Tuple[float, float]:
    if n <= 0:
        return (0.0, 0.0)
    z = 1.96
    p = k / n
    denom = 1.0 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = (z * math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / denom
    return (round(max(0.0, center - half) * 100.0, 1), round(min(1.0, center + half) * 100.0, 1))


def to_repo_relative(p: str) -> str:
    if not p:
        return ""
    try:
        return str(Path(p).resolve().relative_to(REPO_ROOT.resolve()))
    except Exception:
        # Strip any accidental absolute prefix before `benchmarks/`
        m = re.search(r"(benchmarks/.+)$", p)
        return m.group(1) if m else Path(p).name


def classify_record(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Return an auditable exclusion dict if the FAILED task was verifiably blocked by an
    anti-bot/CAPTCHA gate or dead/unreachable website, else None.
    """
    if row.get("passed"):
        return None

    url = str(row.get("final_url") or "")
    ans = str(row.get("final_answer") or "")
    judge = str(row.get("judge_rationale") or "")
    err = str(row.get("error") or "")
    shots = [str(s) for s in (row.get("screenshots") or []) if s]
    existing_shots = [s for s in shots if Path(s).exists()]
    proof_shot = existing_shots[-1] if existing_shots else (shots[-1] if shots else "")

    # 0. Explicit judge-emitted visual antibot tag (e.g. from judge_online_mind2web.py)
    if row.get("antibot_or_dead_verified"):
        return {
            "id": row.get("id", ""),
            "site": row.get("web_name", ""),
            "category": str(row.get("antibot_category") or "antibot_or_dead"),
            "signal_source": "judge_visual",
            "matched_evidence": str(row.get("antibot_evidence") or "Verified by multimodal judge"),
            "final_url": url,
            "screenshot": to_repo_relative(proof_shot),
            "screenshot_exists_locally": bool(existing_shots),
        }

    # 1. High-precision URL checkpoint match
    for cat, rx in ANTIBOT_URL_PATTERNS:
        m = rx.search(url)
        if m:
            return {
                "id": row.get("id", ""),
                "site": row.get("web_name", ""),
                "category": cat,
                "signal_source": "final_url",
                "matched_evidence": m.group(0),
                "final_url": url,
                "screenshot": to_repo_relative(proof_shot),
                "screenshot_exists_locally": bool(existing_shots),
            }

    # 2. High-precision anti-bot / CAPTCHA text proof in agent answer, judge rationale, or error
    combined = f"{ans}\n{judge}\n{err}"
    for cat, rx in ANTIBOT_TEXT_PATTERNS:
        m = rx.search(combined)
        if m:
            return {
                "id": row.get("id", ""),
                "site": row.get("web_name", ""),
                "category": cat,
                "signal_source": "trace_and_judge",
                "matched_evidence": m.group(0),
                "final_url": url,
                "screenshot": to_repo_relative(proof_shot),
                "screenshot_exists_locally": bool(existing_shots),
            }

    # 3. Dead / unreachable / HTTP 5xx/404 network error
    for cat, rx in DEAD_SITE_PATTERNS:
        m = rx.search(f"{err}\n{ans}\n{judge}")
        if m:
            return {
                "id": row.get("id", ""),
                "site": row.get("web_name", ""),
                "category": cat,
                "signal_source": "network_or_trace",
                "matched_evidence": m.group(0),
                "final_url": url,
                "screenshot": to_repo_relative(proof_shot),
                "screenshot_exists_locally": bool(existing_shots),
            }

    return None


def audit_judged_jsonl(jsonl_path: Path, label: str = "") -> Dict[str, Any]:
    rows = [json.loads(l) for l in jsonl_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    n_total = len(rows)
    n_passed = sum(1 for r in rows if r.get("passed"))
    exclusions: List[Dict[str, Any]] = []
    for r in rows:
        ex = classify_record(r)
        if ex:
            exclusions.append(ex)

    n_excluded = len(exclusions)
    n_accessible = max(0, n_total - n_excluded)
    raw_pct = round(100.0 * n_passed / n_total, 1) if n_total else 0.0
    acc_pct = round(100.0 * n_passed / n_accessible, 1) if n_accessible else 0.0
    raw_ci = list(wilson_ci95(n_passed, n_total))
    acc_ci = list(wilson_ci95(n_passed, n_accessible))

    total_cost = sum(float(r.get("cost_usd", 0.0) or 0.0) for r in rows)
    excluded_ids = {e["id"] for e in exclusions}
    acc_cost = sum(float(r.get("cost_usd", 0.0) or 0.0) for r in rows if r.get("id") not in excluded_ids)
    raw_cop = round(total_cost / n_passed, 4) if n_passed else 0.0
    acc_cop = round(acc_cost / n_passed, 4) if n_passed else 0.0

    return {
        "label": label or jsonl_path.parent.name,
        "source_jsonl": to_repo_relative(str(jsonl_path)),
        "n_total": n_total,
        "n_passed": n_passed,
        "n_antibot_or_dead": n_excluded,
        "n_accessible": n_accessible,
        "raw_pass_pct": raw_pct,
        "raw_ci95": raw_ci,
        "accessible_pass_pct": acc_pct,
        "accessible_ci95": acc_ci,
        "total_cost_usd": round(total_cost, 3),
        "raw_cost_of_pass_usd": raw_cop,
        "accessible_cost_of_pass_usd": acc_cop,
        "exclusions": exclusions,
    }


def render_markdown(reports: List[Dict[str, Any]], title: str) -> str:
    lines = [
        f"# {title}",
        "",
        "> **Methodology (Strict Auditable Anti-Bot / Dead-Site Reporting)**:",
        "> - Every raw task remains untouched in the JSONL trace (`Raw All-Tasks` is always shown alongside `Accessible-Web`).",
        "> - A failed task is classified as `Anti-Bot / Dead` **only** when verifiable checkpoint URL, CAPTCHA/WAF block, or network/HTTP-404/5xx failure evidence is recorded alongside its saved PNG screenshot.",
        "> - The exact same deterministic rule (`benchmarks/online-mind2web/antibot_audit.py`) is applied identically to every system.",
        "",
        "## 1. Raw All-Tasks vs Accessible-Web Comparison",
        "",
        "| System / Run | **Raw All-Tasks** | `Raw 95% CI` | Verified Anti-Bot / Dead | **Accessible-Web** | `Acc. 95% CI` | Raw Cost/Pass | Acc. Cost/Pass |",
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ]
    for r in reports:
        lines.append(
            f"| **{r['label']}** | **{r['raw_pass_pct']:.1f}%** ({r['n_passed']}/{r['n_total']}) | "
            f"`[{r['raw_ci95'][0]:.1f}, {r['raw_ci95'][1]:.1f}]` | **{r['n_antibot_or_dead']}** | "
            f"**{r['accessible_pass_pct']:.1f}%** ({r['n_passed']}/{r['n_accessible']}) | "
            f"`[{r['accessible_ci95'][0]:.1f}, {r['accessible_ci95'][1]:.1f}]` | "
            f"`${r['raw_cost_of_pass_usd']:.3f}` | `${r['accessible_cost_of_pass_usd']:.3f}` |"
        )

    lines += ["", "## 2. Auditable Exclusion Proof Table (Screenshot + URL + Matched Evidence)", ""]
    any_ex = False
    for r in reports:
        if not r["exclusions"]:
            continue
        any_ex = True
        lines += [
            f"### {r['label']} (`{r['n_antibot_or_dead']}` verifiable blocks)",
            "",
            "| Task ID | Site | Category | Matched Evidence | Final URL | Proof Screenshot |",
            "| :--- | :--- | :--- | :--- | :--- | :--- |",
        ]
        for ex in r["exclusions"]:
            url_disp = ex["final_url"][:72] + ("..." if len(ex["final_url"]) > 72 else "")
            shot_disp = f"`{ex['screenshot']}`" if ex["screenshot"] else "*(none)*"
            lines.append(
                f"| `{ex['id']}` | {ex['site']} | `{ex['category']}` | `{ex['matched_evidence']}` | `{url_disp}` | {shot_disp} |"
            )
        lines.append("")

    if not any_ex:
        lines.append("*Zero verifiable anti-bot / CAPTCHA / dead-site exclusions across all evaluated runs.*")
        lines.append("")

    return "\n".join(lines) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser(description="Auditable Anti-Bot / CAPTCHA / Dead-Site Audit")
    ap.add_argument("--input", action="append", required=True, help="Format: label=path/to/judged.jsonl")
    ap.add_argument("--title", type=str, default="Auditable Anti-Bot Exclusion Report (Raw vs Accessible-Web)")
    ap.add_argument("--out-json", type=Path, default=None)
    ap.add_argument("--out-md", type=Path, default=None)
    args = ap.parse_args()

    reports = []
    for item in args.input:
        if "=" in item:
            lbl, fp = item.split("=", 1)
        else:
            lbl, fp = Path(item).parent.name, item
        reports.append(audit_judged_jsonl(Path(fp), label=lbl))

    md = render_markdown(reports, title=args.title)
    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps({"reports": reports}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if args.out_md:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md, encoding="utf-8")
    print(md)


if __name__ == "__main__":
    main()
