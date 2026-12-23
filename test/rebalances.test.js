import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-rebal-'));
process.env.PORTFOLIO_INDEX_HISTORY = path.join(tmp, 'history');
const CACHE = path.join(tmp, 'cache');

const { mockFetch } = await import('./helpers.js');
const { loadCatalog } = await import('../src/catalog.js');
const {
  alertMarkdown,
  checkRebalances,
  listEvents,
  listSnapshots,
  loadSnapshotOf,
  normalizeEtfHoldingsUrl,
  openRebalances,
  prioritizeRebalanceSources,
  quickDiff,
  isSignificant,
  rebalanceDetail,
  rebalanceSlotKey,
  resolveRebalanceCadence,
  reviewBetween,
  reviewDates,
  serializeSnapshot,
  watchedIndices,
} = await import('../src/rebalances.js');
const { openAlerts } = await import('../src/patrimoine-alerts.js');
const { openStore } = await import('../src/patrimoine-store.js');
const { createAppServer } = await import('../src/server.js');
const { runPeriodicJobs } = await import('../src/patrimoine-sync.js');

const KEY = 'msci_world_momentum';
const catalog = loadCatalog();
const rawEntry = catalog.indices[KEY];
const entry = { ...rawEntry, msci: rawEntry.sources.find((s) => s.type === 'msci') };
const at = (d) => new Date(`${d}T06:00:00Z`);

let current = [];
const msci = (list) => {
  current = list;
};
const respond = () => ({
  body: JSON.stringify({ constituents: current.map(([n, w]) => ({ security_name: n, security_weight: String(w) })) }),
  type: 'application/json',
});

const BASE = [
  ['NVIDIA', 30],
  ['APPLE', 25],
  ['MICROSOFT', 20],
  ['ALPHABET A', 10],
  ['ALPHABET C', 8],
  ['EXXON MOBIL CORP', 4],
  ['JOHNSON & JOHNSON', 3],
];

test('default watched index is MSCI World with physical ETF prioritized and MSCI 990100 fallback', () => {
  const watched = watchedIndices();
  assert.deepEqual(watched.map((e) => e.key), ['msci_world']);
  assert.equal(watched[0].sources[0].type, 'http');
  assert.match(watched[0].sources[0].label, /Xtrackers MSCI World/i);
  // No iShares source: it blocks servers (HTTP 403).
  assert.ok(!watched[0].sources.some((s) => /ishares\.com/.test(s.url || '')));
  assert.deepEqual(watched.map((e) => e.msci.index_code), ['990100']);
  assert.equal(entry.msci.index_code, '703755');

  // Every major index in catalog.yaml has a physical ETF / official primary source ahead of MSCI fallback.
  for (const key of ['msci_world', 'msci_world_momentum', 'msci_usa', 'msci_acwi', 'msci_em', 'sp500', 'nasdaq100', 'euro_stoxx_50', 'stoxx_europe_600', 'ftse_global_all_cap']) {
    const ordered = prioritizeRebalanceSources(catalog.indices[key]?.sources);
    assert.ok(ordered.length >= 1, `${key} should have at least 1 rebalance source`);
    assert.notEqual(ordered[0].type, 'msci', `${key} should prioritize physical ETF or official source over delayed MSCI tool`);
  }
});

test('normalizeEtfHoldingsUrl: converts iShares product pages to CSV and blocks SSRF/private targets', () => {
  assert.equal(
    normalizeEtfHoldingsUrl('https://www.ishares.com/us/products/256101/ishares-msci-usa-quality-factor-etf'),
    'https://www.ishares.com/us/products/256101/ishares-msci-usa-quality-factor-etf/1467271812596.ajax?fileType=csv&fileName=holdings&dataType=fund',
  );
  assert.equal(
    normalizeEtfHoldingsUrl('https://www.ishares.com/fr/particuliers/fr/products/270054/ishares-msci-world-quality-factor-ucits-etf/'),
    'https://www.ishares.com/uk/individual/en/products/270054/ishares-msci-world-quality-factor-ucits-etf/1506575576011.ajax?fileType=csv&fileName=holdings&dataType=fund',
  );
  const directCsv = 'https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spy.xlsx';
  assert.equal(normalizeEtfHoldingsUrl(directCsv), directCsv);

  for (const bad of [
    'http://www.ishares.com/us/products/256101',
    'https://user:pass@example.com/holdings.csv',
    'https://localhost/holdings.csv',
    'https://127.0.0.1/holdings.csv',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/holdings.csv',
    'https://192.168.1.10/holdings.csv',
    'https://[::1]/holdings.csv',
    'ftp://example.com/holdings.csv',
  ]) {
    assert.throws(() => normalizeEtfHoldingsUrl(bad), `should reject ${bad}`);
  }
});

test('relevés successifs : départ, jours sans changement, puis rebalancement avec la veille comme « avant »', async (t) => {
  mockFetch(t, { 'msci.com': respond });
  const opts = { indices: [entry], cacheDir: CACHE };

  msci(BASE);
  let [r] = await checkRebalances({ ...opts, now: at('2026-11-02') });
  assert.equal(r.status, 'baseline');
  assert.equal(listSnapshots(KEY)[0].role, 'baseline');

  msci(BASE.map(([n, w], i) => [n, w * (i === 0 ? 1.02 : 0.99)]));
  [r] = await checkRebalances({ ...opts, now: at('2026-11-30') });
  assert.equal(r.status, 'unchanged');
  assert.equal(listSnapshots(KEY).length, 1);
  assert.ok(fs.existsSync(path.join(CACHE, `${KEY}.json`)));

  [r] = await checkRebalances({ ...opts, now: at('2026-11-30') });
  assert.equal(r.status, 'unchanged');

  msci([
    ['NVIDIA', 18],
    ['APPLE', 22],
    ['MICROSOFT', 20],
    ['ALPHABET A', 10],
    ['ALPHABET C', 8],
    ['ADVANCED MICRO DEVICES', 9],
    ['MICRON TECHNOLOGY', 8],
    ['BROADCOM', 5],
  ]);
  [r] = await checkRebalances({ ...opts, now: at('2026-12-01') });
  assert.equal(r.status, 'changed');
  assert.equal(r.kind, 'rebalancement');
  assert.equal(r.previous, '2026-11-30');
  assert.equal(r.previousRole, 'before');
  assert.deepEqual([r.entries, r.exits], [3, 2]);
  assert.deepEqual(listSnapshots(KEY).map((s) => [s.date, s.role]), [
    ['2026-11-02', 'baseline'],
    ['2026-11-30', 'before'],
    ['2026-12-01', 'after'],
  ]);

  const [event] = listEvents(KEY);
  assert.equal(event.before, '2026-11-30');
  assert.equal(event.after, '2026-12-01');

  const detail = await rebalanceDetail(loadSnapshotOf(KEY, event.before), loadSnapshotOf(KEY, event.after));
  assert.deepEqual(detail.entries.map((x) => x.company).sort(), ['Advanced Micro Devices', 'Broadcom', 'Micron Technology'].sort());
  assert.equal(detail.exits.length, 2);
  assert.equal(detail.rows.filter((x) => /alphabet/i.test(x.company)).length, 1);
  assert.ok(Math.abs(detail.entriesPct - 22) < 1e-6);
  const nvidia = detail.changes.find((x) => /nvidia/i.test(x.company));
  assert.ok(nvidia.diffPct < -10);
  assert.ok(detail.turnoverPct > 20 && detail.turnoverPct < 40);
  assert.ok(detail.bySector.length > 0);

  const md = alertMarkdown(detail, { pageUrl: 'https://example.com/#rebalances' });
  assert.match(md, /3 /);
  assert.match(md, /Micron Technology/);
  assert.match(md, /https:\/\/example\.com\/#rebalances/);
});

test('poids revus sans entrée ni sortie : détecté sur intervalle consécutif (≤ 18 j), ignoré au-delà', async (t) => {
  mockFetch(t, { 'msci.com': respond });
  const dir = path.join(tmp, 'weights');
  const cacheDir = path.join(tmp, 'weights-cache');
  const opts = { indices: [entry], dir, cacheDir };
  msci(BASE);
  await checkRebalances({ ...opts, now: at('2026-05-01') });
  await checkRebalances({ ...opts, now: at('2026-05-15') });
  msci(BASE.map(([n], i) => [n, [10, 15, 20, 20, 15, 10, 10][i]]));
  // 17 days after 2026-05-15 (bimonthly consecutive interval <= 18 days) -> detected!
  const [r] = await checkRebalances({ ...opts, now: at('2026-06-01') });
  assert.equal(r.status, 'changed');
  assert.equal(r.entries + r.exits, 0);
  assert.equal(r.kind, 'rebalancement');

  const dir2 = path.join(tmp, 'weights-nocache');
  msci(BASE);
  await checkRebalances({ indices: [entry], dir: dir2, now: at('2026-05-01') });
  msci(BASE.map(([n], i) => [n, [10, 15, 20, 20, 15, 10, 10][i]]));
  // 31 days without intermediate snapshot (> 18 days) -> weight drift alone ignored.
  const [r2] = await checkRebalances({ indices: [entry], dir: dir2, now: at('2026-06-01') });
  assert.equal(r2.status, 'unchanged');
});

test('garde-fous : réponse partielle ignorée, essai à blanc sans écriture', async (t) => {
  mockFetch(t, { 'msci.com': respond });
  const dir = path.join(tmp, 'guard');
  msci(BASE);
  const [dry] = await checkRebalances({ indices: [entry], dir, now: at('2026-05-01'), dryRun: true });
  assert.equal(dry.status, 'baseline');
  assert.equal(fs.existsSync(dir), false);
  await checkRebalances({ indices: [entry], dir, now: at('2026-05-01') });
  msci(BASE.slice(0, 2));
  const [r] = await checkRebalances({ indices: [entry], dir, now: at('2026-05-02') });
  assert.equal(r.status, 'error');
  assert.match(r.error, /2 /);
  assert.equal(listSnapshots(KEY, dir).length, 1);
});

test('physical ETF priority, ETF micro-noise filtering, country/sector preservation, and MSCI fallback', async () => {
  const store = await openStore(':memory:');
  const calls = [];
  let failEtf = false;
  let etfHoldings = [
    { name: 'NVIDIA', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE', weight: 25, country: 'United States', sector: 'Information Technology' },
    { name: 'MICROSOFT', weight: 20, country: 'United States', sector: 'Information Technology' },
    { name: 'NOVO NORDISK', weight: 15, country: 'Denmark', sector: 'Health Care' },
    { name: 'ASML HOLDING', weight: 10, country: 'Netherlands', sector: 'Information Technology' },
  ];
  const fetchRawFn = async (spec) => {
    calls.push(spec.type);
    if (spec.type === 'http' && failEtf) throw new Error('ETF CSV 503');
    return etfHoldings;
  };
  try {
    const reb = openRebalances(store, { fetchRawFn });

    // 1. Baseline uses physical ETF (http) FIRST without ever calling MSCI.
    const { results: [r1] } = await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-10-01') });
    assert.equal(r1.status, 'baseline');
    assert.equal(r1.sourceKind, 'etf');
    assert.deepEqual(calls, ['http']);

    // 2. Tiny physical ETF sampling dust (1 line at 0.004%) on Oct 15 is ignored as noise.
    etfHoldings = [...etfHoldings, { name: 'TINY SPINOFF', weight: 0.004, country: 'United States', sector: 'Industrials' }];
    const { results: [r2] } = await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-10-15') });
    assert.equal(r2.status, 'unchanged');

    // 3. Real rebalance on Nov 1 (new significant constituents) is detected and preserves country/sector + sourceLabel.
    etfHoldings = [
      { name: 'NVIDIA', weight: 28, country: 'United States', sector: 'Information Technology' },
      { name: 'APPLE', weight: 24, country: 'United States', sector: 'Information Technology' },
      { name: 'MICROSOFT', weight: 20, country: 'United States', sector: 'Information Technology' },
      { name: 'ASML HOLDING', weight: 10, country: 'Netherlands', sector: 'Information Technology' },
      { name: 'BROADCOM', weight: 10, country: 'United States', sector: 'Information Technology' },
      { name: 'PALANTIR TECHNOLOGIES', weight: 8, country: 'United States', sector: 'Information Technology' },
    ];
    const { results: [r3] } = await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-11-01') });
    assert.equal(r3.status, 'changed');
    assert.equal(r3.sourceKind, 'etf');
    const det = await reb.detail('msci_world', '2026-11-01');
    assert.ok(det.sourceLabel);
    assert.ok(det.entries.some((e) => /Palantir/i.test(e.company) && e.country === 'États-Unis'));
    assert.ok(det.exits.some((e) => /Novo Nordisk/i.test(e.company) && e.country === 'Danemark'));
    assert.ok(det.byCountry.some((c) => c.label === 'Danemark' && c.diffPct < 0));
    assert.ok(det.bySector.length >= 2);

    // 4. Automatic MSCI fallback when all physical ETF CSV endpoints fail. A different
    //    source writes names differently: new baseline, never a false rebalance event.
    calls.length = 0;
    failEtf = true;
    const eventsBefore = reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length;
    const { results: [r4] } = await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-11-15') });
    assert.equal(r4.status, 'rebaselined');
    assert.equal(r4.sourceKind, 'msci');
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, eventsBefore);
    assert.equal(calls.at(-1), 'msci');
    assert.ok(calls.includes('http'));
  } finally {
    store.close();
  }
});

test('fichier de relevé : une ligne par société, relu à l’identique', () => {
  const s = { index: 'x', date: '2026-01-02', role: 'after', constituents: [['A B', 1.5], ['C "D"', 2]] };
  const text = serializeSnapshot(s);
  assert.deepEqual(JSON.parse(text), s);
  assert.match(text, /\n {4}\["A B",1\.5\],\n/);
});

test('SQLite openRebalances & API : full catalog indices, custom physical ETF URL, anti-SSRF, check & detail', async () => {
  const fetchRawFn = async () => current.map(([name, weight]) => ({ name, weight }));
  const server = createAppServer({ patrimoineDb: ':memory:', rebalanceFetchRaw: fetchRawFn });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Standalone /rebalancements page is removed (managed inside Allocation > Rebalances).
    assert.equal((await fetch(`${base}/rebalancements`)).status, 404);

    // Default seeded with MSCI World + exposes daily cadence and ALL non-active catalog indices.
    const initial = await (await fetch(`${base}/api/rebalances`)).json();
    assert.deepEqual(initial.indices.map((x) => x.key), ['msci_world']);
    assert.equal(initial.cadence, 'daily');
    assert.equal(initial.indices[0].sourceKind, 'etf');
    const availKeys = new Set(initial.availableCatalog.map((c) => c.key));
    for (const expectedKey of ['sp500', 'nasdaq100', 'msci_acwi', 'msci_em', 'msci_world_momentum', 'euro_stoxx_50', 'stoxx_europe_600', 'ftse_global_all_cap']) {
      assert.ok(availKeys.has(expectedKey), `availableCatalog should include ${expectedKey}`);
    }

    // Add non-MSCI catalog index (S&P 500 via physical ETF IVV/SPY).
    const addedSp = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'add', key: 'sp500' }),
    })).json();
    const spWatch = addedSp.indices.find((x) => x.key === 'sp500');
    assert.ok(spWatch);
    assert.equal(spWatch.sourceKind, 'etf');

    // Add a custom index with a physical iShares ETF product URL (auto-converted to CSV).
    const addedEtf = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        op: 'add',
        etfUrl: 'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf',
        label: 'My Custom ETF Index',
      }),
    })).json();
    const etfWatch = addedEtf.indices.find((x) => x.label === 'My Custom ETF Index');
    assert.ok(etfWatch);
    assert.match(etfWatch.sourceUrl, /1467271812596\.ajax\?fileType=csv/);
    assert.equal(etfWatch.sourceKind, 'etf');

    // SSRF attempt (including attempted allowInsecure smuggling) is rejected with HTTP 400.
    const ssrfRes = await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'add', etfUrl: 'https://169.254.169.254/latest/meta-data', allowInsecure: true }),
    });
    assert.equal(ssrfRes.status, 400);

    // Add MSCI World Momentum watch via catalog key.
    const added = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'add', key: KEY }),
    })).json();
    assert.ok(added.indices.some((x) => x.key === KEY));

    // Add a custom MSCI index by numeric code + display name via HTTP API.
    const addedCustom = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'add', code: '984000', label: 'MSCI USA' }),
    })).json();
    const customWatch = addedCustom.indices.find((x) => x.indexCode === '984000');
    assert.ok(customWatch);
    assert.equal(customWatch.label, 'MSCI USA');

    // Invalid MSCI index code is rejected with HTTP 400.
    const badCode = await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'add', code: 'not-a-code' }),
    });
    assert.equal(badCode.status, 400);

    // Trigger manual check via HTTP API (`op: 'check'`) on the newly added custom index.
    msci(BASE);
    const check1 = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'check', key: customWatch.key }),
    })).json();
    assert.equal(check1.results[0].status, 'baseline');

    // Remove the custom index via HTTP API (`op: 'remove'`).
    const afterRemove = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'remove', key: customWatch.key }),
    })).json();
    assert.ok(!afterRemove.indices.some((x) => x.key === customWatch.key));

    // Record baseline, unchanged day, and rebalance change via SQLite manager.
    const store = await openStore(':memory:');
    const reb = openRebalances(store, { fetchRawFn });
    assert.deepEqual(reb.listWatches().indices.map((w) => w.key), ['msci_world']);
    reb.addWatch({ key: KEY });

    msci(BASE);
    await reb.checkAll({ onlyKey: KEY, now: at('2026-11-02') });
    await reb.checkAll({ onlyKey: KEY, now: at('2026-11-30') });
    msci([
      ['NVIDIA', 18], ['APPLE', 22], ['MICROSOFT', 20], ['ALPHABET A', 10], ['ALPHABET C', 8],
      ['ADVANCED MICRO DEVICES', 9], ['MICRON TECHNOLOGY', 8], ['BROADCOM', 5],
    ]);
    const { results: [chg] } = await reb.checkAll({ onlyKey: KEY, now: at('2026-12-01') });
    assert.equal(chg.status, 'changed');
    const det = await reb.detail(KEY, '2026-12-01');
    assert.equal(det.entries.length, 3);
    assert.equal(det.exits.length, 2);

    // Unknown index returns 400 on detail endpoint.
    const unknown = await fetch(`${base}/api/rebalances/detail?indice=nonexistent_idx`);
    assert.equal(unknown.status, 400);
    store.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('rebalanceSlotKey & resolveRebalanceCadence support bimonthly (1st & 15th), monthly, and daily', () => {
  assert.equal(resolveRebalanceCadence({}), 'daily');
  assert.equal(resolveRebalanceCadence({ WEALTH_LENS_REBALANCE_CADENCE: 'monthly' }), 'monthly');
  assert.equal(resolveRebalanceCadence({ WEALTH_LENS_REBALANCE_CADENCE: 'daily' }), 'daily');
  assert.equal(resolveRebalanceCadence({ WEALTH_LENS_REBALANCE_CADENCE: 'invalid' }), 'daily');
  assert.equal(resolveRebalanceCadence({ WEALTH_LENS_REBALANCE_CADENCE: 'bimonthly' }), 'bimonthly');

  assert.equal(rebalanceSlotKey('2026-12-01', 'bimonthly'), '2026-12-H1');
  assert.equal(rebalanceSlotKey('2026-12-14', 'bimonthly'), '2026-12-H1');
  assert.equal(rebalanceSlotKey('2026-12-15', 'bimonthly'), '2026-12-H2');
  assert.equal(rebalanceSlotKey('2026-12-31', 'bimonthly'), '2026-12-H2');
  assert.equal(rebalanceSlotKey('2026-12-15', 'monthly'), '2026-12');
  assert.equal(rebalanceSlotKey('2026-12-15', 'daily'), '2026-12-15');
});

test('Node scheduler runPeriodicJobs: bimonthly rebalances (1st & 15th) + notify, monthly/daily override, Saturday backtest, daily active funds', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'alex', name: 'Alex' }] });
  const state = { rebalanceSlot: null, backtestWeek: null, activeFundsDate: null };
  let rebCalls = 0;
  let btCalls = 0;
  let fundCalls = 0;
  const notifications = [];
  const logs = [];
  let nextRebResult = { results: [{ status: 'baseline' }], changes: [] };

  const opts = (extra = {}) => ({
    state,
    rebalanceCadence: 'bimonthly',
    getRebalances: async () => ({
      checkAll: async () => {
        rebCalls++;
        return nextRebResult;
      },
    }),
    refreshBacktest: async () => {
      btCalls++;
      return 3;
    },
    refreshActiveFunds: async () => {
      fundCalls++;
      return 1;
    },
    notify: async (person, alerts) => {
      notifications.push({ person, alerts });
    },
    log: (m) => logs.push(m),
    ...extra,
  });

  try {
    // 1. Early morning (04:59 UTC = 05:59 CET on Tuesday 2026-12-01) -> nothing runs.
    const early = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-01T04:59:00Z') });
    assert.deepEqual(early, []);
    assert.deepEqual([rebCalls, btCalls, fundCalls], [0, 0, 0]);

    // 2. Dec 1 10:00 CET -> runs bimonthly H1 rebalance check + daily active funds (from 10:00), skips Saturday backtest.
    const dec1 = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-01T09:00:00Z') });
    assert.deepEqual([rebCalls, btCalls, fundCalls], [1, 0, 1]);
    assert.ok(dec1.some((s) => /baseline/i.test(s)));
    assert.ok(dec1.some((s) => /active funds/i.test(s)));

    // 3. Dec 2 10:30 CET -> skips rebalances (same 2026-12-H1 slot), still runs daily active funds.
    const dec2 = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-02T09:30:00Z') });
    assert.deepEqual([rebCalls, btCalls, fundCalls], [1, 0, 2]);
    assert.ok(!dec2.some((s) => /rebalances/i.test(s)));

    // 4. Dec 15 08:00 CET -> runs bimonthly H2 rebalance check + triggers notify() on detected rebalance!
    nextRebResult = {
      results: [{ status: 'changed' }],
      changes: [{ label: 'MSCI World', kind: 'rebalancement', entries: 3, exits: 2, turnoverPct: 1.8 }],
    };
    const dec15 = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-15T07:30:00Z') });
    assert.equal(rebCalls, 2);
    assert.ok(dec15.some((s) => /rebalances \(1 change\)/.test(s)));
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].person, 'alex');
    assert.match(notifications[0].alerts[0].title, /MSCI World/);

    // 5. Dec 16 -> skips rebalances (still 2026-12-H2).
    await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-16T07:30:00Z') });
    assert.equal(rebCalls, 2);

    // 6. Monthly cadence runs once per month (Dec 1 runs, Dec 15 skipped, Jan 1 runs).
    const monthlyState = { rebalanceSlot: null, backtestWeek: null, activeFundsDate: null };
    let monthlyRebCalls = 0;
    const mOpts = {
      ...opts({
        state: monthlyState,
        rebalanceCadence: 'monthly',
        getRebalances: async () => ({
          checkAll: async () => {
            monthlyRebCalls++;
            return { results: [{ status: 'unchanged' }], changes: [] };
          },
        }),
      }),
    };
    await runPeriodicJobs(store, { ...mOpts, now: new Date('2026-12-01T07:00:00Z') });
    await runPeriodicJobs(store, { ...mOpts, now: new Date('2026-12-15T07:00:00Z') });
    await runPeriodicJobs(store, { ...mOpts, now: new Date('2027-01-01T07:00:00Z') });
    assert.equal(monthlyRebCalls, 2);

    // 7. Saturday 08:00 CET (2026-12-05 is Saturday) -> runs weekly backtest refresh + idempotent same week.
    const sat = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-05T07:00:00Z') });
    assert.equal(btCalls, 1);
    assert.ok(sat.some((s) => /backtest data refreshed \(\+3\)/.test(s)));
    await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-05T11:00:00Z') });
    assert.equal(btCalls, 1);

    // 8. Thrown error in a job is logged without crashing the scheduler.
    await runPeriodicJobs(store, {
      state: { rebalanceSlot: null, backtestWeek: null, activeFundsDate: null },
      rebalanceCadence: 'bimonthly',
      now: new Date('2026-12-05T09:00:00Z'),
      getRebalances: async () => { throw new Error('ETF source offline'); },
      refreshBacktest: async () => { throw new Error('Yahoo 503'); },
      refreshActiveFunds: async () => { throw new Error('PDF unreachable'); },
      log: (m) => logs.push(m),
    });
    assert.equal(logs.length, 3);
  } finally {
    store.close();
  }
});



test('calendrier des revues : MSCI fin fév./mai/août/nov., autres indices troisième vendredi de mars/juin/sept./déc.', () => {
  assert.deepEqual(reviewDates(2026, 'msci'), ['2026-02-27', '2026-05-29', '2026-08-31', '2026-11-30']);
  assert.deepEqual(reviewDates(2026, 'quarterly'), ['2026-03-20', '2026-06-19', '2026-09-18', '2026-12-18']);
  // Revue MSCI de novembre (clôture du 30) : visible dans le relevé du 1er décembre…
  assert.equal(reviewBetween('2026-11-30', '2026-12-01', 'msci'), '2026-11-30');
  // … mais pas dans un écart entre le 3 et le 4 décembre.
  assert.equal(reviewBetween('2026-12-03', '2026-12-04', 'msci'), null);
  assert.equal(reviewBetween('2026-12-03', '2026-12-04', 'quarterly'), null);
  assert.equal(reviewBetween('2026-12-18', '2026-12-21', 'quarterly'), '2026-12-18');
  assert.equal(reviewBetween('2026-12-30', '2027-01-02', 'quarterly'), null);
});

test('écart entre deux jours hors revue : changement de libellé, ligne à 0 % et dérive des cours ne sont pas un rebalancement', async () => {
  const store = await openStore(':memory:');
  const base = [
    { name: 'NVIDIA CORP', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE INC', weight: 25, country: 'United States', sector: 'Information Technology' },
    { name: 'ALPHABET INC CLASS A', weight: 10, country: 'United States', sector: 'Communication' },
    { name: 'ALPHABET INC CLASS C', weight: 8, country: 'United States', sector: 'Communication' },
    { name: 'NOVO NORDISK CLASS B', weight: 12, country: 'Denmark', sector: 'Health Care' },
    { name: 'SKF B', weight: 0.05, country: 'Sweden', sector: 'Industrials' },
    { name: 'SKF VERTEVO', weight: 0.0004, country: 'Sweden', sector: 'Industrials' },
    { name: 'ASML HOLDING NV', weight: 14.9496, country: 'Netherlands', sector: 'Information Technology' },
  ];
  let holdings = base;
  const fetchRawFn = async () => holdings;
  try {
    const reb = openRebalances(store, { fetchRawFn });
    const check = async (d) => (await reb.checkAll({ onlyKey: 'msci_world', now: at(d) })).results[0];
    assert.equal((await check('2026-12-02')).status, 'baseline');
    holdings = base.map((h) => ({ ...h, weight: h.weight * (h.name.startsWith('NVIDIA') ? 1.01 : 0.995) }));
    assert.equal((await check('2026-12-03')).status, 'unchanged');
    // 4 décembre : libellés réécrits par l'émetteur, ligne résiduelle à 0 % retirée,
    // SKF B réapparaît sous un nouvel identifiant au même poids.
    holdings = [
      { name: 'NVIDIA', weight: 30.5, country: 'United States', sector: 'Information Technology' },
      { name: 'APPLE INC', weight: 24.8, country: 'United States', sector: 'Information Technology' },
      { name: 'ALPHABET INC-CL A', weight: 10.1, country: 'United States', sector: 'Communication' },
      { name: 'ALPHABET INC-CL C', weight: 8.0, country: 'United States', sector: 'Communication' },
      { name: 'NOVO NORDISK A/S-B', weight: 11.9, country: 'Denmark', sector: 'Health Care' },
      { name: 'AB SKF SER B NEW', weight: 0.0501, country: 'Sweden', sector: 'Industrials' },
      { name: 'ASML HOLDING NV', weight: 14.65, country: 'Netherlands', sector: 'Information Technology' },
    ];
    const r = await check('2026-12-04');
    assert.equal(r.status, 'unchanged', JSON.stringify(r));
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);

    // Un événement enregistré par l'ancienne comparaison nom par nom (faux mouvements)
    // n'est plus affiché.
    store.db.prepare("UPDATE rebalance_snapshots SET role = 'after' WHERE index_key = 'msci_world' AND role = 'baseline'").run();
    store.db.prepare(
      "INSERT INTO rebalance_snapshots (index_key, date, role, label, index_code, source_label, fetched_at, count, constituents) VALUES ('msci_world', '2026-12-01', 'baseline', 'MSCI World', '990100', ?, ?, 7, ?)",
    ).run(r.sourceLabel, at('2026-12-01').toISOString(), JSON.stringify(holdings.map((h) => [h.name, h.weight])));
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);
  } finally {
    store.close();
  }
});

test('opération sur titre hors revue = changement de composition ; résumé et détail donnent les mêmes chiffres', async () => {
  const store = await openStore(':memory:');
  let holdings = [
    { name: 'NVIDIA', weight: 40, country: 'United States', sector: 'Information Technology' },
    { name: 'APPLE', weight: 30, country: 'United States', sector: 'Information Technology' },
    { name: 'ALPHABET A', weight: 10, country: 'United States', sector: 'Communication' },
    { name: 'ALPHABET C', weight: 9, country: 'United States', sector: 'Communication' },
    { name: 'TARGET HOLDINGS', weight: 0.5, country: 'United States', sector: 'Industrials' },
    { name: 'ACQUIRER GROUP', weight: 10.5, country: 'United States', sector: 'Industrials' },
  ];
  const fetchRawFn = async () => holdings;
  try {
    const reb = openRebalances(store, { fetchRawFn });
    const check = async (d) => (await reb.checkAll({ onlyKey: 'msci_world', now: at(d) })).results[0];
    await check('2026-12-07');
    // Rachat : la cible sort, l'acquéreur grossit. Indice large : enregistré, pas signalé.
    holdings = holdings.filter((h) => h.name !== 'TARGET HOLDINGS').map((h) => (h.name === 'ACQUIRER GROUP' ? { ...h, weight: 11 } : h));
    const quiet = await check('2026-12-08');
    assert.equal(quiet.status, 'recorded');
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);
    // Scission : une société entre à 1 % de l'indice, signalée.
    holdings = [...holdings, { name: 'SPINCO INC', weight: 1, country: 'United States', sector: 'Industrials' }];
    const r = await check('2026-12-09');
    assert.equal(r.status, 'changed');
    assert.deepEqual(r.bigEntries.map((e) => e.company), ['Spinco']);
    assert.equal(r.kind, 'changement ponctuel');
    assert.equal(r.review, null);
    const [ev] = reb.listWatches().indices.find((w) => w.key === 'msci_world').events;
    const det = await reb.detail('msci_world', ev.after);
    assert.deepEqual([ev.entries, ev.exits], [det.entries.length, det.exits.length]);
    assert.deepEqual([ev.entries, ev.exits], [1, 0]);
    assert.equal(ev.countBefore, det.before.count);
    assert.equal(ev.countAfter, det.after.count);
    assert.ok(Math.abs(ev.turnoverPct - det.turnoverPct) < 1e-6);
    assert.equal(det.kind, 'changement ponctuel');
  } finally {
    store.close();
  }
});

test('8 décembre (ETF physique, hors revue) : Unibail sous un autre libellé, lignes à 0,00 % de l’échantillon et dérive des cours ne font pas d’événement', async () => {
  const store = await openStore(':memory:');
  const filler = Array.from({ length: 40 }, (_, i) => ({ name: `COMPANY ${String.fromCharCode(65 + (i % 26))}${i} INC`, isin: `US${String(1000000000 + i)}`, weight: 2.4, country: 'United States', sector: 'Industrials' }));
  const urwLong = { name: 'Unibail-Rodamco-Westfield SE Stapled Secs Cons of 1 Sh Unibail Rodamco + 1 Sh WFD Unib Rod', isin: 'FR0013326246', weight: 0.012, country: 'France', sector: 'Real Estate' };
  const base = [...filler, urwLong, { name: 'Hapag-Lloyd AG', isin: 'DE000HLAG475', weight: 0.004, country: 'Germany', sector: 'Industrials' }];
  let holdings = base;
  const fetchRawFn = async () => holdings;
  try {
    const reb = openRebalances(store, { fetchRawFn });
    const check = async (d) => (await reb.checkAll({ onlyKey: 'msci_world', now: at(d) })).results[0];
    assert.equal((await check('2026-12-07')).status, 'baseline');
    holdings = [
      ...filler.map((h, i) => ({ ...h, weight: h.weight * (i % 2 ? 1.02 : 0.98) })),
      { ...urwLong, name: 'Unibail-Rodamco-Westfield', weight: 0.0118 },
      { name: 'DS Smith PLC Sponsored ADR', isin: 'US23323U1060', weight: 0.002, country: 'United Kingdom', sector: 'Materials' },
      { name: 'Inner Mongolia Yili Industrial Group', isin: 'CNE000000JP5', weight: 0.003, country: 'China', sector: 'Consumer Staples' },
      { name: 'National Aluminium', isin: 'INE139A01034', weight: 0.004, country: 'India', sector: 'Materials' },
    ];
    const r = await check('2026-12-08');
    assert.equal(r.status, 'unchanged', JSON.stringify(r));
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);

    // Même libellé réécrit sans description de titres jumelés : rapproché par ISIN.
    const before = { date: '2026-12-07', index: 'msci_world', label: 'MSCI World', source_kind: 'etf', constituents: [['ACME CORP', 99.99], ['OLD NAME HOLDINGS', 0.01, null, null, 'FR0000000001']] };
    const after = { ...before, date: '2026-12-08', constituents: [['ACME CORP', 99.98], ['TOTALLY DIFFERENT LABEL', 0.02, null, null, 'FR0000000001']] };
    const d = await rebalanceDetail(before, after);
    assert.equal(d.entries.length + d.exits.length, 0, JSON.stringify(d.entries.concat(d.exits)));
  } finally {
    store.close();
  }
});

test('hors revue, une vraie sortie reste visible et la rotation est la part entrée / sortie, pas la dérive des cours', async () => {
  const before = { date: '2026-12-07', index: 'msci_world', label: 'MSCI World', source_kind: 'etf', constituents: [['ACME CORP', 49], ['BETA INDUSTRIES', 49], ['GAMMA FOODS', 2]] };
  const after = { ...before, date: '2026-12-08', constituents: [['ACME CORP', 52], ['BETA INDUSTRIES', 48]] };
  const d = await rebalanceDetail(before, after);
  assert.equal(d.exits.length, 1);
  assert.equal(d.kind, 'changement ponctuel');
  assert.ok(Math.abs(d.turnoverPct - 1) < 0.01, String(d.turnoverPct));
  assert.ok(d.weightShiftPct > 2.5);
});

test('9 décembre : fichier source incomplet (dizaines de sorties hors revue) et libellés réécrits ne font pas d’événement ; nettoyage des relevés suspects', async () => {
  const store = await openStore(':memory:');
  const filler = Array.from({ length: 60 }, (_, i) => ({ name: `FILLER ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} CORP`, weight: 1.5, country: 'United States', sector: 'Industrials' }));
  const reits = Array.from({ length: 20 }, (_, i) => ({ name: `REIT ${String.fromCharCode(65 + i)} PROPERTIES`, weight: 0.1, country: 'United States', sector: 'Real Estate' }));
  const named = [
    { name: 'Shopify Subordinate Voting', weight: 0.79, country: 'Canada', sector: 'Information Technology' },
    { name: 'Arm Holdings American Depositary', weight: 0.36, country: 'United Kingdom', sector: 'Information Technology' },
    { name: "McDonald's", weight: 0.31, country: 'United States', sector: 'Consumer Discretionary' },
    { name: 'Take-Two Interactive Software', weight: 0.06, country: 'United States', sector: 'Communication' },
  ];
  let holdings = [...filler, ...reits, ...named];
  const fetchRawFn = async () => holdings;
  try {
    const reb = openRebalances(store, { fetchRawFn });
    const check = async (d) => (await reb.checkAll({ onlyKey: 'msci_world', now: at(d) })).results[0];
    assert.equal((await check('2026-12-04')).status, 'baseline');
    // Libellés réécrits seulement : rien.
    holdings = [...filler, ...reits,
      { name: 'Shopify', weight: 0.86, country: 'Canada', sector: 'Information Technology' },
      { name: 'Arm Holdings PLC ADR', weight: 0.32, country: 'United Kingdom', sector: 'Information Technology' },
      { name: 'McDonald S', weight: 0.33, country: 'United States', sector: 'Consumer Discretionary' },
      { name: 'Take Two Interactive Softwre', weight: 0.06, country: 'United States', sector: 'Communication' },
    ];
    const renamed = await check('2026-12-08');
    assert.equal(renamed.status, 'unchanged', JSON.stringify(renamed));
    // Les 20 foncières disparaissent du fichier : suspect, pas d'événement.
    holdings = holdings.filter((h) => h.sector !== 'Real Estate');
    const r = await check('2026-12-09');
    assert.equal(r.status, 'suspect', JSON.stringify(r));
    assert.equal(r.exits, 20);
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);
    // Le lendemain, le fichier redevient complet : comparé au dernier bon relevé, rien.
    const full = holdings.concat(reits);
    holdings = full;
    assert.equal((await check('2026-12-10')).status, 'unchanged');
    // Écart persistant 3 téléchargements de suite : nouvelle composition acceptée, sans événement.
    holdings = full.filter((h) => h.sector !== 'Real Estate');
    assert.equal((await check('2026-12-11')).status, 'suspect');
    assert.equal((await check('2026-12-14')).status, 'suspect');
    assert.equal((await check('2026-12-15')).status, 'rebaselined');
    assert.equal((await check('2026-12-16')).status, 'unchanged');
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);
    holdings = full.filter((h) => h.sector !== 'Real Estate');

    // Relevé suspect enregistré par une version précédente : retiré à l'ouverture.
    const row = store.db.prepare("SELECT * FROM rebalance_snapshots WHERE index_key = 'msci_world' AND role = 'baseline'").get();
    store.db.prepare(
      "INSERT INTO rebalance_snapshots (index_key, date, role, label, index_code, source_label, source_kind, fetched_at, count, constituents) VALUES ('msci_world', '2026-12-09', 'after', ?, ?, ?, ?, ?, ?, ?)",
    ).run(row.label, row.index_code, row.source_label, row.source_kind, at('2026-12-09').toISOString(), 80, JSON.stringify(holdings.map((h) => [h.name, h.weight])));
    store.db.prepare("DELETE FROM meta WHERE key = 'rebalances:cleanup:suspect-v1'").run();
    openRebalances(store, { fetchRawFn });
    assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM rebalance_snapshots WHERE index_key = 'msci_world' AND role = 'after'").get().n, 0);
  } finally {
    store.close();
  }
});

test('suivi : smart beta signalé sur changement significatif, indices larges sur entrée significative', async () => {
  const { trackingMode } = await import('../src/rebalances.js');
  assert.equal(trackingMode('MSCI World Momentum', null), 'changes');
  assert.equal(trackingMode('MSCI World', null), 'entries');
  assert.equal(trackingMode('S&P 500', null), 'entries');
  assert.equal(loadCatalog().indices.msci_world_momentum?.rebalanceTracking ?? 'changes', 'changes');
  const review = { kind: 'rebalancement', turnoverPct: 22, bigEntries: [] };
  assert.equal(isSignificant(review, 'changes'), true);
  assert.equal(isSignificant(review, 'entries'), false);
  assert.equal(isSignificant({ kind: 'changement ponctuel', turnoverPct: 0.1, bigEntries: [{ company: 'X', pct: 0.4 }] }, 'entries'), true);
  assert.equal(isSignificant({ kind: 'rebalancement', turnoverPct: 2, bigEntries: [] }, 'changes'), false);
  assert.equal(isSignificant({ suspect: true, bigEntries: [{ company: 'X', pct: 1 }] }, 'entries'), false);
});

test('10 décembre : des sociétés absentes d’un seul fichier puis revenues ne sont ni sorties ni entrées', async () => {
  const store = await openStore(':memory:');
  const filler = Array.from({ length: 40 }, (_, i) => ({ name: `FILLER ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} CORP`, weight: 2.4, country: 'United States', sector: 'Industrials' }));
  const reits = [
    { name: 'WELLTOWER', weight: 0.7, country: 'United States', sector: 'Real Estate' },
    { name: 'SIMON PROPERTY GROUP INC', weight: 0.17, country: 'United States', sector: 'Real Estate' },
    { name: 'SEGRO REIT PLC', weight: 0.05, country: 'United Kingdom', sector: 'Real Estate' },
  ];
  let holdings = [...filler, ...reits];
  const fetchRawFn = async () => holdings;
  try {
    const reb = openRebalances(store, { fetchRawFn });
    const check = async (d) => (await reb.checkAll({ onlyKey: 'msci_world', now: at(d) })).results[0];
    assert.equal((await check('2026-12-08')).status, 'baseline');
    holdings = filler; // 9 décembre : fichier sans les foncières (3 lignes : pas assez pour être « suspect »)
    assert.equal((await check('2026-12-09')).status, 'recorded');
    holdings = [...filler, ...reits]; // 10 décembre : elles reviennent
    const r = await check('2026-12-10');
    assert.equal(r.status, 'unchanged', JSON.stringify(r));
    assert.equal(reb.listWatches().indices.find((w) => w.key === 'msci_world').events.length, 0);
    // Relu après coup (événements recalculés) : le 9 n'a pas de sortie non plus.
    const { eventsFromSnapshots } = await import('../src/rebalances.js');
    const snaps = store.db.prepare("SELECT date, role, label, index_code, source_label, source_kind, constituents FROM rebalance_snapshots WHERE index_key = 'msci_world' ORDER BY date").all()
      .map((x) => ({ ...x, index: 'msci_world', constituents: JSON.parse(x.constituents) }));
    assert.equal(eventsFromSnapshots(snaps).length, 0, JSON.stringify(eventsFromSnapshots(snaps)));
  } finally {
    store.close();
  }
});

test('alertes de rebalancement fausses ou sous le seuil : retirées une fois, les vraies restent ; date de la dernière vérification', async () => {
  const store = await openStore(':memory:');
  const alerts = openAlerts(store);
  let names = ['NVIDIA', 'APPLE', 'MICROSOFT', 'NOVO NORDISK', 'ASML HOLDING'];
  let small = [];
  const fetchRawFn = async () => [...names.map((name) => ({ name, weight: 100 / names.length })), ...small].map((h) => ({ ...h, country: 'United States', sector: 'Information Technology' }));
  try {
    const reb = openRebalances(store, { fetchRawFn });
    await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-10-01') });
    names = ['NVIDIA', 'APPLE', 'MICROSOFT', 'ASML HOLDING', 'BROADCOM'];
    await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-11-01') });
    // Petite entrée réelle (0,2 %) : enregistrée, mais plus signalée sur un indice large.
    small = [{ name: 'SMALL COMPANY', weight: 0.2 }];
    const { results: [tiny] } = await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-11-05') });
    assert.equal(tiny.status, 'recorded');
    const add = store.db.prepare("INSERT INTO alerts (person, key, kind, level, title, opened_at) VALUES ('alice', ?, 'event', 'info', ?, '2026-11-01')");
    add.run('index:rebalance:msci_world:2026-11-01', 'vraie');
    add.run('index:rebalance:msci_world:2026-10-20', 'fausse');
    add.run('index:rebalance:msci_world:2026-11-05', 'petite');
    add.run('index:rebalance:msci_world:2026-09-15', 'avant les relevés');
    add.run('index:rebalance:sans_releve:2026-10-20', 'inconnue');
    add.run('day:2026-10-20', 'autre');
    store.db.prepare("DELETE FROM meta WHERE key = 'rebalances:cleanup:alerts-v2'").run();
    const again = openRebalances(store, { fetchRawFn });
    assert.deepEqual(store.db.prepare('SELECT title FROM alerts ORDER BY id').all().map((r) => r.title), ['vraie', 'avant les relevés', 'inconnue', 'autre']);
    // Vérification sans changement : la page montre sa date, pas celle du dernier relevé enregistré.
    await again.checkAll({ onlyKey: 'msci_world', now: at('2026-11-20') });
    assert.equal(again.listWatches().indices.find((w) => w.key === 'msci_world').latest.date, '2026-11-20');
  } finally {
    alerts.close?.();
    store.close?.();
  }
});

test('smart beta : un rebalancement exceptionnel hors calendrier est signalé, un fichier incomplet reste suspect', () => {
  // Poids tous différents : une sortie et une entrée de même poids passeraient pour un changement de nom.
  const rows = (prefix, n, weight, step) => Array.from({ length: n }, (_, i) => [`${prefix}${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))} HOLDING`, weight + i * step, 'United States', 'Industrials']);
  const snap = (label, date, constituents) => ({ index: label.toLowerCase().replace(/ /g, '_'), label, date, source_label: 'Fichier', constituents });
  const keep = rows('KEEP', 60, 0.012, 0);
  const old = rows('OLD', 12, 0.02, 0.0001);
  const fresh = rows('NEW', 12, 0.03, 0.0001);
  const diff = (label, after) => quickDiff(snap(label, '2026-09-30', [...keep, ...old]), snap(label, '2026-10-01', after));

  const adHoc = diff('MSCI World Momentum', [...keep, ...fresh]);
  assert.equal(adHoc.suspect, false);
  assert.equal(adHoc.kind, 'rebalancement');
  assert.ok(isSignificant(adHoc, 'changes'), JSON.stringify(adHoc));
  assert.equal(diff('MSCI World Momentum', keep).suspect, true); // sorties seules : fichier incomplet
  assert.equal(diff('MSCI World', [...keep, ...fresh]).suspect, true); // indice large : inchangé
});

test('revue du Nasdaq : une société sortie dont l’ETF garde quelques titres est une sortie, pas une ligne conservée', async () => {
  const row = (name, weight) => [name, weight, 'United States', 'Industrials'];
  const base = [row('ALPHA', 45), row('BETA', 40), row('GAMMA', 14.72), row('TINY KEPT', 0.004)];
  const before = { index: 'nasdaq_100', label: 'Nasdaq-100', date: '2026-12-18', source_label: 'ETF', constituents: [...base, row('OLD DOMINION FREIGHT LINE', 0.176), row('COREWEAVE', 0.1)] };
  const after = { ...before, date: '2026-12-22', constituents: [...base, row('ANTHROPIC', 0.27), row('OLD DOMINION FREIGHT LINE', 0.0021), row('COREWEAVE', 0.0013)] };
  const diff = quickDiff(before, after);
  assert.deepEqual([diff.entries, diff.exits, diff.countBefore, diff.countAfter], [1, 2, 6, 5]);
  const detail = await rebalanceDetail(before, after);
  assert.deepEqual(detail.exits.map((r) => r.afterPct), [0, 0]);
  assert.deepEqual([detail.entries.length, detail.kept, detail.before.count, detail.after.count], [1, 4, 6, 5]);
  // Le reliquat vendu plus tard ne refait pas de sortie.
  const later = quickDiff(after, { ...after, date: '2026-12-29', source_kind: 'etf', constituents: after.constituents.slice(0, 5) });
  assert.equal(later.exits, 0);
});

test('revue : une société dont seul le libellé change n’est ni entrée ni sortie', async () => {
  const row = (name, weight, sector = 'Industrials') => [name, weight, 'France', sector];
  // Relevé de départ sans ISIN (EURO STOXX 50 du 2 décembre 2026) : seuls les noms rapprochent les lignes.
  const keep = [row('ASML HOLDING NV', 50), row('SAP', 30), row('SIEMENS', 15)];
  const before = { index: 'euro_stoxx_50', label: 'EURO STOXX 50', date: '2026-12-02', source_label: 'ETF', constituents: [...keep, row('LVMH', 2.2), row('LAIR LIQUIDE SOCIETE ANONYME POUR', 0.67), row('BMW', 0.44)] };
  const after = { ...before, date: '2026-12-23', constituents: [...keep, row('LVMH MOET HENNESSY LOUIS VUI', 2.0), row('AIR LIQUIDE SA', 0.6), row('BAYERISCHE MOTOREN WERKE AG', 0.46)] };
  const diff = quickDiff(before, after);
  assert.deepEqual([diff.entries, diff.exits, diff.countBefore, diff.countAfter], [0, 0, 6, 6]);
  assert.equal(isSignificant(diff, 'entries'), false);
  // Sans alias : nom d'usage devenu raison sociale (premier mot, initiales).
  const renamed = (from, to, weight = 2.0) => quickDiff({ ...before, constituents: [...keep, row(from, 2.2)] }, { ...after, constituents: [...keep, row(to, weight)] });
  assert.deepEqual([renamed('ZETA', 'ZETA MARITIME ENERGY').entries, renamed('KXW', 'KORVAL XENON WERKE').entries], [0, 0]);
  // Une vraie entrée le jour d'une revue reste signalée, même à poids voisin d'une sortie.
  const real = renamed('KERING', 'ARGENX');
  assert.deepEqual([real.entries, real.exits], [1, 1]);
  assert.equal(isSignificant(real, 'entries'), true);
});

test('suivi : nombre de sociétés identique à celui de Données des indices (deux types d’actions = une société)', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'moi', name: 'Moi' }] });
  try {
    const holdings = [['NVIDIA', 40], ['APPLE', 25], ['ALPHABET A', 20], ['ALPHABET C', 15]].map(([name, weight]) => ({ name, weight, country: 'United States', sector: 'Technology' }));
    const reb = openRebalances(store, { fetchRawFn: async () => holdings });
    await reb.checkAll({ onlyKey: 'msci_world', now: at('2026-12-07') });
    const count = () => reb.listWatches().indices.find((w) => w.key === 'msci_world').latest?.count;
    assert.equal(count(), 4); // sans composition enregistrée : lignes du fonds
    store.db.exec('CREATE TABLE IF NOT EXISTS index_composition_cache (index_key TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    store.db.prepare('INSERT INTO index_composition_cache (index_key, payload) VALUES (?, ?)').run('msci_world', JSON.stringify({ count: 3 }));
    assert.equal(count(), 3);
  } finally {
    store.close();
  }
});
