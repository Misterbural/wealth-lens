import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { deriveMsciMonthly, isBacktestHydrated, readMsciMonthly, updateBacktestData, writeManifest } from '../src/backtest-data.js';
import { leveragedSeries } from '../src/tracking-difference.js';
import { parseXtrackersNav } from '../src/xtrackers.js';
import { hasAnyActiveFundReports } from '../src/fund-update.js';
import { createHydrator, refreshReferenceSnapshot } from '../src/hydrate.js';
import { loadSnapshot } from '../src/reference.js';
import { loadReport, reportFiles, targetReportDir } from '../src/report.js';
import { createAppServer } from '../src/server.js';
import { writeSyntheticActiveFunds, writeSyntheticBacktest } from './helpers/synthetic-datasets.js';

test('deriveMsciMonthly & writeManifest automatically derive monthly MSCI World series from daily local backtest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-bt-derive-'));
  try {
    assert.equal(isBacktestHydrated(dir), false);
    assert.equal(readMsciMonthly(dir), null);

    // Pure unit check on deriveMsciMonthly.
    const derived = deriveMsciMonthly({
      dates: ['2000-11-30', '2000-12-15', '2000-12-29', '2001-01-15', '2001-01-31'],
      levels: [130, 134.1, 135.67, 137.5, 139.6],
    });
    assert.equal(derived.start, '2000-12');
    assert.equal(derived.end, '2001-01');
    assert.deepEqual(derived.levels, [135.67, 139.6]);

    // Full synthetic backtest generation writes index.json + msci-world-eur-net-monthly.json.
    writeSyntheticBacktest(dir, { from: '2000-12-01', to: '2005-03-31' });
    assert.equal(isBacktestHydrated(dir), true);
    assert.ok(fs.existsSync(path.join(dir, 'index.json')));
    assert.ok(fs.existsSync(path.join(dir, 'msci-world-eur-net-monthly.json')));

    const monthly = readMsciMonthly(dir);
    assert.equal(monthly.start, '2000-12');
    assert.equal(monthly.end, '2005-03');
    assert.equal(monthly.levels.length, 52);

    // Deleting cached monthly JSON still derives on-the-fly from msci_world.json.
    fs.unlinkSync(path.join(dir, 'msci-world-eur-net-monthly.json'));
    const onTheFly = readMsciMonthly(dir);
    assert.equal(onTheFly.start, '2000-12');
    assert.equal(onTheFly.levels.length, 52);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createHydrator deduplicates concurrent imports, skips already-ready datasets, and handles reference 403 gracefully', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-hyd-'));
  try {
    let btCalls = 0;
    let refCalls = 0;
    let afCalls = 0;

    const hydrator = createHydrator({
      dataDir: dir,
      log: () => {},
      backtestUpdater: async ({ dir: btDir }) => {
        btCalls++;
        await new Promise((r) => setTimeout(r, 25));
        writeSyntheticBacktest(btDir, { from: '2020-01-01', to: '2024-06-28' });
        return [{ id: 'msci_world', status: 'ok', added: 100 }];
      },
      referenceUpdater: async () => {
        refCalls++;
        return { ok: false, rows: 0, error: 'HTTP 403 from VPS IP' };
      },
      activeFundsUpdater: async ({ dataDir }) => {
        afCalls++;
        const { smallFile, midFile } = writeSyntheticActiveFunds(dataDir);
        return [{ fund: 'Small', file: smallFile }, { fund: 'Mid', file: midFile }];
      },
    });

    assert.equal(hydrator.status().backtest.ready, false);
    assert.equal(hydrator.status().activeFunds.ready, false);

    // Concurrent calls deduplicate cleanly.
    const [r1, r2] = await Promise.all([hydrator.hydrateBacktest(), hydrator.hydrateBacktest()]);
    assert.equal(btCalls, 1);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);

    // Series written by an older version (no USD levels) are completed once.
    const old = path.join(dir, 'backtest', 'msci_world.json');
    const current = fs.readFileSync(old, 'utf8');
    const { usd, ...withoutUsd } = JSON.parse(current);
    assert.ok(usd.length > 0);
    fs.writeFileSync(old, JSON.stringify(withoutUsd));
    assert.equal(hydrator.status().backtest.ready, true, 'still usable meanwhile');
    assert.equal((await hydrator.hydrateBacktest()).ok, true);
    assert.equal(btCalls, 2);
    btCalls = 1;

    // hydrateAll skips already-ready backtest, tolerates reference 403, and hydrates activeFunds into dataDir.
    const all = await hydrator.hydrateAll();
    assert.equal(all.backtest.skipped, true);
    assert.equal(btCalls, 1);
    assert.equal(refCalls, 1);
    assert.equal(afCalls, 1);

    const st = hydrator.status();
    assert.equal(st.backtest.ready, true);
    assert.ok(st.backtest.seriesCount >= 2);
    assert.equal(st.reference.ready, false);
    assert.match(st.reference.error, /403/);
    assert.equal(st.activeFunds.ready, true);
    assert.equal(hasAnyActiveFundReports({ dataDir: dir }), true);

    // Active-fund reports live inside dataDir (never inside the Git repo) and load via report.js.
    const smallDir = targetReportDir('data/active-funds/independance-europe-small', dir);
    assert.ok(smallDir.startsWith(dir));
    assert.equal(reportFiles('data/active-funds/independance-europe-small', { dataDir: dir }).length, 1);
    const rep = loadReport('data/active-funds/independance-europe-small', { dataDir: dir });
    assert.equal(rep.as_of, '2026-10-30');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refreshReferenceSnapshot writes runtime snapshot and loadSnapshot detects it immediately', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-ref-hyd-'));
  try {
    const file = path.join(dir, 'reference-snapshot.json.gz');
    assert.equal(loadSnapshot(file), null);

    const res = await refreshReferenceSnapshot({
      file,
      catalog: { reference: [{ type: 'http', label: 'Synthetic ETF', url: 'https://example.invalid/etf.csv' }] },
      fetchRawFn: async () => [
        { name: 'ACME CORP', ticker: 'ACME', isin: 'US0000000001', assetClass: 'Equity', country: 'United States', sector: 'Information Technology' },
        { name: 'CASH USD', assetClass: 'Cash', country: 'United States', sector: 'Cash' },
      ],
    });
    assert.equal(res.ok, true);
    assert.equal(res.rows, 1);

    const snap = loadSnapshot(file);
    assert.equal(snap.rows.length, 1);
    assert.equal(snap.rows[0].name, 'ACME CORP');
    assert.equal(snap.rows[0].country, 'United States');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP API: /api/backtest/status, /api/backtest/refresh, /data/msci-world-eur-net-monthly.json, and auth enforcement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-http-hyd-'));
  const server = createAppServer({
    patrimoineDb: path.join(dir, 'p.db'),
    dataDir: dir,
    authConfig: { password: 'hydrate-test-password', passwordHash: null, disabled: false, sessionDays: 30 },
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
    hydrateOptions: {
      log: () => {},
      backtestUpdater: async ({ dir: btDir }) => {
        writeSyntheticBacktest(btDir, { from: '2000-12-01', to: '2024-12-31' });
        return [{ id: 'msci_world', status: 'ok', added: 100 }];
      },
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. Unauthenticated requests are rejected with 401.
    const unauth = await fetch(`${base}/api/backtest/status`);
    assert.equal(unauth.status, 401);

    // 2. Sign in.
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'hydrate-test-password' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // 3. Before hydration: status.ready === false and monthly MSCI returns 404.
    const st0 = await fetch(`${base}/api/backtest/status`, { headers: { Cookie: cookie } }).then((r) => r.json());
    assert.equal(st0.ready, false);
    const m0 = await fetch(`${base}/data/msci-world-eur-net-monthly.json`, { headers: { Cookie: cookie } });
    assert.equal(m0.status, 404);

    // 4. Trigger 1-click refresh (wait: true) -> backtest + monthly MSCI become immediately servable.
    const st1 = await fetch(`${base}/api/backtest/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ force: true, wait: true }),
    }).then((r) => r.json());
    assert.equal(st1.ready, true);
    assert.ok(st1.seriesCount >= 2);

    const idxRes = await fetch(`${base}/data/backtest/index.json`, { headers: { Cookie: cookie } });
    assert.equal(idxRes.status, 200);
    const monthlyRes = await fetch(`${base}/data/msci-world-eur-net-monthly.json`, { headers: { Cookie: cookie } });
    assert.equal(monthlyRes.status, 200);
    const monthly = await monthlyRes.json();
    assert.equal(monthly.start, '2000-12');
    assert.ok(monthly.levels.length >= 250);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MSCI refuse le serveur (403) : séries prolongées avec les niveaux officiels d’Xtrackers, au change du fixing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-bt-403-'));
  const file = (id) => path.join(dir, `${id}.json`);
  const read = (id) => JSON.parse(fs.readFileSync(file(id), 'utf8'));
  // 60 séances inventées ; le fichier s'arrête à la 50e, Xtrackers à la 57e (59e pour l'indice ×2).
  const dates = [];
  for (let t = Date.parse('2026-08-03'); dates.length < 60; t += 86400000) if (![0, 6].includes(new Date(t).getUTCDay())) dates.push(new Date(t).toISOString().slice(0, 10));
  const fx = dates.map((_, i) => 0.85 + 0.02 * Math.sin(i / 5)); // euros pour un dollar, au fixing
  const usdOf = { msci_world: dates.map((_, i) => 3000 * (1 + 0.03 * Math.sin(i / 3) + i / 900)), msci_acwi: dates.map((_, i) => 500 * (1 + 0.04 * Math.cos(i / 4) + i / 700)) };
  const base = { msci_world: 0.11, msci_acwi: 0.9 }; // les bases en euros et en dollars diffèrent
  const eurOf = Object.fromEntries(Object.entries(usdOf).map(([id, xs]) => [id, xs.map((v, i) => v * fx[i] * base[id])]));
  const estr = { dates: ['2026-07-01', dates[20], dates[52]], levels: [2.4, 2.1, 1.9] };
  const x2 = leveragedSeries({ dates, levels: eurOf.msci_acwi }, 2, estr, 'select').levels;
  const store = (id) => fs.writeFileSync(file(id), JSON.stringify({ id, label: id, kind: 'msci', currency: 'EUR', source: 'MSCI', updated: '2026-10-09', dates: dates.slice(0, 50), levels: (eurOf[id] || eurOf.msci_world).slice(0, 50) }));
  for (const id of ['msci_world', 'msci_acwi', 'msci_europe']) store(id);
  const chart = (index, levels, from, to) => ({
    seriesConfiguration: [{ chartType: 'Nav', identifier: 'NAV (USD)' }, { chartType: 'Index', identifier: 'Ancien indice (USD)' }, { chartType: 'Index', identifier: index }],
    values: dates.slice(from).map((d, i) => [Date.parse(d), [[10, 10, 0], [1, 1, 0], [i + from < to ? levels[i + from] : null, null, null]]]),
  });
  const pages = {
    LU0274208692: () => chart('MSCI Total Return Net World Index (USD)', usdOf.msci_world, 10, 57),
    LU2903252349: () => chart('MSCI ACWI Index (USD)', usdOf.msci_acwi, 0, 57),
    LU3386643970: () => chart('MSCI ACWI Leveraged 2x Select Index Daily (EUR)', x2, 0, 59),
  };
  const real = globalThis.fetch;
  let calls = [];
  let msciUp = false;
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('msci.com')) {
      if (!msciUp) return new Response('Access Denied', { status: 403 });
      const q = new URL(u).searchParams;
      const levels = (q.get('currency_symbol') === 'EUR' ? eurOf : usdOf).msci_world;
      return Response.json({ x: dates.map((d, i) => ({ calc_date: d.replaceAll('-', ''), level_eod: levels[i] })).filter((r) => r.calc_date >= q.get('start_date') && r.calc_date <= q.get('end_date')) });
    }
    const isin = /etf\/(\w+)\/performancechart/.exec(u)?.[1];
    if (pages[isin]) return Response.json(pages[isin]());
    if (u.includes('EON/')) return new Response('TIME_PERIOD,OBS_VALUE\n');
    if (u.includes('EST/')) return new Response(`TIME_PERIOD,OBS_VALUE\n${estr.dates.map((d, i) => `${d},${estr.levels[i]}`).join('\n')}\n`);
    if (u.includes('EXR/')) return new Response(`TIME_PERIOD,OBS_VALUE\n${dates.map((d, i) => `${d},${1 / fx[i]}`).join('\n')}\n`);
    throw new Error(`adresse inattendue : ${u}`);
  };
  try {
    const results = await updateBacktestData({ dir, only: ['msci_world', 'msci_acwi', 'msci_europe'], log: () => {} });
    assert.deepEqual(results.map((r) => [r.id, r.status, r.added]), [['msci_world', 'ok', 7], ['msci_acwi', 'ok', 7], ['msci_europe', 'error', undefined]]);
    assert.match(results[2].error, /HTTP 403/);
    assert.equal(calls.filter((u) => u.includes('msci.com')).length, 1, 'ni nouvel essai, ni une demande par série');
    assert.equal(calls.filter((u) => u.includes('LU2903252349')).length, 1, 'chaque fiche une fois');
    for (const id of ['msci_world', 'msci_acwi']) {
      const s = read(id);
      assert.deepEqual(s.dates, dates.slice(0, 57));
      s.levels.forEach((v, i) => assert.ok(Math.abs(v / eurOf[id][i] - 1) < 1e-7, `${id} ${s.dates[i]} : ${v} / ${eurOf[id][i]}`));
      s.usd.forEach((v, i) => assert.ok(Math.abs(v / usdOf[id][i] - 1) < 1e-7, `${id} ${s.dates[i]} en dollars`));
      assert.equal(s.extendedFrom, dates[50]);
    }
    assert.equal(read('msci_world').usdEstimatedBefore, dates[10], 'avant le premier niveau officiel : cours BCE');
    assert.equal(read('msci_europe').dates.length, 50, 'sans ETF Xtrackers : la série reste');

    // Sans la fiche de l'indice ×2 (change du fixing inconnu), la série reste entière et l'erreur est dite.
    store('msci_world');
    const acwi2 = pages.LU3386643970;
    pages.LU3386643970 = () => ({});
    await updateBacktestData({ dir, only: ['msci_world'], log: () => {} });
    assert.equal(read('msci_world').dates.length, 50);
    pages.LU3386643970 = acwi2;

    // MSCI répond de nouveau : tout ce qui venait d'ailleurs est repris chez lui.
    await updateBacktestData({ dir, only: ['msci_world'], log: () => {} });
    msciUp = true;
    calls = [];
    await updateBacktestData({ dir, only: ['msci_world'], log: () => {} });
    const s = read('msci_world');
    assert.deepEqual([s.dates.at(-1), s.extendedFrom, s.usdEstimatedBefore], [dates.at(-1), undefined, undefined]);
    assert.ok(calls[0].includes(`start_date=${new Date(Date.parse(dates[50]) - 14 * 86400000).toISOString().slice(0, 10).replaceAll('-', '')}`), calls[0]);
    assert.ok(calls.some((u) => u.includes('currency_symbol=USD') && u.includes('start_date=19981231')), 'dollars repris depuis le début');
  } finally {
    globalThis.fetch = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const nav = parseXtrackersNav(chart('x', x2, 0, 60));
  assert.deepEqual(nav.rows.at(-1), { date: dates.at(-1), price: 10, currency: 'USD' });
  assert.equal(parseXtrackersNav({}), null);
});

test('S&P 500 en euros : séance sans change du fixing omise, au lieu du change de la veille', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-bt-trou-'));
  const dates = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06'];
  const fx = [0.9, 0.9, 0.91, 0.92, 0.92]; // euros pour un dollar
  const usd = [100, 101, null, 103, 104]; // Xtrackers n'a rien publié le 4
  fs.writeFileSync(path.join(dir, 'msci_usa.json'), JSON.stringify({ id: 'msci_usa', label: 'MSCI USA', kind: 'msci', dates, levels: [100, 101, 102, 103, 104].map((v, i) => v * fx[i]), usd }));
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/v8/finance/chart/')) return Response.json({ chart: { result: [{ timestamp: dates.map((d) => Date.parse(`${d}T14:30:00Z`) / 1000), indicators: { adjclose: [{ adjclose: [5000, 5010, 5020, 5030, 5040] }] } }] } });
    if (u.includes('EXR/')) return new Response(`TIME_PERIOD,OBS_VALUE\n${dates.map((d, i) => `${d},${1 / fx[i]}`).join('\n')}\n`);
    throw new Error(`adresse inattendue : ${u}`);
  };
  try {
    await updateBacktestData({ dir, only: ['sp500'], log: () => {} });
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'sp500.json'), 'utf8'));
    assert.deepEqual(s.dates, dates.filter((d) => d !== '2026-03-04'));
    assert.ok(Math.abs(s.levels.at(-1) / s.levels[0] - (5040 * 0.92) / (5000 * 0.9)) < 1e-6);
  } finally {
    globalThis.fetch = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
