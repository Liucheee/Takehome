import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { preciseSum, toRecords, verifyDataset } from "./integrity.js";
import {
  comparisonWindow,
  compareBySplit,
  kpis,
  latestActualPeriod,
  monthlyTrend,
  openOrderBook,
  reconcileView,
  regionsOf,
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

  it("split by region: open-order stacks add up to each month's total", () => {
    for (const r of openOrderBook(data, ALL)) {
      const parts = allRegions.reduce((s, reg) => s + (r[reg] ?? 0), 0);
      expect(Math.abs(parts - r.amount), r.period).toBeLessThan(0.01);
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
});
