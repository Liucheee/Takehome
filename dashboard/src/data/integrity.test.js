import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { preciseSum, toRecords, verifyDataset } from "./integrity.js";
import { comparisonWindow, kpis, latestActualPeriod, reconcileView, ALL } from "./metrics.js";

const entry = {
  dataset: "x", file: "x.json", rows: 2, sha256: "abc",
  control_totals: { sales: { total: 150, input_total: 150, tolerance: 0.01, source: "sales_amount" } },
};
const payload = { columns: ["k", "sales"], rows: [["a", 100], ["b", 50]] };

describe("browser integrity gate", () => {
  it("passes a dataset that matches manifest and input totals", () => {
    const checks = verifyDataset(entry, payload, { sales_amount: 150 }, "abc");
    expect(checks.every((c) => c.status === "PASS")).toBe(true);
  });

  it("fails when the file was edited after the pipeline ran", () => {
    const tampered = { ...payload, rows: [["a", 100], ["b", 60]] };
    const failed = verifyDataset(entry, tampered, { sales_amount: 150 }, "def").filter((c) => c.status === "FAIL").map((c) => c.id);
    expect(failed).toEqual(["F02.x", "F04.x", "F05.x"]);
  });

  it("fails when manifest and input totals disagree", () => {
    const failed = verifyDataset(entry, payload, { sales_amount: 151 }, "abc").filter((c) => c.status === "FAIL").map((c) => c.id);
    expect(failed).toEqual(["F05.x"]);
  });

  it("fails on a dropped row", () => {
    const failed = verifyDataset(entry, { ...payload, rows: [["a", 100]] }, { sales_amount: 150 }, "abc").filter((c) => c.status === "FAIL");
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

  it("defaults to the latest month with actuals", () => {
    expect(latestActualPeriod(data.calendar, data.region_month)).toBe("2012-05");
  });
});
