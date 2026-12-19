import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { leveragedSeries, openTracking, trackingReport, valueAt } from '../src/tracking-difference.js';
import { openStore } from '../src/patrimoine-store.js';
import { createAppServer } from '../src/server.js';

const DAY = 86400000;
/** Jours ouvrés entre deux dates, avec un niveau qui croît de `annual` %/an (composé chaque jour). */
function series(from, to, annual, start = 100) {
  const dates = [];
  const levels = [];
  const t0 = Date.parse(`${from}T00:00:00Z`);
  for (let t = t0; t <= Date.parse(`${to}T00:00:00Z`); t += DAY) {
    const d = new Date(t);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    dates.push(d.toISOString().slice(0, 10));
    levels.push(start * (1 + annual / 100) ** ((t - t0) / (365.25 * DAY)));
  }
  return { dates, levels };
}
const rowsOf = (s) => s.dates.map((date, i) => ({ date, price: s.levels[i] }));

test('valueAt : dernière valeur connue au plus tard à la date', () => {
  const d = ['2024-01-02', '2024-01-05', '2024-01-09'];
  assert.equal(valueAt(d, [1, 2, 3], '2024-01-01'), null);
  assert.equal(valueAt(d, [1, 2, 3], '2024-01-02'), 1);
  assert.equal(valueAt(d, [1, 2, 3], '2024-01-08'), 2);
  assert.equal(valueAt(d, [1, 2, 3], '2030-01-01'), 3);
});

test('écart annuel mesuré sur la période commune, frais compris', () => {
  const bench = { id: 'msci_world', label: 'MSCI World', ...series('2015-01-01', '2025-12-31', 8) };
  const old = rowsOf(series('2015-01-01', '2025-12-31', 7.7)); // −0,3 pt/an
  const young = rowsOf(series('2020-06-01', '2025-11-30', 7.9)); // −0,1 pt/an, plus récent
  const r = trackingReport({ etfs: [{ id: 'A', label: 'Vieux', rows: old }, { id: 'B', label: 'Jeune', rows: young }], benchmark: bench });
  assert.equal(r.relative, false);
  assert.equal(r.start, '2020-06-01');
  assert.equal(r.end, '2025-11-28'); // dernier jour ouvré commun
  const [a, b] = r.etfs;
  assert.ok(Math.abs(a.common.diff - -0.3) < 0.02, `A ${a.common.diff}`);
  assert.ok(Math.abs(b.common.diff - -0.1) < 0.02, `B ${b.common.diff}`);
  // Le plus ancien a aussi son écart sur toute sa vie.
  assert.equal(a.own.start, '2015-01-01');
  assert.ok(Math.abs(a.own.diff - -0.3) < 0.02);
  assert.equal(b.own, undefined);
  // Par année : années partielles marquées, écart ≈ −0,3 sur une année pleine.
  const y2021 = a.common.yearly.find((y) => y.year === 2021);
  assert.equal(y2021.partial, false);
  assert.ok(Math.abs(y2021.diff - -0.3 * 1.08) < 0.05, `${y2021.diff}`);
  assert.equal(a.common.yearly[0].partial, true);
  // Écart cumulé : 0 au départ, de plus en plus négatif.
  assert.equal(a.common.gap[0], 0);
  assert.ok(a.common.gap.at(-1) < -1);
  // Suivi régulier : tracking error quasi nulle.
  assert.ok(a.common.trackingError < 0.05);
  assert.deepEqual(r.warnings, []);
});

test('ETF à levier : comparé à l’indice à levier journalier reconstitué (€STR, base 360)', () => {
  const bench = { id: 'msci_usa', label: 'MSCI USA', ...series('2020-01-01', '2024-12-31', 10) };
  const rate = { dates: ['2019-12-31'], levels: [2] };
  const lev = leveragedSeries(bench, 2, rate);
  // ETF = indice à levier moins 0,5 %/an.
  const etf = lev.dates.map((date, i) => ({ date, price: lev.levels[i] * (1 - 0.005) ** ((Date.parse(date) - Date.parse(lev.dates[0])) / (365.25 * DAY)) }));
  const r = trackingReport({ etfs: [{ id: 'X', label: 'USA x2', leverage: 2, rows: etf }], benchmark: bench, rate });
  const growth = (1 + r.etfs[0].common.indexAnnual / 100);
  assert.ok(Math.abs(r.etfs[0].common.diff - -0.5 * growth) < 0.05, `${r.etfs[0].common.diff}`);
  assert.equal(r.etfs[0].leverage, 2);
  // Sans €STR : avertissement.
  const r2 = trackingReport({ etfs: [{ id: 'X', label: 'USA x2', leverage: 2, rows: etf }], benchmark: bench, rate: null });
  assert.match(r2.warnings.join(' '), /€STR/);
});

test('indice sans série : ETF comparés au premier ; période courte signalée ; ETF sans cours', () => {
  const a = rowsOf(series('2026-03-01', '2026-11-30', 5));
  const b = rowsOf(series('2026-03-01', '2026-11-30', 6));
  const r = trackingReport({ etfs: [{ id: 'A', label: 'Ref', rows: a }, { id: 'B', label: 'Autre', rows: b }, { id: 'C', label: 'Vide', rows: [], error: 'HTTP 404' }], benchmark: null });
  assert.equal(r.relative, true);
  assert.equal(r.etfs[0].reference, true);
  assert.ok(r.etfs[1].common.diff > 0.8 && r.etfs[1].common.diff < 1.2, `${r.etfs[1].common.diff}`);
  assert.ok(r.etfs[1].common.trackingError < 0.05);
  assert.equal(r.etfs[2].error, 'HTTP 404');
  assert.match(r.warnings.join(' '), /moins d’un an/);
  assert.match(r.warnings.join(' '), /comparés à Ref/);
});

test('service : lignes du profil reliées à l’indice + ISIN ajoutés, historique en cache pour la journée', async () => {
  const store = await openStore(':memory:');
  const pid = store.createPerson({ name: 'Test' }).id;
  store.write(pid, 'positions', [
    { label: 'Amundi ACWI', envelope: 'PEA', isin: 'FR0014017NX3', indexKey: 'msci_acwi', assetClass: 'Actions', quantity: 1, price: 10 },
    { label: 'Amundi ACWI', envelope: 'CTO', isin: 'FR0014017NX3', indexKey: 'msci_acwi', assetClass: 'Actions', quantity: 1, price: 10 },
    { label: 'Autre', isin: 'IE00B4L5Y983', indexKey: 'msci_world', assetClass: 'Actions', quantity: 1, price: 10 },
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-'));
  fs.writeFileSync(path.join(dir, 'msci_acwi.json'), JSON.stringify({ id: 'msci_acwi', ...series('2020-01-01', '2026-12-01', 8) }));
  const calls = [];
  const fetchHistory = async (symbol) => {
    calls.push(symbol);
    return rowsOf(series('2021-01-01', '2026-12-01', symbol === 'AMU.PA' ? 7.7 : 7.85));
  };
  const searchIsin = async (isin) => (isin === 'FR0014017NX3' ? { symbol: 'AMU.PA', name: 'Amundi' } : { symbol: 'ISH.PA', name: 'iShares MSCI ACWI PEA' });
  const t = openTracking({ store, backtestDirs: [dir], fetchHistory, searchIsin });
  await assert.rejects(() => t.addEtf('msci_acwi', { isin: 'pas un isin' }), /ISIN/);
  await t.addEtf('msci_acwi', { isin: 'fr0000000001' });
  const r = await t.report('msci_acwi', { person: pid });
  assert.deepEqual(r.etfs.map((e) => [e.label, e.mine, e.extra, e.envelopes]), [['Amundi ACWI', true, false, ['PEA', 'CTO']], ['iShares MSCI ACWI PEA', false, true, []]]);
  assert.equal(r.benchmark.label, 'MSCI ACWI');
  assert.ok(r.etfs[0].common.diff < r.etfs[1].common.diff);
  await t.report('msci_acwi', { person: pid });
  assert.equal(calls.length, 2, 'cours en cache pour la journée');
  t.removeEtf('msci_acwi', 'FR0000000001');
  assert.equal((await t.report('msci_acwi', { person: pid })).etfs.length, 1);
  // Indice du catalogue sans série (EURO STOXX 50) : pas d'indice de référence.
  assert.equal((await t.report('euro_stoxx_50', { person: pid })).hasSeries, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('API : GET /api/indices/:key/tracking et ajout/retrait d’un ISIN', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-api-'));
  fs.mkdirSync(path.join(dir, 'backtest'));
  fs.writeFileSync(path.join(dir, 'backtest', 'msci_world.json'), JSON.stringify({ id: 'msci_world', ...series('2018-01-01', '2026-12-01', 9) }));
  const server = createAppServer({
    patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, access: null,
    fetchHistory: async () => rowsOf(series('2019-01-01', '2026-12-01', 8.8)),
    searchIsin: async () => ({ symbol: 'SWDA.L', name: 'iShares Core MSCI World' }),
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    assert.equal((await post('/api/indices/msci_world/tracking', { op: 'add', isin: 'IE00B4L5Y983' })).status, 200);
    const r = await (await fetch(`${base}/api/indices/msci_world/tracking?lang=en`)).json();
    assert.equal(r.etfs.length, 1);
    assert.equal(r.etfs[0].label, 'iShares Core MSCI World');
    assert.ok(Math.abs(r.etfs[0].common.diff - -0.2) < 0.03, `${r.etfs[0].common.diff}`);
    assert.equal((await post('/api/indices/msci_world/tracking', { op: 'add', isin: 'nope' })).status >= 400, true);
    assert.equal((await (await post('/api/indices/msci_world/tracking', { op: 'remove', isin: 'IE00B4L5Y983' })).json()).etfs.length, 0);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retard continu (drag) = écart de suivi du backtest ; strategyFromTargets reprend la valeur mesurée', async () => {
  const bench = { id: 'msci_world', label: 'MSCI World', ...series('2015-01-01', '2025-12-31', 8) };
  // ETF = indice × e^(−0,4 % × t) : retard continu de 0,4 %/an, comme les frais retirés chaque jour du backtest.
  const etf = bench.dates.map((date, i) => ({ date, price: bench.levels[i] * Math.exp(-0.004 * ((Date.parse(date) - Date.parse(bench.dates[0])) / (365.25 * DAY))) }));
  const r = trackingReport({ etfs: [{ id: 'A', label: 'A', rows: etf }], benchmark: bench });
  assert.ok(Math.abs(r.etfs[0].common.drag - 0.4) < 0.005, `${r.etfs[0].common.drag}`);
  assert.ok(Math.abs(r.etfs[0].common.diff - -0.4 * 1.08) < 0.01, `${r.etfs[0].common.diff}`);
  const { strategyFromTargets } = await import('../src/backtest-engine.js');
  const targets = [{ kind: 'pocket', name: 'Monde', pct: 80 }, { kind: 'pocket', name: 'USA x2', pct: 20 }];
  const positions = [{ pocket: 'Monde', indexKey: 'msci_world', quantity: 1, price: 100 }, { pocket: 'USA x2', indexKey: 'msci_usa', leverage: 2, quantity: 1, price: 100 }];
  const { strategy } = strategyFromTargets(targets, positions, ['msci_world', 'msci_usa'], { measuredTd: { 'msci_usa|2': 0.42, 'msci_world|1': null } });
  assert.deepEqual(strategy.lines.map((l) => [l.index, l.leverage, l.td, !!l.measured]), [['msci_world', 1, 0.2, false], ['msci_usa', 2, 0.42, true]]);
});
