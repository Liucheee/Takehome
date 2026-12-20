import React, { useState } from "react";
import { full } from "../format.js";
import { Card } from "./ui.jsx";

const LABELS = {
  sales_amount: "Sales",
  sales_cost: "Cost of sales",
  sales_margin: "Gross margin",
  sales_quantity: "Sales quantity",
  sales_lines: "Invoiced lines",
  open_order_amount: "Open orders",
  open_order_lines: "Open order lines",
  budget_amount: "Sales budget",
  expense_actual: "Operating expenses actual",
  expense_budget: "Operating expenses budget",
  ar_open: "Receivables open balance",
  ar_current: "Receivables current",
  ar_1_30: "Receivables 1–30 days",
  ar_31_60: "Receivables 31–60 days",
  ar_60_plus: "Receivables 60+ days",
  inventory_stock_value: "Inventory stock value",
  inventory_stock_units: "Inventory units",
};

/** Full-screen block shown instead of the dashboard when any browser check fails. */
export function IntegrityFailure({ error }) {
  const failures = error.failures || [{ id: "F99", description: String(error), details: {} }];
  return (
    <main className="fail">
      <h1>
        <span aria-hidden="true">✕</span> Dashboard blocked: data-quality check failed
      </h1>
      <p>
        The data files did not pass verification in the browser, so no figures are shown. Re-run the pipeline (
        <code>python -m etl</code>) and reload. If the pipeline itself fails, see{" "}
        <code>output/audit/dq_report.json</code>.
      </p>
      <table className="tbl">
        <thead>
          <tr>
            <th>Check</th>
            <th>Description</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {failures.map((f) => (
            <tr key={f.id}>
              <td>
                <code>{f.id}</code>
              </td>
              <td>{f.description}</td>
              <td>
                <code>{JSON.stringify(f.details)}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}

export function DataQualityPanel({ manifest, dqReport, browserChecks, viewChecks, win }) {
  const [open, setOpen] = useState(false);
  const regionEntry = manifest.datasets.find((d) => d.dataset === "region_month");
  // Input vs output: one row per input control total, with the file(s) that reconcile to it
  const bySource = {};
  manifest.datasets.forEach((d) =>
    Object.entries(d.control_totals || {}).forEach(([col, ct]) => {
      (bySource[ct.source] ||= { input: ct.input_total, outputs: [] }).outputs.push({
        file: d.dataset,
        col,
        total: ct.total,
        tol: ct.tolerance,
      });
    }),
  );
  const pipelineWarnings = dqReport.checks.filter((c) => c.status === "WARN");
  const browserPass = browserChecks.filter((c) => c.status === "PASS").length;
  const viewFail = viewChecks.filter((c) => c.status === "FAIL").length;
  const s = dqReport.summary;
  const dedupes = dqReport.checks.filter(
    (c) =>
      c.check_id.startsWith("V03.key_unique") &&
      (c.details.exact_duplicates_dropped || 0) + (c.details.empty_duplicates_dropped || 0) > 0,
  );

  return (
    <Card
      title="Data quality and reconciliation"
      className="span-2"
      subtitle={`Pipeline run ${manifest.run_id} · ${s.PASS} pipeline checks passed, ${s.WARN} warning(s), ${s.FAIL} failed · ${browserPass} browser checks passed · view reconciliation ${viewFail ? "FAILED" : "passed"} for ${win.label}`}
      aside={
        <button className="link-btn" onClick={() => setOpen(!open)}>
          {open ? "Hide detail" : "Show detail"}
        </button>
      }
    >
      <div className="dq-grid">
        <div>
          <h3>Input totals (raw CSVs) vs published totals</h3>
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Measure</th>
                <th className="num">Input total</th>
                <th className="num">Published files</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(bySource).map(([src, v]) => {
                const worst = Math.max(...v.outputs.map((o) => Math.abs(o.total - v.input)));
                const ok = v.outputs.every((o) => Math.abs(o.total - v.input) <= o.tol);
                return (
                  <tr key={src}>
                    <td>{LABELS[src] || src}</td>
                    <td className="num">{full(v.input)}</td>
                    <td className="num" title={v.outputs.map((o) => `${o.file}.${o.col}: ${full(o.total)}`).join("\n")}>
                      {v.outputs.length} file{v.outputs.length > 1 ? "s" : ""}, max diff {worst.toFixed(2)}
                    </td>
                    <td>
                      <span className={`chip chip-${ok ? "good" : "critical"}`}>
                        <span className="chip-icon">{ok ? "✓" : "✕"}</span>
                        {ok ? "Reconciled" : "Mismatch"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div>
          <h3>Totals in this view ({win.label})</h3>
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Check</th>
                <th className="num">Difference</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {viewChecks.map((c) => (
                <tr key={c.description}>
                  <td>{c.description}</td>
                  <td className="num">{c.difference.toFixed(2)}</td>
                  <td>
                    <span className={`chip chip-${c.status === "PASS" ? "good" : "critical"}`}>
                      <span className="chip-icon">{c.status === "PASS" ? "✓" : "✕"}</span>
                      {c.status === "PASS" ? "Reconciled" : "Mismatch"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Source data issues handled</h3>
          <ul className="notes">
            {dedupes.map((c) => (
              <li key={c.check_id}>
                <b>{c.check_id.split(".").pop()}</b>: {c.details.exact_duplicates_dropped || 0} exact duplicate row(s)
                and {c.details.empty_duplicates_dropped || 0} empty duplicate row(s) removed before joining; key now
                unique.
              </li>
            ))}
            {pipelineWarnings.map((c) => (
              <li key={c.check_id}>
                <b>{c.check_id}</b>: {c.description} (
                {JSON.stringify(
                  c.details.orphan_value !== undefined
                    ? { orphan_rows: c.details.orphan_rows, value_affected: c.details.orphan_value }
                    : c.details,
                )}
                )
              </li>
            ))}
            <li>
              {regionEntry &&
                `${manifest.input_control_totals.sales_lines.toLocaleString()} invoiced lines reconcile to ${full(manifest.input_control_totals.sales_amount)} sales.`}
            </li>
          </ul>
        </div>
      </div>
      {open && (
        <div className="table-scroll" style={{ maxHeight: 360 }}>
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Stage</th>
                <th>Check</th>
                <th>Description</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {[
                ...dqReport.checks.map((c) => ({ stage: c.stage, id: c.check_id, d: c.description, s: c.status })),
                ...browserChecks.map((c) => ({ stage: "browser", id: c.id, d: c.description, s: c.status })),
              ].map((c) => (
                <tr key={c.stage + c.id}>
                  <td>{c.stage}</td>
                  <td>
                    <code>{c.id}</code>
                  </td>
                  <td>{c.d}</td>
                  <td>{c.s}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
