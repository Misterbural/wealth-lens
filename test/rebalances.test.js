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

    // Add MSCI World Momentum watch via API.
    const added = await (await fetch(`${base}/api/rebalances`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'add', key: KEY }),
    })).json();
    assert.ok(added.indices.some((x) => x.key === KEY));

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
