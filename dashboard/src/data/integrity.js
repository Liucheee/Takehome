/**
 * Front-end data-quality gate.
 *
 * The dashboard never trusts a JSON file just because it exists. Before anything
 * renders, every dataset listed in manifest.json is re-verified in the browser:
 *
 *   F01  manifest status is PASSED and the pipeline DQ report says PASSED
 *   F02  file SHA-256 equals the checksum recorded by the pipeline
 *   F03  row count equals the manifest row count
 *   F04  each measure column re-summed here equals the manifest control total
 *   F05  ...and equals the INPUT total captured from the raw CSVs (end-to-end)
 *
 * Any failure throws IntegrityError and the dashboard renders an error screen
 * instead of numbers (fail closed).
 */

export class IntegrityError extends Error {
  constructor(failures, checks) {
    super(`${failures.length} data-quality check(s) failed in the browser`);
    this.failures = failures;
    this.checks = checks;
  }
}

/** Neumaier-compensated sum: stable regardless of row order. */
export function preciseSum(values) {
  let sum = 0;
  let c = 0;
  for (const v of values) {
    if (v === null || v === undefined || Number.isNaN(v)) continue;
    const t = sum + v;
    c += Math.abs(sum) >= Math.abs(v) ? sum - t + v : v - t + sum;
    sum = t;
  }
  return sum + c;
}

async function sha256Hex(buffer) {
  if (!globalThis.crypto?.subtle) return null; // non-secure context (e.g. LAN IP): checksum unavailable
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Columnar {columns, rows} -> array of objects. */
export function toRecords(payload) {
  const { columns, rows } = payload;
  return rows.map((r) => {
    const o = {};
    for (let i = 0; i < columns.length; i++) o[columns[i]] = r[i];
    return o;
  });
}

/** Pure verification of one parsed dataset against its manifest entry (unit-testable). */
export function verifyDataset(entry, payload, inputTotals, checksumHex) {
  const checks = [];
  const add = (id, description, passed, details = {}) =>
    checks.push({ id: `${id}.${entry.dataset}`, description, status: passed ? "PASS" : "FAIL", details });

  if (checksumHex === null) {
    checks.push({
      id: `F02.${entry.dataset}`,
      description: "checksum (browser has no WebCrypto here)",
      status: "WARN",
      details: {},
    });
  } else if (checksumHex !== undefined) {
    add("F02", `${entry.file} checksum matches pipeline`, checksumHex === entry.sha256, {
      expected: entry.sha256,
      actual: checksumHex,
    });
  }
  add("F03", `${entry.file} row count matches manifest`, payload.rows.length === entry.rows, {
    expected: entry.rows,
    actual: payload.rows.length,
  });

  for (const [column, ct] of Object.entries(entry.control_totals || {})) {
    const idx = payload.columns.indexOf(column);
    const total = idx < 0 ? NaN : preciseSum(payload.rows.map((r) => r[idx]));
    const tol = ct.tolerance;
    add("F04", `${entry.dataset}.${column} re-summed in browser = manifest total`, Math.abs(total - ct.total) <= tol, {
      browser_total: total,
      manifest_total: ct.total,
      tolerance: tol,
    });
    const input = inputTotals[ct.source];
    add("F05", `${entry.dataset}.${column} = input ${ct.source} from raw CSVs`, Math.abs(total - input) <= tol, {
      browser_total: total,
      input_total: input,
      tolerance: tol,
    });
  }
  return checks;
}

async function fetchVerified(base, entry, inputTotals) {
  const res = await fetch(`${base}/${entry.file}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${entry.file}: HTTP ${res.status}`);
  const buffer = await res.arrayBuffer();
  const checksum = await sha256Hex(buffer);
  const payload = JSON.parse(new TextDecoder("utf-8").decode(buffer));
  return { payload, checks: verifyDataset(entry, payload, inputTotals, checksum) };
}

export async function loadVerifiedData(base = "/data") {
  const checks = [];
  let manifest;
  try {
    const res = await fetch(`${base}/manifest.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    manifest = await res.json();
  } catch (e) {
    const f = {
      id: "F00.manifest",
      description: "manifest.json could be loaded (has the pipeline been run?)",
      status: "FAIL",
      details: { error: String(e) },
    };
    throw new IntegrityError([f], [f]);
  }

  checks.push({
    id: "F01.manifest_status",
    description: "pipeline manifest status is PASSED",
    status: manifest.status === "PASSED" ? "PASS" : "FAIL",
    details: { status: manifest.status },
  });

  const eager = manifest.datasets.filter((entry) => !entry.lazy);
  const results = await Promise.all(
    eager.map((entry) =>
      fetchVerified(base, entry, manifest.input_control_totals).catch((e) => ({
        payload: null,
        checks: [
          {
            id: `F02.${entry.dataset}`,
            description: `${entry.file} could be loaded`,
            status: "FAIL",
            details: { error: String(e) },
          },
        ],
      })),
    ),
  );

  // pipeline DQ report: verify its checksum and its own status
  let dqReport = null;
  try {
    const res = await fetch(`${base}/${manifest.dq_report.file}`, { cache: "no-store" });
    const buffer = await res.arrayBuffer();
    const checksum = await sha256Hex(buffer);
    dqReport = JSON.parse(new TextDecoder().decode(buffer));
    checks.push({
      id: "F01.dq_report",
      description: "pipeline DQ report is intact and PASSED",
      status:
        (checksum === null || checksum === manifest.dq_report.sha256) && dqReport.status === "PASSED" ? "PASS" : "FAIL",
      details: { status: dqReport.status },
    });
  } catch (e) {
    checks.push({
      id: "F01.dq_report",
      description: "pipeline DQ report could be loaded",
      status: "FAIL",
      details: { error: String(e) },
    });
  }

  const data = {};
  eager.forEach((entry, i) => {
    checks.push(...results[i].checks);
    if (results[i].payload) data[entry.dataset] = toRecords(results[i].payload);
  });

  const failures = checks.filter((c) => c.status === "FAIL");
  if (failures.length) throw new IntegrityError(failures, checks);
  return { manifest, dqReport, data, checks };
}

/**
 * Load the datasets the manifest marks as lazy (detailed drill-down files) after the
 * page is shown. They go through exactly the same checks as the first load; any
 * failure throws an IntegrityError so the caller can refuse to show the drill-down.
 */
export async function loadLazyDatasets(manifest, base = "/data") {
  const lazy = manifest.datasets.filter((entry) => entry.lazy);
  const results = await Promise.all(
    lazy.map((entry) =>
      fetchVerified(base, entry, manifest.input_control_totals).catch((e) => ({
        payload: null,
        checks: [
          {
            id: `F02.${entry.dataset}`,
            description: `${entry.file} could be loaded`,
            status: "FAIL",
            details: { error: String(e) },
          },
        ],
      })),
    ),
  );
  const checks = results.flatMap((r) => r.checks);
  const failures = checks.filter((c) => c.status === "FAIL");
  if (failures.length) throw new IntegrityError(failures, checks);
  const data = {};
  lazy.forEach((entry, i) => (data[entry.dataset] = toRecords(results[i].payload)));
  return { data, checks };
}
