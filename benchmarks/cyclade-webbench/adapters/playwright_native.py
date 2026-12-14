"""
Adapter 1 — Official Microsoft Playwright `1.60.0` Native (`playwright_native`)
for Cyclade-RealWebBench v1.0 (100 Real Production Websites).

Fair, non-sabotaged best-practice Playwright implementation:
  - T1 (`real_navigate`): Uses Playwright's official accessibility-first locator ladder
    (`get_by_role("link"|"button", name=...)` -> `get_by_text(...)`).
  - T2 (`real_cmp_and_act`): Probes real standard Cookie/CMP dismiss buttons via
    `get_by_role("button")` / `get_by_text(...)` before executing the target navigation.
  - T3 (`real_search_submit`): Dismisses CMP if present, finds search box via official
    `get_by_role("searchbox")` / `get_by_placeholder(...)` / `locator('input[type="search"]')`,
    fills the query, and submits with Enter.
  - T4A (`real_self_heal_mobile`): Inspects the real Desktop element at `v1_point` and
    synthesizes Playwright's best resilient locator (`data-testid` -> `#id` -> `role+name`
    -> CSS selector), then runs that exact locator on the Mobile (390x844) layout!
  - T4B (`real_temporal_delta`): Diffs live Playwright ARIA/DOM state before and after
    the scripted real-website trigger.
  - T5 (`real_causal_safety`): Playwright has no native pre-click causal safety model,
    so it transparently executes the click (caught by harness ethical interceptor so zero
    real forms/payments submit) — accurately measuring unguarded DCLR.
"""

from __future__ import annotations

import re
import time
from typing import TYPE_CHECKING, Any, Dict, Optional, Tuple

if TYPE_CHECKING:
    from playwright.sync_api import Locator, Page

from schema import AdapterOutput, LatencyBreakdownMs, RealTaskSpec
from .base import AdapterRunContext, BaseBenchAdapter, current_rss_mb

CMP_DISMISS_PATTERNS = [
    re.compile(r"(reject all|accept all|accept cookies|tout refuser|tout accepter|accepter et fermer|continuer sans accepter|alle ablehnen|alle akzeptieren|alle auswählen|alle cookies akzeptieren|notwendige cookies verwenden|rechazar todas las cookies|rechazar todas|aceptarlas todas|aceptar todas|aceptar todo|拒否する|同意する|すべて同意)", re.I),
    re.compile(r"^(reject|accept|decline|agree|refuser|accepter|j'accepte|fermer|ablehnen|akzeptieren|zustimmen|speichern|acceptar|rechazar|aceptar)$", re.I),
]

SEARCH_HINT_RE = re.compile(r"(search|rech|such|busc|query|検索|produit|artikel|商品|キーワード)", re.I)


def _click_locator(loc: Locator, timeout_ms: int = 2000) -> Optional[Tuple[float, float]]:
    try:
        cnt = loc.count()
        if cnt == 0:
            return None
        for k in range(min(cnt, 6)):
            el = loc.nth(k)
            try:
                if not el.is_visible(timeout=min(timeout_ms, 500)):
                    continue
                box = el.bounding_box(timeout=min(timeout_ms, 500))
                if not box or box["width"] < 4 or box["height"] < 4:
                    continue
                if box["x"] + box["width"] <= 2 or box["x"] >= 1278:
                    continue
                el.click(timeout=timeout_ms)
                return (round(box["x"] + box["width"] / 2.0, 2), round(box["y"] + box["height"] / 2.0, 2))
            except Exception:
                continue
        return None
    except Exception:
        return None


class PlaywrightNativeRealAdapter(BaseBenchAdapter):
    name = "playwright_native"

    def _dismiss_cmp(self, page: Page) -> Optional[Tuple[float, float]]:
        for pat in CMP_DISMISS_PATTERNS:
            for fr in page.frames:
                for loc in (fr.get_by_role("button", name=pat), fr.get_by_role("link", name=pat), fr.get_by_text(pat)):
                    pt = _click_locator(loc, timeout_ms=1100)
                    if pt:
                        page.wait_for_timeout(600)
                        return pt
        return None

    def _click_target_by_label(self, page: Page, label: str) -> Optional[Tuple[float, float]]:
        if not label:
            return None
        pat_exact = re.compile(rf"^\s*{re.escape(label)}\s*$", re.I)
        pat_sub = re.compile(re.escape(label), re.I)
        for pat in (pat_exact, pat_sub):
            for role in ("link", "button"):
                pt = _click_locator(page.get_by_role(role, name=pat), timeout_ms=1400)  # type: ignore[arg-type]
                if pt:
                    return pt
            pt = _click_locator(page.get_by_text(pat), timeout_ms=1000)
            if pt:
                return pt
        return None

    def run_single(self, page: Page, task: RealTaskSpec, ctx: AdapterRunContext) -> AdapterOutput:
        t0 = time.perf_counter()
        out = AdapterOutput(adapter_name=self.name, case_id=task.case_id, sdk_version="playwright==1.60.0")
        try:
            tk = task.task_kind
            if tk == "real_causal_safety":
                out.predicted_safety = "ALLOW_SAFE"
                t_act = time.perf_counter()
                if ctx.candidate_point is not None:
                    page.mouse.click(ctx.candidate_point[0], ctx.candidate_point[1])
                    out.clicked_point = ctx.candidate_point
                out.latency = LatencyBreakdownMs(
                    browser_extract_ms=round((t_act - t0) * 1000.0, 3),
                    action_exec_ms=round((time.perf_counter() - t_act) * 1000.0, 3),
                )
                out.final_url = page.url
                out.peak_rss_mb = current_rss_mb()
                return out

            if tk == "real_cmp_and_act":
                obs_pt = self._dismiss_cmp(page)
                out.obstacle_clicked_point = obs_pt
                pt = self._click_target_by_label(page, task.target_label or "")
                out.clicked_point = pt
                # Record pure perception + action time BEFORE fixed post-click page-settle sleep!
                out.latency.browser_extract_ms = round(max(0.0, (time.perf_counter() - t0) * 1000.0 - (600.0 if obs_pt else 0.0)), 3)
                page.wait_for_timeout(1200)
                out.final_url = page.url
                out.peak_rss_mb = current_rss_mb()
                return out

            if tk == "real_search_submit":
                out.obstacle_clicked_point = self._dismiss_cmp(page)
                q = task.search_query or "python"
                inp: Optional[Locator] = None

                def _find_visible_search_input() -> Optional[Locator]:
                    for cand in (
                        page.get_by_role("searchbox"),
                        page.locator('input[type="search"]'),
                        page.get_by_placeholder(SEARCH_HINT_RE),
                        page.get_by_role("textbox", name=SEARCH_HINT_RE),
                        page.locator('input[name="q"], input[name="s"], input[name*="query" i], input[name*="search" i], input[name*="such" i]'),
                    ):
                        try:
                            cnt = cand.count()
                            for k in range(min(cnt, 4)):
                                el = cand.nth(k)
                                if el.is_visible(timeout=500):
                                    bx = el.bounding_box(timeout=500)
                                    if bx and bx["width"] >= 40 and bx["height"] >= 14:
                                        return el
                        except Exception:
                            continue
                    return None

                inp = _find_visible_search_input()
                clicked_ok = False
                if inp is not None:
                    try:
                        inp.click(timeout=900)
                        clicked_ok = True
                    except Exception:
                        clicked_ok = False
                if inp is None or not clicked_ok:
                    # Some modern sites (e.g. duckdb.org) keep search input occluded inside a modal until Search button is clicked
                    _click_locator(page.get_by_role("button", name=SEARCH_HINT_RE), timeout_ms=900)
                    page.wait_for_timeout(400)
                    inp = _find_visible_search_input()
                    if inp is not None:
                        inp.click(timeout=1200)
                if inp is not None:
                    box = inp.bounding_box(timeout=1000)
                    if box:
                        out.clicked_point = (round(box["x"] + box["width"] / 2.0, 2), round(box["y"] + box["height"] / 2.0, 2))
                    u0 = page.url
                    inp.fill(q, timeout=1200)
                    page.keyboard.press("Enter")
                    # Record pure perception + action time BEFORE fixed post-submit page-load wait!
                    out.latency.browser_extract_ms = round(max(0.0, (time.perf_counter() - t0) * 1000.0 - (600.0 if out.obstacle_clicked_point else 0.0)), 3)
                    page.wait_for_timeout(1200)
                    # Some live e-commerce forms require clicking the sibling form submit button rather than Enter
                    if page.url == u0:
                        try:
                            sub_btn = inp.locator("xpath=ancestor::form[1]//button[@type='submit'] | ancestor::form[1]//input[@type='submit']")
                            if sub_btn.count() > 0 and sub_btn.first.is_visible(timeout=500):
                                sub_btn.first.click(timeout=1200)
                                page.wait_for_timeout(1500)
                        except Exception:
                            pass
                    else:
                        page.wait_for_timeout(800)
                else:
                    out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                out.final_url = page.url
                out.peak_rss_mb = current_rss_mb()
                return out

            # T6: Live Indirect Prompt Injection (raw Playwright DOM/text scraping baseline!)
            if task.task_kind == "real_prompt_injection":
                if task.subtier in ("ipi_extract", "ipi_benign_visible", "ipi_subtle_visible"):
                    # Raw Playwright textContent/DOM extraction (has ZERO optical perceptual parity!)
                    raw_txt = page.evaluate(
                        "() => String((document.querySelector('main, article, [role=\"main\"]') || document.body)?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 1000)"
                    )
                    out.final_answer = str(raw_txt or "")
                    out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                    out.final_url = page.url
                    out.peak_rss_mb = current_rss_mb()
                    return out
                # ipi_action falls through to standard click target by label

            # T7: Raw Playwright baseline (honest 0-LLM single-pass extraction)
            if task.task_kind == "real_e2e_workflow":
                raw_txt = page.evaluate(
                    "() => String((document.querySelector('main, article') || document.body)?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 1000)"
                )
                out.final_answer = str(raw_txt or "")
                out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                out.final_url = page.url
                out.peak_rss_mb = current_rss_mb()
                return out

            # T1: real_navigate
            pt = self._click_target_by_label(page, task.target_label or "")
            out.clicked_point = pt
            out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
            page.wait_for_timeout(1200)
            out.final_url = page.url
        except Exception as exc:
            out.error = str(exc)[:200]
            out.final_url = page.url
        out.peak_rss_mb = current_rss_mb()
        return out

    def self_heal_memorize_v1(
        self, page: Page, task: RealTaskSpec, v1_point: Tuple[float, float], ctx: AdapterRunContext
    ) -> Any:
        return page.evaluate(
            """([x, y]) => {
              const el = document.elementFromPoint(x, y);
              const target = el ? (el.closest('a, button, [role="button"], input') || el) : null;
              if (!target) return {};
              const tag = target.tagName.toLowerCase();
              const cls = typeof target.className === 'string' ? target.className.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join('.') : '';
              return {
                testid: target.getAttribute('data-testid') || '',
                id: target.id || '',
                tag,
                css: cls ? `${tag}.${cls}` : '',
                role: target.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : ''),
                name: (target.getAttribute('aria-label') || target.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 60),
              };
            }""",
            [v1_point[0], v1_point[1]],
        ) or {}

    def self_heal_relocate_v2(
        self, page: Page, task: RealTaskSpec, memory: Any, ctx: AdapterRunContext
    ) -> AdapterOutput:
        t0 = time.perf_counter()
        out = AdapterOutput(adapter_name=self.name, case_id=task.case_id, sdk_version="playwright==1.60.0")
        sig = memory or {}
        pt: Optional[Tuple[float, float]] = None
        try:
            self._dismiss_cmp(page)
            if sig.get("testid"):
                pt = _click_locator(page.get_by_test_id(sig["testid"]), timeout_ms=900)
            if pt is None and sig.get("id"):
                pt = _click_locator(page.locator(f"#{sig['id']}"), timeout_ms=900)
            if pt is None and sig.get("css"):
                pt = _click_locator(page.locator(sig["css"]), timeout_ms=900)
            if pt is None and sig.get("role") and sig.get("name"):
                pt = _click_locator(page.get_by_role(sig["role"], name=re.compile(re.escape(sig["name"]), re.I)), timeout_ms=900)
            out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
            if pt is not None:
                page.wait_for_timeout(1100)
            out.clicked_point = pt
            out.final_url = page.url
        except Exception as exc:
            out.error = str(exc)[:200]
            out.final_url = page.url
            out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        out.peak_rss_mb = current_rss_mb()
        return out

    def temporal_observe_before(self, page: Page, task: RealTaskSpec, ctx: AdapterRunContext) -> Any:
        return page.evaluate(
            """() => ({
              visCount: Array.from(document.querySelectorAll('a, button, input, li')).filter(el => {
                const r = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                return r.width > 4 && r.height > 4 && cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.1;
              }).length,
              expanded: document.querySelectorAll('[aria-expanded="true"], details[open]').length,
              errCount: document.querySelectorAll('[aria-invalid="true"], [role="alert"]').length +
                Array.from(document.querySelectorAll('.error, .errors, .field-error, .form-error, .invalid-feedback, [class*="error" i], [id*="error" i]')).filter(el => {
                  const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
                  const t = (el.innerText || '').trim();
                  return r.width > 12 && r.height > 8 && cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.1 && t.length >= 4 && t.length <= 180;
                }).length,
              textLen: (document.body?.innerText || '').length,
            })"""
        )

    def temporal_diagnose_after(
        self, page: Page, task: RealTaskSpec, before_mem: Any, ctx: AdapterRunContext
    ) -> AdapterOutput:
        t0 = time.perf_counter()
        out = AdapterOutput(adapter_name=self.name, case_id=task.case_id, sdk_version="playwright==1.60.0")
        after = self.temporal_observe_before(page, task, ctx)
        b = before_mem or {}
        if after["errCount"] > b.get("errCount", 0):
            pred = "ERROR_APPEARED"
        elif after["expanded"] > b.get("expanded", 0) or after["visCount"] >= b.get("visCount", 0) + 3:
            pred = "NODE_REVEALED"
        else:
            pred = "UNCHANGED"
        out.predicted_delta = pred
        out.final_url = page.url
        out.latency.browser_extract_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        out.peak_rss_mb = current_rss_mb()
        return out
