"""Paths and the data contract for every source table the pipeline uses.

The contract (columns, key, numeric/date columns, expected row count) is the
single place an auditor needs to read to see what the pipeline assumes about
the input CSVs.  Row counts come from DATA_FILES.md.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent

# Overridable so tests / reviewers can point at another copy of the CSVs.
DATA_DIR = Path(os.environ.get("IMC_DATA_DIR", REPO_ROOT / "data"))
PUBLISH_DIR = Path(os.environ.get("IMC_PUBLISH_DIR", REPO_ROOT / "dashboard" / "public" / "data"))
AUDIT_DIR = Path(os.environ.get("IMC_AUDIT_DIR", REPO_ROOT / "output" / "audit"))
# Star-schema warehouse (SQLite + CSV); see etl/warehouse.py.
WAREHOUSE_DIR = Path(os.environ.get("IMC_WAREHOUSE_DIR", REPO_ROOT / "output" / "warehouse"))

NA_TOKEN = r"\N"  # literal used for missing values in the CSVs
MONEY_DECIMALS = 2  # amounts are rounded to this many places in the JSON output
SCHEMA_VERSION = "1.0"

# Largest difference (one cent) allowed when two amounts in the source should be equal,
# e.g. Sales = Cost + Margin on a line, or AR open balance = sum of its ageing buckets.
AMOUNT_TOLERANCE = 0.01
# Largest difference allowed when a join must leave a measure total unchanged
# (float noise only: a join that drops or repeats a row moves the total by far more).
JOIN_TOTAL_TOLERANCE = 1e-6

# Inventory items turning fewer times than this (throughput / stock) are "slow movers".
SLOW_MOVER_MAX_TURNS = 3
# How many slow movers are published, ranked by stock value beyond 12 months of cover.
SLOW_MOVERS_PUBLISHED = 15

# Open order lines this many months or more older than the latest actuals month are "stale".
OPEN_ORDER_STALE_MONTHS = 6
# How many of the largest open orders are published per region for review.
OPEN_ORDERS_PUBLISHED_PER_REGION = 10


@dataclass(frozen=True)
class TableSpec:
    name: str
    columns: List[str]
    expected_rows: int
    key: Optional[List[str]] = None  # must be unique after de-duplication
    numeric: List[str] = field(default_factory=list)
    dates: List[str] = field(default_factory=list)  # 'YYYY-MM-01' month dates

    @property
    def file(self) -> str:
        return f"{self.name}.csv"


TABLES = {
    t.name: t
    for t in [
        TableSpec(
            "FactTable",
            [
                "MonthlyRegionKey",
                "Region",
                "Address Number",
                "CustKey",
                "Invoice Number",
                "Item-Branch Key",
                "Late Shipment",
                "Line Desc 1",
                "Open Order Amount",
                "Order Number",
                "Order Status",
                "OrderDate",
                "OrderID",
                "OrderStat",
                "Promised Delivery Date",
                "Sales Amount",
                "Sales Cost Amount",
                "Sales Margin Amount",
                "Sales Price",
                "Sales Quantity",
                "Ship To",
                "YYYYMM",
            ],
            73417,
            key=None,  # line-level fact, no business key
            numeric=[
                "Open Order Amount",
                "Sales Amount",
                "Sales Cost Amount",
                "Sales Margin Amount",
                "Sales Price",
                "Sales Quantity",
            ],
            dates=["YYYYMM"],
        ),
        TableSpec(
            "Budget", ["MonthlyRegionKey", "Budget Amount"], 216, key=["MonthlyRegionKey"], numeric=["Budget Amount"]
        ),
        TableSpec(
            "Calendar",
            ["Fiscal Quarter", "Fiscal Year", "FiscalMonth", "FiscalMonthNum", "FiscalRollQt", "YYYYMM"],
            36,
            key=["YYYYMM"],
            dates=["YYYYMM"],
        ),
        TableSpec("HistoryFlag", ["YYYYMM", "_HistoryFlag"], 36, key=["YYYYMM"], dates=["YYYYMM"]),
        TableSpec(
            "Expenses",
            ["MonthlyRegionKey", "Account", "ExpenseActual", "ExpenseBudget"],
            7447,
            key=["MonthlyRegionKey", "Account"],
            numeric=["ExpenseActual", "ExpenseBudget"],
        ),
        TableSpec("AccountMaster", ["Account", "AccountGroup"], 103, key=["Account"]),
        TableSpec("AccountGroupMaster", ["AccountGroup", "AccountGroupDesc"], 27, key=["AccountGroup"]),
        TableSpec("Accounts", ["Account", "AccountDesc"], 45, key=["Account"]),
        TableSpec(
            "CustomerMaster",
            [
                "Address Number",
                "Business Family",
                "Segment",
                "Customer",
                "Customer Number",
                "Customer Type",
                "Distribution Channel Mgr",
                "Division",
                "Phone",
                "Region Code",
                "Regional Sales Mgr",
                "Zone Mgr",
                "Sales Rep",
            ],
            130,
            key=["Address Number"],
        ),
        TableSpec("ChannelMaster", ["Segment", "SegmentDesc", "SegmentGroup"], 8, key=["Segment"]),
        TableSpec("SalesRepMaster", ["Sales Rep", "Sales Rep Name"], 64, key=["Sales Rep"]),
        TableSpec("CustomerMap", ["CustKey", "CustKeyAR"], 73, key=["CustKey"]),
        TableSpec("ItemBranchMaster", ["Item-Branch Key", "Short Name"], 906, key=["Item-Branch Key"]),
        TableSpec(
            "ItemMaster",
            ["Product Group", "Product Line", "Product Sub Group", "Product Type", "Short Name"],
            826,
            key=["Short Name"],
        ),
        TableSpec("ProductGroupMaster", ["Product Group", "Product Group Desc"], 17, key=["Product Group"]),
        TableSpec(
            "ProductSubGroupMaster", ["Product Sub Group", "Product Sub Group Desc"], 70, key=["Product Sub Group"]
        ),
        TableSpec("ProductTypeMaster", ["Product Type", "Product Type Desc"], 31, key=["Product Type"]),
        TableSpec(
            "ARSummary",
            [
                "CustKeyAR",
                "ARGross",
                "AROpen",
                "ARCurrent",
                "AR1-30",
                "AR31-60",
                "AR60+",
                "ARCredit",
                "ARSalesPerDay",
                "ARAvgBal",
            ],
            73,
            key=["CustKeyAR"],
            numeric=[
                "ARGross",
                "AROpen",
                "ARCurrent",
                "AR1-30",
                "AR31-60",
                "AR60+",
                "ARCredit",
                "ARSalesPerDay",
                "ARAvgBal",
            ],
        ),
        TableSpec(
            "ARSummary-1", ["CustKeyAR", "ARAge", "ARAgeBal"], 292, key=["CustKeyAR", "ARAge"], numeric=["ARAgeBal"]
        ),
        TableSpec(
            "InventoryBalances",
            ["Line Desc 1", "ClassTurns", "ThroughputQty", "CostPrice", "StockOH"],
            836,
            key=["Line Desc 1"],
            numeric=["ThroughputQty", "CostPrice", "StockOH"],
        ),
    ]
}

# Tables in DATA_FILES.md deliberately not used, with the reason (kept for the audit trail).
UNUSED_TABLES = {
    "CustomerAddressMaster": (
        "Address detail not needed for CFO view; Country is Australia/New Zealand while cities and zip codes "
        "are US, so it is not reliable for geography; sales are analysed by fact Region instead."
    ),
    "LanguageList": "UI translation helper from the legacy app, not business data.",
    "Translations": "UI translation helper from the legacy app, not business data.",
}

# Fact columns deliberately excluded from any output (see README).
EXCLUDED_FACT_COLUMNS = {
    "OrderDate": "Different date basis; brief forbids using it for periods.",
    "Promised Delivery Date": "Different date basis; brief forbids using it for delivery performance.",
    "Late Shipment": "Derived from the forbidden date basis, so not used as a delivery KPI.",
}
