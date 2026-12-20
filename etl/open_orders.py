"""Open order book: how much of the reported figure is credible.

The reported open order book is dominated by old lines (97% dated
Sep-Nov 2011, five or more months before the last actuals month).  Each
open line is therefore given exactly one *layer*, the first rule that
applies, so the layers add back to the reported total:

  1. duplicate    - an exact copy of another open line (same order, item,
                    month and amount)
  2. oversized    - larger than the biggest line that item has ever invoiced
  3. lapsed       - the customer has no invoiced sales in the latest actuals year
  4. stale        - none of the above, but the line is OPEN_ORDER_STALE_MONTHS
                    or more months older than the latest actuals month
  5. recent       - no flag

These are review flags, not corrections: the published total is unchanged
and still reconciles to the source.  Validate reports layers 1 and 2 as
warnings; Transform publishes the breakdown.  Both use ``classify_open_lines``
so the two can never disagree.

The latest actuals month is the last month with invoiced sales.  It is not
assumed to be closed (the brief says the last closed month is unconfirmed);
it is only the reference point for "how old is this line".
"""

from __future__ import annotations

import pandas as pd

from .config import OPEN_ORDER_STALE_MONTHS

LAYERS = ["duplicate", "oversized", "lapsed", "stale", "recent"]
FLAG_COLUMNS = ["is_duplicate", "is_oversized", "is_lapsed", "is_stale"]
DUPLICATE_KEY = ["Order Number", "Item-Branch Key", "period", "Open Order Amount"]


def _month_index(period: pd.Series) -> pd.Series:
    """'2012-05' -> 2012 * 12 + 4, so month differences are plain subtraction."""
    return period.str[:4].astype(int) * 12 + period.str[5:7].astype(int) - 1


def latest_actuals_period(fact: pd.DataFrame) -> str:
    return fact.loc[fact["row_class"] == "invoiced", "period"].max()


def classify_open_lines(fact: pd.DataFrame) -> pd.DataFrame:
    """Open lines with one boolean column per flag and the single ``layer`` they report under."""
    inv = fact[fact["row_class"] == "invoiced"]
    latest = latest_actuals_period(fact)
    item_max = inv.groupby("Item-Branch Key")["Sales Amount"].max()
    latest_year_sales = inv[inv["period"].str[:4] == latest[:4]].groupby("CustKey")["Sales Amount"].sum()

    o = fact[fact["row_class"] == "open"].copy()
    o["is_duplicate"] = o.duplicated(DUPLICATE_KEY, keep="first")
    # An item that has never been invoiced has no size reference, so it is not flagged.
    o["is_oversized"] = o["Open Order Amount"] > o["Item-Branch Key"].map(item_max)
    o["is_lapsed"] = o["CustKey"].map(latest_year_sales).fillna(0) <= 0
    o["age_months"] = _month_index(pd.Series(latest, index=o.index)) - _month_index(o["period"])
    o["is_stale"] = o["age_months"] >= OPEN_ORDER_STALE_MONTHS

    o["layer"] = "recent"
    for layer, flag in reversed(list(zip(LAYERS[:-1], FLAG_COLUMNS))):
        o.loc[o[flag], "layer"] = layer  # applied last-to-first so the first rule wins
    return o
