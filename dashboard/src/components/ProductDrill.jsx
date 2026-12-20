import React from "react";
import { money, pct } from "../format.js";
import { Card, Delta } from "./ui.jsx";

function DriverTable({ heading, rows, other, otherLabel, detail }) {
  return (
    <div>
      <h3>{heading}</h3>
      <table className="tbl tbl-tight">
        <thead>
          <tr>
            <th>{heading.includes("customer") ? "Customer" : "Item"}</th>
            <th className="num">Sales</th>
            <th className="num">Prior year sales</th>
            <th className="num">Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                {r.name}
                <div className="muted small">{detail(r)}</div>
              </td>
              <td className="num">{money(r.sales)}</td>
              <td className="num">{money(r.pySales)}</td>
              <td className="num">
                <Delta value={r.change} text={`${money(r.change)} (${pct(r.changePct)})`} />
              </td>
            </tr>
          ))}
          {other && (
            <tr className="rep-customer">
              <td>
                {otherLabel} ({other.count})
              </td>
              <td className="num">{money(other.sales)}</td>
              <td className="num">{money(other.pySales)}</td>
              <td className="num">
                <Delta value={other.change} text={money(other.change)} />
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Explains one product group's change vs prior year: the customers and items behind it.
 * Its data is loaded after the page is shown; if those files fail verification, or do not add
 * back to the product totals, no figures are shown.
 */
export function ProductDrillPanel({ groups, selected, onSelect, drivers, status, win, label }) {
  const picker = (
    <label className="drill-pick">
      Product group{" "}
      <select value={selected ?? ""} onChange={(e) => onSelect(e.target.value)}>
        {groups.map((g) => (
          <option key={g.key} value={g.key}>
            {g.key} ({money(g.change)})
          </option>
        ))}
      </select>
    </label>
  );
  let body;
  if (status === "loading") body = <p className="muted">Loading and verifying the customer and item detail…</p>;
  else if (status === "failed")
    body = (
      <p className="notice copy">
        The customer and item detail failed its data checks, so it is not shown. See Data quality and reconciliation.
      </p>
    );
  else if (!drivers) body = <p className="muted">No sales for this product group in the selected period.</p>;
  else if (!drivers.reconciles)
    body = (
      <p className="notice copy">
        The customer and item detail does not add back to the product group total (difference{" "}
        {money(drivers.differences.customers)} by customer, {money(drivers.differences.items)} by item), so it is not
        shown.
      </p>
    );
  else
    body = (
      <>
        <p>
          <b>{drivers.group}</b>: {money(drivers.sales)} vs {money(drivers.pySales)} in {win.pyLabel},{" "}
          <Delta value={drivers.change} text={`${money(drivers.change)} (${pct(drivers.changePct)})`} />. The rows below
          add back to this change.
        </p>
        <div className="drill-grid">
          <DriverTable
            heading="Largest contributions by customer"
            rows={drivers.customers.top}
            other={drivers.customers.other}
            otherLabel="All other customers"
            detail={(r) => [r.channel, r.rep].filter(Boolean).join(" · ")}
          />
          <DriverTable
            heading="Largest contributions by item"
            rows={drivers.items.top}
            other={drivers.items.other}
            otherLabel="All other items"
            detail={(r) => r.key}
          />
        </div>
      </>
    );
  return (
    <Card
      title="What drove the product group change"
      subtitle={`${win.label} vs ${win.pyLabel} · ${label} · Largest contributions in the direction of the change`}
      className="span-2"
      aside={picker}
    >
      {body}
    </Card>
  );
}
