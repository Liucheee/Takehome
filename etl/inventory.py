"""Inventory: stock-turn bands, months of cover and slow movers.

Turns are ThroughputQty / StockOH.  Validation confirmed this matches the source's
ClassTurns band for every item with stock, so computing it lets the slow end be split
more finely than the source's 3-turn-wide classes.

The source does not say what period ThroughputQty covers.  Months of cover and "value
beyond 12 months" therefore assume it is a year; the dashboard states this.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .config import SLOW_MOVER_MAX_TURNS

NO_STOCK_BAND = "No stock"
# (label, lower bound inclusive, upper bound exclusive), slowest first.
TURN_BANDS = [
    ("Under 1", 0, 1),
    ("1–2", 1, 2),
    ("2–3", 2, 3),
    ("3–6", 3, 6),
    ("6–12", 6, 12),
    ("12–24", 12, 24),
    ("24–48", 24, 48),
    ("48+", 48, np.inf),
]


def classify_inventory(inv: pd.DataFrame) -> pd.DataFrame:
    """Inventory rows with stock value, turns, months of cover, value beyond 12 months, slow flag and band."""
    o = inv.copy()
    stock = o["StockOH"]
    thru = o["ThroughputQty"]
    has_stock = stock > 0
    o["stock_value"] = stock * o["CostPrice"]
    o["turns"] = (thru / stock).where(has_stock)
    # Months of cover if throughput is a year's demand; None when nothing went out (dead stock).
    o["months_cover"] = (12 * stock / thru).where(has_stock & (thru > 0))
    # Share of the stock a year's demand would not use up, valued at cost.
    beyond = (1 - o["turns"]).clip(lower=0, upper=1)
    o["value_beyond_12m"] = (o["stock_value"] * beyond).where(has_stock, 0.0)
    o["is_slow"] = has_stock & (o["turns"] < SLOW_MOVER_MAX_TURNS)

    o["band"] = NO_STOCK_BAND
    for label, lo, hi in TURN_BANDS:
        o.loc[has_stock & (o["turns"] >= lo) & (o["turns"] < hi), "band"] = label
    order = {label: i for i, (label, _, _) in enumerate(TURN_BANDS)}
    o["band_order"] = o["band"].map(order).fillna(len(TURN_BANDS)).astype(int)
    return o
