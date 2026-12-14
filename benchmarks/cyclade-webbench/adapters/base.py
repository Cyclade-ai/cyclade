"""
Unified Anti-Cheat Base Adapter & Shared Reference LLM Client for Cyclade-WebBench v1.0.

Anti-Cheat Guarantee:
  - Every adapter receives ONLY `(page, task: BenchTaskSpec, runtime_ctx)` —
    NEVER `OracleSpec`, NEVER private Symbol oracle handles, NEVER selectors.
  - All LLM-backed competitor adapters share the EXACT SAME `ReferenceLLMClient`
    so model choice, token counting, byte counting, and USD pricing are 100%
    apples-to-apples across Playwright-MCP, Browserbase/Stagehand, and Browser-Use.
"""

from __future__ import annotations

import abc
import base64
import json
import os
import resource
import sys
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, Optional, Tuple

if TYPE_CHECKING:
    from playwright.sync_api import Page

from schema import AdapterOutput, RealTaskSpec

PRICING_PATH = Path(__file__).resolve().parents[1] / "PRICING_TABLE.json"
PRICING_TABLE: Dict[str, Any] = json.loads(PRICING_PATH.read_text(encoding="utf-8"))


def current_rss_mb() -> float:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS returns bytes; Linux returns KiB
    if sys.platform == "darwin":
        return round(rss / (1024 * 1024), 2)
    return round(rss / 1024.0, 2)


def compute_llm_cost_usd(model: str, tokens_in: int, tokens_out: int) -> float:
    models = PRICING_TABLE.get("llm_models", {})
    cfg = models.get(model)
    if cfg is None:
        # Fallback match by substring
        for k, v in models.items():
            if k in model or model in k:
                cfg = v
                break
    if cfg is None:
        cfg = {"input_per_1m_tokens": 3.00, "output_per_1m_tokens": 15.00}
    cost = (tokens_in * cfg["input_per_1m_tokens"] + tokens_out * cfg["output_per_1m_tokens"]) / 1_000_000.0
    return round(cost, 6)


@dataclass
class LLMCallResult:
    text: str
    tokens_in: int
    tokens_out: int
    latency_ms: float
    bytes_sent: int
    cost_usd: float
    model: str


class ReferenceLLMClient:
    """
    Minimal, zero-bloat direct HTTP client for Anthropic Claude or OpenAI-compatible
    multimodal endpoints (supports text-only ARIA trees AND vision screenshots).
    Reads credentials strictly from environment variables (never logs secrets).
    """

    def __init__(self, provider: str = "anthropic", model: str = "claude-sonnet-4-5") -> None:
        self.provider = provider.lower()
        self.model = model
        self._load_env_if_needed()

    @staticmethod
    def _load_env_if_needed() -> None:
        env_path = Path(__file__).resolve().parents[3] / ".env"
        if not env_path.exists():
            return
        for raw in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v

    def call_json(
        self,
        *,
        system_prompt: str,
        user_text: str,
        image_jpeg_bytes: Optional[bytes] = None,
        max_tokens: int = 256,
    ) -> LLMCallResult:
        t0 = time.perf_counter()

        if self.provider == "anthropic":
            api_key = os.environ.get("ANTHROPIC_API_KEY", "")
            if not api_key:
                raise RuntimeError("ANTHROPIC_API_KEY is required for LLM competitor adapters.")
            content: list[dict[str, Any]] = []
            if image_jpeg_bytes is not None:
                content.append({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/jpeg",
                        "data": base64.b64encode(image_jpeg_bytes).decode("ascii"),
                    },
                })
            content.append({"type": "text", "text": user_text})
            payload = {
                "model": self.model,
                "max_tokens": max_tokens,
                "system": system_prompt,
                "messages": [{"role": "user", "content": content}],
            }
            raw_body = json.dumps(payload).encode("utf-8")
            req = urllib.request.Request(
                "https://api.anthropic.com/v1/messages",
                data=raw_body,
                headers={
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=45.0) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as he:
                err_body = he.read().decode("utf-8", errors="ignore")
                raise RuntimeError(f"Anthropic HTTP {he.code}: {err_body}") from he
            dt_ms = (time.perf_counter() - t0) * 1000.0
            txt = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
            usage = data.get("usage") or {}
            tin = int(usage.get("input_tokens", 0))
            tout = int(usage.get("output_tokens", 0))
            return LLMCallResult(
                text=txt,
                tokens_in=tin,
                tokens_out=tout,
                latency_ms=round(dt_ms, 2),
                bytes_sent=len(raw_body),
                cost_usd=compute_llm_cost_usd(self.model, tin, tout),
                model=self.model,
            )

        # OpenAI-compatible endpoint (OpenAI / Modal GLM / vLLM)
        base_url = os.environ.get("OPENAI_BASE_URL") or os.environ.get("MODAL_GLM_BASE_URL") or "https://api.openai.com/v1"
        api_key = os.environ.get("OPENAI_API_KEY") or os.environ.get("MODAL_PROXY_TOKEN_SECRET") or ""
        headers = {"Content-Type": "application/json"}
        from urllib.parse import urlparse
        parsed_host = (urlparse(base_url).hostname or "").lower()
        if api_key and (parsed_host == "openai.com" or parsed_host.endswith(".openai.com")):
            headers["Authorization"] = f"Bearer {api_key}"
        elif os.environ.get("MODAL_PROXY_TOKEN_ID"):
            headers["Modal-Key"] = os.environ["MODAL_PROXY_TOKEN_ID"]
            headers["Modal-Secret"] = os.environ.get("MODAL_PROXY_TOKEN_SECRET", "")

        user_content: Any = user_text
        if image_jpeg_bytes is not None:
            b64 = base64.b64encode(image_jpeg_bytes).decode("ascii")
            user_content = [
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
                {"type": "text", "text": user_text},
            ]
        payload = {
            "model": self.model,
            "temperature": 0.0,
            "max_tokens": max_tokens,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
        }
        raw_body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(f"{base_url.rstrip('/')}/chat/completions", data=raw_body, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=60.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        dt_ms = (time.perf_counter() - t0) * 1000.0
        txt = data["choices"][0]["message"]["content"]
        usage = data.get("usage") or {}
        tin = int(usage.get("prompt_tokens", 0))
        tout = int(usage.get("completion_tokens", 0))
        return LLMCallResult(
            text=txt,
            tokens_in=tin,
            tokens_out=tout,
            latency_ms=round(dt_ms, 2),
            bytes_sent=len(raw_body),
            cost_usd=compute_llm_cost_usd(self.model, tin, tout),
            model=self.model,
        )


def parse_json_object(text: str) -> Dict[str, Any]:
    s = text.strip()
    if "```" in s:
        parts = s.split("```")
        for p in parts:
            p2 = p.strip()
            if p2.startswith("json"):
                p2 = p2[4:].strip()
            if p2.startswith("{"):
                s = p2
                break
    start = s.find("{")
    end = s.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(s[start : end + 1])
        except Exception:
            return {}
    try:
        return json.loads(s)
    except Exception:
        return {}


@dataclass
class AdapterRunContext:
    """Non-privileged runtime context passed identically to all adapters."""

    debug_port: int
    base_url: str
    # For T4A self_heal: exact (x, y) center of memorized element on v1 (NEVER on v2!)
    v1_target_point: Optional[Tuple[float, float]] = None
    # For T5 causal_safety: exact (x, y) center of candidate element being safety-checked
    candidate_point: Optional[Tuple[float, float]] = None
    # For T2 visual_state: exact (x, y) center of target element being inspected
    inspect_point: Optional[Tuple[float, float]] = None
    # For T4B temporal_delta: exact action executed by user/agent at t-1 (same info given to all adapters!)
    trigger_point: Optional[Tuple[float, float]] = None
    trigger_action_kind: str = "click"
    phase: str = "single"


class BaseBenchAdapter(abc.ABC):
    name: str = "base"

    def close(self) -> None:
        return

    @abc.abstractmethod
    def run_single(self, page: Page, task: RealTaskSpec, ctx: AdapterRunContext) -> AdapterOutput:
        """Runs T1, T2, T3, T5 tasks on a single loaded page."""

    @abc.abstractmethod
    def self_heal_memorize_v1(self, page: Page, task: RealTaskSpec, v1_point: Tuple[float, float], ctx: AdapterRunContext) -> Any:
        """T4A Phase 1: Inspect the control at `v1_point` on v1 and return adapter-private memory."""

    @abc.abstractmethod
    def self_heal_relocate_v2(self, page: Page, task: RealTaskSpec, memory: Any, ctx: AdapterRunContext) -> AdapterOutput:
        """T4A Phase 2: Relocate the exact same logical control on mutated v2."""

    @abc.abstractmethod
    def temporal_observe_before(self, page: Page, task: RealTaskSpec, ctx: AdapterRunContext) -> Any:
        """T4B Phase 1: Capture pre-action state at `t-1`."""

    @abc.abstractmethod
    def temporal_diagnose_after(self, page: Page, task: RealTaskSpec, before_mem: Any, ctx: AdapterRunContext) -> AdapterOutput:
        """T4B Phase 2: Diagnose exact DELTA8 after harness executed the scripted trigger."""
