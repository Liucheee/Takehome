/**
 * Pure functions turning the verified, pre-aggregated datasets into the
 * numbers on screen.  No component does arithmetic of its own, so every figure
 * can be traced back to one function here.
 */
import { preciseSum } from "./integrity.js";

export const ALL = "All regions";

/** Latest month that has actuals (HistoryFlag = 1 AND sales recorded). Not a confirmed close. */
export function latestActualPeriod(calendar, regionMonth) {
  const withSales = new Set(regionMonth.filter((r) => r.lines > 0).map((r) => r.period));
  const candidates = calendar.filter((c) => c.has_actuals && withSales.has(c.period)).map((c) => c.period);
  return candidates.sort().at(-1);
}

export function actualPeriods(calendar, regionMonth) {
  const withSales = new Set(regionMonth.filter((r) => r.lines > 0).map((r) => r.period));
  return calendar
    .filter((c) => c.has_actuals && withSales.has(c.period))
    .map((c) => c.period)
    .sort();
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

export const pct = (a, b) => (b ? a / b - 1 : null);
export const ratio = (a, b) => (b ? a / b : null);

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
  return {
    sales,
    pySales,
    budget,
    salesVsBudget: pct(sales, budget),
    salesVsPy: pct(sales, pySales),
    margin,
    pyMargin,
    gmPct: ratio(margin, sales),
    pyGmPct: ratio(pyMargin, pySales),
    opex,
    opexBudget,
    pyOpex,
    opexVsBudget: pct(opex, opexBudget),
    contribution: margin - opex,
    pyContribution: pyMargin - pyOpex,
    budgetGap: sales - budget,
  };
}

export function monthlyTrend(data, region, calendar) {
  const byPeriod = new Map();
  for (const r of data.region_month) {
    if (!inRegion(region)(r)) continue;
    const o = byPeriod.get(r.period) || { period: r.period, sales: [], budget: [], lines: 0 };
    o.sales.push(r.sales);
    o.budget.push(r.budget);
    o.lines += r.lines;
    byPeriod.set(r.period, o);
  }
  const cal = new Map(calendar.map((c) => [c.period, c]));
  return [...byPeriod.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((o) => ({
      period: o.period,
      label: `${cal.get(o.period).month_label} ${String(cal.get(o.period).fiscal_year).slice(2)}`,
      actual: o.lines > 0 ? preciseSum(o.sales) : null, // no actuals -> gap, not zero
      budget: preciseSum(o.budget),
    }));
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
      changePct: pct(c.sales, p.sales),
      margin: c.margin,
      gmPct: ratio(c.margin, c.sales),
      pyGmPct: ratio(p.margin, p.sales),
    };
  });
}

export function expenseByGroup(data, win, region) {
  const fields = ["actual", "budget"];
  const cur = groupTotals(data.expense_month, win.cur, (r) => r.account_group, fields, region);
  const py = groupTotals(data.expense_month, win.py, (r) => r.account_group, ["actual"], region);
  return [...cur]
    .map(([group, v]) => ({
      group,
      actual: v.actual,
      budget: v.budget,
      variance: v.actual - v.budget,
      variancePct: pct(v.actual, v.budget),
      pyActual: py.get(group)?.actual ?? 0,
    }))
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
        variancePct: pct(v.actual, v.budget),
      };
    })
    .sort((a, b) => b.variance - a.variance);
}

/** Open order amount by order month; each row also carries one field per region (for the split view). */
export function openOrderBook(data, region) {
  const rows = data.region_month.filter((r) => inRegion(region)(r) && r.open_lines > 0);
  const byPeriod = new Map();
  rows.forEach((r) => {
    const o = byPeriod.get(r.period) || { period: r.period, amount: 0 };
    o.amount += r.open_orders;
    o[r.region] = (o[r.region] || 0) + r.open_orders;
    byPeriod.set(r.period, o);
  });
  return [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
}

/* ------------------------------------------------------------------ region split */

/** One monthly sales-vs-budget series per region (small multiples). */
export function trendByRegion(data, regions, calendar) {
  return regions.map((region) => ({ region, rows: monthlyTrend(data, region, calendar) }));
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

/** Expense group actuals split by region. */
export function expenseByGroupSplit(data, win, regions) {
  const total = expenseByGroup(data, win, regions);
  return total.map((g) => {
    const o = { ...g };
    for (const region of regions) {
      o[region] = expenseByGroup(data, win, region).find((x) => x.group === g.group)?.actual ?? 0;
    }
    return o;
  });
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
