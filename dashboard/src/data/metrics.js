/**
 * Pure functions turning the verified, pre-aggregated datasets into the
 * numbers on screen.  No component calculates a business figure of its own
 * (components only scale bars to fit), so every figure can be traced back to
 * one function here.
 */
import { preciseSum } from "./integrity.js";

export const ALL = "All regions";

/** Inventory turning fewer times a year than this is a slow mover. Must match SLOW_MOVER_MAX_TURNS in etl/config.py. */
export const SLOW_MOVER_MAX_TURNS = 3;
/** Open orders dated this many months or more before the latest actuals month count as stale. Must match OPEN_ORDER_STALE_MONTHS in etl/config.py. */
export const STALE_ORDER_MONTHS = 6;

/**
 * Credibility layers of the open order book, in the order the pipeline assigns them
 * (etl/open_orders.py): each line sits in the first layer whose rule it meets.
 * The first three are "flagged"; stale and recent lines carry no specific flag.
 */
export const OPEN_LAYERS = [
  { key: "duplicate", label: "Duplicate copy", flagged: true, note: "exact copy of another open line" },
  {
    key: "oversized",
    label: "Larger than item ever invoiced",
    flagged: true,
    note: "bigger than the item's largest invoiced line",
  },
  {
    key: "lapsed",
    label: "Customer not buying",
    flagged: true,
    note: "customer has no sales in the latest actuals year",
  },
  { key: "stale", label: `${STALE_ORDER_MONTHS}+ months old`, flagged: false, note: "no other flag, but old" },
  { key: "recent", label: "Recent, no flag", flagged: false, note: "no flag" },
];

/** Months that have actuals (HistoryFlag = 1 AND sales recorded), oldest first. */
export function actualPeriods(calendar, regionMonth) {
  const withSales = new Set(regionMonth.filter((r) => r.lines > 0).map((r) => r.period));
  return calendar
    .filter((c) => c.has_actuals && withSales.has(c.period))
    .map((c) => c.period)
    .sort();
}

/** Latest month that has actuals. Not a confirmed close. */
export function latestActualPeriod(calendar, regionMonth) {
  return actualPeriods(calendar, regionMonth).at(-1);
}

/** 'YYYY-MM' moved by n months (negative = earlier). */
export function shiftMonths(period, n) {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Current and prior-year comparison months for a selected month and mode ('ytd' | 'month'). */
export function comparisonWindow(calendar, period, mode) {
  const sel = calendar.find((c) => c.period === period);
  const pick = (year) =>
    calendar
      .filter(
        (c) =>
          c.fiscal_year === year && (mode === "ytd" ? c.month_num <= sel.month_num : c.month_num === sel.month_num),
      )
      .map((c) => c.period);
  const cur = pick(sel.fiscal_year);
  const py = pick(sel.fiscal_year - 1);
  const label = mode === "ytd" ? `YTD ${sel.month_label} ${sel.fiscal_year}` : `${sel.month_label} ${sel.fiscal_year}`;
  const pyLabel =
    mode === "ytd" ? `YTD ${sel.month_label} ${sel.fiscal_year - 1}` : `${sel.month_label} ${sel.fiscal_year - 1}`;
  return { cur, py, label, pyLabel, hasPy: py.length === cur.length && py.length > 0 };
}

/**
 * A region selection is ALL, a single region name, or an array of region names.
 * Every function below accepts any of the three.
 */
export function inRegion(region) {
  if (region === ALL) return () => true;
  if (Array.isArray(region)) {
    const set = new Set(region);
    return (r) => set.has(r.region);
  }
  return (r) => r.region === region;
}

/** Turn the UI's list of ticked regions into a selection (ALL when every region is ticked). */
export function toSelection(selected, allRegions) {
  return selected.length === allRegions.length ? ALL : [...selected];
}

export function selectionLabel(sel) {
  if (sel === ALL) return ALL;
  const list = Array.isArray(sel) ? sel : [sel];
  return list.length <= 3 ? list.join(", ") : `${list.length} regions`;
}

/** Regions covered by a selection, in a stable order. */
export function regionsOf(sel, allRegions) {
  if (sel === ALL) return allRegions;
  const list = Array.isArray(sel) ? sel : [sel];
  return allRegions.filter((r) => list.includes(r));
}

export function total(rows, months, field, region = ALL) {
  const set = new Set(months);
  return preciseSum(rows.filter((r) => set.has(r.period) && inRegion(region)(r)).map((r) => r[field]));
}

/** Relative change of a against b (0.05 = 5% above b); null when b is 0 or missing. */
export const growth = (a, b) => (b ? a / b - 1 : null);
/** a as a share of b; null when b is 0 or missing. */
export const ratio = (a, b) => (b ? a / b : null);
/** Difference between two ratios (e.g. gross margin %), null if either is missing. */
const ratioChange = (a, b) => (a === null || b === null ? null : a - b);

export function kpis(data, win, region) {
  const rm = data.region_month;
  const em = data.expense_month;
  const s = (m, f) => total(rm, m, f, region);
  const e = (m, f) => total(em, m, f, region);

  const sales = s(win.cur, "sales");
  const pySales = s(win.py, "sales");
  const budget = s(win.cur, "budget");
  const margin = s(win.cur, "margin");
  const pyMargin = s(win.py, "margin");
  const opex = e(win.cur, "actual");
  const opexBudget = e(win.cur, "budget");
  const pyOpex = e(win.py, "actual");
  const gmPct = ratio(margin, sales);
  const pyGmPct = ratio(pyMargin, pySales);
  const contribution = margin - opex;
  const pyContribution = pyMargin - pyOpex;
  return {
    sales,
    pySales,
    budget,
    salesVsBudget: growth(sales, budget),
    salesVsPy: growth(sales, pySales),
    budgetGap: sales - budget,
    margin,
    pyMargin,
    gmPct,
    pyGmPct,
    gmChange: ratioChange(gmPct, pyGmPct),
    opex,
    opexBudget,
    pyOpex,
    opexVsBudget: growth(opex, opexBudget),
    opexVsPy: growth(opex, pyOpex),
    contribution,
    pyContribution,
    contributionPct: ratio(contribution, sales),
    contributionChange: contribution - pyContribution,
  };
}

/**
 * Sales rows for a channel and/or product group filter (one row per period x region x ...).
 * Channel alone uses channel_month and product group alone uses product_month; both together
 * need the customer-level product file (lazy), so this returns null until it has loaded.
 */
export function filteredSalesRows(data, { channel = ALL, productGroup = ALL } = {}) {
  if (channel === ALL && productGroup === ALL) return data.region_month;
  if (productGroup === ALL) return data.channel_month.filter((r) => r.segment === channel);
  if (channel === ALL) return data.product_month.filter((r) => r.product_group === productGroup);
  if (!data.product_customer_month) return null;
  const segment = new Map(data.customers.map((c) => [c.customer_id, c.segment]));
  return data.product_customer_month.filter(
    (r) => r.product_group === productGroup && segment.get(r.customer_id) === channel,
  );
}

/**
 * Monthly actual sales with budget and the same month a year earlier.
 * Budget exists only by region and month, so with a channel or product group filter
 * ``budget`` is null and the series is compared with its prior year instead.
 * Returns null when the filter needs detail that has not loaded yet.
 */
export function monthlyTrend(data, region, calendar, filter = {}) {
  const filtered = (filter.channel ?? ALL) !== ALL || (filter.productGroup ?? ALL) !== ALL;
  const salesRows = filteredSalesRows(data, filter);
  if (!salesRows) return null;
  const keep = inRegion(region);
  const byPeriod = new Map();
  for (const r of data.region_month) {
    if (!keep(r)) continue;
    const o = byPeriod.get(r.period) || { period: r.period, sales: [], budget: [], lines: 0 };
    if (!filtered) o.sales.push(r.sales);
    o.budget.push(r.budget);
    o.lines += r.lines;
    byPeriod.set(r.period, o);
  }
  if (filtered) {
    for (const r of salesRows) if (keep(r) && byPeriod.has(r.period)) byPeriod.get(r.period).sales.push(r.sales);
  }
  const cal = new Map(calendar.map((c) => [c.period, c]));
  const actualOf = new Map(
    [...byPeriod.values()].map((o) => [o.period, o.lines > 0 ? preciseSum(o.sales) : null]), // no actuals -> gap, not zero
  );
  return [...byPeriod.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((o) => {
      const actual = actualOf.get(o.period);
      const budget = filtered ? null : preciseSum(o.budget);
      const py = actualOf.get(shiftMonths(o.period, -12)) ?? null;
      return {
        period: o.period,
        label: `${cal.get(o.period).month_label} ${String(cal.get(o.period).fiscal_year).slice(2)}`,
        actual,
        budget,
        py,
        vsBudget: actual === null || budget === null ? null : growth(actual, budget),
        vsPy: actual === null || py === null ? null : growth(actual, py),
      };
    });
}

/** Actual, budget and prior year summed over the given months of a monthlyTrend series. */
export function trendWindowTotal(rows, months) {
  const inWindow = rows.filter((r) => months.includes(r.period));
  const actual = preciseSum(inWindow.map((r) => r.actual));
  const budget = inWindow.some((r) => r.budget === null) ? null : preciseSum(inWindow.map((r) => r.budget));
  const py = inWindow.some((r) => r.py === null) ? null : preciseSum(inWindow.map((r) => r.py));
  return {
    actual,
    budget,
    py,
    vsBudget: budget === null ? null : growth(actual, budget),
    vsPy: py === null ? null : growth(actual, py),
  };
}

function groupTotals(rows, months, keyFn, fields, region) {
  const set = new Set(months);
  const out = new Map();
  for (const r of rows) {
    if (!set.has(r.period) || !inRegion(region)(r)) continue;
    const k = keyFn(r);
    const o = out.get(k) || Object.fromEntries(fields.map((f) => [f, []]));
    fields.forEach((f) => o[f].push(r[f]));
    out.set(k, o);
  }
  return new Map([...out].map(([k, o]) => [k, Object.fromEntries(fields.map((f) => [f, preciseSum(o[f])]))]));
}

/** Region attention table: one row per region, sorted worst budget variance first. */
export function regionTable(data, win) {
  const regions = [...new Set(data.region_month.map((r) => r.region))];
  return regions
    .map((region) => {
      const k = kpis(data, win, region);
      return { region, ...k };
    })
    .sort((a, b) => (a.salesVsBudget ?? 0) - (b.salesVsBudget ?? 0));
}

/** Generic "dimension member: current vs prior year" comparison. */
export function compareBy(rows, win, keyFn, region, extra = ["margin"]) {
  const fields = ["sales", ...extra];
  const cur = groupTotals(rows, win.cur, keyFn, fields, region);
  const py = groupTotals(rows, win.py, keyFn, fields, region);
  const keys = new Set([...cur.keys(), ...py.keys()]);
  return [...keys].map((key) => {
    const c = cur.get(key) || { sales: 0, margin: 0 };
    const p = py.get(key) || { sales: 0, margin: 0 };
    return {
      key,
      sales: c.sales,
      pySales: p.sales,
      change: c.sales - p.sales,
      changePct: growth(c.sales, p.sales),
      margin: c.margin,
      gmPct: ratio(c.margin, c.sales),
      pyGmPct: ratio(p.margin, p.sales),
      gmChange: ratioChange(ratio(c.margin, c.sales), ratio(p.margin, p.sales)),
    };
  });
}

export function expenseByGroup(data, win, region) {
  const fields = ["actual", "budget"];
  const cur = groupTotals(data.expense_month, win.cur, (r) => r.account_group, fields, region);
  const py = groupTotals(data.expense_month, win.py, (r) => r.account_group, ["actual"], region);
  return [...cur]
    .map(([group, v]) => {
      const pyActual = py.get(group)?.actual ?? 0;
      return {
        group,
        actual: v.actual,
        budget: v.budget,
        variance: v.actual - v.budget,
        variancePct: growth(v.actual, v.budget),
        pyActual,
        actualVsPy: growth(v.actual, pyActual),
      };
    })
    .sort((a, b) => b.actual - a.actual);
}

/** Account-level overspends (all regions; account detail is not split by region in the pipeline). */
export function expenseAccounts(data, win) {
  const fields = ["actual", "budget"];
  const cur = groupTotals(data.expense_account_month, win.cur, (r) => `${r.account_group}|${r.account}`, fields, ALL);
  return [...cur]
    .map(([k, v]) => {
      const [group, account] = k.split("|");
      return {
        group,
        account,
        actual: v.actual,
        budget: v.budget,
        variance: v.actual - v.budget,
        variancePct: growth(v.actual, v.budget),
      };
    })
    .sort((a, b) => b.variance - a.variance);
}

/**
 * Open order amount by order month. Each row carries one field per layer (default view)
 * and one per region (split view); both add back to ``amount``.
 */
export function openOrderBook(data, region) {
  const byPeriod = new Map();
  data.open_orders_layers.filter(inRegion(region)).forEach((r) => {
    const o = byPeriod.get(r.period) || { period: r.period, amount: 0 };
    o.amount += r.amount;
    o[r.layer] = (o[r.layer] || 0) + r.amount;
    o[r.region] = (o[r.region] || 0) + r.amount;
    byPeriod.set(r.period, o);
  });
  return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
}

/** Largest open orders in the selection, for review (the pipeline publishes the top few per region). */
export function openOrdersTop(data, region, n = 10) {
  return data.open_orders_top
    .filter(inRegion(region))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, n);
}

/* ------------------------------------------------------------------ region split */

/** One monthly sales-vs-budget series per region (small multiples). */
export function trendByRegion(data, regions, calendar, filter = {}) {
  const series = regions.map((region) => ({ region, rows: monthlyTrend(data, region, calendar, filter) }));
  return series.some((x) => x.rows === null) ? null : series;
}

/**
 * compareBy for the whole selection, plus each member's change and sales split by region
 * as fields `<region>` (change) and `sales:<region>` (sales) for stacked charts.
 */
export function compareBySplit(rows, win, keyFn, regions, extra) {
  const total = compareBy(rows, win, keyFn, regions, extra);
  const byKey = new Map(total.map((r) => [r.key, { ...r }]));
  for (const region of regions) {
    for (const r of compareBy(rows, win, keyFn, region, extra)) {
      const o = byKey.get(r.key);
      o[region] = r.change;
      o[`sales:${region}`] = r.sales;
    }
  }
  return [...byKey.values()];
}

/** Expense group actuals split by region (one field per region). */
export function expenseByGroupSplit(data, win, regions) {
  const actualByRegion = new Map(
    regions.map((region) => [region, new Map(expenseByGroup(data, win, region).map((g) => [g.group, g.actual]))]),
  );
  return expenseByGroup(data, win, regions).map((g) => {
    const o = { ...g };
    for (const region of regions) o[region] = actualByRegion.get(region).get(g.group) ?? 0;
    return o;
  });
}

/* ------------------------------------------------------------------ panel summaries */

/** Customer concentration, top customers, and customers lost or declining vs prior year. */
export function customerSummary(customers, totalSales, pyTotalSales) {
  const top10 = [...customers].sort((a, b) => b.sales - a.sales).slice(0, 10);
  const lost = customers.filter((c) => c.pySales > 0 && c.sales <= 0);
  const lostPySales = preciseSum(lost.map((c) => c.pySales));
  return {
    top10,
    top10Share: ratio(preciseSum(top10.map((c) => c.sales)), totalSales),
    top3Share: ratio(preciseSum(top10.slice(0, 3).map((c) => c.sales)), totalSales),
    decliners: customers
      .filter((c) => c.pySales > 0)
      .sort((a, b) => a.change - b.change)
      .slice(0, 8),
    lostCount: lost.length,
    lostPySales,
    lostPyShare: ratio(lostPySales, pyTotalSales),
    activeNow: customers.filter((c) => c.sales > 0).length,
    activePy: customers.filter((c) => c.pySales > 0).length,
  };
}

/** Region with the most sales for each customer in the given months (customers sit in one region per year). */
export function primaryRegion(rows, months, region) {
  const inWindow = new Set(months);
  const keep = inRegion(region);
  const salesByCustomerRegion = new Map(); // customer_id -> Map(region -> sales)
  for (const r of rows) {
    if (!inWindow.has(r.period) || !keep(r)) continue;
    const byRegion = salesByCustomerRegion.get(r.customer_id) || new Map();
    byRegion.set(r.region, (byRegion.get(r.region) || 0) + r.sales);
    salesByCustomerRegion.set(r.customer_id, byRegion);
  }
  return new Map(
    [...salesByCustomerRegion].map(([id, byRegion]) => [
      id,
      [...byRegion].reduce((best, cur) => (cur[1] > best[1] ? cur : best))[0],
    ]),
  );
}

/** Receivables totals by ageing bucket and the accounts most overdue. Undated snapshot, company-wide. */
export function receivablesSummary(arAccounts) {
  const sum = (field) => preciseSum(arAccounts.map((r) => r[field]));
  const overdue31 = (r) => r.d31_60 + r.d60_plus;
  const open = sum("open");
  const overdue31Total = sum("d31_60") + sum("d60_plus");
  return {
    open,
    current: sum("current"),
    d1_30: sum("d1_30"),
    d31_60: sum("d31_60"),
    d60_plus: sum("d60_plus"),
    overdue31: overdue31Total,
    overdue31Share: ratio(overdue31Total, open),
    mostOverdue: [...arAccounts].sort((a, b) => overdue31(b) - overdue31(a)).slice(0, 5),
  };
}

/** Bands used to group the many narrow stock-turn classes into a few readable ones. */
const TURN_BANDS = [
  ["Under 3", 0, 3],
  ["3–6", 3, 6],
  ["6–12", 6, 12],
  ["12–24", 12, 24],
  ["24–48", 24, 48],
  ["48+", 48, Infinity],
];

/** Inventory value, slow-mover value, and value by readable stock-turn band (totals unchanged). */
export function inventorySummary(inventoryByClass) {
  const total = preciseSum(inventoryByClass.map((r) => r.stock_value));
  const slow = preciseSum(
    inventoryByClass
      .filter((r) => r.turns_floor !== null && r.turns_floor < SLOW_MOVER_MAX_TURNS)
      .map((r) => r.stock_value),
  );
  const bands = TURN_BANDS.map(([band]) => ({ band, stock_value: 0, items: 0 }));
  const unclassified = { band: "Unclassified", stock_value: 0, items: 0 };
  for (const r of inventoryByClass) {
    const i =
      r.turns_floor === null ? -1 : TURN_BANDS.findIndex(([, lo, hi]) => r.turns_floor >= lo && r.turns_floor < hi);
    const target = i < 0 ? unclassified : bands[i];
    target.stock_value += r.stock_value;
    target.items += r.items;
  }
  return {
    total,
    slow,
    slowShare: ratio(slow, total),
    bands: (unclassified.items ? [...bands, unclassified] : bands).map((b) => ({
      ...b,
      share: ratio(b.stock_value, total),
    })),
  };
}

/** Open order book: reported total, each layer, and the flagged vs unflagged split. */
export function openOrderSummary(data, region) {
  const rows = data.open_orders_layers.filter(inRegion(region));
  const of = (pred) => preciseSum(rows.filter(pred).map((r) => r.amount));
  const total = of(() => true);
  const layers = OPEN_LAYERS.map((l) => {
    const amount = of((r) => r.layer === l.key);
    return { ...l, amount, share: ratio(amount, total) };
  });
  const flaggedKeys = new Set(OPEN_LAYERS.filter((l) => l.flagged).map((l) => l.key));
  const flagged = of((r) => flaggedKeys.has(r.layer));
  const amountOf = (key) => layers.find((l) => l.key === key).amount;
  return {
    total,
    layers,
    flagged,
    flaggedShare: ratio(flagged, total),
    unflagged: total - flagged,
    stale: amountOf("stale"),
    recent: amountOf("recent"),
    duplicateOrOversized: amountOf("duplicate") + amountOf("oversized"),
    lapsed: amountOf("lapsed"),
  };
}

/**
 * Months in the window whose invoice lines repeat an earlier month line for line
 * (flagged by the pipeline, check V13; see etl/month_copies.py).
 */
export function copiedMonths(data, months) {
  const set = new Set(months);
  return data.month_copies.filter((r) => r.is_copy && set.has(r.period));
}

/** Copy check for every month, keyed by period (for labelling the month picker). */
export function monthCopyIndex(data) {
  return new Map(data.month_copies.map((r) => [r.period, r]));
}

/**
 * Customers grouped by their sales rep, with the change vs prior year.
 * Each customer also carries its last month with sales (over all months, all regions),
 * so customers who stopped buying are visible. Reps are sorted worst change first.
 */
export function salesRepBreakdown(data, win, region, { channel = ALL, productGroup = ALL } = {}) {
  const dim = new Map(data.customers.map((c) => [c.customer_id, c]));
  // Product group needs the lazily loaded product x customer file; without it the panel cannot filter by group.
  const source =
    productGroup === ALL
      ? data.customer_month
      : data.product_customer_month.filter((r) => r.product_group === productGroup);
  const inChannel = (id) => channel === ALL || dim.get(id)?.segment === channel;
  const mainGroup = data.product_customer_month ? mainProductGroups(data.product_customer_month, win, region) : null;
  const lastSale = new Map();
  for (const r of data.customer_month) {
    if (r.sales > 0 && (lastSale.get(r.customer_id) ?? "") < r.period) lastSale.set(r.customer_id, r.period);
  }
  const inWindow = new Set([...win.cur, ...win.py]);
  const regionsOfCustomer = new Map();
  for (const r of source) {
    if (!inWindow.has(r.period) || !inRegion(region)(r)) continue;
    const set = regionsOfCustomer.get(r.customer_id) || new Set();
    set.add(r.region);
    regionsOfCustomer.set(r.customer_id, set);
  }
  const reps = new Map();
  for (const c of compareBy(source, win, (r) => r.customer_id, region)) {
    if ((c.sales === 0 && c.pySales === 0) || !inChannel(c.key)) continue;
    const rep = dim.get(c.key)?.sales_rep ?? "Unmapped";
    const o = reps.get(rep) || { rep, customers: [], regions: new Set() };
    const regions = regionsOfCustomer.get(c.key) ?? new Set();
    regions.forEach((x) => o.regions.add(x));
    o.customers.push({
      ...c,
      name: dim.get(c.key)?.name ?? c.key,
      channel: dim.get(c.key)?.segment ?? "Unmapped",
      mainGroup: mainGroup?.get(c.key) ?? null,
      regions: [...regions].sort(),
      lastSale: lastSale.get(c.key) ?? null,
      stopped: c.pySales > 0 && c.sales <= 0,
    });
    reps.set(rep, o);
  }
  return [...reps.values()]
    .map((o) => {
      const sales = preciseSum(o.customers.map((c) => c.sales));
      const pySales = preciseSum(o.customers.map((c) => c.pySales));
      const stopped = o.customers.filter((c) => c.stopped);
      return {
        rep: o.rep,
        regions: [...o.regions].sort(),
        customers: o.customers.sort((a, b) => a.change - b.change),
        sales,
        pySales,
        change: sales - pySales,
        changePct: growth(sales, pySales),
        active: o.customers.filter((c) => c.sales > 0).length,
        activePy: o.customers.filter((c) => c.pySales > 0).length,
        stoppedCount: stopped.length,
        stoppedPySales: preciseSum(stopped.map((c) => c.pySales)),
      };
    })
    .sort((a, b) => a.change - b.change);
}

/** Each customer's largest product group by sales in the window (current period, else prior year). */
export function mainProductGroups(rows, win, region) {
  const cur = new Set(win.cur);
  const py = new Set(win.py);
  const best = new Map(); // customer -> { cur: Map(group -> sales), py: Map }
  for (const r of rows) {
    const bucket = cur.has(r.period) ? "cur" : py.has(r.period) ? "py" : null;
    if (!bucket || !inRegion(region)(r)) continue;
    const o = best.get(r.customer_id) || { cur: new Map(), py: new Map() };
    o[bucket].set(r.product_group, (o[bucket].get(r.product_group) || 0) + r.sales);
    best.set(r.customer_id, o);
  }
  const top = (m) => [...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return new Map([...best].map(([id, o]) => [id, top(o.cur) ?? top(o.py)]));
}

/** The n biggest contributors to a total change, in its direction, plus everything else as one row. */
function topContributors(rows, totalChange, n) {
  const sign = totalChange < 0 ? 1 : -1; // declines: most negative first; growth: most positive first
  const sorted = [...rows].sort((a, b) => sign * (a.change - b.change));
  const top = sorted.slice(0, n);
  const rest = sorted.slice(n);
  const sum = (f) => preciseSum(rest.map(f));
  const other = rest.length
    ? { count: rest.length, sales: sum((r) => r.sales), pySales: sum((r) => r.pySales), change: sum((r) => r.change) }
    : null;
  return { top, other };
}

/**
 * What drove a product group's change vs prior year: the customers and items behind it.
 * Uses the lazily loaded drill-down files; ``reconciles`` proves they add back to product_month.
 */
export function productDrivers(data, win, region, group, n = 5) {
  const dim = new Map(data.customers.map((c) => [c.customer_id, c]));
  const itemDim = new Map(data.items.map((i) => [i.item_key, i]));
  const headline = compareBy(data.product_month, win, (r) => r.product_group, region).find((r) => r.key === group);
  if (!headline) return null;
  const custSource = data.product_customer_month.filter((r) => r.product_group === group);
  const itemSource = data.product_item_month.filter((r) => itemDim.get(r.item_key)?.product_group === group);
  const custRows = compareBy(custSource, win, (r) => r.customer_id, region).map((c) => ({
    ...c,
    name: dim.get(c.key)?.name ?? c.key,
    rep: dim.get(c.key)?.sales_rep,
    channel: dim.get(c.key)?.segment,
  }));
  const itemRows = compareBy(itemSource, win, (r) => r.item_key, region).map((i) => ({
    ...i,
    name: itemDim.get(i.key)?.item ?? i.key,
  }));
  // Each published row is rounded to cents, so allow half a cent per row (as in reconcileView).
  const inWindow = new Set([...win.cur, ...win.py]);
  const rowsIn = (rows) => rows.filter((r) => inWindow.has(r.period)).length;
  const tol = Math.max(0.2, (rowsIn(custSource) + rowsIn(itemSource) + rowsIn(data.product_month)) * 0.005);
  const custTotal = preciseSum(custRows.map((c) => c.change));
  const itemTotal = preciseSum(itemRows.map((i) => i.change));
  return {
    group,
    ...headline,
    customers: topContributors(custRows, headline.change, n),
    items: topContributors(itemRows, headline.change, n),
    reconciles: Math.abs(custTotal - headline.change) <= tol && Math.abs(itemTotal - headline.change) <= tol,
    differences: { customers: custTotal - headline.change, items: itemTotal - headline.change },
  };
}

/**
 * Product group sales in one month vs the month before, largest absolute change first.
 * Always month on month for the selected reporting month, whatever the YTD / Month toggle says.
 * ``hasPrevious`` is false when the month before is outside the data (no comparison possible).
 */
export function productMonthOnMonth(data, period, region) {
  const previous = shiftMonths(period, -1);
  const hasPrevious = data.calendar.some((c) => c.period === previous && c.has_actuals);
  const rows = compareBy(data.product_month, { cur: [period], py: [previous] }, (r) => r.product_group, region)
    .map((r) => ({ ...r, prevSales: r.pySales }))
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return { period, previous, hasPrevious, rows, top: hasPrevious ? (rows[0] ?? null) : null };
}

/**
 * View-level reconciliation (front-end DQ check, run on every filter change):
 * the KPI tiles and every breakdown panel must show the same totals.
 */
export function reconcileView(data, win, region) {
  const tol = 0.01 * 20; // breakdown files are rounded to cents per row; allow for that
  const months = win.cur;
  const sales = total(data.region_month, months, "sales", region);
  const margin = total(data.region_month, months, "margin", region);
  const opex = total(data.expense_month, months, "actual", region);
  const tolFor = (rows) => Math.max(tol, rows * 0.005);
  const nRows = (rows) => rows.filter((r) => months.includes(r.period)).length;
  const checks = [
    [
      "Product breakdown sales = KPI sales",
      total(data.product_month, months, "sales", region),
      sales,
      tolFor(nRows(data.product_month)),
    ],
    [
      "Channel breakdown sales = KPI sales",
      total(data.channel_month, months, "sales", region),
      sales,
      tolFor(nRows(data.channel_month)),
    ],
    [
      "Customer breakdown sales = KPI sales",
      total(data.customer_month, months, "sales", region),
      sales,
      tolFor(nRows(data.customer_month)),
    ],
    [
      "Product breakdown margin = KPI margin",
      total(data.product_month, months, "margin", region),
      margin,
      tolFor(nRows(data.product_month)),
    ],
    [
      "Region table sales = KPI sales",
      preciseSum(
        regionTable(data, win)
          .filter(inRegion(region))
          .map((r) => r.sales),
      ),
      sales,
      tol,
    ],
  ];
  checks.push([
    "Sales rep breakdown sales = KPI sales",
    preciseSum(salesRepBreakdown(data, win, region).map((r) => r.sales)),
    sales,
    tolFor(nRows(data.customer_month)),
  ]);
  // Open order book: the layer breakdown must equal the open orders in region_month (all order months).
  const openLayers = data.open_orders_layers.filter(inRegion(region));
  checks.push([
    "Open order layers = open orders by region and month",
    preciseSum(openLayers.map((r) => r.amount)),
    preciseSum(data.region_month.filter(inRegion(region)).map((r) => r.open_orders)),
    tolFor(openLayers.length),
  ]);
  // The region split must add back to the total for the selection (no region lost or counted twice).
  const regions = [...new Set(data.region_month.filter(inRegion(region)).map((r) => r.region))];
  checks.push([
    "Region split of sales adds up to KPI sales",
    preciseSum(regions.map((r) => total(data.region_month, months, "sales", r))),
    sales,
    tol,
  ]);
  checks.push([
    "Region split of opex adds up to KPI opex",
    preciseSum(regions.map((r) => total(data.expense_month, months, "actual", r))),
    opex,
    tol,
  ]);
  checks.push([
    "Region split of product sales adds up to KPI sales",
    preciseSum(regions.map((r) => total(data.product_month, months, "sales", r))),
    sales,
    tolFor(nRows(data.product_month)),
  ]);
  if (region === ALL) {
    checks.push([
      "Expense account detail = KPI opex",
      total(data.expense_account_month, months, "actual", ALL),
      opex,
      tolFor(nRows(data.expense_account_month)),
    ]);
  }
  return checks.map(([description, shown, expected, tolerance]) => ({
    description,
    shown,
    expected,
    difference: shown - expected,
    tolerance,
    status: Math.abs(shown - expected) <= tolerance ? "PASS" : "FAIL",
  }));
}
