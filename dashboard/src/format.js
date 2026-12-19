// Amounts are in an unspecified common currency: never print a currency symbol.

export function money(v, digits) {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  const a = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(digits ?? (a >= 1e7 ? 1 : 2))}M`;
  if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(digits ?? (a >= 1e5 ? 0 : 1))}K`;
  return `${sign}${a.toFixed(0)}`;
}

export function full(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  return v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function pct(v, digits = 1, signed = true) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  if (v > 9.99) return ">+999%"; // growth off a tiny base is not meaningful as a precise figure
  const s = (v * 100).toFixed(digits);
  return `${signed && v > 0 ? "+" : ""}${s.replace("-", "−")}%`;
}

/**
 * Gap between two percentages, a − b, e.g. a margin of 32% vs 30% -> "+2.0%".
 * This is the difference in percentage points, NOT the relative change (which would be +6.7%).
 */
export function percentDiff(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return "–";
  const d = (a - b) * 100;
  return `${d > 0 ? "+" : ""}${d.toFixed(1).replace("-", "−")}%`;
}

/** The status shown on chips: reserved colour + icon + label, so colour is never the only signal. */
export const STATUS = {
  good: { level: "good", icon: "✓", label: "On track" },
  watch: { level: "warning", icon: "!", label: "Watch" },
  critical: { level: "critical", icon: "✕", label: "Needs attention" },
  none: { level: "none", icon: "·", label: "n/a" },
};

/**
 * Status for a variance, using reserved status colours + icon + label (never colour alone).
 * higherIsBetter=false for costs.
 */
export function status(variance, { higherIsBetter = true, warnBand = 0.05 } = {}) {
  if (variance === null || variance === undefined || !Number.isFinite(variance)) return STATUS.none;
  const v = higherIsBetter ? variance : -variance;
  if (v >= 0) return STATUS.good;
  if (v >= -warnBand) return STATUS.watch;
  return STATUS.critical;
}
