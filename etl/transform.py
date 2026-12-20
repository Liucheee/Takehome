"""STEP 3 — TRANSFORM.

Builds the small, pre-aggregated datasets the dashboard reads.  Every join goes
through ``safe_join``, which before joining proves the lookup key is unique and
after joining proves that no rows were added or lost and that every measure
total is unchanged.  Aggregations are always done *before* attaching budget so a
region-month budget can never be repeated across many sales lines.
"""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple

import pandas as pd

from .config import (
    AMOUNT_TOLERANCE,
    JOIN_TOTAL_TOLERANCE,
    OPEN_ORDERS_PUBLISHED_PER_REGION,
    SLOW_MOVERS_PUBLISHED,
)
from .dq import DQReport, exact_sum
from .inventory import classify_inventory
from .open_orders import FLAG_COLUMNS, LAYERS, classify_open_lines

STAGE = "transform"
UNMAPPED = "Unmapped"


class JoinError(RuntimeError):
    pass


def safe_join(
    left: pd.DataFrame,
    right: pd.DataFrame,
    *,
    left_on: List[str],
    right_on: List[str],
    name: str,
    report: DQReport,
    measures: Optional[List[str]] = None,
    fill: Optional[Dict[str, str]] = None,
    expect_unmatched: bool = False,
) -> pd.DataFrame:
    """Many-to-one left join that cannot silently duplicate or drop data.

    ``expect_unmatched`` is for joins onto a complete spine (e.g. every
    region x month in the budget), where months without sales are normal.
    """
    measures = [m for m in (measures or []) if m in left.columns]

    dup = right.duplicated(right_on, keep=False)
    report.check(
        STAGE,
        f"T01.key_unique_before_join.{name}",
        f"lookup key {right_on} is unique before join '{name}'",
        not dup.any(),
        duplicate_rows=int(dup.sum()),
        sample=right.loc[dup, right_on].head(5).astype(str).to_dict("records"),
    )
    report.gate(STAGE)

    # Give the lookup's key columns the left table's names so the merge can use `on=`.
    rename = {right_col: left_col for left_col, right_col in zip(left_on, right_on) if left_col != right_col}
    right = right.rename(columns=rename)
    before_rows = len(left)
    before = {m: exact_sum(left[m].tolist()) for m in measures}

    out = left.merge(right, how="left", on=left_on, validate="many_to_one", indicator="_match")

    after = {m: exact_sum(out[m].tolist()) for m in measures}
    drift = {m: after[m] - before[m] for m in measures if abs(after[m] - before[m]) > JOIN_TOTAL_TOLERANCE}
    report.check(
        STAGE,
        f"T02.rows_preserved.{name}",
        f"join '{name}' keeps row count ({before_rows})",
        len(out) == before_rows,
        before=before_rows,
        after=len(out),
    )
    report.check(STAGE, f"T03.totals_preserved.{name}", f"join '{name}' keeps measure totals", not drift, drift=drift)

    unmatched = out["_match"] == "left_only"
    # Value of unmatched rows, measured on the first measure (e.g. sales) as a size indicator.
    unmatched_value = exact_sum(out.loc[unmatched, measures[0]].tolist()) if measures else None
    if expect_unmatched:
        report.check(
            STAGE,
            f"T04.spine_join.{name}",
            f"spine join '{name}' (unmatched spine rows are expected)",
            True,
            unmatched_rows=int(unmatched.sum()),
        )
    else:
        report.check(
            STAGE,
            f"T04.all_matched.{name}",
            f"every row finds a match in join '{name}'",
            not unmatched.any(),
            severity="warning",
            unmatched_rows=int(unmatched.sum()),
            unmatched_value=unmatched_value,
        )
    report.gate(STAGE)

    out = out.drop(columns="_match")
    for col, value in (fill or {}).items():
        out[col] = out[col].fillna(value)
    return out


# --------------------------------------------------------------------------
# Builders
# --------------------------------------------------------------------------


def _enrich_sales_lines(t: Dict[str, pd.DataFrame], report: DQReport) -> pd.DataFrame:
    f = t["FactTable"]
    lines = f[f["row_class"] == "invoiced"][
        [
            "period",
            "Region",
            "CustKey",
            "Item-Branch Key",
            "Sales Amount",
            "Sales Cost Amount",
            "Sales Margin Amount",
            "Sales Quantity",
        ]
    ].rename(
        columns={
            "Region": "region",
            "CustKey": "customer_id",
            "Sales Amount": "sales",
            "Sales Cost Amount": "cost",
            "Sales Margin Amount": "margin",
            "Sales Quantity": "qty",
        }
    )
    m = ["sales", "cost", "margin", "qty"]

    # Product hierarchy
    lines = safe_join(
        lines,
        t["ItemBranchMaster"],
        left_on=["Item-Branch Key"],
        right_on=["Item-Branch Key"],
        name="sales_to_item_branch",
        report=report,
        measures=m,
    )
    lines = safe_join(
        lines,
        t["ItemMaster"][["Short Name", "Product Group"]],
        left_on=["Short Name"],
        right_on=["Short Name"],
        name="item_branch_to_item",
        report=report,
        measures=m,
    )
    lines = safe_join(
        lines,
        t["ProductGroupMaster"],
        left_on=["Product Group"],
        right_on=["Product Group"],
        name="item_to_product_group",
        report=report,
        measures=m,
        fill={"Product Group Desc": UNMAPPED},
    )

    # Customer -> channel
    cust = t["CustomerMaster"][["Address Number", "Segment"]]
    lines = safe_join(
        lines,
        cust,
        left_on=["customer_id"],
        right_on=["Address Number"],
        name="sales_to_customer",
        report=report,
        measures=m,
    )
    lines = safe_join(
        lines,
        t["ChannelMaster"],
        left_on=["Segment"],
        right_on=["Segment"],
        name="customer_to_channel",
        report=report,
        measures=m,
        fill={"SegmentDesc": UNMAPPED, "SegmentGroup": UNMAPPED},
    )
    return lines.rename(
        columns={"Product Group Desc": "product_group", "SegmentDesc": "segment", "SegmentGroup": "segment_group"}
    )


def _agg(df: pd.DataFrame, by: List[str], measures: Dict[str, str]) -> pd.DataFrame:
    return df.groupby(by, dropna=False, as_index=False).agg(**measures)


def build_calendar(t: Dict[str, pd.DataFrame], report: DQReport) -> pd.DataFrame:
    cal = t["Calendar"][["period", "Fiscal Year", "Fiscal Quarter", "FiscalMonth", "FiscalMonthNum"]]
    hf = t["HistoryFlag"][["period", "_HistoryFlag"]]
    cal = safe_join(cal, hf, left_on=["period"], right_on=["period"], name="calendar_to_history_flag", report=report)
    cal = cal.rename(
        columns={
            "Fiscal Year": "fiscal_year",
            "Fiscal Quarter": "fiscal_quarter",
            "FiscalMonth": "month_label",
            "FiscalMonthNum": "month_num",
        }
    )
    cal["has_actuals"] = cal["_HistoryFlag"] == "1"
    cal["fiscal_year"] = cal["fiscal_year"].astype(int)
    cal["fiscal_quarter"] = cal["fiscal_quarter"].astype(int)
    cal["month_num"] = cal["month_num"].astype(int)
    return cal.drop(columns="_HistoryFlag").sort_values("period").reset_index(drop=True)


def build_region_month(t: Dict[str, pd.DataFrame], lines: pd.DataFrame, report: DQReport) -> pd.DataFrame:
    # Spine = Budget, which validation proved has exactly one row per region x month.
    spine = t["Budget"][["period", "region", "Budget Amount"]].rename(columns={"Budget Amount": "budget"})

    sales = _agg(
        lines,
        ["period", "region"],
        dict(
            sales=("sales", "sum"),
            cost=("cost", "sum"),
            margin=("margin", "sum"),
            qty=("qty", "sum"),
            lines=("sales", "size"),
        ),
    )
    f = t["FactTable"]
    opn = f[f["row_class"] == "open"].rename(columns={"Region": "region"})
    opn = _agg(
        opn,
        ["period", "region"],
        dict(open_orders=("Open Order Amount", "sum"), open_lines=("Open Order Amount", "size")),
    )

    out = safe_join(
        spine,
        sales,
        left_on=["period", "region"],
        right_on=["period", "region"],
        name="budget_spine_to_sales",
        report=report,
        measures=["budget"],
        expect_unmatched=True,
    )
    out = safe_join(
        out,
        opn,
        left_on=["period", "region"],
        right_on=["period", "region"],
        name="budget_spine_to_open_orders",
        report=report,
        measures=["budget", "sales"],
        expect_unmatched=True,
    )
    num = ["sales", "cost", "margin", "qty", "lines", "open_orders", "open_lines"]
    out[num] = out[num].fillna(0)
    out[["lines", "open_lines"]] = out[["lines", "open_lines"]].astype(int)
    return out.sort_values(["period", "region"]).reset_index(drop=True)


def build_expenses(t: Dict[str, pd.DataFrame], report: DQReport) -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Expenses by (month, region, account group) and by (month, account group, account)."""
    e = t["Expenses"][["period", "region", "Account", "ExpenseActual", "ExpenseBudget"]]
    m = ["ExpenseActual", "ExpenseBudget"]
    grp = t["AccountMaster"][["Account", "AccountGroup"]]
    e = safe_join(
        e, grp, left_on=["Account"], right_on=["Account"], name="expense_to_account", report=report, measures=m
    )
    e = safe_join(
        e,
        t["AccountGroupMaster"],
        left_on=["AccountGroup"],
        right_on=["AccountGroup"],
        name="account_to_account_group",
        report=report,
        measures=m,
        fill={"AccountGroupDesc": UNMAPPED},
    )
    e = safe_join(
        e,
        t["Accounts"],
        left_on=["Account"],
        right_on=["Account"],
        name="expense_to_account_desc",
        report=report,
        measures=m,
        fill={"AccountDesc": UNMAPPED},
    )
    by_group = _agg(
        e,
        ["period", "region", "AccountGroupDesc"],
        dict(actual=("ExpenseActual", "sum"), budget=("ExpenseBudget", "sum")),
    )
    by_group = by_group.rename(columns={"AccountGroupDesc": "account_group"})
    by_account = _agg(
        e,
        ["period", "AccountGroupDesc", "AccountDesc"],
        dict(actual=("ExpenseActual", "sum"), budget=("ExpenseBudget", "sum")),
    )
    by_account = by_account.rename(columns={"AccountGroupDesc": "account_group", "AccountDesc": "account"})
    return by_group, by_account


def build_customers(t: Dict[str, pd.DataFrame], report: DQReport) -> pd.DataFrame:
    cm = t["CustomerMaster"][["Address Number", "Customer", "Segment", "Sales Rep", "Business Family"]]
    cm = safe_join(
        cm,
        t["ChannelMaster"],
        left_on=["Segment"],
        right_on=["Segment"],
        name="customer_dim_to_channel",
        report=report,
        fill={"SegmentDesc": UNMAPPED, "SegmentGroup": UNMAPPED},
    )
    cm = safe_join(
        cm,
        t["SalesRepMaster"],
        left_on=["Sales Rep"],
        right_on=["Sales Rep"],
        name="customer_dim_to_rep",
        report=report,
        fill={"Sales Rep Name": UNMAPPED},
    )
    return (
        cm.rename(
            columns={
                "Address Number": "customer_id",
                "Customer": "name",
                "SegmentDesc": "segment",
                "SegmentGroup": "segment_group",
                "Sales Rep Name": "sales_rep",
                "Business Family": "business_family",
            }
        )[["customer_id", "name", "segment", "segment_group", "sales_rep", "business_family"]]
        .sort_values("customer_id")
        .reset_index(drop=True)
    )


def build_ar(t: Dict[str, pd.DataFrame], customers: pd.DataFrame, report: DQReport) -> pd.DataFrame:
    """AR at AR-account grain (ARSummary), named via CustomerMap -> CustomerMaster."""
    ar = t["ARSummary"].rename(
        columns={
            "ARCurrent": "current",
            "AR1-30": "d1_30",
            "AR31-60": "d31_60",
            "AR60+": "d60_plus",
            "AROpen": "open",
            "ARSalesPerDay": "sales_per_day",
        }
    )
    m = ["open", "current", "d1_30", "d31_60", "d60_plus"]
    ar = safe_join(
        ar,
        t["CustomerMap"],
        left_on=["CustKeyAR"],
        right_on=["CustKeyAR"],
        name="ar_to_customer_map",
        report=report,
        measures=m,
    )
    ar = safe_join(
        ar,
        customers[["customer_id", "name", "segment"]],
        left_on=["CustKey"],
        right_on=["customer_id"],
        name="ar_to_customer",
        report=report,
        measures=m,
        fill={"name": UNMAPPED, "segment": UNMAPPED},
    )
    return (
        ar[["CustKeyAR", "CustKey", "name", "segment"] + m + ["sales_per_day"]]
        .rename(columns={"CustKeyAR": "ar_account", "CustKey": "customer_id"})
        .sort_values("open", ascending=False)
        .reset_index(drop=True)
    )


def build_inventory(t: Dict[str, pd.DataFrame]) -> Dict[str, pd.DataFrame]:
    """Stock value by turn band and the slow movers holding the most stock beyond 12 months of cover.

    See etl/inventory.py for the band rules.
    """
    inv = classify_inventory(t["InventoryBalances"])
    inv["slow_value"] = inv["stock_value"].where(inv["is_slow"], 0.0)
    by_band = _agg(
        inv,
        ["band", "band_order"],
        dict(
            items=("Line Desc 1", "size"),
            stock_units=("StockOH", "sum"),
            stock_value=("stock_value", "sum"),
            slow_value=("slow_value", "sum"),
            value_beyond_12m=("value_beyond_12m", "sum"),
        ),
    )
    by_band = by_band.sort_values("band_order").reset_index(drop=True)
    # Ranked by the value a year's demand would not use up, so large, very slow lines come first
    # and tiny dead lines do not crowd out material ones.
    slow = inv[inv["is_slow"]].sort_values(["value_beyond_12m", "stock_value"], ascending=False)
    slow = slow.head(SLOW_MOVERS_PUBLISHED).rename(
        columns={"Line Desc 1": "item", "StockOH": "stock_units", "ThroughputQty": "throughput_qty"}
    )[["item", "band", "turns", "months_cover", "stock_units", "throughput_qty", "stock_value", "value_beyond_12m"]]
    return {"by_band": by_band, "slow_movers": slow.reset_index(drop=True)}


def build_open_orders(t: Dict[str, pd.DataFrame], customers: pd.DataFrame, report: DQReport) -> Dict[str, pd.DataFrame]:
    """Open order book split into credibility layers, plus the largest orders for review."""
    o = classify_open_lines(t["FactTable"]).rename(
        columns={"Region": "region", "CustKey": "customer_id", "Open Order Amount": "amount"}
    )
    # Business view of every line, whatever its layer: is the order 6+ months old, and is the
    # customer still buying?  The four statuses are exclusive, so they add back to the amount.
    statuses = {
        "old_lapsed_amount": o["is_stale"] & o["is_lapsed"],
        "old_active_amount": o["is_stale"] & ~o["is_lapsed"],
        "recent_lapsed_amount": ~o["is_stale"] & o["is_lapsed"],
        "recent_active_amount": ~o["is_stale"] & ~o["is_lapsed"],
    }
    for column, mask in statuses.items():
        o[column] = o["amount"].where(mask, 0.0)
    layers = _agg(
        o,
        ["period", "region", "layer"],
        dict(amount=("amount", "sum"), lines=("amount", "size"), **{c: (c, "sum") for c in statuses}),
    )
    gap = (layers["amount"] - layers[list(statuses)].sum(axis=1)).abs().max()
    report.check(
        STAGE,
        "T07.open_order_statuses_add_up",
        "open order age / customer-activity amounts add back to the open amount on every row",
        gap <= AMOUNT_TOLERANCE,
        max_gap=float(gap),
    )
    layers["layer_order"] = layers["layer"].map({name: i + 1 for i, name in enumerate(LAYERS)})
    layers = layers.sort_values(["period", "region", "layer_order"]).drop(columns="layer_order")

    o["flagged_amount"] = o["amount"].where(o["layer"] != "recent", 0.0)
    flagged = {f: (f, "sum") for f in FLAG_COLUMNS}
    orders = _agg(
        o,
        ["Order Number", "region", "customer_id"],
        dict(
            first_period=("period", "min"),
            last_period=("period", "max"),
            amount=("amount", "sum"),
            flagged_amount=("flagged_amount", "sum"),
            lines=("amount", "size"),
            **flagged,
        ),
    )
    orders = safe_join(
        orders,
        customers[["customer_id", "name"]],
        left_on=["customer_id"],
        right_on=["customer_id"],
        name="open_orders_to_customer",
        report=report,
        measures=["amount"],
        fill={"name": UNMAPPED},
    )
    # Flags per order: which rules caught at least one of its lines.
    labels = dict(zip(FLAG_COLUMNS, LAYERS))
    orders["flags"] = orders[FLAG_COLUMNS].apply(
        lambda r: ", ".join(labels[f] for f in FLAG_COLUMNS if r[f] > 0), axis=1
    )
    top = (
        orders.sort_values("amount", ascending=False)
        .groupby("region", sort=True)
        .head(OPEN_ORDERS_PUBLISHED_PER_REGION)
        .rename(columns={"Order Number": "order_number", "name": "customer"})
    )
    top = top[
        [
            "order_number",
            "region",
            "customer_id",
            "customer",
            "first_period",
            "last_period",
            "amount",
            "flagged_amount",
            "lines",
            "flags",
        ]
    ]
    return {"layers": layers.reset_index(drop=True), "top": top.reset_index(drop=True)}


def build_product_drill(t: Dict[str, pd.DataFrame], lines: pd.DataFrame, report: DQReport) -> Dict[str, pd.DataFrame]:
    """Product group drill-down: sales by customer and by item, plus an item lookup.

    Too detailed for the first page load, so Load marks the two monthly files as lazy:
    the dashboard fetches and verifies them only after the main page is shown.
    """
    measures = dict(sales=("sales", "sum"), margin=("margin", "sum"), qty=("qty", "sum"))
    by_customer = _agg(lines, ["period", "region", "product_group", "customer_id"], measures)
    by_item = _agg(lines.rename(columns={"Item-Branch Key": "item_key"}), ["period", "region", "item_key"], measures)

    # Item names come from the fact lines (Line Desc 1); each item key must have exactly one.
    f = t["FactTable"]
    names = f.loc[f["row_class"] == "invoiced", ["Item-Branch Key", "Line Desc 1"]].drop_duplicates()
    report.check(
        STAGE,
        "T05.item_name_unique",
        "every invoiced item key has exactly one description (Line Desc 1)",
        not names["Item-Branch Key"].duplicated().any(),
        items_with_several_names=int(names["Item-Branch Key"].duplicated().sum()),
    )
    groups = lines[["Item-Branch Key", "product_group"]].drop_duplicates()
    report.check(
        STAGE,
        "T06.item_one_product_group",
        "every item belongs to exactly one product group",
        not groups["Item-Branch Key"].duplicated().any(),
        items_in_several_groups=int(groups["Item-Branch Key"].duplicated().sum()),
    )
    items = (
        groups.drop_duplicates("Item-Branch Key")
        .merge(names.drop_duplicates("Item-Branch Key"), on="Item-Branch Key", how="left")
        .rename(columns={"Item-Branch Key": "item_key", "Line Desc 1": "item"})
        .sort_values("item_key")[["item_key", "item", "product_group"]]
        .reset_index(drop=True)
    )
    return {"by_customer": by_customer, "by_item": by_item, "items": items}


def transform(t: Dict[str, pd.DataFrame], report: DQReport) -> Dict[str, pd.DataFrame]:
    lines = _enrich_sales_lines(t, report)
    customers = build_customers(t, report)
    exp_group, exp_account = build_expenses(t, report)
    inv = build_inventory(t)
    open_book = build_open_orders(t, customers, report)
    drill = build_product_drill(t, lines, report)

    m = dict(sales=("sales", "sum"), margin=("margin", "sum"))
    out = {
        "calendar": build_calendar(t, report),
        "region_month": build_region_month(t, lines, report),
        "product_month": _agg(lines, ["period", "region", "product_group"], {**m, "qty": ("qty", "sum")}),
        "channel_month": _agg(lines, ["period", "region", "segment_group", "segment"], m),
        "customer_month": _agg(lines, ["period", "region", "customer_id"], m),
        "customers": customers,
        "expense_month": exp_group,
        "expense_account_month": exp_account,
        "ar_accounts": build_ar(t, customers, report),
        "inventory_by_band": inv["by_band"],
        "inventory_slow_movers": inv["slow_movers"],
        "open_orders_layers": open_book["layers"],
        "open_orders_top": open_book["top"],
        "product_customer_month": drill["by_customer"],
        "product_item_month": drill["by_item"],
        "items": drill["items"],
    }
    report.gate(STAGE)
    return out
