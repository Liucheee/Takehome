"""STEP 4 — WAREHOUSE.

Models the validated source tables as a star schema (Kimball style): conformed
dimensions describe the business entities, fact tables hold the measures at a
stated grain and point at the dimensions through integer surrogate keys.

    dim_date    dim_region    dim_customer    dim_product    dim_account
        \\           |               |               |             /
  fact_sales  fact_open_orders  fact_sales_budget  fact_expenses
  fact_ar_snapshot (-> dim_customer)  fact_inventory_snapshot (-> dim_product)

``SCHEMA`` below is the single definition of every table: it generates the
SQLite DDL (types, primary keys, foreign keys), the ``schema.sql`` document,
and drives the checks.  Output goes to ``output/warehouse/``:

  warehouse.sqlite   all tables, with keys enforced by SQLite
  csv/<table>.csv    one file per table
  schema.sql         the DDL, with each table's grain and each column's meaning

Checks (stage ``warehouse``, all blocking):
  W01 every primary key is unique and populated
  W02 every foreign key value exists in its dimension
  W03 every fact measure reconciles to the input control totals from Extract
  W04 SQLite holds exactly the rows built, and PRAGMA foreign_key_check is clean
  W05 inventory rows linked to a product carry that product's description

The dashboard's summary files are still built by Transform from the validated
tables; the warehouse is an additional, query-friendly model of the same data.
"""

from __future__ import annotations

import os
import sqlite3
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import pandas as pd

from .config import AMOUNT_TOLERANCE
from .dq import DQReport, exact_sum
from .inventory import classify_inventory
from .open_orders import classify_open_lines

STAGE = "warehouse"
UNMAPPED = "Unmapped"


@dataclass(frozen=True)
class Col:
    name: str
    sql_type: str  # INTEGER, REAL or TEXT
    doc: str
    fk: Optional[str] = None  # "dim_table.column"
    not_null: bool = False


@dataclass(frozen=True)
class Table:
    kind: str  # "dimension" or "fact"
    grain: str
    pk: Tuple[str, ...]
    columns: List[Col] = field(default_factory=list)


def _date_fk(doc="Month (YYYYMM)") -> Col:
    return Col("date_key", "INTEGER", doc, fk="dim_date.date_key", not_null=True)


def _region_fk() -> Col:
    return Col("region_key", "INTEGER", "Region", fk="dim_region.region_key", not_null=True)


SCHEMA: Dict[str, Table] = {
    # ------------------------------------------------------------------ dimensions
    "dim_date": Table(
        "dimension",
        "one row per calendar month in Calendar.csv",
        ("date_key",),
        [
            Col("date_key", "INTEGER", "Month as YYYYMM, e.g. 201205", not_null=True),
            Col("period", "TEXT", "Month as YYYY-MM", not_null=True),
            Col("fiscal_year", "INTEGER", "Fiscal year"),
            Col("fiscal_quarter", "INTEGER", "Fiscal quarter (1-4)"),
            Col("month_label", "TEXT", "Month name, e.g. May"),
            Col("month_num", "INTEGER", "Fiscal month number (1-12)"),
            Col("has_actuals", "INTEGER", "1 if HistoryFlag marks the month as holding actuals"),
        ],
    ),
    "dim_region": Table(
        "dimension",
        "one row per sales region",
        ("region_key",),
        [
            Col("region_key", "INTEGER", "Surrogate key", not_null=True),
            Col("region_name", "TEXT", "Region, e.g. Europe", not_null=True),
        ],
    ),
    "dim_customer": Table(
        "dimension",
        "one row per customer in CustomerMaster",
        ("customer_key",),
        [
            Col("customer_key", "INTEGER", "Surrogate key", not_null=True),
            Col(
                "customer_id",
                "TEXT",
                "Customer number (CustomerMaster Address Number / FactTable CustKey)",
                not_null=True,
            ),
            Col("customer_name", "TEXT", "Customer name"),
            Col("customer_type", "TEXT", "Customer type code"),
            Col("division", "TEXT", "Division code"),
            Col("business_family", "TEXT", "Business family code"),
            Col("channel_code", "TEXT", "Segment code"),
            Col("channel", "TEXT", "Channel (segment) name"),
            Col("channel_group", "TEXT", "Channel group"),
            Col("sales_rep_code", "TEXT", "Sales rep code"),
            Col("sales_rep_name", "TEXT", "Sales rep name"),
            Col("ar_account", "TEXT", "Receivables account (CustomerMap), if the customer has one"),
        ],
    ),
    "dim_product": Table(
        "dimension",
        "one row per item-branch key (ItemBranchMaster), the item key used on order lines",
        ("product_key",),
        [
            Col("product_key", "INTEGER", "Surrogate key", not_null=True),
            Col("item_branch_key", "TEXT", "Item-branch key, e.g. CR-10191", not_null=True),
            Col("branch", "TEXT", "Branch prefix of the key (CR or PC)"),
            Col("item_number", "TEXT", "Item number (ItemBranchMaster Short Name)"),
            Col("item_description", "TEXT", "Item description from order lines (Line Desc 1)"),
            Col("product_line", "TEXT", "Product line code"),
            Col("product_type", "TEXT", "Product type code"),
            Col("product_type_desc", "TEXT", "Product type"),
            Col("product_sub_group", "TEXT", "Product sub group code"),
            Col("product_sub_group_desc", "TEXT", "Product sub group"),
            Col("product_group", "TEXT", "Product group code"),
            Col("product_group_desc", "TEXT", "Product group"),
        ],
    ),
    "dim_account": Table(
        "dimension",
        "one row per general-ledger account in AccountMaster",
        ("account_key",),
        [
            Col("account_key", "INTEGER", "Surrogate key", not_null=True),
            Col("account", "TEXT", "Account number", not_null=True),
            Col("account_desc", "TEXT", "Account name"),
            Col("account_group", "TEXT", "Account group code"),
            Col("account_group_desc", "TEXT", "Account group"),
        ],
    ),
    # ------------------------------------------------------------------ facts
    "fact_sales": Table(
        "fact",
        "one row per invoiced order line (FactTable rows with status Invoiced)",
        ("sales_line_key",),
        [
            Col("sales_line_key", "INTEGER", "Surrogate key", not_null=True),
            _date_fk("Reporting month of the line (YYYYMM)"),
            _region_fk(),
            Col("customer_key", "INTEGER", "Customer", fk="dim_customer.customer_key", not_null=True),
            Col("product_key", "INTEGER", "Item", fk="dim_product.product_key", not_null=True),
            Col("invoice_number", "TEXT", "Invoice number (degenerate dimension)"),
            Col("order_number", "TEXT", "Order number (degenerate dimension)"),
            Col("quantity", "REAL", "Sales quantity"),
            Col("unit_price", "REAL", "Sales price per unit"),
            Col("sales_amount", "REAL", "Sales amount"),
            Col("cost_amount", "REAL", "Sales cost amount"),
            Col("margin_amount", "REAL", "Gross margin (sales - cost)"),
        ],
    ),
    "fact_open_orders": Table(
        "fact",
        "one row per open order line (FactTable rows with status Open)",
        ("open_line_key",),
        [
            Col("open_line_key", "INTEGER", "Surrogate key", not_null=True),
            _date_fk("Order month of the line (YYYYMM)"),
            _region_fk(),
            Col("customer_key", "INTEGER", "Customer", fk="dim_customer.customer_key", not_null=True),
            Col("product_key", "INTEGER", "Item", fk="dim_product.product_key", not_null=True),
            Col("order_number", "TEXT", "Order number (degenerate dimension)"),
            Col("open_amount", "REAL", "Open order amount"),
            Col("age_months", "INTEGER", "Months between the order month and the latest actuals month"),
            Col(
                "status",
                "TEXT",
                "old_lapsed, old_active, recent_lapsed or recent_active: 6+ months old or not, customer buying or not",
            ),
            Col("is_lapsed", "INTEGER", "1 if the customer has no sales in the latest actuals year"),
            Col("is_stale", "INTEGER", "1 if 6+ months older than the latest actuals month"),
        ],
    ),
    "fact_sales_budget": Table(
        "fact",
        "one row per region and month (Budget.csv)",
        ("date_key", "region_key"),
        [_date_fk(), _region_fk(), Col("budget_amount", "REAL", "Sales budget")],
    ),
    "fact_expenses": Table(
        "fact",
        "one row per region, month and account (Expenses.csv)",
        ("date_key", "region_key", "account_key"),
        [
            _date_fk(),
            _region_fk(),
            Col("account_key", "INTEGER", "GL account", fk="dim_account.account_key", not_null=True),
            Col("actual_amount", "REAL", "Actual expense"),
            Col("budget_amount", "REAL", "Budgeted expense"),
        ],
    ),
    "fact_ar_snapshot": Table(
        "fact",
        "one row per receivables account (ARSummary.csv); undated periodic snapshot",
        ("ar_account",),
        [
            Col("ar_account", "TEXT", "Receivables account", not_null=True),
            Col("customer_key", "INTEGER", "Customer (via CustomerMap)", fk="dim_customer.customer_key"),
            Col("gross_amount", "REAL", "Gross receivable"),
            Col("open_amount", "REAL", "Open balance (= sum of the four ageing buckets)"),
            Col("current_amount", "REAL", "Not yet due"),
            Col("d1_30_amount", "REAL", "1-30 days overdue"),
            Col("d31_60_amount", "REAL", "31-60 days overdue"),
            Col("d60_plus_amount", "REAL", "Over 60 days overdue"),
            Col("credit_limit", "REAL", "Credit limit"),
            Col("sales_per_day", "REAL", "Average sales per day"),
            Col("average_balance", "REAL", "Average balance"),
        ],
    ),
    "fact_inventory_snapshot": Table(
        "fact",
        "one row per stocked item description (InventoryBalances.csv); undated periodic snapshot",
        ("inventory_item_key",),
        [
            Col("inventory_item_key", "INTEGER", "Surrogate key", not_null=True),
            Col("item_description", "TEXT", "Item description, the only item identifier in the source", not_null=True),
            Col(
                "product_key",
                "INTEGER",
                "Item, set only where the description belongs to exactly one item-branch key",
                fk="dim_product.product_key",
            ),
            Col("turns_class", "TEXT", "Source stock-turn class (ClassTurns)"),
            Col("turn_band", "TEXT", "Dashboard stock-turn band (etl/inventory.py)"),
            Col("stock_units", "REAL", "Units on hand"),
            Col("throughput_qty", "REAL", "Throughput quantity (period not stated in the source)"),
            Col("unit_cost", "REAL", "Cost price per unit"),
            Col("stock_value", "REAL", "Stock value at cost (units x cost)"),
            Col("turns", "REAL", "Throughput / stock"),
            Col("months_cover", "REAL", "12 x stock / throughput (null when nothing went out)"),
            Col("value_beyond_12m", "REAL", "Stock value a year's throughput would not use up"),
        ],
    ),
}

# fact column -> extract control total it must reconcile to ("rows" = row count)
RECONCILIATION: Dict[str, Dict[str, str]] = {
    "fact_sales": {
        "sales_amount": "sales_amount",
        "cost_amount": "sales_cost",
        "margin_amount": "sales_margin",
        "quantity": "sales_quantity",
        "rows": "sales_lines",
    },
    "fact_open_orders": {"open_amount": "open_order_amount", "rows": "open_order_lines"},
    "fact_sales_budget": {"budget_amount": "budget_amount"},
    "fact_expenses": {"actual_amount": "expense_actual", "budget_amount": "expense_budget"},
    "fact_ar_snapshot": {
        "open_amount": "ar_open",
        "current_amount": "ar_current",
        "d1_30_amount": "ar_1_30",
        "d31_60_amount": "ar_31_60",
        "d60_plus_amount": "ar_60_plus",
    },
    "fact_inventory_snapshot": {"stock_value": "inventory_stock_value", "stock_units": "inventory_stock_units"},
}


# --------------------------------------------------------------------------
# Building the tables
# --------------------------------------------------------------------------


def _surrogate(df: pd.DataFrame, key: str, order_by: List[str]) -> pd.DataFrame:
    """Number rows 1..n in a stable order so keys are the same on every run of the same data."""
    df = df.sort_values(order_by, kind="stable").reset_index(drop=True)
    df.insert(0, key, range(1, len(df) + 1))
    return df


def _lookup(df: pd.DataFrame, right: pd.DataFrame, on: str, cols: Dict[str, str]) -> pd.DataFrame:
    """Many-to-one left join that can never repeat rows; missing descriptions become 'Unmapped'."""
    right = right[[on, *cols]].rename(columns=cols)
    out = df.merge(right, on=on, how="left", validate="m:1")
    out[list(cols.values())] = out[list(cols.values())].fillna(UNMAPPED)
    return out


def _date_key(period: pd.Series) -> pd.Series:
    return period.str.replace("-", "", regex=False).astype(int)


def build_dimensions(t: Dict[str, pd.DataFrame], calendar: pd.DataFrame) -> Dict[str, pd.DataFrame]:
    fact = t["FactTable"]
    orders = fact[fact["row_class"].isin(["invoiced", "open"])]

    dim_date = calendar.assign(date_key=_date_key(calendar["period"]), has_actuals=calendar["has_actuals"].astype(int))

    regions = sorted(set(orders["Region"].dropna()) | set(t["Budget"]["region"]) | set(t["Expenses"]["region"]))
    dim_region = _surrogate(pd.DataFrame({"region_name": regions}), "region_key", ["region_name"])

    cm = t["CustomerMaster"].rename(
        columns={
            "Address Number": "customer_id",
            "Customer": "customer_name",
            "Customer Type": "customer_type",
            "Division": "division",
            "Business Family": "business_family",
            "Segment": "channel_code",
            "Sales Rep": "sales_rep_code",
        }
    )
    cm = _lookup(
        cm,
        t["ChannelMaster"].rename(columns={"Segment": "channel_code"}),
        "channel_code",
        {"SegmentDesc": "channel", "SegmentGroup": "channel_group"},
    )
    cm = _lookup(
        cm,
        t["SalesRepMaster"].rename(columns={"Sales Rep": "sales_rep_code"}),
        "sales_rep_code",
        {"Sales Rep Name": "sales_rep_name"},
    )
    cm = cm.merge(
        t["CustomerMap"].rename(columns={"CustKey": "customer_id", "CustKeyAR": "ar_account"}),
        on="customer_id",
        how="left",
        validate="1:1",
    )
    dim_customer = _surrogate(cm, "customer_key", ["customer_id"])

    ib = t["ItemBranchMaster"].rename(columns={"Item-Branch Key": "item_branch_key", "Short Name": "item_number"})
    ib["branch"] = ib["item_branch_key"].str.split("-").str[0]
    names = (
        orders[["Item-Branch Key", "Line Desc 1"]]
        .dropna()
        .drop_duplicates("Item-Branch Key")
        .rename(columns={"Item-Branch Key": "item_branch_key", "Line Desc 1": "item_description"})
    )
    ib = ib.merge(names, on="item_branch_key", how="left", validate="1:1")
    im = t["ItemMaster"].rename(
        columns={
            "Short Name": "item_number",
            "Product Line": "product_line",
            "Product Type": "product_type",
            "Product Sub Group": "product_sub_group",
            "Product Group": "product_group",
        }
    )
    ib = _lookup(
        ib,
        im,
        "item_number",
        {
            "product_line": "product_line",
            "product_type": "product_type",
            "product_sub_group": "product_sub_group",
            "product_group": "product_group",
        },
    )
    for code, master, desc_src, desc in [
        ("product_type", "ProductTypeMaster", "Product Type Desc", "product_type_desc"),
        ("product_sub_group", "ProductSubGroupMaster", "Product Sub Group Desc", "product_sub_group_desc"),
        ("product_group", "ProductGroupMaster", "Product Group Desc", "product_group_desc"),
    ]:
        src_code = {
            "product_type": "Product Type",
            "product_sub_group": "Product Sub Group",
            "product_group": "Product Group",
        }[code]
        ib = _lookup(ib, t[master].rename(columns={src_code: code}), code, {desc_src: desc})
    dim_product = _surrogate(ib, "product_key", ["item_branch_key"])

    acc = t["AccountMaster"].rename(columns={"Account": "account", "AccountGroup": "account_group"})
    acc = _lookup(acc, t["Accounts"].rename(columns={"Account": "account"}), "account", {"AccountDesc": "account_desc"})
    acc = _lookup(
        acc,
        t["AccountGroupMaster"].rename(columns={"AccountGroup": "account_group"}),
        "account_group",
        {"AccountGroupDesc": "account_group_desc"},
    )
    dim_account = _surrogate(acc, "account_key", ["account"])

    return {
        "dim_date": dim_date,
        "dim_region": dim_region,
        "dim_customer": dim_customer,
        "dim_product": dim_product,
        "dim_account": dim_account,
    }


def build_facts(t: Dict[str, pd.DataFrame], dims: Dict[str, pd.DataFrame]) -> Dict[str, pd.DataFrame]:
    region_key = dict(zip(dims["dim_region"]["region_name"], dims["dim_region"]["region_key"]))
    customer_key = dict(zip(dims["dim_customer"]["customer_id"], dims["dim_customer"]["customer_key"]))
    product_key = dict(zip(dims["dim_product"]["item_branch_key"], dims["dim_product"]["product_key"]))
    account_key = dict(zip(dims["dim_account"]["account"], dims["dim_account"]["account_key"]))

    def order_keys(df: pd.DataFrame) -> pd.DataFrame:
        return df.assign(
            date_key=_date_key(df["period"]),
            region_key=df["Region"].map(region_key),
            customer_key=df["CustKey"].map(customer_key),
            product_key=df["Item-Branch Key"].map(product_key),
        )

    fact = t["FactTable"]
    sales = order_keys(fact[fact["row_class"] == "invoiced"]).rename(
        columns={
            "Invoice Number": "invoice_number",
            "Order Number": "order_number",
            "Sales Quantity": "quantity",
            "Sales Price": "unit_price",
            "Sales Amount": "sales_amount",
            "Sales Cost Amount": "cost_amount",
            "Sales Margin Amount": "margin_amount",
        }
    )
    sales = _surrogate(sales, "sales_line_key", ["date_key", "invoice_number", "order_number", "product_key"])

    flags = ["is_lapsed", "is_stale"]
    opn = order_keys(classify_open_lines(fact)).rename(
        columns={"Order Number": "order_number", "Open Order Amount": "open_amount"}
    )
    opn["status"] = (
        opn["is_stale"].map({True: "old", False: "recent"})
        + "_"
        + opn["is_lapsed"].map({True: "lapsed", False: "active"})
    )
    opn[flags] = opn[flags].astype(int)
    opn = _surrogate(opn, "open_line_key", ["date_key", "order_number", "product_key", "open_amount"])

    budget = (
        t["Budget"]
        .assign(date_key=lambda d: _date_key(d["period"]), region_key=lambda d: d["region"].map(region_key))
        .rename(columns={"Budget Amount": "budget_amount"})
    )
    budget["budget_amount"] = budget["budget_amount"].astype(float)

    expenses = (
        t["Expenses"]
        .assign(
            date_key=lambda d: _date_key(d["period"]),
            region_key=lambda d: d["region"].map(region_key),
            account_key=lambda d: d["Account"].map(account_key),
        )
        .rename(columns={"ExpenseActual": "actual_amount", "ExpenseBudget": "budget_amount"})
    )

    cust_by_ar = dict(zip(t["CustomerMap"]["CustKeyAR"], t["CustomerMap"]["CustKey"].map(customer_key)))
    ar = t["ARSummary"].rename(
        columns={
            "CustKeyAR": "ar_account",
            "ARGross": "gross_amount",
            "AROpen": "open_amount",
            "ARCurrent": "current_amount",
            "AR1-30": "d1_30_amount",
            "AR31-60": "d31_60_amount",
            "AR60+": "d60_plus_amount",
            "ARCredit": "credit_limit",
            "ARSalesPerDay": "sales_per_day",
            "ARAvgBal": "average_balance",
        }
    )
    ar["customer_key"] = ar["ar_account"].map(cust_by_ar)

    # Inventory names its items by description only; link a product only where that is unambiguous.
    products = dims["dim_product"].dropna(subset=["item_description"])
    per_desc = products.groupby("item_description")["product_key"].agg(["count", "first"])
    unique_desc = per_desc.loc[per_desc["count"] == 1, "first"]
    inv = classify_inventory(t["InventoryBalances"]).rename(
        columns={
            "Line Desc 1": "item_description",
            "ClassTurns": "turns_class",
            "band": "turn_band",
            "StockOH": "stock_units",
            "ThroughputQty": "throughput_qty",
            "CostPrice": "unit_cost",
        }
    )
    inv["product_key"] = inv["item_description"].map(unique_desc)
    inv = _surrogate(inv, "inventory_item_key", ["item_description"])

    return {
        "fact_sales": sales,
        "fact_open_orders": opn,
        "fact_sales_budget": budget,
        "fact_expenses": expenses,
        "fact_ar_snapshot": ar,
        "fact_inventory_snapshot": inv,
    }


def _conform(name: str, df: pd.DataFrame) -> pd.DataFrame:
    """Keep exactly the schema's columns, in order, with integer keys as nullable integers."""
    table = SCHEMA[name]
    out = df[[c.name for c in table.columns]].copy()
    for c in table.columns:
        if c.sql_type == "INTEGER":
            out[c.name] = out[c.name].astype("Int64")
    return out


# --------------------------------------------------------------------------
# Checks
# --------------------------------------------------------------------------


def _check(tables: Dict[str, pd.DataFrame], control_totals: Dict[str, float], report: DQReport) -> None:
    for name, table in SCHEMA.items():
        df = tables[name]
        pk = list(table.pk)
        report.check(
            STAGE,
            f"W01.pk.{name}",
            f"{name} primary key ({', '.join(pk)}) is unique and populated",
            not df[pk].isna().any().any() and not df.duplicated(pk).any(),
            rows=len(df),
            duplicate_keys=int(df.duplicated(pk).sum()),
        )
        for c in table.columns:
            if c.not_null and not c.fk and c.name not in pk:  # keys are covered by W01 / the FK check
                nulls = int(df[c.name].isna().sum())
                report.check(
                    STAGE, f"W02.not_null.{name}.{c.name}", f"{name}.{c.name} is populated", nulls == 0, nulls=nulls
                )
            if c.fk:
                dim, dim_col = c.fk.split(".")
                values = df[c.name].dropna()
                orphans = ~values.isin(tables[dim][dim_col])
                report.check(
                    STAGE,
                    f"W02.fk.{name}.{c.name}",
                    f"every {name}.{c.name} exists in {c.fk}",
                    not orphans.any() and (not c.not_null or not df[c.name].isna().any()),
                    orphan_rows=int(orphans.sum()),
                    missing_keys=int(df[c.name].isna().sum()) if c.not_null else 0,
                )
    for name, mapping in RECONCILIATION.items():
        df = tables[name]
        for column, source in mapping.items():
            total = float(len(df)) if column == "rows" else exact_sum(df[column].astype(float))
            diff = total - control_totals[source]
            report.check(
                STAGE,
                f"W03.reconcile.{name}.{column}",
                f"{name}.{column} reconciles to input {source}",
                abs(diff) <= AMOUNT_TOLERANCE,
                warehouse_total=round(total, 4),
                input_total=round(control_totals[source], 4),
                difference=round(diff, 6),
            )
    inv = tables["fact_inventory_snapshot"]
    linked = inv.dropna(subset=["product_key"]).merge(
        tables["dim_product"][["product_key", "item_description"]], on="product_key", suffixes=("", "_dim")
    )
    report.check(
        STAGE,
        "W05.inventory_product_link",
        "inventory rows linked to a product carry that product's description",
        (linked["item_description"] == linked["item_description_dim"]).all(),
        rows=len(inv),
        linked_to_one_product=len(linked),
        description_shared_by_several_items=int(inv["product_key"].isna().sum()),
    )


# --------------------------------------------------------------------------
# Writing
# --------------------------------------------------------------------------


def ddl(name: str) -> str:
    table = SCHEMA[name]
    lines = [f"    {c.name} {c.sql_type}{' NOT NULL' if c.not_null else ''}" for c in table.columns]
    lines.append(f"    PRIMARY KEY ({', '.join(table.pk)})")
    for c in table.columns:
        if c.fk:
            dim, dim_col = c.fk.split(".")
            lines.append(f"    FOREIGN KEY ({c.name}) REFERENCES {dim} ({dim_col})")
    return f"CREATE TABLE {name} (\n" + ",\n".join(lines) + "\n);"


def schema_sql() -> str:
    """The whole schema as documented DDL: grain per table, meaning per column."""
    parts = ["-- Star schema written by etl/warehouse.py. Regenerate with `python -m etl`.\n"]
    for name, table in SCHEMA.items():
        parts.append(f"-- {name} ({table.kind}): {table.grain}")
        parts.extend(f"--   {c.name}: {c.doc}" for c in table.columns)
        parts.append(ddl(name) + "\n")
    return "\n".join(parts)


def _write(tables: Dict[str, pd.DataFrame], out_dir: Path, report: DQReport) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "csv").mkdir(exist_ok=True)
    tmp = out_dir / "warehouse.sqlite.tmp"
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    try:
        con.execute("PRAGMA foreign_keys = ON")
        for name in SCHEMA:  # dimensions first, so every foreign key is checked on insert
            con.execute(ddl(name))
            tables[name].to_sql(name, con, if_exists="append", index=False)
        con.commit()
        for name, df in tables.items():
            stored = con.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0]
            report.check(
                STAGE,
                f"W04.rows.{name}",
                f"{name} stored in SQLite with every row",
                stored == len(df),
                rows=len(df),
                stored=stored,
            )
        problems = con.execute("PRAGMA foreign_key_check").fetchall()
        report.check(
            STAGE, "W04.sqlite_foreign_keys", "SQLite finds no broken foreign key", not problems, problems=problems[:10]
        )
    finally:
        con.close()
    report.gate(STAGE)
    os.replace(tmp, out_dir / "warehouse.sqlite")
    for name, df in tables.items():
        df.to_csv(out_dir / "csv" / f"{name}.csv", index=False)
    (out_dir / "schema.sql").write_text(schema_sql(), encoding="utf-8")


def build_warehouse(
    t: Dict[str, pd.DataFrame],
    outputs: Dict[str, pd.DataFrame],
    control_totals: Dict[str, float],
    report: DQReport,
    out_dir: Path,
) -> Dict[str, pd.DataFrame]:
    """Build, check and write the star schema.  Nothing is written if a check fails."""
    dims = build_dimensions(t, outputs["calendar"])
    facts = build_facts(t, dims)
    tables = {name: _conform(name, df) for name, df in {**dims, **facts}.items()}
    _check(tables, control_totals, report)
    report.gate(STAGE)
    _write(tables, out_dir, report)
    return tables
