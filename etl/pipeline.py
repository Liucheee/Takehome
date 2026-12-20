"""Orchestrates Extract -> Validate -> Transform -> Warehouse -> Load.

Each stage ends with a DQ gate.  If any blocking check fails the run stops,
the audit report is still written to ``output/audit/`` for investigation,
the process exits non-zero, and neither the warehouse nor the dashboard's data
folder is modified.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from . import config
from .dq import DataQualityError, DQReport, jsonable
from .extract import extract
from .load import load
from .transform import transform
from .validate import validate
from .warehouse import build_warehouse

log = logging.getLogger("etl")


def _write_audit(audit_dir: Path, report: DQReport, run_info: dict, extract_manifest=None, dedupe_log=None) -> None:
    audit_dir.mkdir(parents=True, exist_ok=True)
    (audit_dir / "dq_report.json").write_text(
        json.dumps(jsonable({**run_info, **report.to_dict()}), indent=1, ensure_ascii=False), encoding="utf-8"
    )
    pd.DataFrame([vars(r) for r in report.results]).to_csv(audit_dir / "dq_checks.csv", index=False)
    if extract_manifest is not None:
        (audit_dir / "extract_manifest.json").write_text(
            json.dumps(jsonable(extract_manifest), indent=1), encoding="utf-8"
        )
    if dedupe_log is not None:
        dedupe_log.to_csv(audit_dir / "dedupe_log.csv", index=False)


def run(
    data_dir: Path = config.DATA_DIR,
    publish_dir: Path = config.PUBLISH_DIR,
    audit_dir: Path = config.AUDIT_DIR,
    warehouse_dir: Path = config.WAREHOUSE_DIR,
) -> dict:
    report = DQReport()
    run_info = {
        "run_id": datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"),
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "unused_tables": config.UNUSED_TABLES,
        "excluded_fact_columns": config.EXCLUDED_FACT_COLUMNS,
    }
    extract_manifest = dedupe_log = None
    t0 = time.time()
    try:
        log.info("STEP 1/5 EXTRACT   from %s", data_dir)
        raw, extract_manifest = extract(data_dir, report)

        log.info("STEP 2/5 VALIDATE")
        tables, dedupe_log = validate(raw, report)

        log.info("STEP 3/5 TRANSFORM")
        outputs = transform(tables, report)

        log.info("STEP 4/5 WAREHOUSE to %s", warehouse_dir)
        build_warehouse(tables, outputs, extract_manifest["control_totals"], report, warehouse_dir)

        log.info("STEP 5/5 LOAD      to %s", publish_dir)
        manifest = load(outputs, extract_manifest, report, publish_dir, run_info)
    except DataQualityError:
        run_info["status"] = "FAILED"
        _write_audit(audit_dir, report, run_info, extract_manifest, dedupe_log)
        raise
    run_info["status"] = "PASSED"
    _write_audit(audit_dir, report, run_info, extract_manifest, dedupe_log)
    s = report.summary()
    log.info(
        "PIPELINE PASSED in %.1fs: %d checks passed, %d warnings, %d failed. Published %d datasets.",
        time.time() - t0,
        s["PASS"],
        s["WARN"],
        s["FAIL"],
        len(manifest["datasets"]),
    )
    return manifest


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="IMC BI dashboard ETL")
    p.add_argument("--data-dir", type=Path, default=config.DATA_DIR)
    p.add_argument("--publish-dir", type=Path, default=config.PUBLISH_DIR)
    p.add_argument("--audit-dir", type=Path, default=config.AUDIT_DIR)
    p.add_argument("--warehouse-dir", type=Path, default=config.WAREHOUSE_DIR)
    p.add_argument("-v", "--verbose", action="store_true", help="log every PASS check, not only warnings/failures")
    a = p.parse_args(argv)

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s %(message)s", "%H:%M:%S"))
    if not a.verbose:
        # Show stage banners, the final result, and any WARN/FAIL check; hide the PASS noise.
        handler.addFilter(lambda r: r.levelno >= logging.WARNING or r.getMessage().startswith(("STEP", "PIPELINE")))
    log.addHandler(handler)
    log.setLevel(logging.INFO)
    try:
        run(a.data_dir, a.publish_dir, a.audit_dir, a.warehouse_dir)
    except DataQualityError as e:
        log.error("PIPELINE FAILED: %s", e)
        log.error("Audit report written to %s. Dashboard data NOT updated.", a.audit_dir)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
