"""STEP 1 — EXTRACT.

Read each source CSV exactly as delivered:
  * every column as text (identifiers that look numeric stay identifiers),
  * the literal ``\\N`` is the only missing-value marker (empty string is kept),
  * file fingerprint (SHA-256), row count and column list are recorded.

Control totals are taken here, from the raw text, *before* any cleaning.
They are the "input totals" every later stage must reconcile back to.
No business rules are applied in this step.
"""

from __future__ import annotations

import csv
import hashlib
from pathlib import Path
from typing import Dict, Tuple

import pandas as pd

from .config import NA_TOKEN, TABLES
from .dq import DQReport, exact_sum

STAGE = "extract"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _check_field_counts(path: Path) -> None:
    """pandas silently truncates or re-indexes rows with extra fields; refuse them."""
    with path.open(newline="", encoding="utf-8") as fh:
        reader = csv.reader(fh)
        width = len(next(reader))
        for line_no, row in enumerate(reader, start=2):
            if len(row) != width:
                raise pd.errors.ParserError(f"line {line_no}: expected {width} fields, found {len(row)}")


def read_raw(path: Path) -> pd.DataFrame:
    _check_field_counts(path)
    return pd.read_csv(
        path,
        dtype=str,
        index_col=False,  # never infer an index from a row with extra fields
        keep_default_na=False,  # do not turn '', 'NA', 'null' ... into NaN
        na_values=[NA_TOKEN],  # only \N is missing
        encoding="utf-8",
    )


def _raw_sum(df: pd.DataFrame, col: str) -> float:
    return exact_sum(pd.to_numeric(df[col], errors="coerce").tolist())


def raw_control_totals(raw: Dict[str, pd.DataFrame]) -> Dict[str, float]:
    """Input totals computed straight from the raw CSV text."""
    f = raw["FactTable"]
    inv = raw["InventoryBalances"]
    stock_value = exact_sum(
        (pd.to_numeric(inv["StockOH"], errors="coerce") * pd.to_numeric(inv["CostPrice"], errors="coerce")).tolist()
    )
    ar = raw["ARSummary"]
    return {
        "sales_amount": _raw_sum(f, "Sales Amount"),
        "sales_cost": _raw_sum(f, "Sales Cost Amount"),
        "sales_margin": _raw_sum(f, "Sales Margin Amount"),
        "sales_quantity": _raw_sum(f, "Sales Quantity"),
        "sales_lines": int(f["Sales Amount"].notna().sum()),
        "open_order_amount": _raw_sum(f, "Open Order Amount"),
        "open_order_lines": int(f["Open Order Amount"].notna().sum()),
        "budget_amount": _raw_sum(raw["Budget"], "Budget Amount"),
        "expense_actual": _raw_sum(raw["Expenses"], "ExpenseActual"),
        "expense_budget": _raw_sum(raw["Expenses"], "ExpenseBudget"),
        "ar_open": _raw_sum(ar, "AROpen"),
        "ar_current": _raw_sum(ar, "ARCurrent"),
        "ar_1_30": _raw_sum(ar, "AR1-30"),
        "ar_31_60": _raw_sum(ar, "AR31-60"),
        "ar_60_plus": _raw_sum(ar, "AR60+"),
        "inventory_stock_value": stock_value,
        "inventory_stock_units": _raw_sum(inv, "StockOH"),
    }


def extract(data_dir: Path, report: DQReport) -> Tuple[Dict[str, pd.DataFrame], dict]:
    raw: Dict[str, pd.DataFrame] = {}
    files = {}

    for name, spec in TABLES.items():
        path = data_dir / spec.file
        exists = path.is_file()
        report.check(STAGE, f"E01.file_present.{name}", f"{spec.file} exists", exists, path=str(path))
        if not exists:
            continue

        try:
            df = read_raw(path)
            parse_error = None
        except (pd.errors.ParserError, UnicodeDecodeError) as exc:
            parse_error = str(exc).strip()
        report.check(
            STAGE,
            f"E01.parse.{name}",
            f"{spec.file} parses as UTF-8 CSV with consistent field counts",
            parse_error is None,
            error=parse_error,
        )
        if parse_error is not None:
            continue
        raw[name] = df
        files[name] = {"file": spec.file, "sha256": _sha256(path), "rows": len(df), "columns": list(df.columns)}

        report.check(
            STAGE,
            f"E02.columns.{name}",
            f"{spec.file} has exactly the contracted columns",
            list(df.columns) == spec.columns,
            missing=[c for c in spec.columns if c not in df.columns],
            unexpected=[c for c in df.columns if c not in spec.columns],
        )
        # A changed row count does not by itself make the output wrong (totals are
        # reconciled later), so it is a warning rather than a blocker.
        report.check(
            STAGE,
            f"E03.row_count.{name}",
            f"{spec.file} row count matches DATA_FILES.md",
            len(df) == spec.expected_rows,
            severity="warning",
            expected=spec.expected_rows,
            actual=len(df),
        )

    report.gate(STAGE)

    manifest = {"files": files, "control_totals": raw_control_totals(raw)}
    return raw, manifest
