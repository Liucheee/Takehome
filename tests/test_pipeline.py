"""Tests for the data-quality guarantees.

Unit tests prove each guard trips on bad input; end-to-end tests prove a failed
run never touches the published dashboard data.
"""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

import pandas as pd
import pytest

from etl import config
from etl.config import TableSpec
from etl.dq import DataQualityError, DQReport
from etl.load import _publish, reconcile
from etl.month_copies import compare_months
from etl.open_orders import classify_open_lines
from etl.pipeline import run
from etl.transform import safe_join
from etl.validate import resolve_duplicate_keys

DATA_DIR = config.REPO_ROOT / "data"
needs_data = pytest.mark.skipif(not (DATA_DIR / "FactTable.csv").exists(), reason="source CSVs not present in data/")


# ---------------------------------------------------------------- key handling

SPEC = TableSpec("T", ["k", "v"], 0, key=["k"])


def test_exact_duplicates_are_dropped_and_logged():
    df = pd.DataFrame({"k": ["1", "1", "2"], "v": ["a", "a", "b"]})
    report = DQReport()
    out, dropped = resolve_duplicate_keys(df, SPEC, report)
    assert out["k"].tolist() == ["1", "2"]
    assert len(dropped) == 1 and "exact duplicate" in dropped["reason"].iloc[0]
    assert not report.failures()


def test_empty_shadow_row_is_dropped():
    df = pd.DataFrame({"k": ["1", "1"], "v": [None, "a"]})
    report = DQReport()
    out, dropped = resolve_duplicate_keys(df, SPEC, report)
    assert out["v"].tolist() == ["a"]
    assert not report.failures()


def test_conflicting_duplicate_key_fails():
    df = pd.DataFrame({"k": ["1", "1"], "v": ["a", "b"]})
    report = DQReport()
    resolve_duplicate_keys(df, SPEC, report)
    assert [c.check_id for c in report.failures()] == ["V03.key_unique.T"]


def test_safe_join_refuses_duplicate_lookup_key():
    left = pd.DataFrame({"k": ["1", "2"], "amt": [10.0, 20.0]})
    right = pd.DataFrame({"k": ["1", "1", "2"], "desc": ["x", "y", "z"]})
    with pytest.raises(DataQualityError, match="unique before join"):
        safe_join(left, right, left_on=["k"], right_on=["k"], name="t", report=DQReport(), measures=["amt"])


def test_safe_join_preserves_rows_and_totals():
    left = pd.DataFrame({"k": ["1", "2", "2"], "amt": [10.0, 20.0, 5.0]})
    right = pd.DataFrame({"k": ["1", "2"], "desc": ["x", "y"]})
    report = DQReport()
    out = safe_join(left, right, left_on=["k"], right_on=["k"], name="t", report=report, measures=["amt"])
    assert len(out) == 3 and out["amt"].sum() == 35.0 and not report.failures()


# ---------------------------------------------------------------- reconciliation


def _blob(rows):
    return json.dumps({"dataset": "x", "columns": ["sales"], "rows": [[r] for r in rows]}).encode()


def test_open_lines_get_exactly_one_layer_first_rule_wins():
    def line(cls, period, order, item, cust, sales=None, open_amt=None):
        return {
            "row_class": cls,
            "period": period,
            "Order Number": order,
            "Item-Branch Key": item,
            "CustKey": cust,
            "Sales Amount": sales,
            "Open Order Amount": open_amt,
        }

    fact = pd.DataFrame(
        [
            line("invoiced", "2012-05", "1", "A", "c1", sales=100.0),  # latest actuals month; c1 buys in 2012
            line("invoiced", "2011-03", "2", "A", "c2", sales=100.0),  # c2 last bought in 2011
            line("open", "2012-04", "10", "A", "c1", open_amt=50.0),  # recent
            line("open", "2012-04", "10", "A", "c1", open_amt=50.0),  # exact copy -> duplicate
            line("open", "2012-04", "11", "A", "c1", open_amt=500.0),  # > item max 100 -> oversized
            line("open", "2012-04", "12", "A", "c2", open_amt=50.0),  # lapsed customer
            line("open", "2011-11", "13", "A", "c1", open_amt=50.0),  # 6 months old -> stale
            line("open", "2011-12", "14", "A", "c1", open_amt=50.0),  # 5 months old -> recent
            line("open", "2011-01", "15", "A", "c2", open_amt=900.0),  # oversized + lapsed + stale -> oversized
        ]
    )
    o = classify_open_lines(fact)
    assert o["layer"].tolist() == ["recent", "duplicate", "oversized", "lapsed", "stale", "recent", "oversized"]
    assert len(o) == 7 and o["Open Order Amount"].sum() == 1650.0


def test_month_that_repeats_an_earlier_month_is_flagged():
    def inv(period, cust, item, qty, amount):
        return {
            "row_class": "invoiced",
            "period": period,
            "CustKey": cust,
            "Item-Branch Key": item,
            "Sales Quantity": qty,
            "Sales Amount": amount,
        }

    base = [("c1", "A", 1.0, 10.0), ("c1", "B", 2.0, 20.0), ("c2", "A", 1.0, 10.0)]
    fact = pd.DataFrame(
        [inv("2012-01", *b) for b in base]
        + [inv("2012-02", "c3", "C", 5.0, 50.0)]  # unrelated month
        + [inv("2012-03", *b) for b in base]  # full copy of January
        + [inv("2012-04", *base[0]), inv("2012-04", "c3", "D", 1.0, 5.0)]  # half the lines repeat
    )
    m = compare_months(fact).set_index("period")
    assert m.loc["2012-03", "match_period"] == "2012-01"
    assert m.loc["2012-03", "is_copy"] and m.loc["2012-03", "identical_sales"] == 40.0
    assert not m.loc["2012-04", "is_copy"] and m.loc["2012-04", "identical_share"] == 0.5
    assert not m.loc["2012-01", "is_copy"] and m.loc["2012-01", "match_period"] is None


def test_reconcile_fails_when_output_total_drifts(monkeypatch):
    monkeypatch.setattr("etl.load.RECONCILIATION", {"x": {"sales": "sales_amount"}})
    report = DQReport()
    reconcile({"x": _blob([100.0, 50.0])}, {"sales_amount": 151.0}, report)
    assert report.failures() and report.failures()[0].check_id == "L01.reconcile.x.sales"

    report = DQReport()
    reconcile({"x": _blob([100.0, 50.0])}, {"sales_amount": 150.004}, report)  # within rounding tolerance
    assert not report.failures()


# ---------------------------------------------------------------- publishing


def test_publish_restores_previous_data_if_swap_fails(tmp_path, monkeypatch):
    target = tmp_path / "data"
    target.mkdir()
    (target / "manifest.json").write_text("last known good")
    staging = tmp_path / "data.staging"
    staging.mkdir()
    (staging / "manifest.json").write_text("new")

    real_replace = os.replace

    def fail_on_staging(src, dst):
        if Path(src) == staging:
            raise OSError("simulated failure swapping staging in")
        real_replace(src, dst)

    monkeypatch.setattr("etl.load.os.replace", fail_on_staging)
    with pytest.raises(OSError):
        _publish(staging, target)
    assert (target / "manifest.json").read_text() == "last known good"
    assert not (tmp_path / "data.previous").exists()


# ---------------------------------------------------------------- end to end


@pytest.fixture
def workspace(tmp_path):
    data = tmp_path / "data"
    shutil.copytree(DATA_DIR, data)
    publish = tmp_path / "publish"
    publish.mkdir()
    (publish / "manifest.json").write_text('{"sentinel": "last known good"}')
    return data, publish, tmp_path / "audit"


@needs_data
def test_full_run_passes_and_reconciles(workspace):
    data, publish, audit = workspace
    manifest = run(data, publish, audit)
    assert manifest["status"] == "PASSED"
    src = manifest["input_control_totals"]
    region = next(d for d in manifest["datasets"] if d["dataset"] == "region_month")
    assert abs(region["control_totals"]["sales"]["total"] - src["sales_amount"]) < 1
    assert json.loads((publish / "manifest.json").read_text())["status"] == "PASSED"
    assert (audit / "dedupe_log.csv").exists()


def _corrupt(path: Path, old: str, new: str):
    text = path.read_text(encoding="utf-8")
    assert old in text
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


@needs_data
@pytest.mark.parametrize(
    "table, old, new, failing_check",
    [
        # conflicting duplicate key in a lookup table
        ("ProductGroupMaster.csv", "2,Baked Goods", "1,Baked Goods", "V03.key_unique.ProductGroupMaster"),
        # a sales line whose margin no longer adds up
        ("FactTable.csv", ",2012-05-01\n", ",2012-05-01\n", None),
        # malformed row (unquoted thousands separator adds a field)
        ("Budget.csv", "Africa_201001,67900", "Africa_201001,67,900", "E01.parse.Budget"),
        # text in a numeric column
        ("Budget.csv", "Africa_201001,67900", "Africa_201001,67k", "V01.numeric.Budget.Budget Amount"),
        # a fact key with no customer master record
        ("CustomerMaster.csv", "\n10004245,", "\n99999999,", "V09.fact_customer"),
    ],
)
def test_failed_run_does_not_publish(workspace, table, old, new, failing_check):
    data, publish, audit = workspace
    if failing_check is None:  # tamper with one sales amount so Sales != Cost + Margin
        df = pd.read_csv(data / table, dtype=str, keep_default_na=False)
        i = df.index[df["Sales Amount"] != r"\N"][0]
        df.loc[i, "Sales Amount"] = str(float(df.loc[i, "Sales Amount"]) + 1000)
        df.to_csv(data / table, index=False)
        failing_check = "V07.margin_identity"
    else:
        _corrupt(data / table, old, new)

    with pytest.raises(DataQualityError):
        run(data, publish, audit)

    # dashboard data untouched, failure recorded in the audit report
    assert json.loads((publish / "manifest.json").read_text()) == {"sentinel": "last known good"}
    report = json.loads((audit / "dq_report.json").read_text(encoding="utf-8"))
    assert report["status"] == "FAILED"
    assert failing_check in [c["check_id"] for c in report["checks"] if c["status"] == "FAIL"]
