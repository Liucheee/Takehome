import React, { useState } from "react";
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ReferenceArea, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { money, pct, full } from "../format.js";
import { Card, ChartTooltip, TableToggle } from "./ui.jsx";

const axisProps = (t) => ({
  stroke: t.axis,
  tick: { fill: t.ink2, fontSize: 12 },
  tickLine: false,
});

/* ---------------------------------------------------------------- trend */

export function TrendChart({ t, rows, win, title, subtitle }) {
  const [showTable, setShowTable] = useState(false);
  const first = rows.find((r) => r.period === win.cur[0])?.label;
  const last = rows.find((r) => r.period === win.cur.at(-1))?.label;
  return (
    <Card title={title} subtitle={subtitle} aside={<TableToggle showTable={showTable} setShowTable={setShowTable} />}>
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl">
            <thead><tr><th>Month</th><th className="num">Actual sales</th><th className="num">Budget</th><th className="num">vs budget</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.period}><td>{r.period}</td><td className="num">{r.actual === null ? "no actuals" : full(r.actual)}</td>
                  <td className="num">{full(r.budget)}</td><td className="num">{r.actual === null ? "–" : pct(r.actual / r.budget - 1)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={rows} margin={{ top: 12, right: 24, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={t.grid} vertical={false} />
            {first && last && <ReferenceArea x1={first} x2={last} fill={t.wash} stroke="none" ifOverflow="extendDomain"
              label={{ value: "Selected period", position: "insideTop", fill: t.ink2, fontSize: 11 }} />}
            <XAxis dataKey="label" {...axisProps(t)} interval={2} />
            <YAxis {...axisProps(t)} tickFormatter={(v) => money(v, 1)} axisLine={false} width={56} />
            <Tooltip cursor={{ stroke: t.axis }} content={<ChartTooltip rows={(p) => [
              ["Actual", p.actual === null ? "no actuals" : money(p.actual), t.series1],
              ["Budget", money(p.budget), t.ink2],
              ["vs budget", p.actual === null ? "–" : pct(p.actual / p.budget - 1)],
            ]} />} />
            <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, color: t.ink2 }} />
            <Line name="Budget" dataKey="budget" stroke={t.ink2} strokeWidth={1.5} strokeDasharray="6 4" dot={false} isAnimationActive={false} />
            <Line name="Actual sales" dataKey="actual" stroke={t.series1} strokeWidth={2} dot={false}
              activeDot={{ r: 5, stroke: t.surface, strokeWidth: 2 }} connectNulls={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------- diverging change bars */

export function ChangeBars({ t, rows, title, subtitle, nameLabel, height }) {
  const [showTable, setShowTable] = useState(false);
  const data = [...rows].sort((a, b) => b.change - a.change);
  return (
    <Card title={title} subtitle={subtitle} aside={<TableToggle showTable={showTable} setShowTable={setShowTable} />}>
      {showTable ? (
        <div className="table-scroll">
          <table className="tbl">
            <thead><tr><th>{nameLabel}</th><th className="num">Sales</th><th className="num">Prior year</th><th className="num">Change</th><th className="num">Change %</th><th className="num">GM %</th></tr></thead>
            <tbody>{data.map((r) => (
              <tr key={r.key}><td>{r.key}</td><td className="num">{money(r.sales)}</td><td className="num">{money(r.pySales)}</td>
                <td className="num">{money(r.change)}</td><td className="num">{pct(r.changePct)}</td><td className="num">{pct(r.gmPct, 1, false)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={height || Math.max(220, data.length * 26 + 40)}>
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 56, left: 8, bottom: 4 }} barCategoryGap={4}>
            <CartesianGrid stroke={t.grid} horizontal={false} />
            <XAxis type="number" {...axisProps(t)} tickFormatter={(v) => money(v, 1)} />
            <YAxis type="category" dataKey="key" {...axisProps(t)} width={150} axisLine={false} interval={0} />
            <ReferenceLine x={0} stroke={t.axis} />
            <Tooltip cursor={{ fill: t.wash }} content={<ChartTooltip rows={(p) => [
              [p.key, ""],
              ["Sales", money(p.sales)], ["Prior year", money(p.pySales)],
              ["Change", `${money(p.change)} (${pct(p.changePct)})`], ["Gross margin", pct(p.gmPct, 1, false)],
            ]} />} />
            <Bar dataKey="change" maxBarSize={18} isAnimationActive={false}
              label={{ position: "right", fill: t.ink2, fontSize: 11, formatter: (v) => money(v) }}>
              {data.map((r) => (
                <Cell key={r.key} fill={r.change >= 0 ? t.up : t.down}
                  radius={r.change >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
      <p className="legend-note"><span className="sw" style={{ background: t.up }} /> growth vs prior year
        <span className="sw" style={{ background: t.down, marginLeft: 12 }} /> decline vs prior year</p>
    </Card>
  );
}

/* ---------------------------------------------------------------- simple column chart */

export function Columns({ t, rows, x, y, color, height = 200, yFormat = money, tooltipRows, labelFormat }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 0 }} barCategoryGap={2}>
        <CartesianGrid stroke={t.grid} vertical={false} />
        <XAxis dataKey={x} {...axisProps(t)} interval={0} fontSize={11} />
        <YAxis {...axisProps(t)} tickFormatter={(v) => yFormat(v, 1)} axisLine={false} width={52} domain={[0, "auto"]} allowDataOverflow />
        <Tooltip cursor={{ fill: t.wash }} content={<ChartTooltip rows={tooltipRows} />} />
        <Bar dataKey={y} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}
          label={labelFormat ? { position: "top", fill: t.ink2, fontSize: 11, formatter: labelFormat } : false}>
          {rows.map((r, i) => <Cell key={i} fill={Array.isArray(color) ? color[i % color.length] : color} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/* ---------------------------------------------------------------- tall segmented bar (AR ageing) */

export function SegmentedBar({ parts, total }) {
  return (
    <div>
      <div className="seg" role="img" aria-label={parts.map((p) => `${p.name}: ${money(p.value)} (${pct(p.value / total, 0, false)})`).join(", ")}>
        {parts.filter((p) => p.value > 0).map((p) => {
          const share = p.value / total;
          return (
            <div key={p.name} className="seg-part" style={{ flexGrow: share, background: p.color, color: p.textColor }}
              title={`${p.name}: ${full(p.value)} (${pct(share, 1, false)})`}>
              {share > 0.09 && <span>{pct(share, 0, false)}</span>}
            </div>
          );
        })}
      </div>
      <div className="seg-legend">
        {parts.map((p) => (
          <span key={p.name}><span className="sw" style={{ background: p.color }} />{p.name} <b>{money(p.value)}</b></span>
        ))}
      </div>
    </div>
  );
}
