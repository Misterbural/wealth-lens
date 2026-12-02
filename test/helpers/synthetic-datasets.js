// Deterministic synthetic market datasets for offline unit & browser tests.
// Contains zero third-party proprietary market data (MSCI, iShares, S&P, Nasdaq, or active-fund holdings).

import fs from 'node:fs';
import path from 'node:path';

import { RATE, SERIES, writeManifest } from '../../src/backtest-data.js';
import { writeReport } from '../../src/fund-update.js';
import { targetReportDir } from '../../src/report.js';

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function businessDays(fromIso = '1998-12-31', toIso = '2026-11-27') {
  const out = [];
  const start = Date.parse(`${fromIso}T00:00:00Z`);
  const end = Date.parse(`${toIso}T00:00:00Z`);
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Populate a temporary backtest directory with synthetic daily series (1998-12-31..2026-11-27),
 * EUR overnight rate, index.json manifest, and derived msci-world-eur-net-monthly.json.
 */
export function writeSyntheticBacktest(dir, { from = '1998-12-31', to = '2026-11-27' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const dates = businessDays(from, to);

  // Synthetic EUR overnight rate (EONIA / ESTR style).
  const rateLevels = dates.map((d) => {
    const y = Number(d.slice(0, 4));
    if (y < 2009) return 3.2;
    if (y < 2015) return 0.5;
    if (y < 2022) return -0.4;
    return 3.0;
  });
  fs.writeFileSync(
    path.join(dir, `${RATE.id}.json`),
    `${JSON.stringify({
      id: RATE.id,
      label: RATE.label,
      kind: 'rate',
      currency: 'EUR',
      variant: 'synthetic test rate',
      source: 'synthetic fixture',
      updated: to,
      dates,
      levels: rateLevels,
    })}\n`,
  );

  // Synthetic equity indices with realistic drift (~7%/yr), ~14% annualized vol, and drawdown cycles.
  SERIES.forEach((spec, idx) => {
    const rand = lcg(1000 + idx * 7919);
    let level = 100;
    const levels = dates.map((d) => {
      // Box-Muller normal draw.
      const u1 = Math.max(1e-7, rand());
      const u2 = rand();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const y = Number(d.slice(0, 4));
      let drift = 0.00028 + idx * 0.00001;
      if (y === 2001 || y === 2002 || y === 2008 || y === 2022) drift = -0.00055;
      const sigma = 0.0086 + (idx % 3) * 0.0007;
      level = Math.max(10, level * Math.exp(drift + sigma * z));
      return Math.round(level * 1e6) / 1e6;
    });
    fs.writeFileSync(
      path.join(dir, `${spec.id}.json`),
      `${JSON.stringify({
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        currency: 'EUR',
        variant: 'synthetic net return (EUR)',
        source: 'synthetic fixture',
        updated: to,
        dates,
        levels,
      })}\n`,
    );
  });

  writeManifest(dir);
  return dir;
}

/**
 * Generate a deterministic synthetic monthly MSCI-like return series starting at 2000-12
 * (~7% annualized return, ~14% annualized volatility) for offline Monte Carlo unit tests.
 */
export function syntheticMsciMonthly({ start = '2000-12', months = 312 } = {}) {
  const rand = lcg(424242);
  let level = 100;
  const levels = [level];
  for (let i = 1; i < months; i++) {
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    // Monthly mean ~0.58% (~7.2%/yr), monthly sigma ~4.0% (~13.9%/yr).
    level *= Math.exp(0.0056 + 0.0398 * z);
    levels.push(Math.round(level * 100) / 100);
  }
  const [y0, m0] = start.split('-').map(Number);
  const totalM = y0 * 12 + (m0 - 1) + (months - 1);
  const end = `${Math.floor(totalM / 12)}-${String((totalM % 12) + 1).padStart(2, '0')}`;
  return { index: 'MSCI World (synthetic)', start, end, levels };
}

/**
 * Write synthetic active-fund YAML reports inside a test dataDir so active-fund look-through
 * tests run completely offline with zero proprietary third-party fund holdings in Git.
 */
export function writeSyntheticActiveFunds(dataDir, { asOf = '2026-10-30' } = {}) {
  const countries = ['France', 'Italy', 'Germany', 'Spain', 'Netherlands'];
  const sectors = ['Industrials', 'Information Technology', 'Materials', 'Financials', 'Health Care'];

  const shared = Array.from({ length: 12 }, (_, i) => ({
    name: `Shared EuroCo ${i + 1}`,
    country: countries[i % countries.length],
    sector: sectors[i % sectors.length],
  }));

  const makeHoldings = (prefix, count, topStartWeight) => {
    const list = [];
    for (let i = 0; i < count; i++) {
      const base = i < shared.length
        ? shared[i]
        : { name: `${prefix} Holding ${i + 1}`, country: countries[i % countries.length], sector: sectors[i % sectors.length] };
      list.push(i < 10 ? { ...base, weight: Math.round((topStartWeight - i * 0.25) * 100) / 100 } : { ...base });
    }
    return list;
  };

  const smallReport = {
    label: 'Indépendance AM Europe Small',
    report: 'Synthetic active fund report',
    as_of: asOf,
    url: 'https://example.invalid/small.pdf',
    invested_pct: 97.5,
    countries: { France: 30, Italy: 25, Germany: 20, Spain: 15, rest: 10 },
    holdings: makeHoldings('SmallCap', 40, 4.5),
  };

  const midReport = {
    label: 'Indépendance AM Europe Mid',
    report: 'Synthetic active fund report',
    as_of: asOf,
    url: 'https://example.invalid/mid.pdf',
    invested_pct: 99.0,
    countries: { France: 28, Italy: 24, Germany: 22, Spain: 14, rest: 12 },
    holdings: makeHoldings('MidCap', 36, 4.8),
  };

  const smallFile = writeReport(targetReportDir('data/active-funds/independance-europe-small', dataDir), smallReport);
  const midFile = writeReport(targetReportDir('data/active-funds/independance-europe-mid', dataDir), midReport);
  return { asOf, smallFile, midFile, sharedCount: shared.length };
}
