// Active funds (e.g., Indépendance AM): month-over-month portfolio movements
// derived from manager monthly reports stored in WEALTH_LENS_DATA_DIR/active-funds/.
//
// Compares two successive reports of the same fund:
//   - entries & exits (full published holdings list);
//   - Top 10 before / after (manager-published exact weights);
//   - published country breakdown (top countries + "Autres pays");
//   - sector breakdown from estimated weights (src/report.js);
//   - invested percentage (equity vs. cash).

import fs from 'node:fs';
import path from 'node:path';

import YAML from 'yaml';

import { loadCatalog } from './catalog.js';
import { companyName } from './company-name.js';
import { normalizeCountry } from './countries.js';
import { defaultDataDir } from './data-dir.js';
import { normalizeSector } from './portfolio.js';
import { holdingsFromReport, reportFiles } from './report.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const num = (v) => (v == null || v === '' ? null : Number(v));

/** Active funds declared in catalog.yaml (source type === 'report' with dir). */
export function activeFunds(catalog = loadCatalog()) {
  return Object.values(catalog.indices || {})
    .map((e) => ({ ...e, report: (e.sources || []).find((s) => s.type === 'report' && s.dir) }))
    .filter((e) => e.report);
}

/** Stored monthly reports for a fund, ordered oldest -> newest. */
export function loadFundReports(fund, { dataDir = defaultDataDir() } = {}) {
  if (!fund?.report?.dir) return [];
  return reportFiles(fund.report.dir, { dataDir })
    .map((file) => {
      try {
        const r = YAML.parse(fs.readFileSync(file, 'utf8'));
        if (!r || typeof r !== 'object') return null;
        return { ...r, as_of: String(r.as_of || path.basename(file).replace(/\.ya?ml$/, '')) };
      } catch {
        return null;
      }
    })
    .filter((r) => r && DATE_RE.test(r.as_of) && Array.isArray(r.holdings) && r.holdings.length > 0);
}

function summary(r) {
  return {
    asOf: r.as_of,
    url: r.url || null,
    count: r.holdings.length,
    investedPct: num(r.invested_pct),
  };
}

function moves(before, after) {
  const b = new Set(before.holdings.map((h) => companyName(h.name)));
  const a = new Set(after.holdings.map((h) => companyName(h.name)));
  return {
    entries: after.holdings.filter((h) => !b.has(companyName(h.name))),
    exits: before.holdings.filter((h) => !a.has(companyName(h.name))),
  };
}

/** Summary of monthly reports for a single active fund (newest first, with entries/exits counts). */
export function summarizeFundHistory(fund, { dataDir = defaultDataDir() } = {}) {
  const reports = loadFundReports(fund, { dataDir });
  return {
    since: reports[0]?.as_of || null,
    reports: reports
      .map((r, i) => {
        const s = summary(r);
        if (i === 0) return { ...s, first: true };
        const m = moves(reports[i - 1], r);
        return { ...s, previous: reports[i - 1].as_of, entries: m.entries.length, exits: m.exits.length };
      })
      .reverse(),
  };
}

/** All catalog active funds with their monthly report summaries. */
export function listFunds({ dataDir = defaultDataDir(), catalog = loadCatalog() } = {}) {
  return activeFunds(catalog).map((f) => ({
    key: f.key,
    label: f.label,
    etfs: f.etfs,
    ...summarizeFundHistory(f, { dataDir }),
  }));
}

const sumBy = (rows, keyFn) => {
  const out = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!k) continue;
    out.set(k, (out.get(k) || 0) + r.weight);
  }
  return out;
};

function sideBySide(b, a) {
  const labels = new Set([...b.keys(), ...a.keys()]);
  return [...labels]
    .map((label) => {
      const beforePct = b.get(label) || 0;
      const afterPct = a.get(label) || 0;
      return { label, beforePct, afterPct, diffPct: afterPct - beforePct };
    })
    .sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct) || y.afterPct - x.afterPct);
}

function sectors(report) {
  const rows = holdingsFromReport(report).filter((r) => r.name !== 'Liquidités');
  const total = rows.reduce((s, r) => s + r.weight, 0) || 1;
  return sumBy(
    rows.map((r) => ({ ...r, weight: (r.weight / total) * 100 })),
    (r) => normalizeSector(r.sector) || 'Non renseigné',
  );
}

function countries(report) {
  return new Map(
    Object.entries(report.countries || {}).map(([k, v]) => [k === 'rest' ? 'Autres pays' : normalizeCountry(k) || k, Number(v)]),
  );
}

const top = (report) =>
  report.holdings
    .filter((h) => h.weight != null)
    .map((h) => ({ company: companyName(h.name), country: normalizeCountry(h.country), sector: normalizeSector(h.sector), weight: Number(h.weight) }))
    .sort((x, y) => y.weight - x.weight);

const row = (h, weights = new Map()) => {
  const name = companyName(h.name);
  return { company: name, country: normalizeCountry(h.country), sector: normalizeSector(h.sector), weight: weights.get(name) ?? null };
};

/**
 * Diff between two successive monthly reports of the same active fund.
 * Weights are in % of fund; diffPct = after − before.
 */
export function fundReportDiff(before, after, label = after.label) {
  const m = moves(before, after);
  const topBefore = top(before);
  const topAfter = top(after);
  const wb = new Map(topBefore.map((h) => [h.company, h.weight]));
  const wa = new Map(topAfter.map((h) => [h.company, h.weight]));
  const inBefore = new Set(before.holdings.map((h) => companyName(h.name)));
  const inAfter = new Set(after.holdings.map((h) => companyName(h.name)));

  const topChanges = [...new Set([...wb.keys(), ...wa.keys()])]
    .map((company) => {
      const h = after.holdings.find((x) => companyName(x.name) === company) || before.holdings.find((x) => companyName(x.name) === company);
      const beforePct = wb.get(company) ?? null;
      const afterPct = wa.get(company) ?? null;
      return {
        company,
        country: normalizeCountry(h?.country),
        sector: normalizeSector(h?.sector),
        beforePct,
        afterPct,
        inBefore: inBefore.has(company),
        inAfter: inAfter.has(company),
        diffPct: beforePct != null && afterPct != null ? afterPct - beforePct : null,
      };
    })
    .sort((x, y) => (y.afterPct ?? -1) - (x.afterPct ?? -1) || (y.beforePct ?? -1) - (x.beforePct ?? -1));

  return {
    label,
    before: { ...summary(before) },
    after: { ...summary(after) },
    kept: after.holdings.length - m.entries.length,
    entries: m.entries.map((h) => row(h, wa)),
    exits: m.exits.map((h) => row(h, wb)),
    topBefore,
    topAfter,
    topChanges,
    byCountry: sideBySide(countries(before), countries(after)),
    bySector: sideBySide(sectors(before), sectors(after)),
  };
}

/** Month-over-month detail for a specific report date (defaults to latest vs previous). */
export function fundDetail(key, date = null, { dataDir = defaultDataDir(), catalog = loadCatalog() } = {}) {
  const fund = activeFunds(catalog).find((f) => f.key === key);
  if (!fund) {
    const err = new Error(`Unknown active fund: ${key || '(empty)'}`);
    err.status = 404;
    throw err;
  }
  const reports = loadFundReports(fund, { dataDir });
  if (reports.length < 2) {
    const err = new Error(`At least two monthly reports are required for ${fund.label} to compare changes.`);
    err.status = 400;
    throw err;
  }
  let i = date ? reports.findIndex((r) => r.as_of === date) : reports.length - 1;
  if (i < 0) i = reports.length - 1;
  if (i === 0) i = 1;
  return { key, ...fundReportDiff(reports[i - 1], reports[i], fund.label) };
}

/**
 * Manager moves brought by newly downloaded monthly reports (results of fund-update.js
 * updateFunds): one row per written report that has a previous report to compare with.
 */
export function newReportMoves(results, { dataDir = defaultDataDir(), catalog = loadCatalog() } = {}) {
  const out = [];
  for (const r of results || []) {
    if (!r?.file || !r.key || !r.asOf) continue;
    try {
      const d = fundDetail(r.key, r.asOf, { dataDir, catalog });
      if (d.after?.asOf !== r.asOf) continue;
      out.push({ key: r.key, label: d.label, asOf: r.asOf, entries: d.entries.length, exits: d.exits.length, count: d.after.count });
    } catch {
      // First report of a fund: nothing to compare with yet.
    }
  }
  return out;
}
