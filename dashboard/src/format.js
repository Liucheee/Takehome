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

export function pp(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return "–";
  const d = (a - b) * 100;
  return `${d > 0 ? "+" : ""}${d.toFixed(1).replace("-", "−")}%`; // difference between two percentages
}

/**
 * Status for a variance, using reserved status colours + icon + label (never colour alone).
 * higherIsBetter=false for costs.
 */
export function status(variance, { higherIsBetter = true, warnBand = 0.05 } = {}) {
  if (variance === null || variance === undefined || !Number.isFinite(variance)) return { level: "none", icon: "·", label: "n/a" };
  const v = higherIsBetter ? variance : -variance;
  if (v >= 0) return { level: "good", icon: "✓", label: higherIsBetter ? "On/above plan" : "Within budget" };
  if (v >= -warnBand) return { level: "warning", icon: "!", label: "Watch" };
  return { level: "critical", icon: "✕", label: "Needs attention" };
}
