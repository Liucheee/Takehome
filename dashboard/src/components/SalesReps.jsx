import React, { useState } from "react";
import { money, pct } from "../format.js";
import { Card, Delta } from "./ui.jsx";
import { ALL } from "../data/metrics.js";

const SHOWN_BY_DEFAULT = 10;

/**
 * Customers grouped by sales rep. Reps are listed worst change first; click a rep to
 * see their customers, including the last month each one bought.
 */
export function SalesRepPanel({
  reps,
  win,
  label,
  channels,
  groups,
  channel,
  setChannel,
  group,
  setGroup,
  detailStatus,
}) {
  const [open, setOpen] = useState(() => new Set(reps.slice(0, 1).map((r) => r.rep)));
  const [showAll, setShowAll] = useState(false);
  const toggle = (rep) =>
    setOpen((prev) => {
      const next = new Set(prev);
      next.has(rep) ? next.delete(rep) : next.add(rep);
      return next;
    });
  const shown = showAll ? reps : reps.slice(0, SHOWN_BY_DEFAULT);
  const groupReady = detailStatus === "ready";
  const filters = [channel !== ALL && channel, groupReady && group !== ALL && group].filter(Boolean);
  const filterBar = (
    <div className="rep-filters" role="group" aria-label="Sales rep panel filters">
      <label>
        Channel{" "}
        <select value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value={ALL}>All channels</option>
          {channels.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <label>
        Product group{" "}
        <select value={group} onChange={(e) => setGroup(e.target.value)} disabled={!groupReady}>
          <option value={ALL}>
            {detailStatus === "loading" ? "Loading…" : detailStatus === "failed" ? "Unavailable" : "All product groups"}
          </option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </label>
    </div>
  );

  return (
    <Card
      title="Sales change vs prior year by sales rep and customer"
      subtitle={`${win.label} vs ${win.pyLabel} · ${label}${filters.length ? ` · ${filters.join(" · ")}` : ""} · Worst change first · Click a rep to see their customers. Last sale is the latest month the customer bought anything, in any region and product group.`}
      className="span-2"
      aside={filterBar}
    >
      {reps.length === 0 && <p className="muted">No sales for this selection.</p>}
      <div className="table-scroll">
        <table className="tbl tbl-tight rep-table">
          <thead>
            <tr>
              <th>Sales rep / customer</th>
              <th>Region</th>
              <th>Channel</th>
              <th>Main product group</th>
              <th className="num">Active customers (prior year)</th>
              <th className="num">Sales</th>
              <th className="num">Prior year sales</th>
              <th className="num">Change</th>
              <th className="num">Stopped buying</th>
              <th>Last sale (YYYYMM)</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const isOpen = open.has(r.rep);
              return (
                <React.Fragment key={r.rep}>
                  <tr className="rep-row" onClick={() => toggle(r.rep)}>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        aria-expanded={isOpen}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggle(r.rep);
                        }}
                      >
                        <span aria-hidden="true">{isOpen ? "▾" : "▸"}</span> <b>{r.rep}</b>
                      </button>
                    </td>
                    <td>{r.regions.join(", ")}</td>
                    <td />
                    <td />
                    <td className="num">
                      {r.active} ({r.activePy})
                    </td>
                    <td className="num">{money(r.sales)}</td>
                    <td className="num">{money(r.pySales)}</td>
                    <td className="num">
                      <Delta value={r.change} text={`${money(r.change)} (${pct(r.changePct)})`} />
                    </td>
                    <td className="num">
                      {r.stoppedCount ? `${r.stoppedCount} · ${money(r.stoppedPySales)} prior year` : "None"}
                    </td>
                    <td />
                  </tr>
                  {isOpen &&
                    r.customers.map((c) => (
                      <tr key={`${r.rep}|${c.key}`} className="rep-customer">
                        <td>{c.name}</td>
                        <td>{c.regions.join(", ")}</td>
                        <td>{c.channel}</td>
                        <td>{c.mainGroup ?? (groupReady ? "–" : "…")}</td>
                        <td />
                        <td className="num">{money(c.sales)}</td>
                        <td className="num">{money(c.pySales)}</td>
                        <td className="num">
                          <Delta value={c.change} text={`${money(c.change)} (${pct(c.changePct)})`} />
                        </td>
                        <td className="num">{c.stopped ? "Stopped" : ""}</td>
                        <td>{c.lastSale ?? "None"}</td>
                      </tr>
                    ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {reps.length > SHOWN_BY_DEFAULT && (
        <p className="right">
          <button type="button" className="link-btn" onClick={() => setShowAll((v) => !v)}>
            {showAll ? `Show the ${SHOWN_BY_DEFAULT} largest declines only` : `Show all ${reps.length} sales reps`}
          </button>
        </p>
      )}
    </Card>
  );
}
