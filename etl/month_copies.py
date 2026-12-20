"""Months whose invoice lines repeat an earlier month line for line.

Each invoiced line is reduced to (customer, item, quantity, amount).  For every
month the pipeline finds the earlier month sharing the most identical lines
(matched one-to-one, so a line can only pair with one copy).  Invoice numbers
are ignored on purpose: in the copied months they differ, everything else
matches.

Genuine repeat orders do happen, but they would show up between consecutive
months too; here the matches jump 3 to 6 months back and cover nearly every
line (May 2012 repeats November 2011 in full).  A month at or above
COPIED_MONTH_SHARE is reported as a *copy*: a warning, because each line is
valid on its own and the published totals still reconcile to the source.

Validate reports the copied months as a warning; Transform publishes the
comparison for every month so the dashboard can show a caveat.  Both use
``compare_months``.
"""

from __future__ import annotations

from collections import Counter
from typing import Dict

import pandas as pd

from .config import COPIED_MONTH_SHARE

LINE_KEY = ["CustKey", "Item-Branch Key", "Sales Quantity", "Sales Amount"]


def _month_bags(inv: pd.DataFrame) -> Dict[str, Counter]:
    keyed = inv.assign(
        **{"Sales Quantity": inv["Sales Quantity"].round(4), "Sales Amount": inv["Sales Amount"].round(2)}
    )
    counts = keyed.groupby(["period", *LINE_KEY], dropna=False).size()
    bags: Dict[str, Counter] = {}
    for (period, *key), n in counts.items():
        bags.setdefault(period, Counter())[tuple(key)] = n
    return bags


def compare_months(fact: pd.DataFrame) -> pd.DataFrame:
    """One row per invoiced month: its closest earlier month and how much of it is identical."""
    inv = fact[fact["row_class"] == "invoiced"]
    bags = _month_bags(inv)
    totals = inv.groupby("period")["Sales Amount"].agg(["size", "sum"])
    rows = []
    months = sorted(bags)
    for i, month in enumerate(months):
        best_period, best = None, Counter()
        for earlier in months[:i]:
            common = bags[month] & bags[earlier]
            if sum(common.values()) > sum(best.values()):
                best_period, best = earlier, common
        lines = int(totals.at[month, "size"])
        identical_lines = int(sum(best.values()))
        share = identical_lines / lines if lines else 0.0
        rows.append(
            {
                "period": month,
                "lines": lines,
                "sales": float(totals.at[month, "sum"]),
                "match_period": best_period,
                "identical_lines": identical_lines,
                "identical_sales": float(sum(key[3] * n for key, n in best.items())),
                "identical_share": round(share, 4),
                "is_copy": bool(share >= COPIED_MONTH_SHARE),
            }
        )
    return pd.DataFrame(rows)
