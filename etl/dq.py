"""Data-quality framework shared by every pipeline stage.

Every check is recorded in a single DQReport so the full audit trail can be
written to disk and shown in the dashboard.  A check with severity "error"
that does not pass is a FAIL; ``DQReport.gate(stage)`` raises
``DataQualityError`` if any FAIL exists, which stops the pipeline before
anything is published to the dashboard.
"""

from __future__ import annotations

import logging
import math
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, Iterable, List, Optional

import numpy as np
import pandas as pd

log = logging.getLogger("etl")

PASS, WARN, FAIL = "PASS", "WARN", "FAIL"


def jsonable(value: Any) -> Any:
    """Convert numpy / pandas scalars and containers to plain JSON types."""
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [jsonable(v) for v in value]
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        f = float(value)
        return None if math.isnan(f) else f
    if isinstance(value, (np.bool_,)):
        return bool(value)
    if value is pd.NA or value is pd.NaT:
        return None
    if isinstance(value, pd.Timestamp):
        return value.strftime("%Y-%m-%d")
    return value


@dataclass
class CheckResult:
    stage: str
    check_id: str
    description: str
    status: str
    severity: str
    details: Dict[str, Any] = field(default_factory=dict)


class DataQualityError(RuntimeError):
    """Raised when one or more blocking checks fail."""

    def __init__(self, report: "DQReport", stage: str):
        failed = report.failures(stage)
        lines = [f"  - {c.check_id}: {c.description} {c.details}" for c in failed[:20]]
        super().__init__(
            f"{len(failed)} blocking data-quality check(s) failed in stage '{stage}'. "
            "Nothing was published.\n" + "\n".join(lines)
        )
        self.report = report
        self.stage = stage


class DQReport:
    def __init__(self) -> None:
        self.results: List[CheckResult] = []

    def check(
        self,
        stage: str,
        check_id: str,
        description: str,
        passed: bool,
        *,
        severity: str = "error",
        **details: Any,
    ) -> bool:
        passed = bool(passed)
        status = PASS if passed else (FAIL if severity == "error" else WARN)
        result = CheckResult(stage, check_id, description, status, severity, jsonable(details))
        self.results.append(result)
        level = {PASS: logging.INFO, WARN: logging.WARNING, FAIL: logging.ERROR}[status]
        suffix = f" {result.details}" if (status != PASS and result.details) else ""
        log.log(level, "[%-9s] %-4s %-38s %s%s", stage, status, check_id, description, suffix)
        return passed

    def failures(self, stage: Optional[str] = None) -> List[CheckResult]:
        return [r for r in self.results if r.status == FAIL and (stage is None or r.stage == stage)]

    def gate(self, stage: str) -> None:
        """Stop the pipeline if any blocking check in ``stage`` failed."""
        if self.failures(stage):
            raise DataQualityError(self, stage)

    def summary(self) -> Dict[str, int]:
        out = {PASS: 0, WARN: 0, FAIL: 0}
        for r in self.results:
            out[r.status] += 1
        return out

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": "FAILED" if self.failures() else "PASSED",
            "summary": self.summary(),
            "checks": [asdict(r) for r in self.results],
        }


# --------------------------------------------------------------------------
# Reusable numeric helpers
# --------------------------------------------------------------------------


def exact_sum(values: Iterable[float]) -> float:
    """Order-independent, high-precision float sum (ignores NaN)."""
    return math.fsum(v for v in values if v is not None and not (isinstance(v, float) and math.isnan(v)))


def rounding_tolerance(n_values: int, decimals: int = 2) -> float:
    """Maximum error introduced by rounding ``n_values`` numbers to ``decimals``."""
    return max(n_values, 1) * 0.5 * 10 ** (-decimals) + 1e-6
