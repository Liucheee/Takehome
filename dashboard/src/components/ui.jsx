import React from "react";

export function Card({ title, subtitle, children, className = "", aside }) {
  return (
    <section className={`card ${className}`}>
      <header className="card-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p className="sub">{subtitle}</p>}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function StatusChip({ s }) {
  return (
    <span className={`chip chip-${s.level}`} title={s.label}>
      <span className="chip-icon" aria-hidden="true">
        {s.icon}
      </span>
      {s.label}
    </span>
  );
}

/** Signed delta text: colour = direction x whether up is good; always with sign so colour is never alone. */
export function Delta({ value, text, higherIsBetter = true, suffix }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className="delta">–</span>;
  const good = higherIsBetter ? value >= 0 : value <= 0;
  return (
    <span className={`delta ${good ? "delta-good" : "delta-bad"}`}>
      {value > 0 ? "▲" : value < 0 ? "▼" : "■"} {text}
      {suffix && <span className="delta-suffix"> {suffix}</span>}
    </span>
  );
}

export function StatTile({ label, value, children, hero = false, textValue = false }) {
  return (
    <div className={`tile ${hero ? "tile-hero" : ""}`}>
      <div className="tile-label">{label}</div>
      <div className={`tile-value${textValue ? " tile-value-text" : ""}`}>{value}</div>
      <div className="tile-deltas">{children}</div>
    </div>
  );
}

/** Thin inline bar for tables (single series, so no legend needed). */
export function InlineBar({ value, max, color }) {
  const w = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span className="inline-bar" aria-hidden="true">
      <span style={{ width: `${w * 100}%`, background: color }} />
    </span>
  );
}

export function ChartTooltip({ active, payload, label, rows }) {
  if (!active || !payload || !payload.length) return null;
  const items = rows ? rows(payload[0].payload) : payload.map((p) => [p.name, p.value, p.color]);
  return (
    <div className="tt">
      {label !== undefined && <div className="tt-title">{label}</div>}
      {items.map(([k, v, color]) => (
        <div className="tt-row" key={k}>
          {color && <span className="tt-key" style={{ background: color }} />}
          <span className="tt-name">{k}</span>
          <span className="tt-val">{v}</span>
        </div>
      ))}
    </div>
  );
}

/** Every chart has a table view (accessibility + exact numbers). */
export function TableToggle({ showTable, setShowTable }) {
  return (
    <button className="link-btn" onClick={() => setShowTable(!showTable)} aria-pressed={showTable}>
      {showTable ? "Show chart" : "Show table"}
    </button>
  );
}
