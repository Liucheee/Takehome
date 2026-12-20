import { useEffect, useState } from "react";

// Validated default palette (dataviz reference instance): light and dark are separately stepped.
export const THEMES = {
  light: {
    surface: "#ffffff",
    page: "#f9f9f9",
    ink: "#191919",
    ink2: "#666666",
    grid: "#e7e7e7",
    axis: "#c2c2c2",
    series1: "#257de0",
    series2: "#f47230",
    up: "#257de0",
    down: "#ec4647", // diverging blue <-> red
    ordinal: ["#84b9f3", "#519ced", "#257de0", "#1b64be", "#0f4a96", "#0e3d7e"], // blue 250 -> 700
    good: "#0aac23",
    warning: "#fbb315",
    serious: "#f18a59",
    critical: "#dc3c3d",
    goodText: "#006c10",
    wash: "rgba(37,125,224,0.08)",
  },
  dark: {
    surface: "#191919",
    page: "#0b0b0b",
    ink: "#efefef",
    ink2: "#9c9c9c",
    grid: "#303030",
    axis: "#474747",
    series1: "#338ced",
    series2: "#e76624",
    up: "#338ced",
    down: "#eb6263",
    ordinal: ["#1757ac", "#1b64be", "#2370cd", "#257de0", "#338ced", "#6aabf1"], // no darker than step 600 on dark
    good: "#0aac23",
    warning: "#fbb315",
    serious: "#f18a59",
    critical: "#dc3c3d",
    goodText: "#53c556",
    wash: "rgba(51,140,237,0.12)",
  },
};

// Categorical slots in the validated order (adjacent pairs pass CVD checks in both modes).
const CATEGORICAL = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};
// Text that sits inside a filled categorical mark: near-black on yellow, white elsewhere.
const ON_FILL = ["#ffffff", "#ffffff", "#ffffff", "#0b0b0b", "#ffffff", "#ffffff", "#ffffff", "#ffffff"];

/**
 * Colour follows the region, never its rank or the current filter: the full region list
 * is sorted once and each region keeps its slot whatever is selected.
 */
export function regionColors(t, allRegions) {
  const slots = t === THEMES.dark ? CATEGORICAL.dark : CATEGORICAL.light;
  const sorted = [...allRegions].sort();
  if (sorted.length > slots.length) throw new Error("More regions than categorical slots: fold into 'Other'");
  return Object.fromEntries(sorted.map((r, i) => [r, { color: slots[i], onFill: ON_FILL[i] }]));
}

export function useTheme() {
  const q = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const [dark, setDark] = useState(q ? q.matches : false);
  useEffect(() => {
    if (!q) return;
    const on = (e) => setDark(e.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return dark ? THEMES.dark : THEMES.light;
}

/**
 * Traffic-light ramp for "healthy -> at risk" breakdowns (receivables ageing, stock-turn
 * bands, open order layers). Built on the status colours so it matches the attention list.
 * `text` is the label colour for text drawn on the fill.
 */
export function riskColors(t) {
  const dark = t === THEMES.dark;
  return {
    worst: { color: dark ? "#b83233" : "#a3292a", text: "#ffffff" },
    bad: { color: t.critical, text: "#ffffff" },
    poor: { color: t.serious, text: "#0b0b0b" },
    fair: { color: t.warning, text: "#0b0b0b" },
    good: { color: t.good, text: "#0b0b0b" },
    neutral: { color: t.axis, text: "#0b0b0b" },
  };
}

/** Open order statuses, worst first: old + customer not buying (dark red) to recent + active (green). */
export function openStatusColors(t, statusKeys) {
  const r = riskColors(t);
  const steps = [r.worst, r.poor, r.fair, r.good];
  return Object.fromEntries(statusKeys.map((k, i) => [k, { color: steps[i].color }]));
}

/**
 * Stock-turn bands (labels from etl/inventory.py): under 1 dark red, 1–3 red, 3–6 orange,
 * 6–12 amber, 12+ green. "No stock" is grey.
 */
export function turnBandColor(t, band) {
  const r = riskColors(t);
  if (band === "No stock") return r.neutral.color;
  if (band.startsWith("Under")) return r.worst.color;
  if (band.startsWith("1") && !band.startsWith("12")) return r.bad.color; // "1–2"
  if (band.startsWith("2–")) return r.bad.color; // "2–3"
  if (band.startsWith("3")) return r.poor.color;
  if (band.startsWith("6")) return r.fair.color;
  return r.good.color;
}
