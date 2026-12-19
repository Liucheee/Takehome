"""STEP 2 — VALIDATE.

Turns the raw text tables into typed, key-safe tables and proves the
assumptions the Transform step relies on.  Nothing here aggregates data.

Checks (blocking unless marked warning):
  V01 numeric columns parse as numbers
  V02 month columns are first-of-month dates
  V03 key columns are populated and unique after documented de-duplication
      - exact duplicate rows are dropped (logged)
      - an all-empty row that shares its key with a populated row is dropped (logged)
      - any other duplicate key is a conflict -> FAIL
  V04 every fact row has a recognised class (invoiced/open/cancelled/back order/placeholder)
  V05 measures only appear on the row class they belong to
  V06 MonthlyRegionKey = Region + '_' + YYYYMM on every fact row
  V07 Sales Amount = Sales Cost Amount + Sales Margin Amount on every line
  V08 every month used is in the Calendar; budget/expense keys parse to known regions
  V09 referential integrity for every join used downstream
  V10 AR summary and AR ageing tables agree with each other
  V11 HistoryFlag agrees with the months that hold actuals (warning)
"""

from __future__ import annotations

import re
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd

from .config import TABLES, TableSpec
from .dq import DQReport

STAGE = "validate"
MONTH_RE = re.compile(r"^\d{4}-\d{2}-01$")
MARGIN_TOLERANCE = 0.01

ORDER_CLASSES = {
    "Invoiced": "invoiced",
    "Open": "open",
    "Cancelled": "cancelled",
    "Back Order": "back_order",
}


# --------------------------------------------------------------------------
# Generic, table-level checks
# --------------------------------------------------------------------------


def _to_numeric(df: pd.DataFrame, spec: TableSpec, report: DQReport) -> pd.DataFrame:
    df = df.copy()
    for col in spec.numeric:
        parsed = pd.to_numeric(df[col], errors="coerce")
        bad = df[col].notna() & parsed.isna()
        report.check(
            STAGE,
            f"V01.numeric.{spec.name}.{col}",
            f"{spec.name}.{col} is numeric where populated",
            not bad.any(),
            bad_rows=int(bad.sum()),
            sample=df.loc[bad, col].head(5).tolist(),
        )
        df[col] = parsed
    return df


def _to_month(df: pd.DataFrame, spec: TableSpec, report: DQReport) -> pd.DataFrame:
    df = df.copy()
    for col in spec.dates:
        ok = df[col].fillna("").str.match(MONTH_RE)
        report.check(
            STAGE,
            f"V02.month.{spec.name}.{col}",
            f"{spec.name}.{col} is a first-of-month date",
            ok.all(),
            bad_rows=int((~ok).sum()),
            sample=df.loc[~ok, col].head(5).tolist(),
        )
        # 'YYYY-MM' is the reporting month used everywhere downstream
        df["period"] = df[col].str[:7]
    return df


def resolve_duplicate_keys(df: pd.DataFrame, spec: TableSpec, report: DQReport) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Make ``spec.key`` unique using only lossless, documented rules.

    Returns the de-duplicated table and the rows that were dropped (with reason)
    so the decision is auditable.
    """
    key = spec.key
    assert key, "only keyed tables are de-duplicated"
    null_key = df[key].isna().any(axis=1)
    report.check(
        STAGE,
        f"V03.key_not_null.{spec.name}",
        f"{spec.name} key {key} is always populated",
        not null_key.any(),
        null_rows=int(null_key.sum()),
    )

    dropped: List[pd.DataFrame] = []

    # Rule 1: identical rows carry no extra information.
    exact = df.duplicated(keep="first")
    if exact.any():
        dropped.append(df[exact].assign(_dedupe_reason="exact duplicate of another row"))
    df = df[~exact]

    # Rule 2: an all-empty row whose key also has a populated row.
    non_key = [c for c in df.columns if c not in key]
    is_empty = df[non_key].isna().all(axis=1)
    key_has_data = (~is_empty).groupby([df[k] for k in key], dropna=False).transform("any")
    dup_key = df.duplicated(key, keep=False)
    empty_shadow = dup_key & is_empty & key_has_data
    if empty_shadow.any():
        dropped.append(df[empty_shadow].assign(_dedupe_reason="empty row; same key has a populated row"))
    df = df[~empty_shadow]

    dropped_all = pd.concat(dropped) if dropped else df.iloc[0:0].assign(_dedupe_reason=pd.Series(dtype=str))
    # Narrow, human-readable audit log: one line per dropped row.
    data_cols = [c for c in spec.columns]
    dropped_df = pd.DataFrame(
        {
            "table": spec.name,
            "key": dropped_all[key].astype(str).agg(" | ".join, axis=1) if len(dropped_all) else pd.Series(dtype=str),
            "reason": dropped_all["_dedupe_reason"],
            "source_row": dropped_all[data_cols]
            .astype(object)
            .where(dropped_all[data_cols].notna(), r"\N")
            .astype(str)
            .agg(",".join, axis=1)
            if len(dropped_all)
            else pd.Series(dtype=str),
        }
    )

    conflicts = df[df.duplicated(key, keep=False)].sort_values(key)
    report.check(
        STAGE,
        f"V03.key_unique.{spec.name}",
        f"{spec.name} key {key} is unique",
        conflicts.empty,
        rows_in=int(len(df) + len(dropped_df)),
        exact_duplicates_dropped=int(exact.sum()),
        empty_duplicates_dropped=int(empty_shadow.sum()),
        conflicting_rows=int(len(conflicts)),
        conflict_sample=conflicts.head(6).astype(str).to_dict("records"),
    )
    return df.reset_index(drop=True), dropped_df


def _ref_check(
    report: DQReport,
    check_id: str,
    description: str,
    child: pd.Series,
    parent: pd.Series,
    *,
    value: pd.Series = None,
    blocking_if_value: bool = True,
    severity: str = None,
) -> pd.Series:
    """Referential-integrity check.  Returns the mask of orphan rows.

    If ``value`` is given (an amount carried by the child rows) the check blocks
    only when orphan rows carry value; dimension-to-dimension orphans with no
    sales impact are reported as warnings.
    """
    populated = child.notna()
    orphan = populated & ~child.isin(set(parent.dropna()))
    orphan_value = float(value[orphan].fillna(0).abs().sum()) if value is not None else None
    if severity is None:
        if value is None:
            severity = "error"
        else:
            severity = "error" if (blocking_if_value and orphan_value and orphan_value > 0) else "warning"
    report.check(
        STAGE,
        check_id,
        description,
        not orphan.any(),
        severity=severity,
        orphan_rows=int(orphan.sum()),
        orphan_keys=sorted(child[orphan].astype(str).unique().tolist())[:10],
        **({"orphan_value": orphan_value} if value is not None else {}),
    )
    return orphan


# --------------------------------------------------------------------------
# Fact-table rules
# --------------------------------------------------------------------------


def _classify_fact(f: pd.DataFrame, report: DQReport) -> pd.DataFrame:
    f = f.copy()
    placeholder = f["CustKey"].isna() & f["OrderStat"].isna()
    f["row_class"] = f["OrderStat"].map(ORDER_CLASSES)
    f.loc[placeholder, "row_class"] = "placeholder"
    unknown = f["row_class"].isna()
    report.check(
        STAGE,
        "V04.fact_row_class",
        "every fact row has a recognised class",
        not unknown.any(),
        unknown_rows=int(unknown.sum()),
        unknown_values=f.loc[unknown, "OrderStat"].dropna().unique().tolist()[:10],
        class_counts=f["row_class"].value_counts(dropna=False).to_dict(),
    )

    sales_cols = ["Sales Amount", "Sales Cost Amount", "Sales Margin Amount", "Sales Quantity"]
    has_sales = f[sales_cols].notna().any(axis=1)
    report.check(
        STAGE,
        "V05.sales_only_on_invoiced",
        "sales measures appear only on invoiced lines",
        not (has_sales & (f["row_class"] != "invoiced")).any(),
        rows=int((has_sales & (f["row_class"] != "invoiced")).sum()),
    )
    inv = f["row_class"] == "invoiced"
    report.check(
        STAGE,
        "V05.invoiced_has_sales",
        "every invoiced line has all sales measures",
        f.loc[inv, sales_cols].notna().all(axis=1).all(),
        rows=int((~f.loc[inv, sales_cols].notna().all(axis=1)).sum()),
    )
    has_open = f["Open Order Amount"].notna()
    report.check(
        STAGE,
        "V05.open_amount_only_on_open",
        "open order amount appears only on open orders",
        not (has_open & (f["row_class"] != "open")).any(),
        rows=int((has_open & (f["row_class"] != "open")).sum()),
    )
    # Customer / item must be populated on every real order line
    real = f["row_class"] != "placeholder"
    for col in ["CustKey", "Item-Branch Key", "Region"]:
        report.check(
            STAGE,
            f"V05.order_line_has.{col}",
            f"every order line has {col}",
            f.loc[real, col].notna().all(),
            rows=int(f.loc[real, col].isna().sum()),
        )

    expected_mrk = f["Region"].fillna("") + "_" + f["period"].str.replace("-", "", regex=False)
    bad = expected_mrk != f["MonthlyRegionKey"]
    report.check(
        STAGE,
        "V06.monthly_region_key",
        "MonthlyRegionKey = Region_YYYYMM on every fact row",
        not bad.any(),
        rows=int(bad.sum()),
        sample=f.loc[bad, ["MonthlyRegionKey", "Region", "YYYYMM"]].head(5).to_dict("records"),
    )

    diff = (f["Sales Amount"] - f["Sales Cost Amount"] - f["Sales Margin Amount"]).abs()
    report.check(
        STAGE,
        "V07.margin_identity",
        "Sales = Cost + Margin on every invoiced line",
        not (diff > MARGIN_TOLERANCE).any(),
        rows=int((diff > MARGIN_TOLERANCE).sum()),
        max_abs_diff=float(diff.max()) if diff.notna().any() else 0.0,
    )

    report.check(
        STAGE,
        "V05.customer_equals_address",
        "CustKey equals Address Number on order lines",
        (f.loc[real, "CustKey"] == f.loc[real, "Address Number"]).all(),
        severity="warning",
        rows=int((f.loc[real, "CustKey"] != f.loc[real, "Address Number"]).sum()),
    )
    return f


def _split_region_month_key(df: pd.DataFrame, name: str, regions: set, months: set, report: DQReport) -> pd.DataFrame:
    df = df.copy()
    parts = df["MonthlyRegionKey"].str.rsplit("_", n=1)
    df["region"] = parts.str[0]
    ym = parts.str[1].fillna("")
    df["period"] = ym.str[:4] + "-" + ym.str[4:6]
    bad_region = ~df["region"].isin(regions)
    bad_month = ~df["period"].isin(months)
    report.check(
        STAGE,
        f"V08.region_key.{name}",
        f"{name}.MonthlyRegionKey region is a known fact region",
        not bad_region.any(),
        rows=int(bad_region.sum()),
        sample=df.loc[bad_region, "MonthlyRegionKey"].head(5).tolist(),
    )
    report.check(
        STAGE,
        f"V08.month_key.{name}",
        f"{name}.MonthlyRegionKey month is in the Calendar",
        not bad_month.any(),
        rows=int(bad_month.sum()),
        sample=df.loc[bad_month, "MonthlyRegionKey"].head(5).tolist(),
    )
    return df


# --------------------------------------------------------------------------
# Stage entry point
# --------------------------------------------------------------------------


def validate(raw: Dict[str, pd.DataFrame], report: DQReport) -> Tuple[Dict[str, pd.DataFrame], pd.DataFrame]:
    t: Dict[str, pd.DataFrame] = {}
    dedupe_log: List[pd.DataFrame] = []

    for name, spec in TABLES.items():
        df = _to_numeric(raw[name], spec, report)
        df = _to_month(df, spec, report)
        if spec.key:
            df, dropped = resolve_duplicate_keys(df, spec, report)
            dedupe_log.append(dropped)
        t[name] = df

    # Calendar / months ----------------------------------------------------
    months = set(t["Calendar"]["period"])
    sorted_months = sorted(months)
    contiguous = pd.period_range(sorted_months[0], sorted_months[-1], freq="M").strftime("%Y-%m").tolist()
    report.check(
        STAGE,
        "V08.calendar_contiguous",
        "Calendar months are contiguous",
        contiguous == sorted_months,
        first=sorted_months[0],
        last=sorted_months[-1],
    )
    report.check(
        STAGE,
        "V08.calendar_fiscal_year",
        "Fiscal Year matches the calendar year of YYYYMM",
        (t["Calendar"]["Fiscal Year"] == t["Calendar"]["period"].str[:4]).all(),
    )

    f = t["FactTable"]
    report.check(
        STAGE,
        "V08.fact_month_in_calendar",
        "every fact month is in the Calendar",
        f["period"].isin(months).all(),
        rows=int((~f["period"].isin(months)).sum()),
    )
    f = _classify_fact(f, report)
    t["FactTable"] = f
    regions = set(f["Region"].dropna())

    t["Budget"] = _split_region_month_key(t["Budget"], "Budget", regions, months, report)
    t["Expenses"] = _split_region_month_key(t["Expenses"], "Expenses", regions, months, report)
    report.check(
        STAGE,
        "V08.budget_complete",
        "Budget has one row per region x Calendar month",
        len(t["Budget"]) == len(regions) * len(months),
        rows=len(t["Budget"]),
        expected=len(regions) * len(months),
    )

    # Referential integrity --------------------------------------------------
    orders = f[f["row_class"] != "placeholder"]
    sales = orders["Sales Amount"].fillna(0) + orders["Open Order Amount"].fillna(0)
    _ref_check(
        report,
        "V09.fact_customer",
        "fact CustKey exists in CustomerMaster",
        orders["CustKey"],
        t["CustomerMaster"]["Address Number"],
        value=sales,
    )
    _ref_check(
        report,
        "V09.fact_item",
        "fact Item-Branch Key exists in ItemBranchMaster",
        orders["Item-Branch Key"],
        t["ItemBranchMaster"]["Item-Branch Key"],
        value=sales,
    )

    # Item -> product hierarchy: only blocking if an orphan item actually has sales
    item_sales = orders.groupby("Item-Branch Key")["Sales Amount"].sum()
    ib = t["ItemBranchMaster"]
    _ref_check(
        report,
        "V09.item_branch_to_item",
        "ItemBranchMaster Short Name exists in ItemMaster",
        ib["Short Name"],
        t["ItemMaster"]["Short Name"],
        value=ib["Item-Branch Key"].map(item_sales).fillna(0),
    )
    im = t["ItemMaster"]
    for col, master in [
        ("Product Group", "ProductGroupMaster"),
        ("Product Sub Group", "ProductSubGroupMaster"),
        ("Product Type", "ProductTypeMaster"),
    ]:
        _ref_check(
            report,
            f"V09.item_{col.lower().replace(' ', '_')}",
            f"ItemMaster {col} exists in {master}",
            im[col],
            t[master][col],
        )

    cm = t["CustomerMaster"]
    _ref_check(
        report,
        "V09.customer_segment",
        "CustomerMaster Segment exists in ChannelMaster",
        cm["Segment"],
        t["ChannelMaster"]["Segment"],
    )
    _ref_check(
        report,
        "V09.customer_rep",
        "CustomerMaster Sales Rep exists in SalesRepMaster",
        cm["Sales Rep"],
        t["SalesRepMaster"]["Sales Rep"],
    )

    exp = t["Expenses"]
    _ref_check(
        report,
        "V09.expense_account",
        "Expenses Account exists in AccountMaster",
        exp["Account"],
        t["AccountMaster"]["Account"],
        value=exp["ExpenseActual"].abs() + exp["ExpenseBudget"].abs(),
    )
    _ref_check(
        report,
        "V09.expense_account_desc",
        "Expenses Account exists in Accounts (descriptions)",
        exp["Account"],
        t["Accounts"]["Account"],
        severity="warning",
    )
    # AccountMaster also lists accounts that never receive expenses; only block if an
    # orphan account actually carries expense value.
    acct_value = (exp["ExpenseActual"].abs() + exp["ExpenseBudget"].abs()).groupby(exp["Account"]).sum()
    am = t["AccountMaster"]
    _ref_check(
        report,
        "V09.account_group",
        "AccountMaster AccountGroup exists in AccountGroupMaster",
        am["AccountGroup"],
        t["AccountGroupMaster"]["AccountGroup"],
        value=am["Account"].map(acct_value).fillna(0),
    )

    cmap = t["CustomerMap"]
    _ref_check(
        report,
        "V09.custmap_customer",
        "CustomerMap CustKey exists in CustomerMaster",
        cmap["CustKey"],
        cm["Address Number"],
    )
    _ref_check(
        report,
        "V09.custmap_ar",
        "CustomerMap CustKeyAR exists in ARSummary",
        cmap["CustKeyAR"],
        t["ARSummary"]["CustKeyAR"],
    )
    report.check(
        STAGE,
        "V03.key_unique.CustomerMap.CustKeyAR",
        "CustomerMap CustKeyAR is unique (one AR account per customer, no AR double count)",
        not cmap["CustKeyAR"].duplicated().any(),
        duplicates=int(cmap["CustKeyAR"].duplicated().sum()),
    )
    _ref_check(
        report,
        "V09.ar_ageing_account",
        "ARSummary-1 CustKeyAR exists in ARSummary",
        t["ARSummary-1"]["CustKeyAR"],
        t["ARSummary"]["CustKeyAR"],
    )

    # AR internal consistency ---------------------------------------------------
    ar = t["ARSummary"]
    bucket_sum = ar[["ARCurrent", "AR1-30", "AR31-60", "AR60+"]].sum(axis=1)
    gap = (ar["AROpen"] - bucket_sum).abs()
    report.check(
        STAGE,
        "V10.ar_open_equals_buckets",
        "AROpen = Current + 1-30 + 31-60 + 60+ per account",
        not (gap > 0.01).any(),
        rows=int((gap > 0.01).sum()),
        max_gap=float(gap.max()),
    )
    ageing = t["ARSummary-1"].pivot_table(index="CustKeyAR", columns="ARAge", values="ARAgeBal", aggfunc="sum")
    mapping = {"Current": "ARCurrent", "1-30 Days": "AR1-30", "31-60 Days": "AR31-60", "60+ Days": "AR60+"}
    report.check(
        STAGE,
        "V10.ar_ageing_labels",
        "ARSummary-1 ageing labels are the four known buckets",
        set(ageing.columns) == set(mapping),
        labels=sorted(map(str, ageing.columns)),
    )
    joined = ar.set_index("CustKeyAR")
    worst = 0.0
    for age, col in mapping.items():
        if age in ageing.columns:
            worst = max(worst, float((ageing[age].reindex(joined.index).fillna(0) - joined[col]).abs().max()))
    report.check(
        STAGE,
        "V10.ar_ageing_matches_summary",
        "ARSummary-1 bucket balances equal ARSummary columns",
        worst <= 0.01,
        max_gap=worst,
    )

    # History flag ------------------------------------------------------------
    hf = t["HistoryFlag"]
    flagged = set(hf.loc[hf["_HistoryFlag"] == "1", "period"])
    with_sales = set(f.loc[f["row_class"] == "invoiced", "period"])
    with_exp = set(exp.loc[exp["ExpenseActual"] != 0, "period"])
    report.check(
        STAGE,
        "V11.history_flag_vs_actuals",
        "HistoryFlag=1 months are exactly the months with sales actuals",
        flagged == with_sales,
        severity="warning",
        flagged_not_sales=sorted(flagged - with_sales),
        sales_not_flagged=sorted(with_sales - flagged),
    )
    report.check(
        STAGE,
        "V11.expense_actuals_vs_sales",
        "expense actual months match sales actual months",
        with_exp == with_sales,
        severity="warning",
        expense_only=sorted(with_exp - with_sales),
        sales_only=sorted(with_sales - with_exp),
    )

    report.gate(STAGE)
    log_df = pd.concat(dedupe_log, ignore_index=True) if dedupe_log else pd.DataFrame()
    return t, log_df
