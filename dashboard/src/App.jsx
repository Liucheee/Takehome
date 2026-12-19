import React, { useEffect, useMemo, useState } from "react";
import { loadVerifiedData } from "./data/integrity.js";
import {
  ALL, actualPeriods, comparisonWindow, compareBy, expenseAccounts, expenseByGroup, kpis,
  latestActualPeriod, monthlyTrend, openOrderBook, reconcileView, regionTable, pct as change,
} from "./data/metrics.js";
import { money, pct, pp, full, status } from "./format.js";
import { useTheme } from "./theme.js";
import { Card, Delta, InlineBar, StatTile, StatusChip } from "./components/ui.jsx";
import { ChangeBars, Columns, SegmentedBar, TrendChart } from "./components/charts.jsx";
import { DataQualityPanel, IntegrityFailure } from "./components/DataQuality.jsx";

export default function App() {
  const [state, setState] = useState({ phase: "loading" });
  useEffect(() => {
    loadVerifiedData("/data")
      .then((r) => setState({ phase: "ready", ...r }))
      .catch((error) => setState({ phase: "failed", error }));
  }, []);

  if (state.phase === "loading") return <main className="loading">Loading and verifying data…</main>;
  if (state.phase === "failed") return <IntegrityFailure error={state.error} />;
  return <Dashboard {...state} />;
}

function Dashboard({ manifest, dqReport, data, checks }) {
  const t = useTheme();
  const calendar = data.calendar;
  const months = useMemo(() => actualPeriods(calendar, data.region_month), [data]);
  const [period, setPeriod] = useState(() => latestActualPeriod(calendar, data.region_month));
  const [mode, setMode] = useState("ytd");
  const [region, setRegion] = useState(ALL);
  const regions = useMemo(() => [...new Set(data.region_month.map((r) => r.region))].sort(), [data]);

  const win = useMemo(() => comparisonWindow(calendar, period, mode), [calendar, period, mode]);
  const viewChecks = useMemo(() => reconcileView(data, win, region), [data, win, region]);
  const viewFailures = viewChecks.filter((c) => c.status === "FAIL");

  const k = useMemo(() => kpis(data, win, region), [data, win, region]);
  const trend = useMemo(() => monthlyTrend(data, region, calendar), [data, region, calendar]);
  const regionsTbl = useMemo(() => regionTable(data, win), [data, win]);
  const products = useMemo(() => compareBy(data.product_month, win, (r) => r.product_group, region), [data, win, region]);
  const channels = useMemo(() => compareBy(data.channel_month, win, (r) => `${r.segment_group}|${r.segment}`, region), [data, win, region]);
  const custDim = useMemo(() => new Map(data.customers.map((c) => [c.customer_id, c])), [data]);
  const customers = useMemo(() => compareBy(data.customer_month, win, (r) => r.customer_id, region), [data, win, region]);
  const opexGroups = useMemo(() => expenseByGroup(data, win, region), [data, win, region]);
  const opexAccounts = useMemo(() => expenseAccounts(data, win), [data, win]);
  const openBook = useMemo(() => openOrderBook(data, region), [data, region]);

  // Fail closed: if the view's own totals disagree, show no numbers.
  if (viewFailures.length) {
    return <IntegrityFailure error={{ failures: viewFailures.map((c) => ({ id: "F06.view", description: c.description, details: c })) }} />;
  }

  const sel = calendar.find((c) => c.period === period);
  const latest = latestActualPeriod(calendar, data.region_month);

  // AR + inventory are undated snapshots: shown company-wide, independent of filters.
  const ar = data.ar_accounts;
  const arTot = (f) => ar.reduce((s, r) => s + r[f], 0);
  const arOpen = arTot("open");
  const arOverdue31 = arTot("d31_60") + arTot("d60_plus");
  const inv = data.inventory_by_class;
  const invTotal = inv.reduce((s, r) => s + r.stock_value, 0);
  const invSlow = inv.filter((r) => r.turns_floor !== null && r.turns_floor < 3).reduce((s, r) => s + r.stock_value, 0);
  const openTotal = openBook.reduce((s, r) => s + r.amount, 0);
  const openStale = openBook.filter((r) => r.period < shiftMonths(latest, -5)).reduce((s, r) => s + r.amount, 0);

  const topCustomers = [...customers].sort((a, b) => b.sales - a.sales).slice(0, 10);
  const lost = customers.filter((c) => c.pySales > 0 && c.sales <= 0);
  const concentration = {
    top3Share: topCustomers.slice(0, 3).reduce((s, c) => s + c.sales, 0) / k.sales,
    lostCount: lost.length,
    lostPySales: lost.reduce((s, c) => s + c.pySales, 0),
    activeNow: customers.filter((c) => c.sales > 0).length,
    activePy: customers.filter((c) => c.pySales > 0).length,
  };
  const attention = buildAttention({ k, win, regionsTbl, products, opexAccounts, openTotal, openStale, arOpen, arOverdue31, invTotal, invSlow, region, concentration });

  // Presentation grouping of the 25 narrow stock-turn bands into 6 readable ones (totals unchanged).
  const invBands = groupTurnBands(inv);

  const decliners = [...customers].filter((c) => c.pySales > 0).sort((a, b) => a.change - b.change).slice(0, 8);
  const maxCust = Math.max(...topCustomers.map((c) => c.sales), 1);
  const channelRows = [...channels].sort((a, b) => b.sales - a.sales);
  const maxChannel = Math.max(...channelRows.map((c) => c.sales), 1);

  return (
    <div className="page">
      <header className="top">
        <div>
          <h1>Business performance</h1>
          <p className="sub">
            {win.label} vs budget and vs {win.hasPy ? win.pyLabel : "prior year (not available)"} · {region}
            {" · "}amounts in common sample currency
          </p>
        </div>
        <div className="controls" role="group" aria-label="Filters">
          <label>Reporting month
            <select value={period} onChange={(e) => setPeriod(e.target.value)}>
              {[...months].reverse().map((m) => {
                const c = calendar.find((x) => x.period === m);
                return <option key={m} value={m}>{c.month_label} {c.fiscal_year}{m === latest ? " (latest actuals)" : ""}</option>;
              })}
            </select>
          </label>
          <div className="seg-toggle" role="radiogroup" aria-label="Period">
            {[["ytd", "Year to date"], ["month", "Month"]].map(([v, l]) => (
              <button key={v} role="radio" aria-checked={mode === v} className={mode === v ? "on" : ""} onClick={() => setMode(v)}>{l}</button>
            ))}
          </div>
          <label>Region
            <select value={region} onChange={(e) => setRegion(e.target.value)}>
              {[ALL, ...regions].map((r) => <option key={r}>{r}</option>)}
            </select>
          </label>
          <a className="dq-badge" href="#dq" title="All pipeline and browser data-quality checks passed">
            <span aria-hidden="true">✓</span> Data verified
          </a>
        </div>
      </header>

      {period === latest && (
        <p className="notice">
          <b>{sel.month_label} {sel.fiscal_year}</b> is the latest month with actuals in the data. The data does not confirm it is a
          closed month. Choose an earlier reporting month above if it is still open.
        </p>
      )}

      <section className="tiles" aria-label="Headline figures">
        <StatTile hero label={`Sales, ${win.label}`} value={money(k.sales)}>
          <Delta value={k.salesVsBudget} text={pct(k.salesVsBudget)} suffix={`vs budget ${money(k.budget)}`} />
          <Delta value={k.salesVsPy} text={pct(k.salesVsPy)} suffix={`vs ${win.pyLabel}`} />
        </StatTile>
        <StatTile label="Gross margin" value={pct(k.gmPct, 1, false)}>
          <span className="muted">{money(k.margin)} margin</span>
          <Delta value={k.gmPct - k.pyGmPct} text={pp(k.gmPct, k.pyGmPct)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Operating expenses" value={money(k.opex)}>
          <Delta value={k.opexVsBudget} higherIsBetter={false} text={pct(k.opexVsBudget)} suffix={`vs budget ${money(k.opexBudget)}`} />
          <Delta value={change(k.opex, k.pyOpex)} higherIsBetter={false} text={pct(change(k.opex, k.pyOpex))} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Margin after opex" value={money(k.contribution)}>
          <span className="muted">{pct(k.contribution / k.sales, 1, false)} of sales</span>
          <Delta value={k.contribution - k.pyContribution} text={money(k.contribution - k.pyContribution)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Open order book" value={money(openTotal)}>
          <span className="muted">{region}, all order months</span>
          <Delta value={-openStale} text={`${pct(openStale / openTotal, 0, false)} dated 6+ months before ${latest}`} />
        </StatTile>
      </section>

      <Card title="Where management attention is needed" subtitle={`Generated from the data for ${win.label}, ${region}`} className="span-2 attention">
        <ul className="attn">
          {attention.map((a, i) => (
            <li key={i}><StatusChip s={a.s} /> <span>{a.text}</span></li>
          ))}
        </ul>
      </Card>

      <div className="grid">
        <div className="span-2">
          <TrendChart t={t} rows={trend} win={win} title="Monthly sales vs budget"
            subtitle={`${region}. Budget continues to Dec 2012; actuals end ${latest}. Shaded: selected period.`} />
        </div>

        <Card title="Regions: sales vs budget and prior year" subtitle={`${win.label}. Sorted by budget variance, worst first. Expenses in the source appear allocated to regions top-down (every region shows the same opex variance each month), so judge cost control at company level, not by region.`} className="span-2">
          <div className="table-scroll">
            <table className="tbl">
              <thead><tr>
                <th>Region</th><th className="num">Sales</th><th className="num">Budget</th><th className="num">vs budget</th>
                <th className="num">vs PY</th><th className="num">GM %</th><th className="num">GM vs PY</th>
                <th className="num">Opex vs budget</th><th className="num">Margin after opex</th><th>Status</th>
              </tr></thead>
              <tbody>
                {regionsTbl.map((r) => (
                  <tr key={r.region} className={region === r.region ? "row-on" : ""} onClick={() => setRegion(region === r.region ? ALL : r.region)} style={{ cursor: "pointer" }}>
                    <td>{r.region}</td><td className="num">{money(r.sales)}</td><td className="num">{money(r.budget)}</td>
                    <td className="num"><Delta value={r.salesVsBudget} text={pct(r.salesVsBudget)} /></td>
                    <td className="num"><Delta value={r.salesVsPy} text={pct(r.salesVsPy)} /></td>
                    <td className="num">{pct(r.gmPct, 1, false)}</td>
                    <td className="num"><Delta value={r.gmPct - r.pyGmPct} text={pp(r.gmPct, r.pyGmPct)} /></td>
                    <td className="num"><Delta value={r.opexVsBudget} higherIsBetter={false} text={pct(r.opexVsBudget)} /></td>
                    <td className="num">{money(r.contribution)}</td>
                    <td><StatusChip s={status(r.salesVsBudget)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="legend-note">Click a region to filter the whole page. Status: ✓ at or above budget · ! up to 5% below · ✕ more than 5% below.</p>
        </Card>

        <ChangeBars t={t} rows={products} nameLabel="Product group" title="Product groups: sales change vs prior year"
          subtitle={`${win.label} vs ${win.pyLabel}, ${region}. Hover for sales and margin.`} />

        <Card title="Channels" subtitle={`${win.label}, ${region}`}>
          <div className="table-scroll">
            <table className="tbl">
              <thead><tr><th>Segment</th><th>Sales</th><th className="num">vs PY</th><th className="num">GM %</th><th className="num">GM vs PY</th></tr></thead>
              <tbody>
                {channelRows.map((c) => {
                  const [group, seg] = c.key.split("|");
                  return (
                    <tr key={c.key}>
                      <td>{seg}<div className="muted small">{group}</div></td>
                      <td><div className="bar-cell"><InlineBar value={c.sales} max={maxChannel} color={t.series1} /><span>{money(c.sales)}</span></div></td>
                      <td className="num"><Delta value={c.changePct} text={pct(c.changePct)} /></td>
                      <td className="num">{pct(c.gmPct, 1, false)}</td>
                      <td className="num"><Delta value={c.gmPct - c.pyGmPct} text={pp(c.gmPct, c.pyGmPct)} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        <Card title="Top 10 customers" subtitle={`${win.label}, ${region}. ${pct(topCustomers.reduce((s, c) => s + c.sales, 0) / k.sales, 0, false)} of sales.`}>
          <table className="tbl">
            <thead><tr><th>Customer</th><th>Sales</th><th className="num">vs PY</th><th className="num">GM %</th></tr></thead>
            <tbody>
              {topCustomers.map((c) => (
                <tr key={c.key}>
                  <td>{custDim.get(c.key)?.name ?? c.key}<div className="muted small">{custDim.get(c.key)?.segment} · {custDim.get(c.key)?.sales_rep}</div></td>
                  <td><div className="bar-cell"><InlineBar value={c.sales} max={maxCust} color={t.series1} /><span>{money(c.sales)}</span></div></td>
                  <td className="num"><Delta value={c.changePct} text={pct(c.changePct)} /></td>
                  <td className="num">{pct(c.gmPct, 1, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Largest customer declines vs prior year" subtitle={`${win.label} vs ${win.pyLabel}, ${region}`}>
          <table className="tbl">
            <thead><tr><th>Customer</th><th className="num">Sales</th><th className="num">Prior year</th><th className="num">Change</th></tr></thead>
            <tbody>
              {decliners.map((c) => (
                <tr key={c.key}>
                  <td>{custDim.get(c.key)?.name ?? c.key}<div className="muted small">{custDim.get(c.key)?.sales_rep}</div></td>
                  <td className="num">{money(c.sales)}</td><td className="num">{money(c.pySales)}</td>
                  <td className="num"><Delta value={c.change} text={`${money(c.change)} (${pct(c.changePct)})`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Operating expenses vs budget" subtitle={`${win.label}, ${region}`}>
          <table className="tbl">
            <thead><tr><th>Account group</th><th className="num">Actual</th><th className="num">Budget</th><th className="num">Variance</th><th className="num">vs PY</th></tr></thead>
            <tbody>
              {opexGroups.map((g) => (
                <tr key={g.group}>
                  <td>{g.group}</td><td className="num">{money(g.actual)}</td><td className="num">{money(g.budget)}</td>
                  <td className="num"><Delta value={g.variance} higherIsBetter={false} text={`${money(g.variance)} (${pct(g.variancePct)})`} /></td>
                  <td className="num"><Delta value={change(g.actual, g.pyActual)} higherIsBetter={false} text={pct(change(g.actual, g.pyActual))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Largest expense overspends by account" subtitle={`${win.label}, all regions (account detail is company-wide)`}>
          <table className="tbl">
            <thead><tr><th>Account</th><th className="num">Actual</th><th className="num">Budget</th><th className="num">Over budget</th></tr></thead>
            <tbody>
              {opexAccounts.filter((a) => a.variance > 0).slice(0, 8).map((a) => (
                <tr key={a.group + a.account}>
                  <td>{a.account}<div className="muted small">{a.group}</div></td>
                  <td className="num">{money(a.actual)}</td><td className="num">{money(a.budget)}</td>
                  <td className="num"><Delta value={a.variance} higherIsBetter={false} text={`${money(a.variance)} (${pct(a.variancePct)})`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Receivables ageing" subtitle="Undated snapshot (no as-of date in the data), all regions, not affected by filters">
          <SegmentedBar total={arOpen} parts={[
            { name: "Current", value: arTot("current"), color: t.ordinal[1], textColor: "#0b0b0b" },
            { name: "1–30 days", value: arTot("d1_30"), color: t.ordinal[2], textColor: "#ffffff" },
            { name: "31–60 days", value: arTot("d31_60"), color: t.ordinal[3], textColor: "#ffffff" },
            { name: "60+ days", value: arTot("d60_plus"), color: t.ordinal[5], textColor: "#ffffff" },
          ]} />
          <h3>Largest balances overdue 31+ days</h3>
          <table className="tbl tbl-tight">
            <thead><tr><th>Customer</th><th className="num">Open</th><th className="num">31–60</th><th className="num">60+</th></tr></thead>
            <tbody>
              {[...ar].sort((a, b) => (b.d31_60 + b.d60_plus) - (a.d31_60 + a.d60_plus)).slice(0, 5).map((r) => (
                <tr key={r.ar_account}><td>{r.name}</td><td className="num">{money(r.open)}</td><td className="num">{money(r.d31_60)}</td><td className="num">{money(r.d60_plus)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Inventory by stock-turn band" subtitle={`Undated snapshot at cost, all regions. ${money(invTotal)} total; ${pct(invSlow / invTotal, 0, false)} turns under 3×.`}>
          <Columns t={t} rows={invBands} x="band" y="stock_value"
            color={t.series1} height={220} labelFormat={(v) => money(v)}
            tooltipRows={(p) => [[`${p.band} turns a year`, ""], ["Stock value", money(p.stock_value)], ["Share", pct(p.stock_value / invTotal, 0, false)], ["Items", p.items]]} />
          <h3>Slow movers (under 3 turns), highest value</h3>
          <table className="tbl tbl-tight">
            <thead><tr><th>Item</th><th className="num">Stock value</th><th className="num">Units</th></tr></thead>
            <tbody>
              {data.inventory_slow_movers.slice(0, 5).map((r) => (
                <tr key={r.item}><td>{r.item}</td><td className="num">{money(r.stock_value)}</td><td className="num">{full(r.stock_units)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Open order book by order month (YYYYMM)" subtitle={`${region}. ${money(openTotal)} open; ${money(openStale)} is dated 6+ months before the latest actuals month (${latest}).`} className="span-2">
          <Columns t={t} rows={openBook} x="period" y="amount" color={t.series1} height={200}
            labelFormat={(v) => (v > openTotal * 0.05 ? money(v) : "")}
            tooltipRows={(p) => [[p.period, ""], ["Open order amount", full(p.amount)]]} />
        </Card>

        <div id="dq" className="span-2">
          <DataQualityPanel manifest={manifest} dqReport={dqReport} browserChecks={checks} viewChecks={viewChecks} win={win} />
        </div>
      </div>

      <footer className="foot">
        <p><b>How to read this.</b> Reporting month is YYYYMM. Sales budget is set by region and month. Gross margin = Sales Amount − Sales Cost Amount.
          Margin after opex = gross margin − regional operating expenses (from Expenses). OrderDate, Promised Delivery Date and the Late Shipment flag are
          not used, because they use a different date basis. Receivables and inventory have no snapshot date, so they are shown as undated positions.</p>
        <p className="muted small">Pipeline run {manifest.run_id} · generated {manifest.generated_at} · {manifest.datasets.length} pre-aggregated files,
          {" "}{Math.round(manifest.datasets.reduce((s, d) => s + d.bytes, 0) / 1024)} KB in total</p>
      </footer>
    </div>
  );
}

function groupTurnBands(inv) {
  const bands = [["Under 3", 0, 3], ["3–6", 3, 6], ["6–12", 6, 12], ["12–24", 12, 24], ["24–48", 24, 48], ["48+", 48, Infinity]];
  const out = bands.map(([band]) => ({ band, stock_value: 0, items: 0 }));
  const unclassified = { band: "Unclassified", stock_value: 0, items: 0 };
  for (const r of inv) {
    const i = r.turns_floor === null ? -1 : bands.findIndex(([, lo, hi]) => r.turns_floor >= lo && r.turns_floor < hi);
    const target = i < 0 ? unclassified : out[i];
    target.stock_value += r.stock_value;
    target.items += r.items;
  }
  return unclassified.items ? [...out, unclassified] : out;
}

function shiftMonths(period, n) {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Plain-language call-outs, ordered by severity. Every number comes from metrics.js. */
function buildAttention({ k, win, regionsTbl, products, opexAccounts, openTotal, openStale, arOpen, arOverdue31, invTotal, invSlow, region, concentration }) {
  const out = [];
  if (concentration.lostCount > 0 && concentration.lostPySales > 0.05 * k.pySales) {
    out.push({ s: { level: "critical", icon: "✕", label: "Needs attention" },
      text: `Customer concentration: the top 3 customers are ${pct(concentration.top3Share, 0, false)} of sales. ${concentration.lostCount} customers with ${money(concentration.lostPySales)} of sales in ${win.pyLabel} have bought nothing this period (${concentration.activeNow} active vs ${concentration.activePy}).` });
  }
  out.push({
    s: status(k.salesVsBudget),
    text: `Sales ${money(k.sales)} are ${pct(k.salesVsBudget)} vs budget (${money(k.budgetGap)}) and ${pct(k.salesVsPy)} vs ${win.pyLabel}.`,
  });
  if (region === ALL) {
    const worst = regionsTbl[0];
    if (worst && worst.salesVsBudget < 0) {
      out.push({ s: status(worst.salesVsBudget), text: `${worst.region} is the furthest behind budget: ${pct(worst.salesVsBudget)} (${money(worst.budgetGap)}).` });
    }
    const gmDrop = [...regionsTbl].filter((r) => r.pyGmPct !== null).sort((a, b) => (a.gmPct - a.pyGmPct) - (b.gmPct - b.pyGmPct))[0];
    if (gmDrop && gmDrop.gmPct < gmDrop.pyGmPct) {
      out.push({ s: { level: "warning", icon: "!", label: "Watch" }, text: `${gmDrop.region} gross margin fell ${pp(gmDrop.gmPct, gmDrop.pyGmPct)} to ${pct(gmDrop.gmPct, 1, false)}.` });
    }
  }
  const gm = k.gmPct - k.pyGmPct;
  if (Number.isFinite(gm)) {
    out.push({ s: gm >= 0 ? { level: "good", icon: "✓", label: "On/above plan" } : { level: "warning", icon: "!", label: "Watch" },
      text: `Gross margin is ${pct(k.gmPct, 1, false)}, ${pp(k.gmPct, k.pyGmPct)} vs prior year.` });
  }
  const pdrop = [...products].sort((a, b) => a.change - b.change)[0];
  if (pdrop && pdrop.change < 0) {
    out.push({ s: { level: "warning", icon: "!", label: "Watch" }, text: `${pdrop.key} has the largest product decline: ${money(pdrop.change)} (${pct(pdrop.changePct)}) vs prior year.` });
  }
  out.push({ s: status(k.opexVsBudget, { higherIsBetter: false }),
    text: `Operating expenses are ${pct(k.opexVsBudget)} vs budget${opexAccounts[0]?.variance > 0 && region === ALL ? `. The largest overspend is ${opexAccounts[0].account} at ${money(opexAccounts[0].variance)}` : ""}.` });
  if (openTotal > 0 && openStale / openTotal > 0.25) {
    out.push({ s: { level: "critical", icon: "✕", label: "Needs attention" },
      text: `${money(openStale)} of the ${money(openTotal)} open order book (${pct(openStale / openTotal, 0, false)}) is 6+ months old. Check whether these orders are still deliverable or should be cancelled.` });
  }
  out.push({ s: arOverdue31 / arOpen > 0.05 ? { level: "warning", icon: "!", label: "Watch" } : { level: "good", icon: "✓", label: "On/above plan" },
    text: `Receivables: ${money(arOverdue31)} (${pct(arOverdue31 / arOpen, 0, false)} of ${money(arOpen)} open) is overdue 31+ days. Undated snapshot.` });
  out.push({ s: invSlow / invTotal > 0.3 ? { level: "warning", icon: "!", label: "Watch" } : { level: "good", icon: "✓", label: "On/above plan" },
    text: `Inventory: ${money(invSlow)} (${pct(invSlow / invTotal, 0, false)} of ${money(invTotal)}) turns under 3 times a year. Undated snapshot.` });
  const order = { critical: 0, warning: 1, good: 2, none: 3 };
  return out.sort((a, b) => order[a.s.level] - order[b.s.level]);
}
