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
  V05 measures only appear on the row class they belong to; every order line has
      a customer, item and region; CustKey equals Address Number (warning)
  V06 MonthlyRegionKey = Region + '_' + YYYYMM on every fact row
  V07 Sales Amount = Sales Cost Amount + Sales Margin Amount on every line
  V08 every month used is in the Calendar; budget/expense keys parse to known regions
  V09 referential integrity for every join used downstream, and one AR account
      per customer in CustomerMap (so AR is never double counted)
  V10 AR summary and AR ageing tables agree with each other
  V11 HistoryFlag agrees with the months that hold actuals (warning)
  V12 open order lines that look unreliable: exact duplicate copies and lines
      larger than the item has ever invoiced (warnings; see etl/open_orders.py)
  V13 no month repeats an earlier month's invoice lines (warning; see etl/month_copies.py)

``validate`` runs them in this order; each group of checks has its own function.
"""

from __future__ import annotations

import re
from typing import Dict, List, Set, Tuple

import pandas as pd

from .config import AMOUNT_TOLERANCE, TABLES, TableSpec
from .dq import DQReport, exact_sum
from .month_copies import compare_months
from .open_orders import classify_open_lines, latest_actuals_period

STAGE = "validate"
MONTH_RE = re.compile(r"^\d{4}-\d{2}-01$")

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
    data_cols = list(spec.columns)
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
    severity: str = None,
) -> pd.Series:
    """Referential-integrity check: every populated ``child`` key exists in ``parent``.

    Returns the mask of orphan rows.  Severity, unless given explicitly:
      * no ``value`` given          -> any orphan is an error;
      * ``value`` given (an amount carried by each child row)
                                    -> an error only if the orphans carry value,
                                       otherwise a warning (no amount is affected).
    """
    orphan = child.notna() & ~child.isin(set(parent.dropna()))
    orphan_value = float(value[orphan].fillna(0).abs().sum()) if value is not None else None
    if severity is None:
        severity = "warning" if value is not None and orphan_value == 0 else "error"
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
    report.check(
        STAGE,
        "V05.customer_equals_address",
        "CustKey equals Address Number on order lines",
        (f.loc[real, "CustKey"] == f.loc[real, "Address Number"]).all(),
        severity="warning",
        rows=int((f.loc[real, "CustKey"] != f.loc[real, "Address Number"]).sum()),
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
        not (diff > AMOUNT_TOLERANCE).any(),
        rows=int((diff > AMOUNT_TOLERANCE).sum()),
        max_abs_diff=float(diff.max()) if diff.notna().any() else 0.0,
    )
    return f


def _split_region_month_key(
    df: pd.DataFrame, name: str, regions: Set[str], months: Set[str], report: DQReport
) -> pd.DataFrame:
    """Split 'Region_YYYYMM' into ``region`` and ``period`` columns and check both are known."""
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
# Cross-table checks, one function per group in the module docstring
# --------------------------------------------------------------------------


def _check_calendar(calendar: pd.DataFrame, report: DQReport) -> Set[str]:
    """V08: the Calendar is a gap-free run of months.  Returns its months ('YYYY-MM')."""
    months = sorted(set(calendar["period"]))
    contiguous = pd.period_range(months[0], months[-1], freq="M").strftime("%Y-%m").tolist()
    report.check(
        STAGE,
        "V08.calendar_contiguous",
        "Calendar months are contiguous",
        contiguous == months,
        first=months[0],
        last=months[-1],
    )
    report.check(
        STAGE,
        "V08.calendar_fiscal_year",
        "Fiscal Year matches the calendar year of YYYYMM",
        (calendar["Fiscal Year"] == calendar["period"].str[:4]).all(),
    )
    return set(months)


def _check_region_month_tables(
    tables: Dict[str, pd.DataFrame], regions: Set[str], months: Set[str], report: DQReport
) -> None:
    """V08: Budget and Expenses keys name a known region and month; Budget covers every one."""
    tables["Budget"] = _split_region_month_key(tables["Budget"], "Budget", regions, months, report)
    tables["Expenses"] = _split_region_month_key(tables["Expenses"], "Expenses", regions, months, report)
    expected = len(regions) * len(months)
    report.check(
        STAGE,
        "V08.budget_complete",
        "Budget has one row per region x Calendar month",
        len(tables["Budget"]) == expected,
        rows=len(tables["Budget"]),
        expected=expected,
    )


def _check_references(tables: Dict[str, pd.DataFrame], report: DQReport) -> None:
    """V09: every key used in a downstream join exists in the table it joins to."""
    fact = tables["FactTable"]
    orders = fact[fact["row_class"] != "placeholder"]
    order_value = orders["Sales Amount"].fillna(0) + orders["Open Order Amount"].fillna(0)
    _ref_check(
        report,
        "V09.fact_customer",
        "fact CustKey exists in CustomerMaster",
        orders["CustKey"],
        tables["CustomerMaster"]["Address Number"],
        value=order_value,
    )
    _ref_check(
        report,
        "V09.fact_item",
        "fact Item-Branch Key exists in ItemBranchMaster",
        orders["Item-Branch Key"],
        tables["ItemBranchMaster"]["Item-Branch Key"],
        value=order_value,
    )

    # Item -> product hierarchy: only blocking if an orphan item actually has sales
    item_sales = orders.groupby("Item-Branch Key")["Sales Amount"].sum()
    item_branches = tables["ItemBranchMaster"]
    _ref_check(
        report,
        "V09.item_branch_to_item",
        "ItemBranchMaster Short Name exists in ItemMaster",
        item_branches["Short Name"],
        tables["ItemMaster"]["Short Name"],
        value=item_branches["Item-Branch Key"].map(item_sales).fillna(0),
    )
    items = tables["ItemMaster"]
    for col, master in [
        ("Product Group", "ProductGroupMaster"),
        ("Product Sub Group", "ProductSubGroupMaster"),
        ("Product Type", "ProductTypeMaster"),
    ]:
        _ref_check(
            report,
            f"V09.item_{col.lower().replace(' ', '_')}",
            f"ItemMaster {col} exists in {master}",
            items[col],
            tables[master][col],
        )

    customers = tables["CustomerMaster"]
    _ref_check(
        report,
        "V09.customer_segment",
        "CustomerMaster Segment exists in ChannelMaster",
        customers["Segment"],
        tables["ChannelMaster"]["Segment"],
    )
    _ref_check(
        report,
        "V09.customer_rep",
        "CustomerMaster Sales Rep exists in SalesRepMaster",
        customers["Sales Rep"],
        tables["SalesRepMaster"]["Sales Rep"],
    )

    expenses = tables["Expenses"]
    expense_value = expenses["ExpenseActual"].abs() + expenses["ExpenseBudget"].abs()
    _ref_check(
        report,
        "V09.expense_account",
        "Expenses Account exists in AccountMaster",
        expenses["Account"],
        tables["AccountMaster"]["Account"],
        value=expense_value,
    )
    _ref_check(
        report,
        "V09.expense_account_desc",
        "Expenses Account exists in Accounts (descriptions)",
        expenses["Account"],
        tables["Accounts"]["Account"],
        severity="warning",
    )
    # AccountMaster also lists accounts that never receive expenses; only block if an
    # orphan account actually carries expense value.
    value_by_account = expense_value.groupby(expenses["Account"]).sum()
    accounts = tables["AccountMaster"]
    _ref_check(
        report,
        "V09.account_group",
        "AccountMaster AccountGroup exists in AccountGroupMaster",
        accounts["AccountGroup"],
        tables["AccountGroupMaster"]["AccountGroup"],
        value=accounts["Account"].map(value_by_account).fillna(0),
    )

    customer_map = tables["CustomerMap"]
    _ref_check(
        report,
        "V09.custmap_customer",
        "CustomerMap CustKey exists in CustomerMaster",
        customer_map["CustKey"],
        customers["Address Number"],
    )
    _ref_check(
        report,
        "V09.custmap_ar",
        "CustomerMap CustKeyAR exists in ARSummary",
        customer_map["CustKeyAR"],
        tables["ARSummary"]["CustKeyAR"],
    )
    report.check(
        STAGE,
        "V09.custmap_ar_unique",
        "CustomerMap CustKeyAR is unique (one AR account per customer, no AR double count)",
        not customer_map["CustKeyAR"].duplicated().any(),
        duplicates=int(customer_map["CustKeyAR"].duplicated().sum()),
    )
    _ref_check(
        report,
        "V09.ar_ageing_account",
        "ARSummary-1 CustKeyAR exists in ARSummary",
        tables["ARSummary-1"]["CustKeyAR"],
        tables["ARSummary"]["CustKeyAR"],
    )


def _check_receivables(ar: pd.DataFrame, ar_ageing: pd.DataFrame, report: DQReport) -> None:
    """V10: each account's open balance equals its ageing buckets, in both AR tables."""
    bucket_sum = ar[["ARCurrent", "AR1-30", "AR31-60", "AR60+"]].sum(axis=1)
    gap = (ar["AROpen"] - bucket_sum).abs()
    report.check(
        STAGE,
        "V10.ar_open_equals_buckets",
        "AROpen = Current + 1-30 + 31-60 + 60+ per account",
        not (gap > AMOUNT_TOLERANCE).any(),
        rows=int((gap > AMOUNT_TOLERANCE).sum()),
        max_gap=float(gap.max()),
    )

    ageing = ar_ageing.pivot_table(index="CustKeyAR", columns="ARAge", values="ARAgeBal", aggfunc="sum")
    summary_column = {"Current": "ARCurrent", "1-30 Days": "AR1-30", "31-60 Days": "AR31-60", "60+ Days": "AR60+"}
    report.check(
        STAGE,
        "V10.ar_ageing_labels",
        "ARSummary-1 ageing labels are the four known buckets",
        set(ageing.columns) == set(summary_column),
        labels=sorted(map(str, ageing.columns)),
    )
    summary = ar.set_index("CustKeyAR")
    worst = 0.0
    for age, col in summary_column.items():
        if age in ageing.columns:
            worst = max(worst, float((ageing[age].reindex(summary.index).fillna(0) - summary[col]).abs().max()))
    report.check(
        STAGE,
        "V10.ar_ageing_matches_summary",
        "ARSummary-1 bucket balances equal ARSummary columns",
        worst <= AMOUNT_TOLERANCE,
        max_gap=worst,
    )


def _check_history_flag(tables: Dict[str, pd.DataFrame], report: DQReport) -> None:
    """V11 (warnings): HistoryFlag, sales actuals and expense actuals cover the same months."""
    history = tables["HistoryFlag"]
    fact = tables["FactTable"]
    expenses = tables["Expenses"]
    flagged = set(history.loc[history["_HistoryFlag"] == "1", "period"])
    with_sales = set(fact.loc[fact["row_class"] == "invoiced", "period"])
    with_expenses = set(expenses.loc[expenses["ExpenseActual"] != 0, "period"])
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
        with_expenses == with_sales,
        severity="warning",
        expense_only=sorted(with_expenses - with_sales),
        sales_only=sorted(with_sales - with_expenses),
    )


# --------------------------------------------------------------------------
# Stage entry point
# --------------------------------------------------------------------------


def _check_open_orders(fact: pd.DataFrame, report: DQReport) -> None:
    """V12: flag open lines that inflate the order book.  Warnings: the source is reported as delivered."""
    o = classify_open_lines(fact)
    total = exact_sum(o["Open Order Amount"].tolist())
    for flag, check_id, desc in [
        (
            "is_duplicate",
            "V12.open_duplicate",
            "no open line is an exact copy of another (same order, item, month, amount)",
        ),
        (
            "is_oversized",
            "V12.open_oversized",
            "no open line is larger than the largest line its item has ever invoiced",
        ),
    ]:
        hit = o[o[flag]]
        amount = exact_sum(hit["Open Order Amount"].tolist())
        report.check(
            STAGE,
            check_id,
            desc,
            hit.empty,
            severity="warning",
            rows=len(hit),
            amount=round(amount, 2),
            share_of_open_book=round(amount / total, 4) if total else 0.0,
            latest_actuals_period=latest_actuals_period(fact),
        )


def _check_copied_months(fact: pd.DataFrame, report: DQReport) -> None:
    """V13: months whose invoice lines repeat an earlier month line for line.  Warning only."""
    months = compare_months(fact)
    copies = months[months["is_copy"]]
    report.check(
        STAGE,
        "V13.copied_month",
        "no month repeats an earlier month's invoice lines (same customer, item, quantity and amount)",
        copies.empty,
        severity="warning",
        months=[
            f"{r.period} repeats {r.match_period} ({r.identical_share:.0%} of {r.lines} lines)"
            for r in copies.itertuples()
        ],
        sales_in_copied_months=round(float(copies["sales"].sum()), 2),
    )


def validate(raw: Dict[str, pd.DataFrame], report: DQReport) -> Tuple[Dict[str, pd.DataFrame], pd.DataFrame]:
    """Type, de-duplicate and check every table.  Returns the typed tables and the de-duplication log."""
    tables: Dict[str, pd.DataFrame] = {}
    dedupe_log: List[pd.DataFrame] = []

    # V01-V03: per-table typing and key uniqueness
    for name, spec in TABLES.items():
        df = _to_numeric(raw[name], spec, report)
        df = _to_month(df, spec, report)
        if spec.key:
            df, dropped = resolve_duplicate_keys(df, spec, report)
            dedupe_log.append(dropped)
        tables[name] = df

    months = _check_calendar(tables["Calendar"], report)

    fact = tables["FactTable"]
    report.check(
        STAGE,
        "V08.fact_month_in_calendar",
        "every fact month is in the Calendar",
        fact["period"].isin(months).all(),
        rows=int((~fact["period"].isin(months)).sum()),
    )
    tables["FactTable"] = _classify_fact(fact, report)  # V04-V07
    regions = set(fact["Region"].dropna())

    _check_region_month_tables(tables, regions, months, report)
    _check_references(tables, report)
    _check_receivables(tables["ARSummary"], tables["ARSummary-1"], report)
    _check_history_flag(tables, report)
    _check_open_orders(tables["FactTable"], report)
    _check_copied_months(tables["FactTable"], report)

    report.gate(STAGE)
    log_df = pd.concat(dedupe_log, ignore_index=True) if dedupe_log else pd.DataFrame()
    return tables, log_df
