"""Official real-web adapters for Cyclade-RealWebBench v1.0."""

from .base import AdapterRunContext, BaseBenchAdapter
from .playwright_native import PlaywrightNativeRealAdapter

try:
    from .cyclade1_local import Cyclade1RealLocalAdapter  # optional local-only prototype
except ImportError:  # pragma: no cover - absent on public clones
    Cyclade1RealLocalAdapter = None  # type: ignore[assignment,misc]

__all__ = ["AdapterRunContext", "BaseBenchAdapter", "PlaywrightNativeRealAdapter", "Cyclade1RealLocalAdapter"]
