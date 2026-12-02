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
  alertMarkdown, checkRebalances, listEvents, listSnapshots, loadSnapshotOf, openRebalances, rebalanceDetail, serializeSnapshot, watchedIndices,
} = await import('../src/rebalances.js');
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

test('default watched index is MSCI World (990100)', () => {
  const watched = watchedIndices();
  assert.deepEqual(watched.map((e) => e.key), ['msci_world']);
  assert.deepEqual(watched.map((e) => e.msci.index_code), ['990100']);
  assert.equal(entry.msci.index_code, '703755');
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

test('poids revus sans entrée ni sortie : détecté seulement par rapport à la veille', async (t) => {
  mockFetch(t, { 'msci.com': respond });
  const dir = path.join(tmp, 'weights');
  const cacheDir = path.join(tmp, 'weights-cache');
  const opts = { indices: [entry], dir, cacheDir };
  msci(BASE);
  await checkRebalances({ ...opts, now: at('2026-05-01') });
  await checkRebalances({ ...opts, now: at('2026-05-29') });
  msci(BASE.map(([n], i) => [n, [10, 15, 20, 20, 15, 10, 10][i]]));
  const [r] = await checkRebalances({ ...opts, now: at('2026-06-01') });
  assert.equal(r.status, 'changed');
  assert.equal(r.entries + r.exits, 0);
  assert.equal(r.kind, 'rebalancement');

  const dir2 = path.join(tmp, 'weights-nocache');
  msci(BASE);
  await checkRebalances({ indices: [entry], dir: dir2, now: at('2026-05-01') });
  msci(BASE.map(([n], i) => [n, [10, 15, 20, 20, 15, 10, 10][i]]));
  const [r2] = await checkRebalances({ indices: [entry], dir: dir2, now: at('2026-06-01') });
  assert.equal(r2.status, 'unchanged');
});

test('garde-fous : réponse partielle de MSCI ignorée, essai à blanc sans écriture', async (t) => {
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

test('fichier de relevé : une ligne par société, relu à l’identique', () => {
  const s = { index: 'x', date: '2026-01-02', role: 'after', constituents: [['A B', 1.5], ['C "D"', 2]] };
  const text = serializeSnapshot(s);
  assert.deepEqual(JSON.parse(text), s);
  assert.match(text, /\n {4}\["A B",1\.5\],\n/);
});

test('SQLite openRebalances & API : seeded with MSCI World, manage watches, check & detail', async () => {
  const fetchRawFn = async () => current.map(([name, weight]) => ({ name, weight }));
  const server = createAppServer({ patrimoineDb: ':memory:', rebalanceFetchRaw: fetchRawFn });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Standalone /rebalancements page is removed (managed inside Allocation > Rebalances).
    assert.equal((await fetch(`${base}/rebalancements`)).status, 404);

    // Default seeded with MSCI World only.
    const initial = await (await fetch(`${base}/api/rebalances`)).json();
    assert.deepEqual(initial.indices.map((x) => x.key), ['msci_world']);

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
    const unknown = await fetch(`${base}/api/rebalances/detail?indice=sp500`);
    assert.equal(unknown.status, 400);
    store.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Node scheduler runPeriodicJobs: daily MSCI rebalances + notify, weekly Saturday backtest, daily active funds, error resilience', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'alex', name: 'Alex' }] });
  const state = { rebalanceDate: null, backtestWeek: null, activeFundsDate: null };
  let rebCalls = 0;
  let btCalls = 0;
  let fundCalls = 0;
  const notifications = [];
  const logs = [];
  let nextRebResult = { results: [{ status: 'baseline' }], changes: [] };

  const opts = () => ({
    state,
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
  });

  try {
    // 1. Before 06:30 Paris time (05:00 UTC = 06:00 CET on Tuesday 2026-12-01) -> nothing runs.
    const early = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-01T05:00:00Z') });
    assert.deepEqual(early, []);
    assert.deepEqual([rebCalls, btCalls, fundCalls], [0, 0, 0]);

    // 2. Weekday 08:00 CET (07:00 UTC on Tuesday 2026-12-01) -> runs rebalances + active funds, skips Saturday backtest.
    const tuesday = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-01T07:00:00Z') });
    assert.deepEqual([rebCalls, btCalls, fundCalls], [1, 0, 1]);
    assert.ok(tuesday.some((s) => /baseline/i.test(s)));
    assert.ok(tuesday.some((s) => /active funds/i.test(s)));

    // 3. Second tick same day -> idempotent (0 additional calls).
    const tuesdayAgain = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-01T09:00:00Z') });
    assert.deepEqual(tuesdayAgain, []);
    assert.deepEqual([rebCalls, btCalls, fundCalls], [1, 0, 1]);

    // 4. Next day with detected rebalance -> triggers notify() on default profile.
    nextRebResult = {
      results: [{ status: 'changed' }],
      changes: [{ label: 'MSCI World', kind: 'rebalancement', entries: 3, exits: 2, turnoverPct: 1.8 }],
    };
    const wed = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-02T07:30:00Z') });
    assert.ok(wed.some((s) => /rebalances \(1 change\)/.test(s)));
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].person, 'alex');
    assert.match(notifications[0].alerts[0].title, /MSCI World/);

    // 5. Saturday 08:00 CET (2026-12-05 is Saturday) -> runs weekly backtest refresh + idempotent same week.
    const sat = await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-05T07:00:00Z') });
    assert.equal(btCalls, 1);
    assert.ok(sat.some((s) => /backtest data refreshed \(\+3\)/.test(s)));
    await runPeriodicJobs(store, { ...opts(), now: new Date('2026-12-05T11:00:00Z') });
    assert.equal(btCalls, 1);

    // 6. Thrown error in a job is logged without crashing the scheduler.
    await runPeriodicJobs(store, {
      state: { rebalanceDate: null, backtestWeek: null, activeFundsDate: null },
      now: new Date('2026-12-05T08:00:00Z'),
      getRebalances: async () => { throw new Error('MSCI offline'); },
      refreshBacktest: async () => { throw new Error('Yahoo 503'); },
      refreshActiveFunds: async () => { throw new Error('PDF unreachable'); },
      log: (m) => logs.push(m),
    });
    assert.equal(logs.length, 3);
  } finally {
    store.close();
  }
});

