import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { isinChecksumOk, leveragedSeries, openTracking, sourceEtfIsins, trackingReport, valueAt } from '../src/tracking-difference.js';
import { loadCatalog } from '../src/catalog.js';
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

test('écart annualisé sur 1, 3, 5, 10 ans et depuis le lancement, propre à chaque ETF', () => {
  const bench = { id: 'msci_world', label: 'MSCI World', ...series('2012-01-01', '2025-12-31', 8) };
  const old = rowsOf(series('2013-01-01', '2025-12-31', 7.7)); // −0,3 pt/an
  const young = rowsOf(series('2023-06-01', '2025-12-31', 7.9)); // −0,1 pt/an, lancé il y a 2,5 ans
  const r = trackingReport({ etfs: [{ id: 'A', label: 'Vieux', rows: old }, { id: 'B', label: 'Jeune', rows: young }], benchmark: bench });
  assert.equal(r.relative, false);
  assert.deepEqual(r.periods, [1, 3, 5, 10]);
  assert.equal(r.end, '2025-12-31');
  const a = r.etfs.find((e) => e.id === 'A');
  const b = r.etfs.find((e) => e.id === 'B');
  // Le jeune ETF ne raccourcit pas la période du vieux : 10 ans pour A, 1 an seulement pour B.
  assert.deepEqual(Object.keys(a.periods).map(Number), [1, 3, 5, 10]);
  assert.deepEqual(Object.keys(b.periods).map(Number), [1]);
  assert.equal(a.periods[10].start, '2015-12-31');
  for (const n of [1, 3, 5, 10]) assert.ok(Math.abs(a.periods[n].diff - -0.3) < 0.02, `A ${n} ans ${a.periods[n].diff}`);
  assert.ok(Math.abs(b.periods[1].diff - -0.1) < 0.02, `B ${b.periods[1].diff}`);
  assert.equal(a.own.start, '2013-01-01');
  assert.equal(b.own.start, '2023-06-01');
  assert.ok(Math.abs(a.own.diff - -0.3) < 0.02);
  // Classement sur la plus longue période commune aux deux (1 an) : B (−0,1) avant A (−0,3).
  assert.deepEqual(r.etfs.map((e) => e.id), ['B', 'A']);
  // Par année : années partielles marquées, écart ≈ −0,3 sur une année pleine.
  const y2021 = a.own.yearly.find((y) => y.year === 2021);
  assert.equal(y2021.partial, false);
  assert.ok(Math.abs(y2021.diff - -0.3 * 1.08) < 0.05, `${y2021.diff}`);
  assert.equal(b.own.yearly[0].partial, true);
  // Écart cumulé : 0 au départ, de plus en plus négatif ; suivi régulier : tracking error quasi nulle.
  assert.equal(a.own.gap[0], 0);
  assert.ok(a.own.gap.at(-1) < -3);
  assert.ok(a.periods[5].trackingError < 0.05);
  assert.deepEqual(r.warnings, []);
});

test('ETF à levier : comparé à l’indice à levier journalier reconstitué (€STR, base 360)', () => {
  const bench = { id: 'msci_usa', label: 'MSCI USA', ...series('2020-01-01', '2024-12-31', 10) };
  const rate = { dates: ['2019-12-31'], levels: [2] };
  const lev = leveragedSeries(bench, 2, rate);
  // ETF = indice à levier moins 0,5 %/an.
  const etf = lev.dates.map((date, i) => ({ date, price: lev.levels[i] * (1 - 0.005) ** ((Date.parse(date) - Date.parse(lev.dates[0])) / (365.25 * DAY)) }));
  const r = trackingReport({ etfs: [{ id: 'X', label: 'USA x2', leverage: 2, rows: etf }], benchmark: bench, rate });
  const growth = (1 + r.etfs[0].periods[3].indexAnnual / 100);
  assert.ok(Math.abs(r.etfs[0].periods[3].diff - -0.5 * growth) < 0.05, `${r.etfs[0].periods[3].diff}`);
  assert.equal(r.etfs[0].leverage, 2);
  // Sans €STR : avertissement.
  const r2 = trackingReport({ etfs: [{ id: 'X', label: 'USA x2', leverage: 2, rows: etf }], benchmark: bench, rate: null });
  assert.match(r2.warnings.join(' '), /€STR/);
});

test('indice sans série : ETF comparés au plus ancien ; ETF trop récent ; ETF sans cours', () => {
  const a = rowsOf(series('2024-03-01', '2026-11-30', 6));
  const ref = rowsOf(series('2020-03-02', '2026-11-30', 5));
  const young = rowsOf(series('2026-06-01', '2026-11-30', 5));
  const r = trackingReport({ etfs: [{ id: 'A', label: 'Autre', rows: a }, { id: 'R', label: 'Ref', rows: ref }, { id: 'Y', label: 'Jeune', rows: young }, { id: 'C', label: 'Vide', rows: [], error: 'HTTP 404' }], benchmark: null });
  assert.equal(r.relative, true);
  assert.deepEqual(r.etfs.map((e) => e.id), ['R', 'A', 'Y', 'C']);
  assert.equal(r.etfs[0].reference, true);
  const other = r.etfs[1];
  assert.ok(other.periods[1].diff > 0.8 && other.periods[1].diff < 1.2, `${other.periods[1].diff}`);
  assert.equal(other.periods[3], undefined);
  assert.ok(other.periods[1].trackingError < 0.05);
  assert.deepEqual(r.etfs[2].periods, {}, 'moins d’un an : aucune période standard');
  assert.ok(r.etfs[2].own.years < 1);
  assert.equal(r.etfs[3].error, 'HTTP 404');
  assert.match(r.warnings.join(' '), /comparés à Ref/);
});

test('ISIN : clé de contrôle, ISIN des sources d’un indice ajouté, liste du catalogue valide', () => {
  assert.equal(isinChecksumOk('IE00B4L5Y983'), true);
  assert.equal(isinChecksumOk('IE00B4L5Y984'), false);
  assert.deepEqual(sourceEtfIsins([
    { url: 'https://etf.deutsche-am.com/etfdata/export/GBR/ENG/excel/product/constituent/IE00BJ0KDQ92/' },
    { url: 'https://www.amundietf.fr/mapi/ProductAPI/getProductsData#FR0007054358', body: { productIds: ['FR0007054358'] } },
    { type: 'msci', index_code: '990100' },
  ]), ['IE00BJ0KDQ92', 'FR0007054358']);
  const { indices } = loadCatalog();
  for (const [key, e] of Object.entries(indices)) {
    if (e.kind === 'active') continue;
    assert.ok(e.trackingEtfs.length >= 1, `${key} : liste d’ETF par défaut`);
    for (const x of e.trackingEtfs) assert.ok(isinChecksumOk(x.isin) && x.name, `${key} ${x.isin}`);
    assert.equal(new Set(e.trackingEtfs.map((x) => x.isin)).size, e.trackingEtfs.length, `${key} : doublon`);
  }
  assert.deepEqual(indices.nasdaq100.trackingEtfs.filter((x) => x.leverage === 2).map((x) => x.isin), ['FR0010342592']);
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
  // Liste par défaut : une ligne déjà détenue (dédoublonnée) et un ETF qu'on ne détient pas.
  const listed = async (key) => (key === 'msci_acwi' ? [{ isin: 'FR0014017NX3', name: 'Amundi PEA Global ACWI' }, { isin: 'IE00B44Z5B48', name: 'SPDR MSCI ACWI' }] : []);
  const t = openTracking({ store, backtestDirs: [dir], fetchHistory, searchIsin, listed });
  await assert.rejects(() => t.addEtf('msci_acwi', { isin: 'pas un isin' }), /ISIN/);
  await assert.rejects(() => t.addEtf('msci_acwi', { isin: 'FR0000000001' }), /clé de contrôle/);
  await t.addEtf('msci_acwi', { isin: 'fr0000120271' });
  const r = await t.report('msci_acwi', { person: pid });
  const flags = (e) => [e.isin, e.mine, e.listed, e.extra, e.envelopes];
  assert.deepEqual(flags(r.etfs[0]), ['FR0014017NX3', true, true, false, ['PEA', 'CTO']], 'ma ligne d’abord, reconnue dans la liste');
  assert.deepEqual(r.etfs.slice(1).map(flags).sort(), [['FR0000120271', false, false, true, []], ['IE00B44Z5B48', false, true, false, []]]);
  assert.equal(r.etfs[0].label, 'Amundi ACWI', 'ma ligne garde son libellé');
  assert.deepEqual(r.etfs.slice(1).map((e) => e.isin).sort(), ['FR0000120271', 'IE00B44Z5B48']);
  assert.equal(r.benchmark.label, 'MSCI ACWI');
  assert.ok(r.etfs[0].periods[5].diff < r.etfs[1].periods[5].diff);
  await t.report('msci_acwi', { person: pid });
  assert.equal(calls.length, 3, 'cours en cache pour la journée (un appel par symbole)');
  // Retirer un ISIN ajouté ; masquer puis réafficher un ETF de la liste par défaut.
  await t.removeEtf('msci_acwi', 'FR0000120271');
  await t.removeEtf('msci_acwi', 'IE00B44Z5B48');
  const masked = await t.report('msci_acwi', { person: pid });
  assert.deepEqual(masked.etfs.map((e) => e.isin), ['FR0014017NX3']);
  assert.deepEqual(masked.hidden, [{ isin: 'IE00B44Z5B48', label: 'SPDR MSCI ACWI' }]);
  t.showEtf('msci_acwi', 'IE00B44Z5B48');
  assert.equal((await t.report('msci_acwi', { person: pid })).etfs.length, 2);
  // Ajouter l'ISIN d'un ETF masqué le réaffiche (pas de doublon dans les ajouts).
  await t.removeEtf('msci_acwi', 'IE00B44Z5B48');
  await t.addEtf('msci_acwi', { isin: 'IE00B44Z5B48' });
  assert.deepEqual(t.extras('msci_acwi'), []);
  assert.equal((await t.report('msci_acwi', { person: pid })).hidden.length, 0);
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
    // Liste par défaut du catalogue (7 ETF du MSCI World) ; IE00B4L5Y983 en fait partie, donc pas d'ajout.
    const listedIsins = loadCatalog().indices.msci_world.trackingEtfs.map((x) => x.isin);
    assert.deepEqual(r.etfs.map((e) => e.isin).sort(), [...listedIsins].sort());
    assert.ok(r.etfs.every((e) => e.listed && !e.extra));
    assert.ok(Math.abs(r.etfs[0].periods[5].diff - -0.2) < 0.03, `${r.etfs[0].periods[5].diff}`);
    assert.equal((await post('/api/indices/msci_world/tracking', { op: 'add', isin: 'nope' })).status >= 400, true);
    const hid = await (await post('/api/indices/msci_world/tracking', { op: 'remove', isin: 'IE00B4L5Y983' })).json();
    assert.deepEqual(hid.hidden, ['IE00B4L5Y983']);
    const after = await (await fetch(`${base}/api/indices/msci_world/tracking?lang=en`)).json();
    assert.equal(after.etfs.length, listedIsins.length - 1);
    assert.equal(after.hidden[0].isin, 'IE00B4L5Y983');
    assert.deepEqual((await (await post('/api/indices/msci_world/tracking', { op: 'show', isin: 'IE00B4L5Y983' })).json()).hidden, []);
    // S&P 500 : indice brut signalé.
    const sp = await (await fetch(`${base}/api/indices/sp500/tracking?lang=fr`)).json();
    assert.equal(sp.etfs.length, loadCatalog().indices.sp500.trackingEtfs.length);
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
  assert.ok(Math.abs(r.etfs[0].periods[10].drag - 0.4) < 0.005, `${r.etfs[0].periods[10].drag}`);
  assert.ok(Math.abs(r.etfs[0].periods[10].diff - -0.4 * 1.08) < 0.01, `${r.etfs[0].periods[10].diff}`);
  const { strategyFromTargets } = await import('../src/backtest-engine.js');
  const targets = [{ kind: 'pocket', name: 'Monde', pct: 80 }, { kind: 'pocket', name: 'USA x2', pct: 20 }];
  const positions = [{ pocket: 'Monde', indexKey: 'msci_world', quantity: 1, price: 100 }, { pocket: 'USA x2', indexKey: 'msci_usa', leverage: 2, quantity: 1, price: 100 }];
  const { strategy } = strategyFromTargets(targets, positions, ['msci_world', 'msci_usa'], { measuredTd: { 'msci_usa|2': 0.42, 'msci_world|1': null } });
  assert.deepEqual(strategy.lines.map((l) => [l.index, l.leverage, l.td, !!l.measured]), [['msci_world', 1, 0.2, false], ['msci_usa', 2, 0.42, true]]);
});
