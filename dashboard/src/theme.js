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
 * Open order layers are ordered from most to least doubtful, so they use one sequential
 * hue (ordinal ramp): the most doubtful layer is the most prominent step in each mode.
 */
export function openLayerColors(t, layerKeys) {
  const steps = [5, 4, 3, 1, 0]; // ordinal indices; the ramp is stepped separately for dark mode
  return Object.fromEntries(layerKeys.map((k, i) => [k, { color: t.ordinal[steps[i]] }]));
}
