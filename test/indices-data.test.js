import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAppServer } from '../src/server.js';

const BASE_HOLDINGS = [
  { name: 'NVIDIA CORP', weight: 32, country: 'United States', sector: 'Information Technology' },
  { name: 'APPLE INC', weight: 24, country: 'United States', sector: 'Information Technology' },
  { name: 'MICROSOFT CORP', weight: 20, country: 'United States', sector: 'Information Technology' },
  { name: 'NOVO NORDISK', weight: 14, country: 'Denmark', sector: 'Health Care' },
  { name: 'ASML HOLDING', weight: 10, country: 'Netherlands', sector: 'Information Technology' },
];

test('HTTP API /api/indices: zero-network list, per-index detail with source/sync/composition/rebalances, persistent SQLite cache, and manual sync', async () => {
  let fetchCalls = 0;
  let currentHoldings = BASE_HOLDINGS;
  let shouldFail = false;

  const fetchRawFn = async (spec) => {
    fetchCalls++;
    if (shouldFail) throw new Error('Source unreachable');
    return currentHoldings;
  };

  const server = createAppServer({ patrimoineDb: ':memory:', rebalanceFetchRaw: fetchRawFn });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. GET /api/indices makes ZERO network calls and returns all catalog indices + active funds.
    const listRes = await fetch(`${base}/api/indices`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(fetchCalls, 0, 'listing indices must not perform network fetches');
    assert.equal(list.cadence, 'daily');
    const keys = new Set(list.indices.map((x) => x.key));
    // Default list: the 10 core indices + Indépendance AM funds + 4 daily ×2 versions (catalog.yaml holds nothing else).
    assert.deepEqual([...keys].sort(), [
      'euro_stoxx_50', 'ftse_global_all_cap', 'independance_europe_mid', 'independance_europe_small', 'msci_acwi', 'msci_acwi_x2', 'msci_em',
      'msci_usa', 'msci_usa_x2', 'msci_world', 'msci_world_momentum', 'msci_world_x2', 'nasdaq100', 'nasdaq100_x2', 'sp500', 'stoxx_europe_600',
    ]);
    // A ×2 index comes right after its base, with no removal and no rebalance tracking of its own.
    const order = list.indices.map((x) => x.key);
    assert.equal(order[order.indexOf('msci_usa') + 1], 'msci_usa_x2');
    const usa2 = list.indices.find((x) => x.key === 'msci_usa_x2');
    assert.deepEqual([usa2.leveragedOf, usa2.leverage, usa2.removable, usa2.rebalance.canWatch], ['msci_usa', 2, false, false]);
    assert.deepEqual(list.available, []);
    const worldRow = list.indices.find((x) => x.key === 'msci_world');
    assert.equal(worldRow.rebalance.watched, true);
    assert.equal(worldRow.activeSource.kind, 'etf');
    assert.equal(worldRow.syncedAt, null);

    // 2. GET /api/indices/msci_world fetches once from primary physical ETF, builds composition, and persists in SQLite cache.
    const detail1 = await (await fetch(`${base}/api/indices/msci_world`)).json();
    assert.equal(fetchCalls, 1);
    assert.equal(detail1.key, 'msci_world');
    assert.equal(detail1.source.usedKind, 'etf');
    // Non-iShares physical ETF first: iShares answers HTTP 403 to most servers / VPS.
    assert.match(detail1.source.usedLabel, /Xtrackers MSCI World/i);
    assert.match(detail1.source.usedUrl, /^https:\/\/etf\.deutsche-am\.com\//);
    assert.ok(detail1.source.syncedAt);
    assert.ok(detail1.source.configuredSources.length >= 2);
    assert.equal(detail1.source.configuredSources[0].active, true);
    assert.equal(detail1.composition.count, 5);
    assert.ok(detail1.composition.byCountry.some((c) => c.label === 'États-Unis'));
    assert.ok(detail1.composition.byCountry.some((c) => c.label === 'Danemark'));
    assert.ok(detail1.composition.bySector.length >= 2);
    assert.equal(detail1.rebalance.watched, true);

    // 3. Subsequent GET /api/indices/msci_world serves from persistent SQLite cache (0 extra fetch calls).
    const detailCached = await (await fetch(`${base}/api/indices/msci_world`)).json();
    assert.equal(fetchCalls, 1, 'cached detail must not re-fetch');
    assert.equal(detailCached.source.origin, 'cache');
    assert.equal(detailCached.composition.count, 5);

    // 4. GET /api/indices now reflects syncedAt & constituent count for msci_world (still 0 extra fetch calls).
    const listAfter = await (await fetch(`${base}/api/indices`)).json();
    assert.equal(fetchCalls, 1);
    const worldAfter = listAfter.indices.find((x) => x.key === 'msci_world');
    assert.ok(worldAfter.syncedAt);
    assert.equal(worldAfter.count, 5);

    // 5. POST /api/indices/msci_world/sync forces a live refresh AND records rebalance baseline on watched index.
    currentHoldings = [
      ...BASE_HOLDINGS.slice(0, 3),
      { name: 'PALANTIR TECHNOLOGIES', weight: 14, country: 'United States', sector: 'Information Technology' },
      { name: 'ASML HOLDING', weight: 10, country: 'Netherlands', sector: 'Information Technology' },
    ];
    const synced = await (await fetch(`${base}/api/indices/msci_world/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })).json();
    assert.ok(fetchCalls >= 2);
    assert.ok(synced.composition.companies.some((c) => /Palantir/i.test(c.company)));
    assert.equal(synced.rebalance.lastCheck.status, 'baseline');
    assert.ok(synced.rebalance.since);
    // The page kept in memory follows the new stored copy (no stale composition after a sync).
    const afterSync = await (await fetch(`${base}/api/indices/msci_world`)).json();
    assert.ok(afterSync.composition.companies.some((c) => /Palantir/i.test(c.company)));
    assert.ok(afterSync.rebalance.since);

    // 6. Custom watched index (with physical iShares product URL) appears automatically in /api/indices and opens cleanly.
    const addedCustom = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        op: 'add',
        etfUrl: 'https://www.ishares.com/us/products/256101/ishares-msci-usa-quality-factor-etf',
        label: 'Custom Quality Index',
      }),
    })).json();
    const customWatch = addedCustom.indices.find((x) => x.label === 'Custom Quality Index');
    assert.ok(customWatch);
    const listWithCustom = await (await fetch(`${base}/api/indices`)).json();
    assert.ok(listWithCustom.indices.some((x) => x.key === customWatch.key && x.kind === 'custom'));
    const customDetail = await (await fetch(`${base}/api/indices/${encodeURIComponent(customWatch.key)}`)).json();
    assert.equal(customDetail.label, 'Custom Quality Index');
    assert.equal(customDetail.source.usedKind, 'etf');
    assert.equal(customDetail.composition.count, 5);

    // 7. Offline/failing uncached index still returns HTTP 200 gracefully with syncError and metadata intact.
    shouldFail = true;
    const offlineSp = await (await fetch(`${base}/api/indices/sp500`)).json();
    assert.equal(offlineSp.key, 'sp500');
    assert.equal(offlineSp.composition, null);
    assert.match(offlineSp.syncError, /Source unreachable/);
    assert.ok(offlineSp.source.configuredSources.length >= 2);

    // 8. Unknown index returns HTTP 404.
    const notFound = await fetch(`${base}/api/indices/does_not_exist_xyz`);
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('HTTP API /api/indices/compare: compares two indices (catalog & custom ETF) with exact overlap, canonical matching, and validation errors', async () => {
  const WORLD_HOLDINGS = [
    { name: 'NVIDIA CORP', ticker: 'NVDA', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE INC', ticker: 'AAPL', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT CORP', ticker: 'MSFT', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'NOVO NORDISK', ticker: 'NOVO B', weight: 15, country: 'Denmark', sector: 'Health Care' },
    { name: 'ASML HOLDING', ticker: 'ASML', weight: 15, country: 'Netherlands', sector: 'Information Technology' },
  ];
  const SP500_HOLDINGS = [
    // Slightly different name casing/suffix to verify canonical companyKey() deduplication.
    { name: 'NVIDIA Corporation', ticker: 'NVDA', weight: 40, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE INC.', ticker: 'AAPL', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT CORPORATION', ticker: 'MSFT', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'BERKSHIRE HATHAWAY', ticker: 'BRK.B', weight: 10, country: 'United States', sector: 'Financials' },
  ];
  const CUSTOM_HOLDINGS = [
    { name: 'ASML HOLDING', ticker: 'ASML', weight: 60, country: 'Netherlands', sector: 'Information Technology' },
    { name: 'LVMH MOET HENNESSY', ticker: 'MC', weight: 40, country: 'France', sector: 'Consumer Discretionary' },
  ];

  const fetchRawFn = async (spec) => {
    const label = `${spec.label || ''} ${spec.url || ''}`;
    if (/IVV|S&P 500|239726/i.test(label)) return SP500_HOLDINGS;
    if (/256101|Custom/i.test(label)) return CUSTOM_HOLDINGS;
    return WORLD_HOLDINGS;
  };

  const server = createAppServer({ patrimoineDb: ':memory:', rebalanceFetchRaw: fetchRawFn });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Compare MSCI World vs S&P 500:
    // Common: NVDA min(30,40)=30, AAPL min(20,30)=20, MSFT min(20,20)=20 -> overlap = 70%, active share = 30%.
    const res = await fetch(`${base}/api/indices/compare?a=msci_world&b=sp500`);
    assert.equal(res.status, 200);
    const cmp = await res.json();
    assert.equal(cmp.a.key, 'msci_world');
    assert.equal(cmp.b.key, 'sp500');
    assert.equal(cmp.a.count, 5);
    assert.equal(cmp.b.count, 4);
    assert.ok(Math.abs(cmp.overlapPct - 70) < 0.01, `expected overlapPct ~70, got ${cmp.overlapPct}`);
    assert.ok(Math.abs(cmp.activeSharePct - 30) < 0.01, `expected activeSharePct ~30, got ${cmp.activeSharePct}`);
    assert.equal(cmp.common, 3);
    assert.ok(Math.abs(cmp.aInB - 70) < 0.01);
    assert.ok(Math.abs(cmp.bInA - 90) < 0.01);
    assert.equal(cmp.onlyA.count, 2);
    assert.ok(Math.abs(cmp.onlyA.pct - 30) < 0.01);
    assert.equal(cmp.onlyB.count, 1);
    assert.ok(Math.abs(cmp.onlyB.pct - 10) < 0.01);
    assert.equal(cmp.onlyACompanies.length, 2);
    assert.equal(cmp.onlyBCompanies.length, 1);
    assert.match(cmp.onlyBCompanies[0].company, /Berkshire/i);
    assert.ok(Array.isArray(cmp.onlyBCompanies[0].tickers) && cmp.onlyBCompanies[0].tickers.includes('BRK.B'));

    // Country, zone, sector & topDifferences breakdowns.
    const usRow = cmp.byCountry.find((c) => c.label === 'États-Unis');
    assert.ok(usRow);
    assert.ok(Math.abs(usRow.aPct - 70) < 0.01);
    assert.ok(Math.abs(usRow.bPct - 100) < 0.01);
    assert.ok(Math.abs(usRow.diffPct - -30) < 0.01);
    assert.ok(cmp.byZone.some((z) => z.label === 'Amérique du Nord'));
    assert.ok(cmp.bySector.length >= 2);
    assert.ok(cmp.topDifferences.length >= 3);
    assert.ok(cmp.a.source?.usedLabel && cmp.b.source?.usedLabel);

    // 2. Compare catalog index against a custom physical ETF index.
    const addedCustom = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        op: 'add',
        etfUrl: 'https://www.ishares.com/us/products/256101/ishares-msci-usa-quality-factor-etf',
        label: 'Custom Euro Tech',
      }),
    })).json();
    const customWatch = addedCustom.indices.find((x) => x.label === 'Custom Euro Tech');
    const customCmp = await (await fetch(`${base}/api/indices/compare?a=msci_world&b=${encodeURIComponent(customWatch.key)}`)).json();
    assert.equal(customCmp.common, 1);
    assert.ok(Math.abs(customCmp.overlapPct - 15) < 0.01, `expected ASML 15% overlap, got ${customCmp.overlapPct}`);

    // 3. Validation errors: missing param, same index, unknown index.
    assert.equal((await fetch(`${base}/api/indices/compare?a=msci_world`)).status, 400);
    assert.equal((await fetch(`${base}/api/indices/compare?a=msci_world&b=msci_world`)).status, 400);
    assert.equal((await fetch(`${base}/api/indices/compare?a=msci_world&b=nope_xyz`)).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
