import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { deriveMsciMonthly, isBacktestHydrated, readMsciMonthly, writeManifest } from '../src/backtest-data.js';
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
