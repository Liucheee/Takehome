import React, { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { money, pct, full } from "../format.js";
import { trendWindowTotal } from "../data/metrics.js";
import { Card, ChartTooltip, TableToggle } from "./ui.jsx";

const axisProps = (t) => ({
  stroke: t.axis,
  tick: { fill: t.ink2, fontSize: 12 },
  tickLine: false,
});

/* ---------------------------------------------------------------- trend */

/** What the monthly trend is compared with: budget (region level only) or the same month a year earlier. */
const COMPARE = {
  budget: { key: "budget", label: "Budget", vs: "vsBudget", vsLabel: "Sales vs budget", short: "vs budget" },
  py: { key: "py", label: "Prior year sales", vs: "vsPy", vsLabel: "Sales vs prior year", short: "vs prior year" },
};

export function TrendChart({ t, rows, win, title, subtitle, compare = "budget", controls = null }) {
  const [showTable, setShowTable] = useState(false);
  const c = COMPARE[compare];
  const first = rows.find((r) => r.period === win.cur[0])?.label;
  const last = rows.find((r) => r.period === win.cur.at(-1))?.label;
  return (
    <Card
      title={title}
      subtitle={subtitle}
      aside={
        <div className="card-controls">
          {controls}
          <TableToggle showTable={showTable} setShowTable={setShowTable} />
        </div>
      }
    >
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Actual sales</th>
                <th className="num">{c.label}</th>
                <th className="num">{c.vsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.period}>
                  <td>{r.period}</td>
                  <td className="num">{r.actual === null ? "No actuals" : full(r.actual)}</td>
                  <td className="num">{r[c.key] === null ? "–" : full(r[c.key])}</td>
                  <td className="num">{pct(r[c.vs])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={rows} margin={{ top: 12, right: 24, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} vertical={false} />
            {first && last && (
              <ReferenceArea
                x1={first}
                x2={last}
                fill={t.wash}
                stroke="none"
                ifOverflow="extendDomain"
                label={{ value: "Selected period", position: "insideTop", fill: t.ink2, fontSize: 11 }}
              />
            )}
            <XAxis dataKey="label" {...axisProps(t)} interval={2} />
            <YAxis {...axisProps(t)} tickFormatter={(v) => money(v, 1)} axisLine={false} width={56} />
            <Tooltip
              cursor={{ stroke: t.axis }}
              content={
                <ChartTooltip
                  rows={(p) => [
                    ["Actual sales", p.actual === null ? "No actuals" : money(p.actual), t.series1],
                    [c.label, p[c.key] === null ? "–" : money(p[c.key]), t.ink2],
                    [c.vsLabel, pct(p[c.vs])],
                  ]}
                />
              }
            />
            <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, color: t.ink2 }} />
            <Line
              name={c.label}
              dataKey={c.key}
              stroke={t.ink2}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              dot={false}
              isAnimationActive={false}
            />
            <Line
              name="Actual sales"
              dataKey="actual"
              stroke={t.series1}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 5, stroke: t.surface, strokeWidth: 2 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------- diverging change bars */

/** Legend for the region split: swatch beside text, text stays in text ink. */
export function RegionLegend({ regions, colors, labels = {} }) {
  return (
    <p className="legend-note">
      {regions.map((r) => (
        <span key={r} className="legend-item">
          <span className="sw" style={{ background: colors[r].color }} />
          {labels[r] ?? r}
        </span>
      ))}
    </p>
  );
}

/** One small chart per region. Each panel has its own y-scale because regions differ ~200x in size. */
export function TrendSmallMultiples({ t, series, win, colors, title, subtitle, compare = "budget", controls = null }) {
  const [showTable, setShowTable] = useState(false);
  const c = COMPARE[compare];
  return (
    <Card
      title={title}
      subtitle={subtitle}
      aside={
        <div className="card-controls">
          {controls}
          <TableToggle showTable={showTable} setShowTable={setShowTable} />
        </div>
      }
    >
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>Month</th>
                {series.map((s) => (
                  <th key={s.region} className="num" colSpan={2}>
                    {s.region}
                  </th>
                ))}
              </tr>
              <tr>
                <th />
                {series.map((s) => (
                  <React.Fragment key={s.region}>
                    <th className="num">Actual</th>
                    <th className="num">{c.label}</th>
                  </React.Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {series[0]?.rows.map((row, i) => (
                <tr key={row.period}>
                  <td>{row.period}</td>
                  {series.map((s) => (
                    <React.Fragment key={s.region}>
                      <td className="num">{s.rows[i].actual === null ? "–" : money(s.rows[i].actual)}</td>
                      <td className="num">{s.rows[i][c.key] === null ? "–" : money(s.rows[i][c.key])}</td>
                    </React.Fragment>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="multiples">
          {series.map(({ region, rows }) => {
            const first = rows.find((r) => r.period === win.cur[0])?.label;
            const last = rows.find((r) => r.period === win.cur.at(-1))?.label;
            const selected = trendWindowTotal(rows, win.cur);
            return (
              <div key={region} className="multiple">
                <div className="multiple-head">
                  <span>
                    <span className="sw" style={{ background: colors[region].color }} />
                    <b>{region}</b>
                  </span>
                  <span className="muted small">
                    {money(selected.actual)} · {pct(selected[c.vs])} {c.short}
                  </span>
                </div>
                <ResponsiveContainer width="100%" height={150}>
                  <LineChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={t.grid} vertical={false} />
                    {first && last && <ReferenceArea x1={first} x2={last} fill={t.wash} stroke="none" />}
                    <XAxis dataKey="label" {...axisProps(t)} interval={11} tick={{ fill: t.ink2, fontSize: 10 }} />
                    <YAxis
                      {...axisProps(t)}
                      tickFormatter={(v) => money(v, 1)}
                      axisLine={false}
                      width={46}
                      tick={{ fill: t.ink2, fontSize: 10 }}
                      tickCount={3}
                    />
                    <Tooltip
                      cursor={{ stroke: t.axis }}
                      content={
                        <ChartTooltip
                          rows={(p) => [
                            [`${region}, ${p.label}`, ""],
                            ["Actual sales", p.actual === null ? "No actuals" : money(p.actual), colors[region].color],
                            [c.label, p[c.key] === null ? "–" : money(p[c.key]), t.ink2],
                          ]}
                        />
                      }
                    />
                    <Line
                      dataKey={c.key}
                      stroke={t.ink2}
                      strokeWidth={1.5}
                      strokeDasharray="6 4"
                      dot={false}
                      isAnimationActive={false}
                    />
                    <Line
                      dataKey="actual"
                      stroke={colors[region].color}
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                      isAnimationActive={false}
                      activeDot={{ r: 4, stroke: t.surface, strokeWidth: 2 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            );
          })}
        </div>
      )}
      <p className="legend-note">
        <span className="line-key" style={{ background: t.ink2 }} />
        {c.label} (dashed) · Actual sales (coloured line) · Each panel has its own scale
      </p>
    </Card>
  );
}

export function ChangeBars({ t, rows, title, subtitle, nameLabel, height, split, colors }) {
  const [showTable, setShowTable] = useState(false);
  const data = [...rows].sort((a, b) => b.change - a.change);
  if (split)
    return (
      <ChangeBarsSplit {...{ t, data, title, subtitle, nameLabel, height, split, colors, showTable, setShowTable }} />
    );
  return (
    <Card title={title} subtitle={subtitle} aside={<TableToggle showTable={showTable} setShowTable={setShowTable} />}>
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>{nameLabel}</th>
                <th className="num">Sales</th>
                <th className="num">Prior year sales</th>
                <th className="num">Change</th>
                <th className="num">Change %</th>
                <th className="num">Gross margin %</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.key}>
                  <td>{r.key}</td>
                  <td className="num">{money(r.sales)}</td>
                  <td className="num">{money(r.pySales)}</td>
                  <td className="num">{money(r.change)}</td>
                  <td className="num">{pct(r.changePct)}</td>
                  <td className="num">{pct(r.gmPct, 1, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={height || Math.max(220, data.length * 26 + 40)}>
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 56, left: 8, bottom: 4 }} barCategoryGap={4}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axisProps(t)} tickFormatter={(v) => money(v, 1)} />
            <YAxis type="category" dataKey="key" {...axisProps(t)} width={150} axisLine={false} interval={0} />
            <ReferenceLine x={0} stroke={t.axis} />
            <Tooltip
              cursor={{ fill: t.wash }}
              content={
                <ChartTooltip
                  rows={(p) => [
                    [p.key, ""],
                    ["Sales", money(p.sales)],
                    ["Prior year sales", money(p.pySales)],
                    ["Change", `${money(p.change)} (${pct(p.changePct)})`],
                    ["Gross margin %", pct(p.gmPct, 1, false)],
                  ]}
                />
              }
            />
            <Bar
              dataKey="change"
              maxBarSize={18}
              isAnimationActive={false}
              label={{ position: "right", fill: t.ink2, fontSize: 11, formatter: (v) => money(v) }}
            >
              {data.map((r) => (
                <Cell
                  key={r.key}
                  fill={r.change >= 0 ? t.up : t.down}
                  radius={r.change >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4]}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
      <p className="legend-note">
        <span className="sw" style={{ background: t.up }} /> Growth vs prior year
        <span className="sw" style={{ background: t.down, marginLeft: 12 }} /> Decline vs prior year
      </p>
    </Card>
  );
}

/** Each product's change vs prior year, stacked by the regions that drove it (growth right, decline left). */
function ChangeBarsSplit({ t, data, title, subtitle, nameLabel, height, split, colors, showTable, setShowTable }) {
  return (
    <Card title={title} subtitle={subtitle} aside={<TableToggle showTable={showTable} setShowTable={setShowTable} />}>
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>{nameLabel}</th>
                {split.map((r) => (
                  <th key={r} className="num">
                    {r}
                  </th>
                ))}
                <th className="num">Total change</th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.key}>
                  <td>{row.key}</td>
                  {split.map((r) => (
                    <td key={r} className="num">
                      {money(row[r] ?? 0)}
                    </td>
                  ))}
                  <td className="num">
                    <b>{money(row.change)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={height || Math.max(220, data.length * 26 + 40)}>
          <BarChart
            data={data}
            layout="vertical"
            stackOffset="sign"
            margin={{ top: 4, right: 24, left: 8, bottom: 4 }}
            barCategoryGap={4}
          >
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axisProps(t)} tickFormatter={(v) => money(v, 1)} />
            <YAxis type="category" dataKey="key" {...axisProps(t)} width={150} axisLine={false} interval={0} />
            <ReferenceLine x={0} stroke={t.axis} />
            <Tooltip
              cursor={{ fill: t.wash }}
              content={
                <ChartTooltip
                  rows={(p) => [
                    [`${p.key}: ${money(p.change)} (${pct(p.changePct)})`, ""],
                    ...split.filter((r) => Math.abs(p[r] ?? 0) >= 0.5).map((r) => [r, money(p[r]), colors[r].color]),
                  ]}
                />
              }
            />
            {split.map((r) => (
              <Bar
                key={r}
                dataKey={r}
                name={r}
                stackId="s"
                fill={colors[r].color}
                stroke={t.surface}
                strokeWidth={1}
                maxBarSize={18}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
      <RegionLegend regions={split} colors={colors} />
    </Card>
  );
}

/** Columns stacked by region (open order book). */
export function StackedColumns({ t, rows, x, split, colors, labels = {}, height = 200, tooltipTitle }) {
  const name = (r) => labels[r] ?? r;
  const [showTable, setShowTable] = useState(false);
  return (
    <>
      <div className="right">
        <TableToggle showTable={showTable} setShowTable={setShowTable} />
      </div>
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl tbl-tight">
            <thead>
              <tr>
                <th>{x}</th>
                {split.map((r) => (
                  <th key={r} className="num">
                    {name(r)}
                  </th>
                ))}
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row[x]}>
                  <td>{row[x]}</td>
                  {split.map((r) => (
                    <td key={r} className="num">
                      {full(row[r] ?? 0)}
                    </td>
                  ))}
                  <td className="num">
                    <b>{full(row.amount)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={height}>
          <BarChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid stroke={t.grid} vertical={false} />
            <XAxis dataKey={x} {...axisProps(t)} interval={0} fontSize={11} />
            <YAxis
              {...axisProps(t)}
              tickFormatter={(v) => money(v, 1)}
              axisLine={false}
              width={52}
              domain={[0, "auto"]}
              allowDataOverflow
            />
            <Tooltip
              cursor={{ fill: t.wash }}
              content={
                <ChartTooltip
                  rows={(p) => [
                    [`${tooltipTitle} ${p[x]}: ${money(p.amount)}`, ""],
                    ...split
                      .filter((r) => Math.abs(p[r] ?? 0) >= 0.5)
                      .map((r) => [name(r), money(p[r]), colors[r].color]),
                  ]}
                />
              }
            />
            {split.map((r) => (
              <Bar
                key={r}
                dataKey={r}
                name={name(r)}
                stackId="s"
                fill={colors[r].color}
                stroke={t.surface}
                strokeWidth={1}
                maxBarSize={24}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
      <RegionLegend regions={split} colors={colors} labels={labels} />
    </>
  );
}

/** Thin segmented bar for table cells: one row's total split by region (hover a part for its value). */
export function InlineStack({ row, split, colors, max, field = (r) => r }) {
  const totalWidth =
    max > 0 ? Math.max(0, Math.min(1, split.reduce((s, r) => s + Math.max(0, row[field(r)] ?? 0), 0) / max)) : 0;
  const sum = split.reduce((s, r) => s + Math.max(0, row[field(r)] ?? 0), 0);
  return (
    <span
      className="inline-stack"
      role="img"
      aria-label={split.map((r) => `${r} ${money(row[field(r)] ?? 0)}`).join(", ")}
    >
      <span className="inline-stack-fill" style={{ width: `${totalWidth * 100}%` }}>
        {split.map((r) => {
          const v = Math.max(0, row[field(r)] ?? 0);
          return v > 0 ? (
            <span key={r} style={{ flexGrow: v / sum, background: colors[r].color }} title={`${r}: ${full(v)}`} />
          ) : null;
        })}
      </span>
    </span>
  );
}

/* ---------------------------------------------------------------- simple column chart */

export function Columns({ t, rows, x, y, color, height = 200, yFormat = money, tooltipRows, labelFormat }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 0 }} barCategoryGap={2}>
        <CartesianGrid stroke={t.grid} vertical={false} />
        <XAxis dataKey={x} {...axisProps(t)} interval={0} fontSize={11} />
        <YAxis
          {...axisProps(t)}
          tickFormatter={(v) => yFormat(v, 1)}
          axisLine={false}
          width={52}
          domain={[0, "auto"]}
          allowDataOverflow
        />
        <Tooltip cursor={{ fill: t.wash }} content={<ChartTooltip rows={tooltipRows} />} />
        <Bar
          dataKey={y}
          maxBarSize={24}
          radius={[4, 4, 0, 0]}
          isAnimationActive={false}
          label={labelFormat ? { position: "top", fill: t.ink2, fontSize: 11, formatter: labelFormat } : false}
        >
          {rows.map((r, i) => (
            <Cell key={i} fill={Array.isArray(color) ? color[i % color.length] : color} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/* ---------------------------------------------------------------- tall segmented bar (AR ageing) */

export function SegmentedBar({ parts, total }) {
  return (
    <div>
      <div
        className="seg"
        role="img"
        aria-label={parts.map((p) => `${p.name}: ${money(p.value)} (${pct(p.value / total, 0, false)})`).join(", ")}
      >
        {parts
          .filter((p) => p.value > 0)
          .map((p) => {
            const share = p.value / total;
            return (
              <div
                key={p.name}
                className="seg-part"
                style={{ flexGrow: share, background: p.color, color: p.textColor }}
                title={`${p.name}: ${full(p.value)} (${pct(share, 1, false)})`}
              >
                {share > 0.09 && <span>{pct(share, 0, false)}</span>}
              </div>
            );
          })}
      </div>
      <div className="seg-legend">
        {parts.map((p) => (
          <span key={p.name}>
            <span className="sw" style={{ background: p.color }} />
            {p.name} <b>{money(p.value)}</b>
          </span>
        ))}
      </div>
    </div>
  );
}
