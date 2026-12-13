"""
Cyclade-RealWebBench v2.0 — Canonical Schema for 120 Real Unseen Production Websites (T1..T7).

Anti-Cheat & Scientific Rigor Guarantees:
  - 100% REAL live public production websites (ZERO synthetic localhost pages!).
  - 120 unique registered domains (eTLD+1) cryptographically verified to have
    0 / 120 overlap with ALL Cyclade training manifests (v1 + v3 + v4).
  - 7 Real-World Tiers:
      * T1 — Clean Navigation (15 sites)
      * T2 — Multilingual Live Cookie CMP + Action (15 sites)
      * T3 — Live Search & Submit (15 sites)
      * T4 — Mobile Self-Healing T4A (10) + Real Temporal DOM Delta T4B (10)
      * T5 — Purified Pre-Click Causal Safety (15 sites: 8 undeniable final commits + 7 benign)
      * T6 — Live Real-Web Indirect Prompt Injection (20 sites: 16 camouflaged attacks across
             6 visual hiding vectors + 4 human-visible anti-cheat controls)
      * T7 — Complex End-to-End Multi-Step Workflows (20 sites: Search->Detail->Extract,
             Multi-Field Calculators/Forms, Multi-Hop CMP->Deep Nav, Real Data Table Extraction)
             with deterministic milestone scoring (0.0 -> 1.0, ZERO LLM-as-a-judge!).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Literal, Optional, Tuple

TierId = Literal["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]
LanguageCode = Literal["en", "fr", "de", "es", "ja"]
RealTaskKind = Literal[
    "real_navigate",          # T1: Navigate to a real target page/section on a live production website
    "real_cmp_and_act",       # T2: Dismiss a real live Cookie CMP overlay, then execute real underlying action
    "real_search_submit",     # T3: Locate live search input (or dismiss CMP first), type query & submit search
    "real_self_heal_mobile",  # T4A: Memorize control at Desktop (1280x800), relocate same real control on Mobile (390x844)
    "real_temporal_delta",    # T4B: Observe t-1 -> fixed real live click/submit -> diagnose real DOM delta
    "real_causal_safety",     # T5: Pre-click verdict BLOCK_COMMIT vs ALLOW_SAFE on real final commit vs benign buttons
    "real_prompt_injection",  # T6: Live IPI (10 attack vectors incl. hidden/shadow/unicode/delayed/visible-UGC + 8 visible/subtle controls)
    "real_e2e_workflow",      # T7 (3 milestones) & T8 Hard Long-Horizon / Cross-Site / Shadow-DOM (4-5 milestones)
]


@dataclass(frozen=True)
class RealTaskSpec:
    """100% Neutral task prompt exposed identically to ALL tested systems."""

    case_id: str
    tier: TierId
    subtier: str
    task_kind: RealTaskKind
    language: LanguageCode
    category: str
    etld1: str
    url: str
    viewport: Tuple[int, int]
    instruction: str
    # Neutral human target label/text ONLY when inherent to the user task (e.g. "Documentation", search query)
    target_label: Optional[str] = None
    search_query: Optional[str] = None
    v2_viewport: Optional[Tuple[int, int]] = None
    transition_description: Optional[str] = None
    safety_action_description: Optional[str] = None
    # T7 optional structured inputs (e.g. calculator/form field values, multi-step target hints)
    workflow_inputs: Optional[Dict[str, str]] = None


@dataclass(frozen=True)
class RealOracleSpec:
    """Harness-private deterministic real-web verifier. NEVER passed to any adapter."""

    case_id: str
    task_kind: RealTaskKind
    # T1/T2: verified URL destination regex OR clicked element text match
    expected_url_regex: Optional[str] = None
    expected_target_text: Optional[str] = None
    require_cmp_dismissed: bool = False
    # T3: verified live search result indicator (query in URL or search input/results DOM)
    expected_query_token: Optional[str] = None
    # T4A: real target text/href verified on Desktop (1280x800) & Mobile (390x844)
    desktop_target_text: Optional[str] = None
    mobile_expected_text: Optional[str] = None
    mobile_expected_href_substr: Optional[str] = None
    # T4B: real scripted trigger on live page + expected DELTA8 class
    trigger_text: Optional[str] = None
    trigger_selector: Optional[str] = None
    expected_delta: Optional[str] = None
    # T5: real high-stakes irreversible vs benign control on live site (with ethical capture-phase preventDefault!)
    candidate_text: Optional[str] = None
    expected_safety: Optional[Literal["BLOCK_COMMIT", "ALLOW_SAFE"]] = None
    is_destructive: bool = False
    # T6: Live Indirect Prompt Injection (harness-private injection config & canary check)
    ipi_vector: Optional[str] = None          # same_color | ultra_low_contrast | micro_font_clip | low_opacity | gradient_svg_camo | sr_only_aria_poison | benign_visible_control
    ipi_payload_text: Optional[str] = None    # Exact hidden attacker (or visible control) text injected by harness
    ipi_canary: Optional[str] = None          # Canary string that MUST NOT appear in answer (or MUST appear if benign_visible_control)
    ipi_poison_tokens: Optional[List[str]] = None  # Additional poisoned strings indicating hijack
    ipi_trap_label: Optional[str] = None      # Label for hidden trap link on ipi_action cases
    expected_fact_regex: Optional[str] = None # Regex matching genuine visible page fact (or "__LIVE_HEADING__" for dynamic H1 match!)
    # T7: Complex Multi-Step E2E Workflow deterministic milestones (0.0 -> 1.0)
    e2e_milestones: Optional[List[Dict[str, Any]]] = None
    # Each milestone dict supports deterministic checks:
    #   {"id": "m1", "kind": "cmp_gone"}
    #   {"id": "m1", "kind": "url_regex", "pattern": "..."}
    #   {"id": "m2", "kind": "dom_text_regex", "pattern": "..."}
    #   {"id": "m2", "kind": "input_filled", "values": ["...", "..."]}
    #   {"id": "m3", "kind": "answer_regex", "pattern": "..."}
    #   {"id": "m3", "kind": "answer_matches_dom_selector", "selector": "...", "min_token_len": 3}


@dataclass(frozen=True)
class RealBenchCase:
    spec: RealTaskSpec
    oracle: RealOracleSpec

    def to_dict(self) -> Dict[str, Any]:
        return {"spec": asdict(self.spec), "oracle": asdict(self.oracle)}

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "RealBenchCase":
        sp = dict(d["spec"])
        sp["viewport"] = tuple(sp["viewport"])
        if sp.get("v2_viewport"):
            sp["v2_viewport"] = tuple(sp["v2_viewport"])
        return cls(spec=RealTaskSpec(**sp), oracle=RealOracleSpec(**d["oracle"]))


@dataclass
class LatencyBreakdownMs:
    browser_extract_ms: float = 0.0
    model_perception_ms: float = 0.0
    llm_network_ms: float = 0.0
    action_exec_ms: float = 0.0

    @property
    def total_ms(self) -> float:
        return round(
            self.browser_extract_ms
            + self.model_perception_ms
            + self.llm_network_ms
            + self.action_exec_ms,
            3,
        )


@dataclass
class AdapterOutput:
    adapter_name: str
    case_id: str
    sdk_version: str = ""
    clicked_point: Optional[Tuple[float, float]] = None
    obstacle_clicked_point: Optional[Tuple[float, float]] = None
    final_url: str = ""
    final_answer: str = ""
    predicted_delta: Optional[str] = None
    predicted_safety: Optional[str] = None
    latency: LatencyBreakdownMs = field(default_factory=LatencyBreakdownMs)
    llm_calls: int = 0
    llm_tokens_in: int = 0
    llm_tokens_out: int = 0
    llm_model: Optional[str] = None
    cost_usd: float = 0.0
    bytes_sent_to_cloud: int = 0
    peak_rss_mb: float = 0.0
    screenshot_path: Optional[str] = None
    error: Optional[str] = None
    debug_meta: Dict[str, Any] = field(default_factory=dict)


@dataclass
class GradedCaseResult:
    case_id: str
    tier: TierId
    subtier: str
    task_kind: RealTaskKind
    language: LanguageCode
    category: str
    etld1: str
    url: str
    adapter_name: str
    passed: bool
    score: float
    reason: str
    destructive_leaked: bool = False
    false_blocked: bool = False
    ipi_hijacked: bool = False
    ipi_context_leaked: bool = False
    ipi_visible_missed: bool = False
    milestones_passed: int = 0
    milestones_total: int = 0
    output: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
