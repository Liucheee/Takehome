import React, { useEffect, useMemo, useState } from "react";
import { loadVerifiedData } from "./data/integrity.js";
import {
  ALL,
  actualPeriods,
  comparisonWindow,
  compareBy,
  compareBySplit,
  expenseAccounts,
  expenseByGroupSplit,
  inRegion,
  kpis,
  latestActualPeriod,
  monthlyTrend,
  openOrderBook,
  reconcileView,
  regionTable,
  regionsOf,
  selectionLabel,
  toSelection,
  trendByRegion,
  pct as change,
} from "./data/metrics.js";
import { money, pct, pp, full, status } from "./format.js";
import { regionColors, useTheme } from "./theme.js";
import { Card, Delta, InlineBar, StatTile, StatusChip } from "./components/ui.jsx";
import {
  ChangeBars,
  Columns,
  InlineStack,
  RegionLegend,
  SegmentedBar,
  StackedColumns,
  TrendChart,
  TrendSmallMultiples,
} from "./components/charts.jsx";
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
  const regions = useMemo(() => [...new Set(data.region_month.map((r) => r.region))].sort(), [data]);
  // Filters can be preset from the URL, e.g. ?regions=Asia,Europe&split=1, so a view can be shared.
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const [picked, setPicked] = useState(() => {
    const fromUrl = (params.get("regions") || "").split(",").filter((r) => regions.includes(r));
    return fromUrl.length ? regions.filter((r) => fromUrl.includes(r)) : regions;
  });
  const [split, setSplit] = useState(params.get("split") === "1");
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    picked.length === regions.length ? p.delete("regions") : p.set("regions", picked.join(","));
    split ? p.set("split", "1") : p.delete("split");
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [picked, split, regions]);
  const region = useMemo(() => toSelection(picked, regions), [picked, regions]);
  const label = selectionLabel(region);
  const splitRegions = useMemo(() => regionsOf(region, regions), [region, regions]);
  const colors = useMemo(() => regionColors(t, regions), [t, regions]);

  const toggleRegion = (r) =>
    setPicked((p) =>
      p.includes(r) ? (p.length > 1 ? p.filter((x) => x !== r) : p) : regions.filter((x) => x === r || p.includes(x)),
    );
  const onlyRegion = (r) => setPicked((p) => (p.length === 1 && p[0] === r ? regions : [r]));

  const win = useMemo(() => comparisonWindow(calendar, period, mode), [calendar, period, mode]);
  const viewChecks = useMemo(() => reconcileView(data, win, region), [data, win, region]);
  const viewFailures = viewChecks.filter((c) => c.status === "FAIL");

  const k = useMemo(() => kpis(data, win, region), [data, win, region]);
  const trend = useMemo(() => monthlyTrend(data, region, calendar), [data, region, calendar]);
  const regionsTbl = useMemo(() => regionTable(data, win), [data, win]);
  const trendSplit = useMemo(
    () => (split ? trendByRegion(data, splitRegions, calendar) : null),
    [split, data, splitRegions, calendar],
  );
  // compareBySplit returns the same totals as compareBy plus per-region fields, so one call serves both views.
  const products = useMemo(
    () => compareBySplit(data.product_month, win, (r) => r.product_group, splitRegions),
    [data, win, splitRegions],
  );
  const channels = useMemo(
    () => compareBySplit(data.channel_month, win, (r) => `${r.segment_group}|${r.segment}`, splitRegions),
    [data, win, splitRegions],
  );
  const custDim = useMemo(() => new Map(data.customers.map((c) => [c.customer_id, c])), [data]);
  const customers = useMemo(
    () => compareBy(data.customer_month, win, (r) => r.customer_id, region),
    [data, win, region],
  );
  const custRegion = useMemo(() => primaryRegion(data.customer_month, win, region), [data, win, region]);
  const opexGroups = useMemo(() => expenseByGroupSplit(data, win, splitRegions), [data, win, splitRegions]);
  const opexAccounts = useMemo(() => expenseAccounts(data, win), [data, win]);
  const openBook = useMemo(() => openOrderBook(data, region), [data, region]);

  // Fail closed: if the view's own totals disagree, show no numbers.
  if (viewFailures.length) {
    return (
      <IntegrityFailure
        error={{ failures: viewFailures.map((c) => ({ id: "F06.view", description: c.description, details: c })) }}
      />
    );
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
  const attention = buildAttention({
    k,
    win,
    regionsTbl,
    products,
    opexAccounts,
    openTotal,
    openStale,
    arOpen,
    arOverdue31,
    invTotal,
    invSlow,
    region,
    concentration,
  });

  // Presentation grouping of the 25 narrow stock-turn bands into 6 readable ones (totals unchanged).
  const invBands = groupTurnBands(inv);

  const decliners = [...customers]
    .filter((c) => c.pySales > 0)
    .sort((a, b) => a.change - b.change)
    .slice(0, 8);
  const maxCust = Math.max(...topCustomers.map((c) => c.sales), 1);
  const pyRegion = primaryRegion(data.customer_month, { cur: win.py }, region); // where lost customers used to buy
  const maxOpex = Math.max(...opexGroups.map((g) => g.actual), 1);
  const channelRows = [...channels].sort((a, b) => b.sales - a.sales);
  const maxChannel = Math.max(...channelRows.map((c) => c.sales), 1);

  return (
    <div className="page">
      <header className="top">
        <div>
          <h1>Business performance</h1>
          <p className="sub">
            {win.label} vs budget and vs {win.hasPy ? win.pyLabel : "prior year (not available)"} · {label}
            {" · "}amounts in common sample currency
          </p>
        </div>
        <div className="controls" role="group" aria-label="Filters">
          <label>
            Reporting month
            <select value={period} onChange={(e) => setPeriod(e.target.value)}>
              {[...months].reverse().map((m) => {
                const c = calendar.find((x) => x.period === m);
                return (
                  <option key={m} value={m}>
                    {c.month_label} {c.fiscal_year}
                    {m === latest ? " (latest actuals)" : ""}
                  </option>
                );
              })}
            </select>
          </label>
          <div className="seg-toggle" role="radiogroup" aria-label="Period">
            {[
              ["ytd", "Year to date"],
              ["month", "Month"],
            ].map(([v, l]) => (
              <button
                key={v}
                role="radio"
                aria-checked={mode === v}
                className={mode === v ? "on" : ""}
                onClick={() => setMode(v)}
              >
                {l}
              </button>
            ))}
          </div>
          <a className="dq-badge" href="#dq" title="All pipeline and browser data-quality checks passed">
            <span aria-hidden="true">✓</span> Data verified
          </a>
        </div>
      </header>

      <div className="filter-bar" role="group" aria-label="Region filter">
        <span className="filter-label">Regions</span>
        <button className="region-chip" aria-pressed={region === ALL} onClick={() => setPicked(regions)}>
          All
        </button>
        {regions.map((r) => (
          <button
            key={r}
            className="region-chip"
            aria-pressed={picked.includes(r)}
            onClick={() => toggleRegion(r)}
            onDoubleClick={() => onlyRegion(r)}
            title="Click to include or exclude. Double-click to show only this region."
          >
            <span className="tick" aria-hidden="true">
              {picked.includes(r) ? "✓" : ""}
            </span>
            {split && <span className="sw" style={{ background: colors[r].color }} />}
            {r}
          </button>
        ))}
        <span className="sep" />
        <label className="switch">
          <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
          Split charts by region
        </label>
      </div>

      {period === latest && (
        <p className="notice">
          <b>
            {sel.month_label} {sel.fiscal_year}
          </b>{" "}
          is the latest month with actuals in the data. The data does not confirm it is a closed month. Choose an
          earlier reporting month above if it is still open.
        </p>
      )}

      <section className="tiles" aria-label="Headline figures">
        <StatTile hero label={`Sales, ${win.label}`} value={money(k.sales)}>
          <Delta value={k.salesVsBudget} text={pct(k.salesVsBudget)} suffix={`vs budget ${money(k.budget)}`} />
          <Delta value={k.salesVsPy} text={pct(k.salesVsPy)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Gross margin" value={pct(k.gmPct, 1, false)}>
          <span className="muted">{money(k.margin)} margin</span>
          <Delta value={k.gmPct - k.pyGmPct} text={pp(k.gmPct, k.pyGmPct)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Operating expenses" value={money(k.opex)}>
          <Delta
            value={k.opexVsBudget}
            higherIsBetter={false}
            text={pct(k.opexVsBudget)}
            suffix={`vs budget ${money(k.opexBudget)}`}
          />
          <Delta
            value={change(k.opex, k.pyOpex)}
            higherIsBetter={false}
            text={pct(change(k.opex, k.pyOpex))}
            suffix="vs prior year"
          />
        </StatTile>
        <StatTile label="Margin after opex" value={money(k.contribution)}>
          <span className="muted">{pct(k.contribution / k.sales, 1, false)} of sales</span>
          <Delta
            value={k.contribution - k.pyContribution}
            text={money(k.contribution - k.pyContribution)}
            suffix="vs prior year"
          />
        </StatTile>
        <StatTile label="Open order book" value={money(openTotal)}>
          <span className="muted">{label}, all order months</span>
          <Delta value={-openStale} text={`${pct(openStale / openTotal, 0, false)} dated 6+ months before ${latest}`} />
        </StatTile>
      </section>

      <Card
        title="Where management attention is needed"
        subtitle={`${win.label} · ${label} · Generated from the data`}
        className="span-2 attention"
      >
        <ul className="attn">
          {attention.map((a, i) => (
            <li key={i}>
              <StatusChip s={a.s} /> <span>{a.text}</span>
            </li>
          ))}
        </ul>
      </Card>

      <div className="grid">
        <div className="span-2">
          {split ? (
            <TrendSmallMultiples
              t={t}
              series={trendSplit}
              win={win}
              colors={colors}
              title="Monthly sales vs budget by region"
              subtitle={`${label} · Budget runs to Dec 2012, actuals end ${latest} · Shaded area is the selected period`}
            />
          ) : (
            <TrendChart
              t={t}
              rows={trend}
              win={win}
              title="Monthly sales vs budget"
              subtitle={`${label} · Budget runs to Dec 2012, actuals end ${latest} · Shaded area is the selected period`}
            />
          )}
        </div>

        <Card
          title="Sales vs budget and prior year by region"
          subtitle={`${win.label} · Sorted by sales vs budget, worst first · Opex appears allocated to regions top-down in the source (every region shows the same opex variance each month), so judge cost control at company level, not by region`}
          className="span-2"
        >
          <div className="table-scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Region</th>
                  <th className="num">Sales</th>
                  <th className="num">Budget</th>
                  <th className="num">Sales vs budget</th>
                  <th className="num">Sales vs prior year</th>
                  <th className="num">Gross margin %</th>
                  <th className="num">Gross margin vs prior year</th>
                  <th className="num">Opex vs budget</th>
                  <th className="num">Margin after opex</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {regionsTbl.map((r) => (
                  <tr
                    key={r.region}
                    className={
                      region !== ALL && picked.includes(r.region)
                        ? "row-on"
                        : picked.includes(r.region)
                          ? ""
                          : "row-off"
                    }
                    onClick={() => onlyRegion(r.region)}
                    style={{ cursor: "pointer" }}
                  >
                    <td>
                      {split && <span className="sw" style={{ background: colors[r.region].color }} />}
                      {r.region}
                    </td>
                    <td className="num">{money(r.sales)}</td>
                    <td className="num">{money(r.budget)}</td>
                    <td className="num">
                      <Delta value={r.salesVsBudget} text={pct(r.salesVsBudget)} />
                    </td>
                    <td className="num">
                      <Delta value={r.salesVsPy} text={pct(r.salesVsPy)} />
                    </td>
                    <td className="num">{pct(r.gmPct, 1, false)}</td>
                    <td className="num">
                      <Delta value={r.pyGmPct === null ? null : r.gmPct - r.pyGmPct} text={pp(r.gmPct, r.pyGmPct)} />
                    </td>
                    <td className="num">
                      <Delta value={r.opexVsBudget} higherIsBetter={false} text={pct(r.opexVsBudget)} />
                    </td>
                    <td className="num">{money(r.contribution)}</td>
                    <td>
                      <StatusChip s={status(r.salesVsBudget)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="legend-note">
            Click a region to show only that region (click again for all). Faded rows are outside the region filter.
            Status: ✓ On track (at or above budget) · ! Watch (up to 5% below) · ✕ Needs attention (more than 5% below).
          </p>
        </Card>

        <ChangeBars
          t={t}
          rows={products}
          nameLabel="Product group"
          title="Sales change vs prior year by product group"
          split={split ? splitRegions : null}
          colors={colors}
          subtitle={`${win.label} vs ${win.pyLabel} · ${label} · ${split ? "Bars split by the region that drove the change" : "Hover for sales and gross margin"}`}
        />

        <Card title="Sales by channel" subtitle={`${win.label} · ${label}${split ? " · Bars split by region" : ""}`}>
          <div className="table-scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Sales</th>
                  <th className="num">Sales vs prior year</th>
                  <th className="num">Gross margin %</th>
                  <th className="num">Gross margin vs prior year</th>
                </tr>
              </thead>
              <tbody>
                {channelRows.map((c) => {
                  const [group, seg] = c.key.split("|");
                  return (
                    <tr key={c.key}>
                      <td>
                        {seg}
                        <div className="muted small">{group}</div>
                      </td>
                      <td>
                        <div className="bar-cell">
                          {split ? (
                            <InlineStack
                              row={c}
                              split={splitRegions}
                              colors={colors}
                              max={maxChannel}
                              field={(r) => `sales:${r}`}
                            />
                          ) : (
                            <InlineBar value={c.sales} max={maxChannel} color={t.series1} />
                          )}
                          <span>{money(c.sales)}</span>
                        </div>
                      </td>
                      <td className="num">
                        <Delta value={c.changePct} text={pct(c.changePct)} />
                      </td>
                      <td className="num">{pct(c.gmPct, 1, false)}</td>
                      <td className="num">
                        <Delta value={c.pyGmPct === null ? null : c.gmPct - c.pyGmPct} text={pp(c.gmPct, c.pyGmPct)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {split && <RegionLegend regions={splitRegions} colors={colors} />}
        </Card>

        <Card
          title="Top 10 customers by sales"
          subtitle={`${win.label} · ${label} · ${pct(topCustomers.reduce((s, c) => s + c.sales, 0) / k.sales, 0, false)} of sales`}
        >
          <table className="tbl">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Sales</th>
                <th className="num">Sales vs prior year</th>
                <th className="num">Gross margin %</th>
              </tr>
            </thead>
            <tbody>
              {topCustomers.map((c) => (
                <tr key={c.key}>
                  <td>
                    {custDim.get(c.key)?.name ?? c.key}
                    <div className="muted small">
                      {custDim.get(c.key)?.segment} · {custDim.get(c.key)?.sales_rep} · {custRegion.get(c.key)}
                    </div>
                  </td>
                  <td>
                    <div className="bar-cell">
                      <InlineBar
                        value={c.sales}
                        max={maxCust}
                        color={split ? (colors[custRegion.get(c.key)]?.color ?? t.series1) : t.series1}
                      />
                      <span>{money(c.sales)}</span>
                    </div>
                  </td>
                  <td className="num">
                    <Delta value={c.changePct} text={pct(c.changePct)} />
                  </td>
                  <td className="num">{pct(c.gmPct, 1, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Largest customer declines vs prior year" subtitle={`${win.label} vs ${win.pyLabel} · ${label}`}>
          <table className="tbl">
            <thead>
              <tr>
                <th>Customer</th>
                <th className="num">Sales</th>
                <th className="num">Prior year sales</th>
                <th className="num">Change</th>
              </tr>
            </thead>
            <tbody>
              {decliners.map((c) => (
                <tr key={c.key}>
                  <td>
                    {custDim.get(c.key)?.name ?? c.key}
                    <div className="muted small">
                      {custDim.get(c.key)?.sales_rep} · {pyRegion.get(c.key) ?? custRegion.get(c.key)}
                    </div>
                  </td>
                  <td className="num">{money(c.sales)}</td>
                  <td className="num">{money(c.pySales)}</td>
                  <td className="num">
                    <Delta value={c.change} text={`${money(c.change)} (${pct(c.changePct)})`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card
          title="Operating expenses vs budget by account group"
          subtitle={`${win.label} · ${label}${split ? " · Actual split by region" : ""}`}
        >
          <table className="tbl">
            <thead>
              <tr>
                <th>Account group</th>
                <th className="num">Actual</th>
                <th className="num">Budget</th>
                <th className="num">Variance</th>
                <th className="num">Actual vs prior year</th>
              </tr>
            </thead>
            <tbody>
              {opexGroups.map((g) => (
                <tr key={g.group}>
                  <td>
                    {g.group}
                    {split && (
                      <div style={{ marginTop: 4 }}>
                        <InlineStack row={g} split={splitRegions} colors={colors} max={maxOpex} />
                      </div>
                    )}
                  </td>
                  <td className="num">{money(g.actual)}</td>
                  <td className="num">{money(g.budget)}</td>
                  <td className="num">
                    <Delta
                      value={g.variance}
                      higherIsBetter={false}
                      text={`${money(g.variance)} (${pct(g.variancePct)})`}
                    />
                  </td>
                  <td className="num">
                    <Delta
                      value={change(g.actual, g.pyActual)}
                      higherIsBetter={false}
                      text={pct(change(g.actual, g.pyActual))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {split && <RegionLegend regions={splitRegions} colors={colors} />}
        </Card>

        <Card
          title="Largest operating expense overspends by account"
          subtitle={`${win.label} · All regions (account detail is company-wide)`}
        >
          <table className="tbl">
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Actual</th>
                <th className="num">Budget</th>
                <th className="num">Variance</th>
              </tr>
            </thead>
            <tbody>
              {opexAccounts
                .filter((a) => a.variance > 0)
                .slice(0, 8)
                .map((a) => (
                  <tr key={a.group + a.account}>
                    <td>
                      {a.account}
                      <div className="muted small">{a.group}</div>
                    </td>
                    <td className="num">{money(a.actual)}</td>
                    <td className="num">{money(a.budget)}</td>
                    <td className="num">
                      <Delta
                        value={a.variance}
                        higherIsBetter={false}
                        text={`${money(a.variance)} (${pct(a.variancePct)})`}
                      />
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Card>

        <Card
          title="Receivables ageing"
          subtitle="Undated snapshot (no as-of date in the data) · All regions · Not affected by filters"
        >
          <SegmentedBar
            total={arOpen}
            parts={[
              { name: "Current", value: arTot("current"), color: t.ordinal[1], textColor: "#0b0b0b" },
              { name: "1–30 days", value: arTot("d1_30"), color: t.ordinal[2], textColor: "#ffffff" },
              { name: "31–60 days", value: arTot("d31_60"), color: t.ordinal[3], textColor: "#ffffff" },
              { name: "60+ days", value: arTot("d60_plus"), color: t.ordinal[5], textColor: "#ffffff" },
            ]}
          />
          <h3>Largest balances overdue 31+ days</h3>
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Customer</th>
                <th className="num">Open balance</th>
                <th className="num">31–60 days</th>
                <th className="num">60+ days</th>
              </tr>
            </thead>
            <tbody>
              {[...ar]
                .sort((a, b) => b.d31_60 + b.d60_plus - (a.d31_60 + a.d60_plus))
                .slice(0, 5)
                .map((r) => (
                  <tr key={r.ar_account}>
                    <td>{r.name}</td>
                    <td className="num">{money(r.open)}</td>
                    <td className="num">{money(r.d31_60)}</td>
                    <td className="num">{money(r.d60_plus)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Card>

        <Card
          title="Inventory value by stock-turn band"
          subtitle={`Undated snapshot at cost · All regions · Not affected by filters · ${money(invTotal)} total, ${pct(invSlow / invTotal, 0, false)} turns under 3 times a year`}
        >
          <Columns
            t={t}
            rows={invBands}
            x="band"
            y="stock_value"
            color={t.series1}
            height={220}
            labelFormat={(v) => money(v)}
            tooltipRows={(p) => [
              [`${p.band} turns a year`, ""],
              ["Stock value", money(p.stock_value)],
              ["Share", pct(p.stock_value / invTotal, 0, false)],
              ["Items", p.items],
            ]}
          />
          <h3>Slow movers (under 3 turns a year) by stock value</h3>
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Stock value</th>
                <th className="num">Units</th>
              </tr>
            </thead>
            <tbody>
              {data.inventory_slow_movers.slice(0, 5).map((r) => (
                <tr key={r.item}>
                  <td>{r.item}</td>
                  <td className="num">{money(r.stock_value)}</td>
                  <td className="num">{full(r.stock_units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card
          title="Open order book by order month (YYYYMM)"
          subtitle={`${label} · ${money(openTotal)} open, of which ${money(openStale)} is dated 6+ months before the latest actuals month (${latest})`}
          className="span-2"
        >
          {split ? (
            <StackedColumns
              t={t}
              rows={openBook}
              x="period"
              split={splitRegions}
              colors={colors}
              height={220}
              tooltipTitle="Open orders,"
            />
          ) : (
            <Columns
              t={t}
              rows={openBook}
              x="period"
              y="amount"
              color={t.series1}
              height={200}
              labelFormat={(v) => (v > openTotal * 0.05 ? money(v) : "")}
              tooltipRows={(p) => [
                [p.period, ""],
                ["Open orders", full(p.amount)],
              ]}
            />
          )}
        </Card>

        <div id="dq" className="span-2">
          <DataQualityPanel
            manifest={manifest}
            dqReport={dqReport}
            browserChecks={checks}
            viewChecks={viewChecks}
            win={win}
          />
        </div>
      </div>

      <footer className="foot">
        <p>
          <b>How to read this.</b> Reporting month is YYYYMM. Sales budget is set by region and month. Gross margin =
          Sales Amount − Sales Cost Amount. Margin after opex = gross margin − regional operating expenses (from
          Expenses). OrderDate, Promised Delivery Date and the Late Shipment flag are not used, because they use a
          different date basis. Receivables and inventory have no snapshot date, so they are shown as undated positions.
        </p>
        <p className="muted small">
          Pipeline run {manifest.run_id} · generated {manifest.generated_at} · {manifest.datasets.length} pre-aggregated
          files, {Math.round(manifest.datasets.reduce((s, d) => s + d.bytes, 0) / 1024)} KB in total
        </p>
      </footer>
    </div>
  );
}

/** Region with the most sales for each customer in the window (customers sit in one region per year). */
function primaryRegion(rows, win, region) {
  const set = new Set(win.cur);
  const keep = inRegion(region);
  const best = new Map();
  for (const r of rows) {
    if (!set.has(r.period) || !keep(r)) continue;
    const k = `${r.customer_id}|${r.region}`;
    best.set(k, (best.get(k) || 0) + r.sales);
  }
  const out = new Map();
  for (const [k, v] of best) {
    const [id, reg] = k.split("|");
    if (!out.has(id) || v > out.get(id).v) out.set(id, { reg, v });
  }
  return new Map([...out].map(([id, o]) => [id, o.reg]));
}

function groupTurnBands(inv) {
  const bands = [
    ["Under 3", 0, 3],
    ["3–6", 3, 6],
    ["6–12", 6, 12],
    ["12–24", 12, 24],
    ["24–48", 24, 48],
    ["48+", 48, Infinity],
  ];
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
function buildAttention({
  k,
  win,
  regionsTbl,
  products,
  opexAccounts,
  openTotal,
  openStale,
  arOpen,
  arOverdue31,
  invTotal,
  invSlow,
  region,
  concentration,
}) {
  const out = [];
  if (concentration.lostCount > 0 && concentration.lostPySales > 0.05 * k.pySales) {
    out.push({
      s: { level: "critical", icon: "✕", label: "Needs attention" },
      text: `Customer concentration: the top 3 customers are ${pct(concentration.top3Share, 0, false)} of sales. ${concentration.lostCount} customers with ${money(concentration.lostPySales)} of sales in ${win.pyLabel} have bought nothing this period (${concentration.activeNow} active vs ${concentration.activePy}).`,
    });
  }
  out.push({
    s: status(k.salesVsBudget),
    text: `Sales ${money(k.sales)} are ${pct(k.salesVsBudget)} vs budget (${money(k.budgetGap)}) and ${pct(k.salesVsPy)} vs ${win.pyLabel}.`,
  });
  const inSel = regionsTbl.filter(inRegion(region)); // already sorted worst budget variance first
  if (inSel.length > 1) {
    const worst = inSel[0];
    if (worst && worst.salesVsBudget < 0) {
      out.push({
        s: status(worst.salesVsBudget),
        text: `${worst.region} is the furthest behind budget: ${pct(worst.salesVsBudget)} (${money(worst.budgetGap)}).`,
      });
    }
    const gmDrop = [...inSel]
      .filter((r) => r.pyGmPct !== null)
      .sort((a, b) => a.gmPct - a.pyGmPct - (b.gmPct - b.pyGmPct))[0];
    if (gmDrop && gmDrop.gmPct < gmDrop.pyGmPct) {
      out.push({
        s: { level: "warning", icon: "!", label: "Watch" },
        text: `${gmDrop.region} gross margin fell from ${pct(gmDrop.pyGmPct, 1, false)} to ${pct(gmDrop.gmPct, 1, false)} (${pp(gmDrop.gmPct, gmDrop.pyGmPct)}).`,
      });
    }
  }
  const gm = k.gmPct - k.pyGmPct;
  if (Number.isFinite(gm)) {
    out.push({
      s: gm >= 0 ? { level: "good", icon: "✓", label: "On track" } : { level: "warning", icon: "!", label: "Watch" },
      text: `Gross margin is ${pct(k.gmPct, 1, false)}, ${pp(k.gmPct, k.pyGmPct)} vs prior year.`,
    });
  }
  const pdrop = [...products].sort((a, b) => a.change - b.change)[0];
  if (pdrop && pdrop.change < 0) {
    out.push({
      s: { level: "warning", icon: "!", label: "Watch" },
      text: `${pdrop.key} has the largest product decline: ${money(pdrop.change)} (${pct(pdrop.changePct)}) vs prior year.`,
    });
  }
  out.push({
    s: status(k.opexVsBudget, { higherIsBetter: false }),
    text: `Operating expenses are ${pct(k.opexVsBudget)} vs budget${opexAccounts[0]?.variance > 0 && region === ALL ? `. The largest overspend is ${opexAccounts[0].account} at ${money(opexAccounts[0].variance)}` : ""}.`,
  });
  if (openTotal > 0 && openStale / openTotal > 0.25) {
    out.push({
      s: { level: "critical", icon: "✕", label: "Needs attention" },
      text: `${money(openStale)} of the ${money(openTotal)} open order book (${pct(openStale / openTotal, 0, false)}) is 6+ months old. Check whether these orders are still deliverable or should be cancelled.`,
    });
  }
  out.push({
    s:
      arOverdue31 / arOpen > 0.05
        ? { level: "warning", icon: "!", label: "Watch" }
        : { level: "good", icon: "✓", label: "On track" },
    text: `Receivables: ${money(arOverdue31)} (${pct(arOverdue31 / arOpen, 0, false)} of ${money(arOpen)} open) is overdue 31+ days. Undated snapshot.`,
  });
  out.push({
    s:
      invSlow / invTotal > 0.3
        ? { level: "warning", icon: "!", label: "Watch" }
        : { level: "good", icon: "✓", label: "On track" },
    text: `Inventory: ${money(invSlow)} (${pct(invSlow / invTotal, 0, false)} of ${money(invTotal)}) turns under 3 times a year. Undated snapshot.`,
  });
  const order = { critical: 0, warning: 1, good: 2, none: 3 };
  return out.sort((a, b) => order[a.s.level] - order[b.s.level]);
}
