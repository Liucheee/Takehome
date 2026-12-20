import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { preciseSum, toRecords, verifyDataset } from "./integrity.js";
import {
  comparisonWindow,
  compareBy,
  compareBySplit,
  customerSummary,
  expenseAccounts,
  inventorySummary,
  kpis,
  latestActualPeriod,
  monthlyTrend,
  openOrderBook,
  openOrderSummary,
  openOrdersTop,
  productDrivers,
  OPEN_STATUSES,
  receivablesSummary,
  reconcileView,
  salesRepBreakdown,
  regionsOf,
  shiftMonths,
  toSelection,
  trendByRegion,
  ALL,
} from "./metrics.js";
import { regionColors, THEMES } from "../theme.js";

const entry = {
  dataset: "x",
  file: "x.json",
  rows: 2,
  sha256: "abc",
  control_totals: { sales: { total: 150, input_total: 150, tolerance: 0.01, source: "sales_amount" } },
};
const payload = {
  columns: ["k", "sales"],
  rows: [
    ["a", 100],
    ["b", 50],
  ],
};

describe("browser integrity gate", () => {
  it("passes a dataset that matches manifest and input totals", () => {
    const checks = verifyDataset(entry, payload, { sales_amount: 150 }, "abc");
    expect(checks.every((c) => c.status === "PASS")).toBe(true);
  });

  it("fails when the file was edited after the pipeline ran", () => {
    const tampered = {
      ...payload,
      rows: [
        ["a", 100],
        ["b", 60],
      ],
    };
    const failed = verifyDataset(entry, tampered, { sales_amount: 150 }, "def")
      .filter((c) => c.status === "FAIL")
      .map((c) => c.id);
    expect(failed).toEqual(["F02.x", "F04.x", "F05.x"]);
  });

  it("fails when manifest and input totals disagree", () => {
    const failed = verifyDataset(entry, payload, { sales_amount: 151 }, "abc")
      .filter((c) => c.status === "FAIL")
      .map((c) => c.id);
    expect(failed).toEqual(["F05.x"]);
  });

  it("fails on a dropped row", () => {
    const failed = verifyDataset(entry, { ...payload, rows: [["a", 100]] }, { sales_amount: 150 }, "abc").filter(
      (c) => c.status === "FAIL",
    );
    expect(failed.map((c) => c.id)).toContain("F03.x");
  });

  it("sums precisely", () => {
    expect(preciseSum([0.1, 0.2, -0.3, null, NaN])).toBeCloseTo(0, 12);
  });
});

// Runs against the real pipeline output when it exists.
const DIR = new URL("../../public/data/", import.meta.url);
const haveData = existsSync(new URL("manifest.json", DIR));

describe.skipIf(!haveData)("published pipeline output", () => {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", DIR), "utf8"));

  it("every dataset the dashboard code reads (data.<name>) is published", () => {
    // Catches a dataset renamed in the pipeline but not in the components, which would
    // otherwise only show up in the browser as a blocked dashboard.
    const src = new URL("../", import.meta.url);
    const files = [
      "App.jsx",
      "data/metrics.js",
      ...readdirSync(new URL("components/", src)).map((f) => `components/${f}`),
    ];
    const used = new Set();
    for (const f of files) {
      for (const m of readFileSync(new URL(f, src), "utf8").matchAll(/\bdata\.([a-z][a-z0-9_]*)\b/g)) {
        if (m[1].includes("_") || m[1] === "calendar" || m[1] === "customers" || m[1] === "items") used.add(m[1]);
      }
    }
    const published = new Set(manifest.datasets.map((d) => d.dataset ?? d.file.replace(/\.json$/, "")));
    expect([...used].filter((name) => !published.has(name))).toEqual([]);
    expect(used.size).toBeGreaterThanOrEqual(15); // guards against the scan silently matching nothing
  });
  const data = {};
  for (const d of manifest.datasets) {
    const buf = readFileSync(new URL(d.file, DIR));
    const sha = createHash("sha256").update(buf).digest("hex");
    const p = JSON.parse(buf.toString("utf8"));
    const checks = verifyDataset(d, p, manifest.input_control_totals, sha);
    it(`${d.file} passes every browser check`, () => {
      expect(checks.filter((c) => c.status !== "PASS")).toEqual([]);
    });
    data[d.dataset] = toRecords(p);
  }

  it("KPI sales for all actual months equal the input total", () => {
    const months = data.calendar.map((c) => c.period);
    const k = kpis(data, { cur: months, py: [] }, ALL);
    expect(Math.abs(k.sales - manifest.input_control_totals.sales_amount)).toBeLessThan(1);
    expect(Math.abs(k.budget - manifest.input_control_totals.budget_amount)).toBeLessThan(1);
  });

  it("every view reconciles for every month, mode and region", () => {
    const regions = [ALL, ...new Set(data.region_month.map((r) => r.region))];
    for (const c of data.calendar) {
      for (const mode of ["ytd", "month"]) {
        const win = comparisonWindow(data.calendar, c.period, mode);
        for (const region of regions) {
          const bad = reconcileView(data, win, region).filter((x) => x.status !== "PASS");
          expect(bad, `${c.period} ${mode} ${region}`).toEqual([]);
        }
      }
    }
  });

  const allRegions = [...new Set(data.region_month.map((r) => r.region))].sort();
  const win = comparisonWindow(data.calendar, "2012-05", "ytd");

  it("multi-region selections reconcile (every pair of regions, and all-but-one)", () => {
    const selections = [];
    for (let i = 0; i < allRegions.length; i++) {
      for (let j = i + 1; j < allRegions.length; j++) selections.push([allRegions[i], allRegions[j]]);
      selections.push(allRegions.filter((_, x) => x !== i));
    }
    for (const sel of selections) {
      const bad = reconcileView(data, win, sel).filter((x) => x.status !== "PASS");
      expect(bad, sel.join("+")).toEqual([]);
    }
  });

  it("split by region: each product's regional changes add up to its total change", () => {
    const rows = compareBySplit(data.product_month, win, (r) => r.product_group, allRegions);
    for (const r of rows) {
      const parts = allRegions.reduce((s, reg) => s + (r[reg] ?? 0), 0);
      expect(Math.abs(parts - r.change), r.key).toBeLessThan(0.05);
      const sales = allRegions.reduce((s, reg) => s + (r[`sales:${reg}`] ?? 0), 0);
      expect(Math.abs(sales - r.sales), r.key).toBeLessThan(0.05);
    }
  });

  it("open-order stacks (by region and by status) add up to each month's total", () => {
    for (const r of openOrderBook(data, ALL)) {
      const parts = allRegions.reduce((s, reg) => s + (r[reg] ?? 0), 0);
      expect(Math.abs(parts - r.amount), r.period).toBeLessThan(0.01);
      const statuses = OPEN_STATUSES.reduce((s, st) => s + (r[st.key] ?? 0), 0);
      expect(Math.abs(statuses - r.amount), r.period).toBeLessThan(0.01);
    }
  });

  it("split by region: small-multiple trends add up to the combined trend", () => {
    const totalTrend = monthlyTrend(data, ALL, data.calendar);
    const split = trendByRegion(data, allRegions, data.calendar);
    totalTrend.forEach((row, i) => {
      const budget = split.reduce((s, x) => s + x.rows[i].budget, 0);
      expect(Math.abs(budget - row.budget), row.period).toBeLessThan(0.01);
      if (row.actual !== null) {
        const actual = split.reduce((s, x) => s + (x.rows[i].actual ?? 0), 0);
        expect(Math.abs(actual - row.actual), row.period).toBeLessThan(0.05);
      }
    });
  });

  it("monthly trend filters: channels and product groups each add back to the unfiltered trend", () => {
    const base = monthlyTrend(data, ALL, data.calendar);
    const channels = [...new Set(data.customers.map((c) => c.segment))];
    const groups = [...new Set(data.product_month.map((r) => r.product_group))];
    for (const [key, values] of [
      ["channel", channels],
      ["productGroup", groups],
    ]) {
      const series = values.map((v) => monthlyTrend(data, ALL, data.calendar, { [key]: v }));
      base.forEach((row, i) => {
        if (row.actual === null) return expect(series.every((x) => x[i].actual === null)).toBe(true);
        const parts = series.reduce((s, x) => s + x[i].actual, 0);
        expect(Math.abs(parts - row.actual), `${key} ${row.period}`).toBeLessThan(0.5);
      });
      expect(series.every((x) => x.every((r) => r.budget === null && r.vsBudget === null))).toBe(true);
    }
    // channel AND product group (from the customer-level file) splits a product group across channels
    const g = "Alcoholic Beverages";
    const byGroup = monthlyTrend(data, ["Europe"], data.calendar, { productGroup: g });
    const both = channels.map((c) => monthlyTrend(data, ["Europe"], data.calendar, { channel: c, productGroup: g }));
    byGroup.forEach((row, i) => {
      if (row.actual === null) return;
      expect(Math.abs(both.reduce((s, x) => s + x[i].actual, 0) - row.actual), row.period).toBeLessThan(0.5);
    });
    // prior year = the same month a year earlier
    const may = byGroup.find((r) => r.period === "2012-05");
    expect(may.py).toBe(byGroup.find((r) => r.period === "2011-05").actual);
    // without the lazy file, channel + product group cannot be built yet
    const { product_customer_month: _omit, ...eagerOnly } = data;
    expect(monthlyTrend(eagerOnly, ALL, data.calendar, { channel: channels[0], productGroup: g })).toBeNull();
  });

  it("selection helpers: all ticked = ALL; colour assignment ignores the filter", () => {
    expect(toSelection(allRegions, allRegions)).toBe(ALL);
    expect(toSelection(["Asia"], allRegions)).toEqual(["Asia"]);
    expect(regionsOf(["Pacific", "Africa"], allRegions)).toEqual(["Africa", "Pacific"]);
    const a = regionColors(THEMES.light, allRegions);
    const b = regionColors(THEMES.light, [...allRegions].reverse());
    expect(a).toEqual(b);
  });

  it("defaults to the latest month with actuals", () => {
    expect(latestActualPeriod(data.calendar, data.region_month)).toBe("2012-05");
  });

  // The panel summaries replaced arithmetic that used to sit in App.jsx; each is
  // checked against a plain re-statement of the old inline formula.
  const sum = (xs) => xs.reduce((s, x) => s + x, 0);

  it("receivablesSummary matches summing the AR accounts directly", () => {
    const ar = receivablesSummary(data.ar_accounts);
    expect(ar.open).toBeCloseTo(sum(data.ar_accounts.map((r) => r.open)), 6);
    expect(ar.overdue31).toBeCloseTo(sum(data.ar_accounts.map((r) => r.d31_60 + r.d60_plus)), 6);
    expect(ar.mostOverdue).toHaveLength(5);
    // The table's columns (0–30, 31–60, 60+) must add across to the open balance, in total and per customer.
    expect(ar.current + ar.d1_30 + ar.d31_60 + ar.d60_plus).toBeCloseTo(ar.open, 2);
    for (const r of ar.mostOverdue) expect(r.current + r.d1_30 + r.d31_60 + r.d60_plus).toBeCloseTo(r.open, 2);
    // Credit note figures: credits are negative and never exceed the gross overdue amount they offset.
    expect(ar.credits31).toBeLessThanOrEqual(0);
    expect(ar.creditAccounts).toBeLessThanOrEqual(ar.accounts);
    expect(ar.overdue31 - ar.credits31).toBeCloseTo(
      sum(data.ar_accounts.flatMap((r) => [r.d31_60, r.d60_plus]).filter((v) => v > 0)),
      2,
    );
  });

  it("inventorySummary: bands keep the total; slow = under 3 turns", () => {
    const rows = data.inventory_by_band;
    const inv = inventorySummary(rows);
    expect(inv.total).toBeCloseTo(sum(rows.map((r) => r.stock_value)), 6);
    expect(Math.abs(inv.total - manifest.input_control_totals.inventory_stock_value)).toBeLessThan(1);
    expect(sum(inv.bands.map((b) => b.stock_value))).toBeCloseTo(inv.total, 6);
    expect(sum(inv.bands.map((b) => b.items))).toBe(sum(rows.map((r) => r.items)));
    const slowBands = ["Under 1", "1–2", "2–3"];
    expect(inv.slow).toBeCloseTo(sum(rows.filter((r) => slowBands.includes(r.band)).map((r) => r.stock_value)), 6);
    expect(inv.slow).toBeCloseTo(sum(rows.map((r) => r.slow_value)), 6);
    // Slow movers are ranked by value beyond 12 months, come from the slow bands, and never exceed their stock value.
    const movers = data.inventory_slow_movers;
    for (let i = 1; i < movers.length; i++)
      expect(movers[i - 1].value_beyond_12m).toBeGreaterThanOrEqual(movers[i].value_beyond_12m);
    for (const m of movers) {
      expect(slowBands).toContain(m.band);
      expect(m.value_beyond_12m).toBeLessThanOrEqual(m.stock_value + 0.01);
    }
  });

  it("openOrderSummary: statuses add up to the reported total, which equals the input total", () => {
    const open = openOrderSummary(data, ALL);
    expect(Math.abs(open.total - manifest.input_control_totals.open_order_amount)).toBeLessThan(1);
    // The chart, the status table and the attention item all use these four exclusive parts.
    expect(sum(open.statuses.map((st) => st.amount))).toBeCloseTo(open.total, 6);
    expect(open.old + open.recentActive + open.statuses.find((st) => st.key === "recent_lapsed").amount).toBeCloseTo(
      open.total,
      6,
    );
    expect(open.lapsedCustomers).toBeCloseTo(
      sum(data.open_orders_layers.map((r) => r.old_lapsed_amount + r.recent_lapsed_amount)),
      6,
    );
    // Largest orders get a plain-language status, never the internal flag names.
    for (const r of openOrdersTop(data, ALL))
      expect(r.status).toMatch(/^(Recent|\d\+ months old), (active customer|customer not buying)$/);
    for (const region of allRegions) {
      const book = openOrderBook(data, region);
      expect(openOrderSummary(data, region).total).toBeCloseTo(sum(book.map((r) => r.amount)), 6);
    }
    expect(shiftMonths("2012-05", -6)).toBe("2011-11");
    expect(shiftMonths("2012-01", -1)).toBe("2011-12");
  });

  it("openOrdersTop: largest first, only the selected regions", () => {
    const top = openOrdersTop(data, ["Asia", "Europe"]);
    expect(top.length).toBeLessThanOrEqual(10);
    expect(top.every((r) => r.region === "Asia" || r.region === "Europe")).toBe(true);
    top.slice(1).forEach((r, i) => expect(r.amount).toBeLessThanOrEqual(top[i].amount));
    expect(top.every((r) => r.flagged_amount <= r.amount + 0.005)).toBe(true);
  });

  it("salesRepBreakdown: reps add up to KPI sales and each rep to its customers", () => {
    for (const sel of [ALL, ["Europe"], ["Americas", "Asia"]]) {
      const reps = salesRepBreakdown(data, win, sel);
      const k = kpis(data, win, sel);
      expect(Math.abs(sum(reps.map((r) => r.sales)) - k.sales)).toBeLessThan(0.5);
      expect(Math.abs(sum(reps.map((r) => r.pySales)) - k.pySales)).toBeLessThan(0.5);
      for (const r of reps) {
        expect(r.sales).toBeCloseTo(sum(r.customers.map((c) => c.sales)), 6);
        expect(r.stoppedCount).toBe(r.customers.filter((c) => c.pySales > 0 && c.sales <= 0).length);
      }
      reps.slice(1).forEach((r, i) => expect(r.change).toBeGreaterThanOrEqual(reps[i].change));
    }
    const karl = salesRepBreakdown(data, win, ALL).find((r) => r.rep === "Karl Anderson");
    expect(karl.sales).toBe(0);
    expect(karl.customers.find((c) => c.name === "Paracel").lastSale).toBe("2011-10");
  });

  it("productDrivers: Alcoholic Beverages decline is J. S. Lee Associates buying Walrus White Zinfandel", () => {
    const d = productDrivers(data, win, ALL, "Alcoholic Beverages");
    expect(d.reconciles).toBe(true);
    expect(d.customers.top[0].name).toBe("J. S. Lee Associates");
    expect(d.items.top[0].name).toBe("Walrus White Zinfandel Wine");
    const parts = (x) => sum(x.top.map((r) => r.change)) + (x.other?.change ?? 0);
    expect(Math.abs(parts(d.customers) - d.change)).toBeLessThan(0.5);
    expect(Math.abs(parts(d.items) - d.change)).toBeLessThan(0.5);
    // every product group, every region: the drill-down adds back to product_month
    const groups = [...new Set(data.product_month.map((r) => r.product_group))];
    for (const region of [ALL, ...allRegions]) {
      for (const g of groups) {
        const x = productDrivers(data, win, region, g);
        if (x) expect(x.reconciles, `${g} ${region}`).toBe(true);
      }
    }
  });

  it("salesRepBreakdown filters: channel matches channel_month, product group matches product_month", () => {
    const seg = "Bottle Shops";
    const byChannel = salesRepBreakdown(data, win, ALL, { channel: seg });
    const channelSales = sum(
      data.channel_month.filter((r) => r.segment === seg && win.cur.includes(r.period)).map((r) => r.sales),
    );
    expect(Math.abs(sum(byChannel.map((r) => r.sales)) - channelSales)).toBeLessThan(0.5);
    const g = "Alcoholic Beverages";
    const byGroup = salesRepBreakdown(data, win, ALL, { productGroup: g });
    const groupSales = sum(
      data.product_month.filter((r) => r.product_group === g && win.cur.includes(r.period)).map((r) => r.sales),
    );
    expect(Math.abs(sum(byGroup.map((r) => r.sales)) - groupSales)).toBeLessThan(0.5);
    expect(byGroup.flatMap((r) => r.customers).every((c) => c.mainGroup !== undefined)).toBe(true);
  });

  it("detailed drill-down files are lazy; everything else loads up front", () => {
    const lazy = manifest.datasets
      .filter((d) => d.lazy)
      .map((d) => d.dataset)
      .sort();
    expect(lazy).toEqual(["product_customer_month", "product_item_month"]);
  });

  it("month overspend: the largest account variance in one month, as the tile shows it", () => {
    const rows = expenseAccounts(data, { cur: ["2012-05"], py: [] });
    const month = data.expense_account_month.filter((r) => r.period === "2012-05");
    const variance = (r) => r.actual - r.budget;
    const max = Math.max(...month.map(variance));
    expect(rows[0].variance).toBeCloseTo(max, 6);
    expect(sum(rows.map((r) => r.variance))).toBeCloseTo(sum(month.map(variance)), 6);
  });

  it("customerSummary: top 10, lost customers and decliners", () => {
    const customers = compareBy(data.customer_month, win, (r) => r.customer_id, ALL);
    const k = kpis(data, win, ALL);
    const c = customerSummary(customers, k.sales, k.pySales);
    const top10 = [...customers].sort((a, b) => b.sales - a.sales).slice(0, 10);
    expect(c.top10.map((x) => x.key)).toEqual(top10.map((x) => x.key));
    expect(c.top3Share).toBeCloseTo(sum(top10.slice(0, 3).map((x) => x.sales)) / k.sales, 9);
    const lost = customers.filter((x) => x.pySales > 0 && x.sales <= 0);
    expect(c.lostCount).toBe(lost.length);
    expect(c.lostPySales).toBeCloseTo(sum(lost.map((x) => x.pySales)), 6);
    expect(c.decliners.every((x, i, a) => i === 0 || a[i - 1].change <= x.change)).toBe(true);
  });

  it("kpis: gross margin change is null, not the margin itself, when prior year is missing", () => {
    const k = kpis(data, { cur: ["2010-01"], py: [] }, ALL);
    expect(k.pyGmPct).toBeNull();
    expect(k.gmChange).toBeNull();
  });
});
