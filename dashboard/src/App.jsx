import React, { useEffect, useMemo, useState } from "react";
import { loadLazyDatasets, loadVerifiedData } from "./data/integrity.js";
import {
  ALL,
  SLOW_MOVER_MAX_TURNS,
  OPEN_LAYERS,
  actualPeriods,
  comparisonWindow,
  compareBy,
  compareBySplit,
  copiedMonths,
  customerSummary,
  expenseAccounts,
  expenseByGroupSplit,
  inRegion,
  inventorySummary,
  kpis,
  latestActualPeriod,
  monthCopyIndex,
  monthlyTrend,
  openOrderBook,
  openOrderSummary,
  openOrdersTop,
  primaryRegion,
  productDrivers,
  receivablesSummary,
  reconcileView,
  salesRepBreakdown,
  regionTable,
  regionsOf,
  selectionLabel,
  toSelection,
  trendByRegion,
} from "./data/metrics.js";
import { STATUS, money, pct, percentDiff, full, status } from "./format.js";
import { openLayerColors, regionColors, useTheme } from "./theme.js";
import { Card, Delta, InlineBar, StatTile, StatusChip } from "./components/ui.jsx";
import { SalesRepPanel } from "./components/SalesReps.jsx";
import { ProductDrillPanel } from "./components/ProductDrill.jsx";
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
  const latest = useMemo(() => latestActualPeriod(calendar, data.region_month), [data]);
  const [period, setPeriod] = useState(latest);
  const [mode, setMode] = useState("ytd");
  const regions = useMemo(() => [...new Set(data.region_month.map((r) => r.region))].sort(), [data]);
  // Filters can be preset from the URL, e.g. ?regions=Asia,Europe&split=1, so a view can be shared.
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const [picked, setPicked] = useState(() => {
    const fromUrl = (params.get("regions") || "").split(",").filter((r) => regions.includes(r));
    return fromUrl.length ? regions.filter((r) => fromUrl.includes(r)) : regions;
  });
  const [split, setSplit] = useState(params.get("split") === "1");
  // Customer and item detail: loaded and verified after the page is shown (lazy datasets in the manifest).
  const [detail, setDetail] = useState({ status: "loading" });
  useEffect(() => {
    loadLazyDatasets(manifest)
      .then((r) => setDetail({ status: "ready", ...r }))
      .catch((error) => setDetail({ status: "failed", error }));
  }, [manifest]);
  const withDetail = useMemo(() => (detail.status === "ready" ? { ...data, ...detail.data } : data), [data, detail]);
  const [repChannel, setRepChannel] = useState(ALL);
  const [repGroup, setRepGroup] = useState(ALL);
  const [drillGroup, setDrillGroup] = useState(null);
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

  // Click = show only that region. Ctrl/⌘-click = add or remove it, to compare a few regions.
  // From "All", a Ctrl-click starts a new selection with just that region.
  const onlyRegion = (r) => setPicked([r]);
  const toggleRegion = (r) =>
    setPicked((p) => {
      if (p.length === regions.length) return [r];
      if (p.includes(r)) return p.length > 1 ? p.filter((x) => x !== r) : p; // never leave nothing selected
      return regions.filter((x) => x === r || p.includes(x));
    });
  const pickRegion = (e, r) => (e.ctrlKey || e.metaKey ? toggleRegion(r) : onlyRegion(r));
  const isPicked = (r) => region !== ALL && picked.includes(r); // chips show ticks only for a subset

  const win = useMemo(() => comparisonWindow(calendar, period, mode), [calendar, period, mode]);
  const viewChecks = useMemo(() => reconcileView(data, win, region), [data, win, region]);
  const viewFailures = viewChecks.filter((c) => c.status === "FAIL");

  const k = useMemo(() => kpis(data, win, region), [data, win, region]);
  // Monthly sales filters, also kept in the URL (?channel=...&group=...) so the view can be shared.
  const [trendChannel, setTrendChannel] = useState(() => params.get("channel") || ALL);
  const [trendGroup, setTrendGroup] = useState(() => params.get("group") || ALL);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    trendChannel === ALL ? p.delete("channel") : p.set("channel", trendChannel);
    trendGroup === ALL ? p.delete("group") : p.set("group", trendGroup);
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [trendChannel, trendGroup]);
  const trendFilter = useMemo(() => ({ channel: trendChannel, productGroup: trendGroup }), [trendChannel, trendGroup]);
  const trendFiltered = trendChannel !== ALL || trendGroup !== ALL;
  const trend = useMemo(
    () => monthlyTrend(withDetail, region, calendar, trendFilter),
    [withDetail, region, calendar, trendFilter],
  );
  const regionsTbl = useMemo(() => regionTable(data, win), [data, win]);
  const trendSplit = useMemo(
    () => (split ? trendByRegion(withDetail, splitRegions, calendar, trendFilter) : null),
    [split, withDetail, splitRegions, calendar, trendFilter],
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
  const custRegion = useMemo(() => primaryRegion(data.customer_month, win.cur, region), [data, win, region]);
  const opexGroups = useMemo(() => expenseByGroupSplit(data, win, splitRegions), [data, win, splitRegions]);
  const opexAccounts = useMemo(() => expenseAccounts(data, win), [data, win]);
  const openBook = useMemo(() => openOrderBook(data, region), [data, region]);
  const openTop = useMemo(() => openOrdersTop(data, region), [data, region]);
  const reps = useMemo(
    () =>
      salesRepBreakdown(withDetail, win, region, {
        channel: repChannel,
        productGroup: detail.status === "ready" ? repGroup : ALL,
      }),
    [withDetail, win, region, repChannel, repGroup, detail.status],
  );
  const repsAll = useMemo(() => salesRepBreakdown(data, win, region), [data, win, region]);
  const groupsByChange = useMemo(() => [...products].sort((a, b) => a.change - b.change), [products]);
  const worstGroup = groupsByChange[0]?.key ?? null;
  const shownGroup = drillGroup && groupsByChange.some((g) => g.key === drillGroup) ? drillGroup : worstGroup;
  const drivers = useMemo(
    () => (detail.status === "ready" && shownGroup ? productDrivers(withDetail, win, region, shownGroup) : null),
    [withDetail, win, region, shownGroup, detail.status],
  );
  const worstDrivers = useMemo(
    () => (detail.status === "ready" && worstGroup ? productDrivers(withDetail, win, region, worstGroup) : null),
    [withDetail, win, region, worstGroup, detail.status],
  );
  const channelNames = useMemo(() => [...new Set(data.customers.map((c) => c.segment))].sort(), [data]);
  const productGroupNames = useMemo(() => [...new Set(data.product_month.map((r) => r.product_group))].sort(), [data]);
  const copyIndex = useMemo(() => monthCopyIndex(data), [data]);

  // Fail closed: if the view's own totals disagree, show no numbers.
  if (viewFailures.length) {
    return (
      <IntegrityFailure
        error={{ failures: viewFailures.map((c) => ({ id: "F06.view", description: c.description, details: c })) }}
      />
    );
  }

  const sel = calendar.find((c) => c.period === period);

  // AR + inventory are undated snapshots: shown company-wide, independent of filters.
  const ar = receivablesSummary(data.ar_accounts);
  const inv = inventorySummary(data.inventory_by_class);
  const open = openOrderSummary(data, region);
  const copies = copiedMonths(data, win.cur);
  // Largest operating expense overspend in the selected month (account detail is company-wide).
  const monthOverspends = expenseAccounts(data, { cur: [period], py: [] });
  const worstOverspend = monthOverspends[0]?.variance > 0 ? monthOverspends[0] : null;
  const nextOverspend = monthOverspends[1]?.variance > 0 ? monthOverspends[1] : null;
  const monthName = (p) => {
    const c = calendar.find((x) => x.period === p);
    return c ? `${c.month_label} ${c.fiscal_year}` : p;
  };
  const layerKeys = OPEN_LAYERS.map((l) => l.key);
  const layerColors = openLayerColors(t, layerKeys);
  const layerLabels = Object.fromEntries(OPEN_LAYERS.map((l) => [l.key, l.label]));
  const cust = customerSummary(customers, k.sales, k.pySales);
  const attention = buildAttention({
    k,
    win,
    regionsTbl,
    products,
    opexAccounts,
    open,
    ar,
    inv,
    region,
    cust,
    latest,
    copies,
    reps: repsAll,
    worstDrivers,
  });

  const maxCust = Math.max(...cust.top10.map((c) => c.sales), 1);
  const pyRegion = primaryRegion(data.customer_month, win.py, region); // where lost customers used to buy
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
                    {copyIndex.get(m)?.is_copy ? ` (repeats ${copyIndex.get(m).match_period})` : ""}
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
            aria-pressed={isPicked(r)}
            onClick={(e) => pickRegion(e, r)}
            title="Click to show only this region. Ctrl-click (⌘-click on Mac) to add or remove it."
          >
            <span className="tick" aria-hidden="true">
              {isPicked(r) ? "✓" : ""}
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

      {copies.map((c) => (
        <p key={c.period} className="notice copy" role="alert">
          <b>Copied data: {c.period}</b> repeats {c.match_period}. {pct(c.identical_share, 0, false)} of its{" "}
          {c.lines.toLocaleString("en-GB")} invoice lines ({money(c.identical_sales)} of {money(c.sales)} sales) are
          identical to {c.match_period} in customer, item, quantity and amount; only the invoice numbers differ.{" "}
          {win.cur.length > 1 ? "It is included in the year-to-date figures. " : ""}Treat its actuals with caution.
          Pipeline check V13.
        </p>
      ))}

      <section className="tiles" aria-label="Headline figures">
        <StatTile hero label={`Sales, ${win.label}`} value={money(k.sales)}>
          <Delta value={k.salesVsBudget} text={pct(k.salesVsBudget)} suffix={`vs budget ${money(k.budget)}`} />
          <Delta value={k.salesVsPy} text={pct(k.salesVsPy)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Gross margin" value={pct(k.gmPct, 1, false)}>
          <span className="muted">{money(k.margin)} margin</span>
          <Delta value={k.gmChange} text={percentDiff(k.gmPct, k.pyGmPct)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Operating expenses" value={money(k.opex)}>
          <Delta
            value={k.opexVsBudget}
            higherIsBetter={false}
            text={pct(k.opexVsBudget)}
            suffix={`vs budget ${money(k.opexBudget)}`}
          />
          <Delta value={k.opexVsPy} higherIsBetter={false} text={pct(k.opexVsPy)} suffix="vs prior year" />
        </StatTile>
        <StatTile label="Margin after opex" value={money(k.contribution)}>
          <span className="muted">{pct(k.contributionPct, 1, false)} of sales</span>
          <Delta value={k.contributionChange} text={money(k.contributionChange)} suffix="vs prior year" />
        </StatTile>
        <StatTile
          label={`Largest operating expense overspend, ${monthName(period)}`}
          value={worstOverspend ? worstOverspend.account : "None"}
          textValue
        >
          {worstOverspend ? (
            <>
              <Delta
                value={worstOverspend.variance}
                higherIsBetter={false}
                text={`${money(worstOverspend.variance)}${worstOverspend.variancePct === null ? "" : ` (${pct(worstOverspend.variancePct)})`}`}
                suffix="over budget"
              />
              <span className="muted">
                {money(worstOverspend.actual)} actual vs {money(worstOverspend.budget)} budget · {worstOverspend.group}
              </span>
              {nextOverspend && (
                <span className="muted">
                  Next: {nextOverspend.account} ({money(nextOverspend.variance)})
                </span>
              )}
              <span className="muted">{region === ALL ? "All regions" : "Company-wide (no region detail)"}</span>
            </>
          ) : (
            <span className="muted">No account is over budget in {monthName(period)}</span>
          )}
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
          {(() => {
            const filterNames = [trendChannel, trendGroup].filter((x) => x !== ALL);
            const controls = (
              <div className="rep-filters" role="group" aria-label="Monthly sales filters">
                <label>
                  Channel{" "}
                  <select value={trendChannel} onChange={(e) => setTrendChannel(e.target.value)}>
                    <option value={ALL}>All channels</option>
                    {channelNames.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Product group{" "}
                  <select value={trendGroup} onChange={(e) => setTrendGroup(e.target.value)}>
                    <option value={ALL}>All product groups</option>
                    {productGroupNames.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
            const compare = trendFiltered ? "py" : "budget";
            const what = trendFiltered
              ? `Monthly sales vs prior year · ${filterNames.join(" · ")}`
              : "Monthly sales vs budget";
            const note = trendFiltered
              ? "Budget is set by region and month only, so a channel or product group is compared with the same month a year earlier"
              : `Budget runs to Dec 2012, actuals end ${latest}`;
            const subtitle = `${label} · ${note} · Shaded area is the selected period`;
            if ((split && !trendSplit) || (!split && !trend))
              return (
                <Card title={what} subtitle={subtitle} aside={controls}>
                  <p className="muted">
                    {detail.status === "failed"
                      ? "Channel and product group together need the customer detail, which failed its data checks."
                      : "Loading and verifying the customer detail needed for channel and product group together…"}
                  </p>
                </Card>
              );
            return split ? (
              <TrendSmallMultiples
                t={t}
                series={trendSplit}
                win={win}
                colors={colors}
                title={`${what} by region`}
                subtitle={subtitle}
                compare={compare}
                controls={controls}
              />
            ) : (
              <TrendChart
                t={t}
                rows={trend}
                win={win}
                title={what}
                subtitle={subtitle}
                compare={compare}
                controls={controls}
              />
            );
          })()}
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
                    className={isPicked(r.region) ? "row-on" : picked.includes(r.region) ? "" : "row-off"}
                    onClick={(e) => pickRegion(e, r.region)}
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
                      <Delta value={r.gmChange} text={percentDiff(r.gmPct, r.pyGmPct)} />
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
            Click a region to show only that region; Ctrl-click to add or remove regions; use All in the filter bar to
            reset. Faded rows are outside the region filter. Status: ✓ On track (at or above budget) · ! Watch (up to 5%
            below) · ✕ Needs attention (more than 5% below).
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
                        <Delta value={c.gmChange} text={percentDiff(c.gmPct, c.pyGmPct)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {split && <RegionLegend regions={splitRegions} colors={colors} />}
        </Card>

        <ProductDrillPanel
          groups={groupsByChange}
          selected={shownGroup}
          onSelect={setDrillGroup}
          drivers={drivers}
          status={detail.status}
          win={win}
          label={label}
        />

        <Card
          title="Top 10 customers by sales"
          subtitle={`${win.label} · ${label} · ${pct(cust.top10Share, 0, false)} of sales`}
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
              {cust.top10.map((c) => (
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
              {cust.decliners.map((c) => (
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

        <SalesRepPanel
          reps={reps}
          win={win}
          label={label}
          channels={channelNames}
          groups={groupsByChange.map((g) => g.key).sort()}
          channel={repChannel}
          setChannel={setRepChannel}
          group={repGroup}
          setGroup={setRepGroup}
          detailStatus={detail.status}
        />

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
                    <Delta value={g.actualVsPy} higherIsBetter={false} text={pct(g.actualVsPy)} />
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
            total={ar.open}
            parts={[
              { name: "Current", value: ar.current, color: t.ordinal[1], textColor: "#0b0b0b" },
              { name: "1–30 days", value: ar.d1_30, color: t.ordinal[2], textColor: "#ffffff" },
              { name: "31–60 days", value: ar.d31_60, color: t.ordinal[3], textColor: "#ffffff" },
              { name: "60+ days", value: ar.d60_plus, color: t.ordinal[5], textColor: "#ffffff" },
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
              {ar.mostOverdue.map((r) => (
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
          subtitle={`Undated snapshot at cost · All regions · Not affected by filters · ${money(inv.total)} total, ${pct(inv.slowShare, 0, false)} turns under ${SLOW_MOVER_MAX_TURNS} times a year`}
        >
          <Columns
            t={t}
            rows={inv.bands}
            x="band"
            y="stock_value"
            color={t.series1}
            height={220}
            labelFormat={(v) => money(v)}
            tooltipRows={(p) => [
              [`${p.band} turns a year`, ""],
              ["Stock value", money(p.stock_value)],
              ["Share", pct(p.share, 0, false)],
              ["Items", p.items],
            ]}
          />
          <h3>Slow movers (under {SLOW_MOVER_MAX_TURNS} turns a year) by stock value</h3>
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
          subtitle={`${label} · ${money(open.total)} reported, ${money(open.flagged)} flagged (${pct(open.flaggedShare, 0, false)}). Each line counts once, in the first layer that applies. Age is measured from the latest actuals month (${latest}).`}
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
            <StackedColumns
              t={t}
              rows={openBook}
              x="period"
              split={layerKeys}
              colors={layerColors}
              labels={layerLabels}
              height={220}
              tooltipTitle="Open orders,"
            />
          )}
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Layer</th>
                <th>Rule</th>
                <th className="num">Amount</th>
                <th className="num">Share</th>
              </tr>
            </thead>
            <tbody>
              {open.layers.map((l) => (
                <tr key={l.key}>
                  <td>
                    <span className="sw" style={{ background: layerColors[l.key].color }} /> {l.label}
                  </td>
                  <td className="muted">{l.note}</td>
                  <td className="num">{money(l.amount)}</td>
                  <td className="num">{pct(l.share, 0, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Largest open orders</h3>
          <div className="table-scroll">
            <table className="tbl tbl-tight">
              <thead>
                <tr>
                  <th>Order number</th>
                  <th>Customer</th>
                  <th>Region</th>
                  <th>Order months (YYYYMM)</th>
                  <th className="num">Lines</th>
                  <th className="num">Amount</th>
                  <th className="num">Flagged amount</th>
                  <th>Flags</th>
                </tr>
              </thead>
              <tbody>
                {openTop.map((r) => (
                  <tr key={`${r.order_number}|${r.region}|${r.customer_id}`}>
                    <td>{r.order_number}</td>
                    <td>{r.customer}</td>
                    <td>{r.region}</td>
                    <td>
                      {r.first_period === r.last_period ? r.first_period : `${r.first_period} to ${r.last_period}`}
                    </td>
                    <td className="num">{r.lines.toLocaleString("en-GB")}</td>
                    <td className="num">{money(r.amount)}</td>
                    <td className="num">{money(r.flagged_amount)}</td>
                    <td>
                      {r.flags
                        ? r.flags
                            .split(", ")
                            .map((f) => layerLabels[f] ?? f)
                            .join("; ")
                        : "None"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div id="dq" className="span-2">
          <DataQualityPanel
            manifest={manifest}
            dqReport={dqReport}
            browserChecks={detail.status === "ready" ? [...checks, ...detail.checks] : checks}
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

/** Thresholds for the attention list (shares of the relevant total). */
const LOST_CUSTOMER_SALES_SHARE = 0.05; // lost customers' prior-year sales above this share of prior-year sales
const FLAGGED_ORDER_SHARE = 0.25; // flagged part of the open order book
const AR_OVERDUE_SHARE = 0.05; // receivables overdue 31+ days
const SLOW_INVENTORY_SHARE = 0.3; // inventory value turning under SLOW_MOVER_MAX_TURNS a year

/** " Largest contributions: customer X (…) and item Y (…)." once the detail has loaded and reconciled. */
function driverText(d, group) {
  if (!d || d.group !== group || !d.reconciles) return "";
  const c = d.customers.top[0];
  const i = d.items.top[0];
  if (!c || !i) return "";
  return ` Largest contributions: customer ${c.name} (${money(c.change)}) and item ${i.name} (${money(i.change)}).`;
}

/** Plain-language call-outs, ordered by severity. Every number comes from metrics.js. */
function buildAttention({
  k,
  win,
  regionsTbl,
  products,
  opexAccounts,
  open,
  ar,
  inv,
  region,
  cust,
  latest,
  copies,
  reps,
  worstDrivers,
}) {
  const out = [];
  for (const c of copies) {
    out.push({
      s: STATUS.critical,
      text: `${c.period} looks copied: ${pct(c.identical_share, 0, false)} of its invoice lines (${money(c.identical_sales)}) repeat ${c.match_period} exactly. Confirm the month's actuals before relying on them.`,
    });
  }
  const worstRep = reps[0];
  if (worstRep && worstRep.change < 0 && worstRep.stoppedCount > 0) {
    out.push({
      s: STATUS.watch,
      text: `Sales rep ${worstRep.rep} has the largest decline: ${money(worstRep.change)} vs prior year, with ${worstRep.stoppedCount} of ${worstRep.activePy} customers no longer buying.`,
    });
  }
  if (cust.lostCount > 0 && cust.lostPyShare > LOST_CUSTOMER_SALES_SHARE) {
    out.push({
      s: STATUS.critical,
      text: `Customer concentration: the top 3 customers are ${pct(cust.top3Share, 0, false)} of sales. ${cust.lostCount} customers with ${money(cust.lostPySales)} of sales in ${win.pyLabel} have bought nothing this period (${cust.activeNow} active vs ${cust.activePy}).`,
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
    const gmDrop = inSel.filter((r) => r.gmChange !== null).sort((a, b) => a.gmChange - b.gmChange)[0];
    if (gmDrop && gmDrop.gmChange < 0) {
      out.push({
        s: STATUS.watch,
        text: `${gmDrop.region} gross margin fell from ${pct(gmDrop.pyGmPct, 1, false)} to ${pct(gmDrop.gmPct, 1, false)} (${percentDiff(gmDrop.gmPct, gmDrop.pyGmPct)}).`,
      });
    }
  }
  if (Number.isFinite(k.gmChange)) {
    out.push({
      s: k.gmChange >= 0 ? STATUS.good : STATUS.watch,
      text: `Gross margin is ${pct(k.gmPct, 1, false)}, ${percentDiff(k.gmPct, k.pyGmPct)} vs prior year.`,
    });
  }
  const pdrop = [...products].sort((a, b) => a.change - b.change)[0];
  if (pdrop && pdrop.change < 0) {
    out.push({
      s: STATUS.watch,
      text: `${pdrop.key} has the largest product decline: ${money(pdrop.change)} (${pct(pdrop.changePct)}) vs prior year.${driverText(worstDrivers, pdrop.key)}`,
    });
  }
  out.push({
    s: status(k.opexVsBudget, { higherIsBetter: false }),
    text: `Operating expenses are ${pct(k.opexVsBudget)} vs budget${opexAccounts[0]?.variance > 0 && region === ALL ? `. The largest overspend is ${opexAccounts[0].account} at ${money(opexAccounts[0].variance)}` : ""}.`,
  });
  if (open.total > 0 && open.flaggedShare > FLAGGED_ORDER_SHARE) {
    out.push({
      s: STATUS.critical,
      text: `Open order book: ${money(open.total)} reported, but ${money(open.duplicateOrOversized)} is duplicate copies or lines larger than the item has ever invoiced, and ${money(open.lapsed)} is for customers with no sales in ${latest.slice(0, 4)}. Only ${money(open.recent)} is recent and unflagged. Review before using it as a sales pipeline.`,
    });
  }
  out.push({
    s: ar.overdue31Share > AR_OVERDUE_SHARE ? STATUS.watch : STATUS.good,
    text: `Receivables: ${money(ar.overdue31)} (${pct(ar.overdue31Share, 0, false)} of ${money(ar.open)} open) is overdue 31+ days. Undated snapshot.`,
  });
  out.push({
    s: inv.slowShare > SLOW_INVENTORY_SHARE ? STATUS.watch : STATUS.good,
    text: `Inventory: ${money(inv.slow)} (${pct(inv.slowShare, 0, false)} of ${money(inv.total)}) turns under ${SLOW_MOVER_MAX_TURNS} times a year. Undated snapshot.`,
  });
  const order = { critical: 0, warning: 1, good: 2, none: 3 };
  return out.sort((a, b) => order[a.s.level] - order[b.s.level]);
}
