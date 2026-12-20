"""STEP 4 — LOAD.

1. Serialise each dataset to a small, columnar JSON file
   ``{"dataset", "columns": [...], "rows": [[...], ...]}``.
2. Reconcile: re-read every serialised file and prove its measure totals equal
   the *input* control totals captured in Extract (within the maximum possible
   rounding error).  Row counts of invoiced lines are reconciled too.
3. Write ``manifest.json`` with each file's SHA-256 and control totals so the
   dashboard can independently re-verify what it loads.
4. Publish all-or-nothing: every file is written to a staging folder and only
   swapped into the dashboard's data folder after every check has passed.
   If a check fails, the previously published data is left untouched.  The
   swap itself is two folder renames, not one atomic step; if the second
   rename fails, the previous data is moved back (see ``_publish``).
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path
from typing import Dict, List, Tuple

import pandas as pd

from .config import MONEY_DECIMALS, SCHEMA_VERSION
from .dq import DQReport, exact_sum, jsonable, rounding_tolerance

STAGE = "load"

# output dataset -> {column: control-total name from extract}
RECONCILIATION: Dict[str, Dict[str, str]] = {
    "region_month": {
        "sales": "sales_amount",
        "cost": "sales_cost",
        "margin": "sales_margin",
        "qty": "sales_quantity",
        "lines": "sales_lines",
        "open_orders": "open_order_amount",
        "open_lines": "open_order_lines",
        "budget": "budget_amount",
    },
    "product_customer_month": {"sales": "sales_amount", "margin": "sales_margin", "qty": "sales_quantity"},
    "product_item_month": {"sales": "sales_amount", "margin": "sales_margin", "qty": "sales_quantity"},
    "month_copies": {"sales": "sales_amount", "lines": "sales_lines"},
    "open_orders_layers": {"amount": "open_order_amount", "lines": "open_order_lines"},
    "product_month": {"sales": "sales_amount", "margin": "sales_margin", "qty": "sales_quantity"},
    "channel_month": {"sales": "sales_amount", "margin": "sales_margin"},
    "customer_month": {"sales": "sales_amount", "margin": "sales_margin"},
    "expense_month": {"actual": "expense_actual", "budget": "expense_budget"},
    "expense_account_month": {"actual": "expense_actual", "budget": "expense_budget"},
    "ar_accounts": {
        "open": "ar_open",
        "current": "ar_current",
        "d1_30": "ar_1_30",
        "d31_60": "ar_31_60",
        "d60_plus": "ar_60_plus",
    },
    "inventory_by_class": {"stock_value": "inventory_stock_value", "stock_units": "inventory_stock_units"},
}


# Detailed datasets the dashboard loads only after the main page is shown (still checksum-verified).
LAZY_DATASETS = {"product_customer_month", "product_item_month"}


def _serialise(name: str, df: pd.DataFrame) -> bytes:
    df = df.copy()
    for col in df.columns:
        if pd.api.types.is_float_dtype(df[col]):
            df[col] = df[col].round(MONEY_DECIMALS)
    payload = {
        "dataset": name,
        "columns": list(df.columns),
        "rows": jsonable(df.astype(object).where(df.notna(), None).values.tolist()),
    }
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _column_total(payload: dict, column: str) -> Tuple[float, int]:
    idx = payload["columns"].index(column)
    values = [row[idx] for row in payload["rows"] if row[idx] is not None]
    return exact_sum(values), len(payload["rows"])


def reconcile(blobs: Dict[str, bytes], source_totals: Dict[str, float], report: DQReport) -> Dict[str, dict]:
    """Compare every published total with the raw input total.  Returns control totals for the manifest."""
    controls: Dict[str, dict] = {}
    for dataset, mapping in RECONCILIATION.items():
        payload = json.loads(blobs[dataset].decode("utf-8"))
        controls[dataset] = {}
        for column, source_name in mapping.items():
            output_total, n = _column_total(payload, column)
            source_total = source_totals[source_name]
            tol = rounding_tolerance(n, MONEY_DECIMALS)
            diff = output_total - source_total
            report.check(
                STAGE,
                f"L01.reconcile.{dataset}.{column}",
                f"{dataset}.{column} total reconciles to input {source_name}",
                abs(diff) <= tol,
                output_total=round(output_total, 4),
                input_total=round(source_total, 4),
                difference=round(diff, 6),
                tolerance=tol,
            )
            controls[dataset][column] = {
                "total": output_total,
                "input_total": source_total,
                "tolerance": tol,
                "source": source_name,
            }
    return controls


def _sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _publish(staging: Path, target: Path) -> None:
    """Swap ``staging`` in as ``target``, restoring the old ``target`` if the swap fails.

    Between the two renames ``target`` briefly does not exist, so a dashboard
    loading at that instant gets an error rather than mixed old/new files.
    """
    previous = target.with_name(target.name + ".previous")
    if previous.exists():
        shutil.rmtree(previous)
    had_previous = target.exists()
    if had_previous:
        os.replace(target, previous)
    try:
        os.replace(staging, target)
    except OSError:
        if had_previous:
            os.replace(previous, target)  # roll back: put the last good data back
        raise
    if had_previous:
        shutil.rmtree(previous)


def load(
    outputs: Dict[str, pd.DataFrame],
    extract_manifest: dict,
    report: DQReport,
    publish_dir: Path,
    run_info: dict,
) -> dict:
    blobs = {name: _serialise(name, df) for name, df in outputs.items()}

    report.check(
        STAGE,
        "L00.all_reconciled_datasets_present",
        "every reconciled dataset was produced",
        set(RECONCILIATION) <= set(blobs),
        missing=sorted(set(RECONCILIATION) - set(blobs)),
    )
    report.gate(STAGE)
    controls = reconcile(blobs, extract_manifest["control_totals"], report)

    # Cross-dataset: the same measure must agree across every file it appears in
    for column in ["sales", "margin"]:
        totals = {d: controls[d][column]["total"] for d in controls if column in controls[d]}
        tol = sum(controls[d][column]["tolerance"] for d in totals)
        spread = max(totals.values()) - min(totals.values())
        report.check(
            STAGE,
            f"L02.cross_file.{column}",
            f"'{column}' total agrees across all datasets",
            spread <= tol,
            spread=spread,
            tolerance=tol,
            totals=totals,
        )

    report.gate(STAGE)  # <- nothing has touched the dashboard folder yet

    staging = publish_dir.with_name(publish_dir.name + ".staging")
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)

    files: List[dict] = []
    for name, blob in blobs.items():
        (staging / f"{name}.json").write_bytes(blob)
        files.append(
            {
                "dataset": name,
                "file": f"{name}.json",
                "sha256": _sha256(blob),
                "bytes": len(blob),
                "rows": len(outputs[name]),
                "control_totals": controls.get(name, {}),
                "lazy": name in LAZY_DATASETS,
            }
        )

    dq_blob = json.dumps(jsonable(report.to_dict()), ensure_ascii=False, indent=1).encode("utf-8")
    (staging / "dq_report.json").write_bytes(dq_blob)

    manifest = {
        "schema_version": SCHEMA_VERSION,
        "status": "PASSED",
        **run_info,
        "input_files": extract_manifest["files"],
        "input_control_totals": extract_manifest["control_totals"],
        "datasets": files,
        "dq_report": {"file": "dq_report.json", "sha256": _sha256(dq_blob), "summary": report.summary()},
    }

    # Verify what actually landed on disk before swapping it in.
    for f in files:
        on_disk = (staging / f["file"]).read_bytes()
        report.check(
            STAGE,
            f"L03.written.{f['dataset']}",
            f"{f['file']} on disk matches its checksum",
            _sha256(on_disk) == f["sha256"],
        )
    report.gate(STAGE)

    (staging / "manifest.json").write_text(json.dumps(jsonable(manifest), indent=1), encoding="utf-8")
    _publish(staging, publish_dir)
    return manifest
