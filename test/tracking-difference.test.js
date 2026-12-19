import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { dropStale, isinChecksumOk, isUcitsIsin, leveragedSeries, openTracking, repairJumps, smoothCurve, sourceEtfIsins, trackingReport, usdLeveragedSeries, valueAt } from '../src/tracking-difference.js';
import { leverageOf, openEtfInfo, parseIndexList, parseProfile } from '../src/etf-info.js';
import { loadCatalog } from '../src/catalog.js';
import { openStore } from '../src/patrimoine-store.js';
import { createAppServer, warmIndexPages } from '../src/server.js';
import { runPeriodicJobs } from '../src/patrimoine-sync.js';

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

test('courbe lissée : moyenne glissante centrée, extrémités exactes', () => {
  const wavy = Array.from({ length: 60 }, (_, i) => -0.05 * i + (i % 2 ? 0.4 : -0.4));
  wavy[0] = 0;
  const t = smoothCurve(wavy);
  assert.equal(t[0], 0);
  assert.equal(t.at(-1), Math.round(wavy.at(-1) * 1000) / 1000);
  const jumps = (xs) => Math.max(...xs.slice(4, -4).map((x, i) => Math.abs(xs[i + 5] - x)));
  assert.ok(jumps(t) < 0.2 && jumps(wavy) > 0.7, `${jumps(t)} / ${jumps(wavy)}`);
  assert.deepEqual(smoothCurve([0, null, 1]), [0, null, 1]);
});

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
  // Les premières séances d'une cotation sont écartées (cours souvent aberrants au lancement).
  assert.ok(a.own.start > '2013-01-01' && a.own.start < '2013-02-15', a.own.start);
  assert.ok(b.own.start > '2023-06-01' && b.own.start < '2023-07-15', b.own.start);
  assert.ok(Math.abs(a.own.diff - -0.3) < 0.02);
  // Sélection par défaut (aucune ligne détenue) : le premier ETF seulement.
  assert.deepEqual(r.selection.ids, ['A']);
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
  assert.equal(isUcitsIsin('IE000VAHT5T0'), true);
  assert.equal(isUcitsIsin('US9220427424'), false);
  assert.equal(loadCatalog().indices.ftse_global_all_cap.trackingEtfs[0].isin, 'IE000VAHT5T0');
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
    // Que des ETF UCITS pour l'instant (pas de VT ni d'ETF américain).
    for (const x of e.trackingEtfs) assert.ok(isUcitsIsin(x.isin), `${key} ${x.isin} : ETF UCITS`);
    assert.equal(new Set(e.trackingEtfs.map((x) => x.isin)).size, e.trackingEtfs.length, `${key} : doublon`);
  }
  // ETF ×2 sur la fiche de leur indice à levier, plus sur celle de l'indice de base.
  const { leveraged } = loadCatalog();
  assert.deepEqual(Object.values(leveraged).map((d) => [d.key, d.base, d.leverage, d.trackingEtfs.map((x) => x.isin)]), [
    ['msci_world_x2', 'msci_world', 2, ['FR0014010HV4']],
    ['msci_usa_x2', 'msci_usa', 2, ['FR0010755611']],
    ['nasdaq100_x2', 'nasdaq100', 2, ['FR0010342592']],
  ]);
  assert.ok(leveraged.msci_world_x2.trackingEtfs.every((x) => x.leverage === 2 && x.leverageBase === 'USD'));
  for (const e of Object.values(indices)) assert.ok(e.trackingEtfs.every((x) => x.leverage === 1), `${e.key} : pas d'ETF à levier`);
});

test('mise en avant : 3 plus gros PEA + 3 plus gros hors PEA + levier ; sélection et période commune', () => {
  const bench = { id: 'msci_world', label: 'MSCI World', ...series('2012-01-01', '2026-12-01', 8) };
  const mk = (id, pea, aum, from, annual, extra = {}) => ({ id, isin: id, label: id, pea, aum, listed: true, rows: rowsOf(series(from, '2026-12-01', annual)), ...extra });
  const etfs = [
    mk('P1', true, 9000, '2014-01-01', 7.8), mk('P2', true, 5000, '2018-01-01', 7.9), mk('P3', true, 3000, '2019-01-01', 7.9), mk('P4', true, 100, '2020-01-01', 7.9),
    mk('N1', false, 90000, '2012-01-01', 7.95), mk('N2', false, 20000, '2015-01-01', 7.95), mk('N3', false, 10000, '2016-01-01', 7.9), mk('N4', false, 50, '2016-01-01', 7.9),
    mk('L2', true, 400, '2022-01-01', 15, { leverage: 2 }),
  ];
  const r = trackingReport({ etfs, benchmark: bench, rate: { dates: ['2011-12-30'], levels: [2] } });
  assert.deepEqual(r.etfs.filter((e) => e.featured).map((e) => e.id).sort(), ['L2', 'N1', 'N2', 'N3', 'P1', 'P2', 'P3']);
  assert.deepEqual(r.etfs.slice(0, 3).map((e) => e.id), ['N1', 'N2', 'N3'], 'par encours décroissant');
  // Sans ligne détenue : le plus gros ETF mis en avant (hors levier), seul.
  assert.deepEqual(r.selection.ids, ['N1']);
  // Plusieurs ETF cochés : la plus longue période commune (le plus jeune fixe le départ).
  const s = trackingReport({ etfs, benchmark: bench, selected: ['P1', 'P3', 'inconnu'] }).selection;
  assert.deepEqual(s.ids, ['P1', 'P3']);
  assert.ok(s.start >= '2019-01-01' && s.start < '2019-02-15', s.start);
  assert.equal(s.end, '2026-12-01');
  const [p1, p3] = s.rows;
  assert.equal(p1.start, p3.start);
  assert.ok(Math.abs(p1.diff - -0.2) < 0.03 && Math.abs(p3.diff - -0.1) < 0.03, `${p1.diff} ${p3.diff}`);
  // Écart total cohérent avec l'écart annuel sur la période : (1 + r_etf)^n / (1 + r_idx)^n − 1.
  const expected = ((1.078 / 1.08) ** s.years - 1) * 100;
  assert.ok(Math.abs(p1.gapTotal - expected) < 0.1, `${p1.gapTotal} vs ${expected}`);
  assert.equal(p1.gap[0], 0);
  // Lignes détenues : cochées par défaut, et en tête de liste.
  const mine = trackingReport({ etfs: etfs.map((e) => (e.id === 'P3' || e.id === 'N4' ? { ...e, mine: true } : e)), benchmark: bench });
  assert.deepEqual(mine.selection.ids.sort(), ['N4', 'P3']);
  assert.deepEqual(mine.etfs.slice(0, 2).map((e) => e.id).sort(), ['N4', 'P3']);
  assert.ok(mine.etfs.find((e) => e.id === 'N4').featured, 'une ligne détenue est toujours affichée');
  // Moins de 6 mois : écart total seulement.
  const young = trackingReport({ etfs: [mk('Y', true, 1, '2026-08-01', 7)], benchmark: bench }).selection.rows[0];
  assert.equal(young.diff, null);
  assert.ok(Number.isFinite(young.gapTotal));
});

test('ETF à levier sur un indice en dollars : reconstitué en USD (taux US) puis converti en euros', () => {
  const idx = series('2020-01-01', '2024-12-31', 9);
  // EUR/USD qui oscille (+/−10 %) : l'indice à levier en dollars s'écarte de celui en euros.
  const fx = { dates: idx.dates, levels: idx.dates.map((d, i) => 1.1 + 0.1 * Math.sin(i / 60)) };
  const usdRate = { dates: ['2019-12-31'], levels: [4] };
  const eurRate = { dates: ['2019-12-31'], levels: [1] };
  const bench = { id: 'msci_world', label: 'MSCI World', ...idx };
  const usdLev = usdLeveragedSeries(bench, 2, usdRate, fx);
  const etf = usdLev.dates.map((date, i) => ({ date, price: usdLev.levels[i] * (1 - 0.006) ** ((Date.parse(date) - Date.parse(usdLev.dates[0])) / (365.25 * DAY)) }));
  const r = trackingReport({ etfs: [{ id: 'W2', label: 'World x2', leverage: 2, rows: etf }], benchmark: bench, rate: eurRate, usd: { fx, rate: usdRate } });
  const row = r.etfs[0];
  assert.equal(row.leverageBase, 'USD', 'base détectée : celle qui colle au jour le jour');
  assert.ok(Math.abs(row.periods[3].diff - -0.6 * (1 + row.periods[3].indexAnnual / 100)) < 0.1, `${row.periods[3].diff}`);
  // Base imposée en euros : écart faussé (le levier en dollars n'est pas celui en euros).
  const forced = trackingReport({ etfs: [{ id: 'W2', label: 'World x2', leverage: 2, leverageBase: 'EUR', rows: etf }], benchmark: bench, rate: eurRate, usd: { fx, rate: usdRate } }).etfs[0];
  assert.equal(forced.leverageBase, 'EUR');
  assert.ok(Math.abs(forced.periods[3].diff - row.periods[3].diff) > 0.3);
});

test('nettoyage des cours : cours figés, aller-retour d’un jour, changement d’unité', () => {
  const s = { dates: ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-08', '2024-01-09'], levels: [10, 11, 11, 11, 11, 11, 12] };
  assert.deepEqual(dropStale(s), { dates: ['2024-01-01', '2024-01-02', '2024-01-09'], levels: [10, 11, 12], stale: 4 });
  assert.equal(dropStale({ ...s, levels: [10, 11, 11, 11, 12, 13, 14] }).stale, 0, 'moins de 5 cours identiques : gardés');
  const ref = series('2024-01-01', '2024-03-31', 0);
  const flat = ref.levels.map(() => 50);
  // Pic d'un jour (+20 %) qui revient le lendemain : écarté.
  const spike = repairJumps({ dates: ref.dates, levels: flat.map((v, i) => (i === 10 ? 60 : v)) }, ref);
  assert.equal(spike.repaired, 1);
  assert.equal(spike.dates.includes(ref.dates[10]), false);
  // Cours ×100 (centimes) à partir d'un jour : remis à l'échelle.
  const unit = repairJumps({ dates: ref.dates, levels: flat.map((v, i) => (i >= 30 ? v * 100 : v)) }, ref);
  assert.equal(unit.repaired, 1);
  assert.ok(Math.abs(unit.levels.at(-1) - 50) < 1e-9);
  // Changement d'unité dont le premier cours est faux (CL2 le 2 janvier 2012 sur Yahoo) : l'échelle
  // vient des séances voisines, pas de ce seul cours.
  const badFirst = repairJumps({ dates: ref.dates, levels: flat.map((v, i) => (i === 30 ? v / 300 * 1.06 : i > 30 ? v / 300 : v)) }, ref);
  assert.equal(badFirst.repaired, 1);
  assert.ok(Math.abs(badFirst.levels.at(-1) - 50) < 1e-9, String(badFirst.levels.at(-1)));
  // Vrai mouvement de 9 % qui ne revient pas : gardé tel quel.
  const real = repairJumps({ dates: ref.dates, levels: flat.map((v, i) => (i >= 30 ? v * 1.09 : v)) }, ref);
  assert.equal(real.repaired, 0);
});

test('fiches justETF : fiche ETF et liste d’un indice (HTML de test, sans réseau)', async () => {
  const profile = `<html><body><h1>Amundi PEA MSCI World UCITS ETF (2x) Leveraged</h1>
    <div>Taille du fonds</div><div>EUR 1&nbsp;234,5 M</div>
    <div>Frais totaux sur encours (TER)</div><div>0,60% p.a.</div>
    <div>Éligible au PEA</div><div>Oui</div>
    <div>Date de lancement / première cotation</div><div>3 février 2025</div>
    <div>Réplication</div><div>Synthétique</div>
    <div>Politique de distribution</div><div>Capitalisation</div>
    <div>Devise du fonds</div><div>USD</div>
    <table><tr><td>XETRA</td><td>EUR</td><td>LVWC</td><td>-</td><td>LVWC.DE</td></tr>
    <tr><td>Euronext Paris</td><td>EUR</td><td>LWLD</td><td>-</td><td>LWLD.PA</td></tr></table>
    <script>var x = "Éligible au PEA";</script></body></html>`;
  const p = parseProfile(profile, 'FR0014010HV4');
  assert.equal(p.name, 'Amundi PEA MSCI World UCITS ETF (2x) Leveraged');
  assert.deepEqual([p.ticker, p.pea, p.ter, p.aum, p.launch, p.replication, p.distribution, p.currency, p.leverage], ['LWLD', true, 0.6, 1234.5, '2025-02-03', 'Synthétique', 'Capitalisation', 'USD', 2]);
  assert.deepEqual(p.listings.map((l) => l.yahoo), ['LWLD.PA', 'LVWC.DE'], 'Paris en tête');
  assert.equal(leverageOf('Amundi MSCI USA Daily 2x Leveraged'), 2);
  assert.equal(leverageOf('iShares Core MSCI World'), 1);
  const list = `<table><tr><td>SPDR MSCI ACWI UCITS ETF</td><td>IE00B44Z5B48</td><td>4 500</td><td>0,12%</td><td>Capitalisation</td><td>Irlande</td><td>Échantillonnage</td></tr>
    <tr><td>iShares MSCI ACWI UCITS ETF</td><td>IE00B6R52259</td><td>21 000</td><td>0,20%</td><td>Capitalisation</td><td>Irlande</td><td>Échantillonnage</td></tr></table>`;
  assert.deepEqual(parseIndexList(list).map((x) => [x.isin, x.aum, x.ter]), [['IE00B6R52259', 21000, 0.2], ['IE00B44Z5B48', 4500, 0.12]]);
  // Cache d'une semaine en base ; en cas d'échec, l'ancienne fiche reste servie.
  const store = await openStore(':memory:');
  let calls = 0;
  let fail = false;
  let at = new Date('2026-12-01T10:00:00Z');
  const info = openEtfInfo({ store, now: () => at, fetchText: async () => { calls++; if (fail) throw new Error('HTTP 503'); return profile; } });
  assert.equal((await info.profile('FR0014010HV4')).ticker, 'LWLD');
  await info.profile('FR0014010HV4');
  assert.equal(calls, 1);
  at = new Date('2026-12-10T10:00:00Z');
  fail = true;
  assert.equal((await info.profile('FR0014010HV4')).ticker, 'LWLD');
  assert.equal(calls, 2);
  // ISIN sans fiche (fonds actif : justETF renvoie vers sa recherche) : « pas un ETF », retenu une semaine.
  fail = false;
  const search = openEtfInfo({ store, now: () => at, fetchText: async () => '<html><body><div>Taille du fonds</div></body></html>' });
  assert.equal((await search.profile('LU1832175001')).notFound, true);
});

test('service : mes lignes (vendues comprises), liste de l’indice, ajouts épinglés, cache du jour', async () => {
  const store = await openStore(':memory:');
  const pid = store.createPerson({ name: 'Test' }).id;
  store.write(pid, 'positions', [
    { label: 'Amundi ACWI', envelope: 'PEA', isin: 'FR0014017NX3', indexKey: 'msci_acwi', assetClass: 'Actions', quantity: 1, price: 10 },
    { label: 'Amundi ACWI', envelope: 'CTO', isin: 'FR0014017NX3', indexKey: 'msci_acwi', assetClass: 'Actions', quantity: 1, price: 10 },
    { label: 'iShares ACWI', envelope: 'CTO', isin: 'IE00B6R52259', indexKey: 'msci_acwi', assetClass: 'Actions', quantity: 0, price: 10 },
    // Fonds de PEE (FCPE, code « QS… ») relié à l'indice : pas un ETF, pas sur la carte.
    { label: 'Amundi Actions Internationales ESR', envelope: 'PEE', isin: 'QS0009080175', indexKey: 'msci_acwi', assetClass: 'Actions', quantity: 3, price: 100 },
    { label: 'Autre', isin: 'IE00B4L5Y983', indexKey: 'msci_world', assetClass: 'Actions', quantity: 1, price: 10 },
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-'));
  fs.writeFileSync(path.join(dir, 'msci_acwi.json'), JSON.stringify({ id: 'msci_acwi', ...series('2020-01-01', '2026-12-01', 8) }));
  const calls = [];
  const growth = { 'AMU.PA': 7.7, 'SPY.PA': 7.85 };
  const fetchHistory = async (symbol) => {
    calls.push(symbol);
    return rowsOf(series(symbol === 'SPY.PA' ? '2021-01-01' : '2022-01-01', '2026-12-01', growth[symbol] ?? 7.9));
  };
  const searchIsin = async (isin) => ({ symbol: { FR0014017NX3: 'AMU.PA', IE00B44Z5B48: 'SPY.PA' }[isin] || `${isin}.PA`, name: `ETF ${isin}` });
  const listed = async (key) => (key === 'msci_acwi' ? [{ isin: 'FR0014017NX3', name: 'Amundi PEA Global ACWI', pea: true }, { isin: 'IE00B44Z5B48', name: 'SPDR MSCI ACWI', pea: false }] : []);
  const net = async () => { throw new Error('réseau interdit'); };
  const t = openTracking({ store, backtestDirs: [dir], fetchHistory, searchIsin, listed, fetchRaw: async () => [], fetchTotalReturn: net, now: () => new Date('2026-12-02T12:00:00Z') });
  await assert.rejects(() => t.addEtf('msci_acwi', { isin: 'pas un isin' }), /ISIN/);
  await assert.rejects(() => t.addEtf('msci_acwi', { isin: 'FR0000000001' }), /clé de contrôle/);
  await assert.rejects(() => t.addEtf('msci_acwi', { isin: 'US9220427424' }), /UCITS/);
  await t.addEtf('msci_acwi', { isin: 'fr0000120271' });
  const r = await t.report('msci_acwi', { person: pid });
  const flags = (e) => [e.isin, e.mine, e.sold, e.listed, e.extra, e.envelopes];
  assert.deepEqual(flags(r.etfs[0]), ['FR0014017NX3', true, false, true, false, ['PEA', 'CTO']], 'ma ligne d’abord, reconnue dans la liste');
  assert.equal(r.etfs[0].label, 'Amundi ACWI', 'ma ligne garde son libellé');
  assert.equal(r.etfs[0].pea, true);
  assert.deepEqual(r.etfs.slice(1).map(flags).sort(), [['FR0000120271', false, false, false, true, []], ['IE00B44Z5B48', false, false, true, false, []], ['IE00B6R52259', false, true, false, false, []]]);
  assert.ok(r.etfs.every((e) => e.featured));
  assert.deepEqual(r.selection.ids, ['FR0014017NX3'], 'seules les lignes détenues sont cochées (pas la ligne vendue)');
  assert.equal(r.etfs[0].currency, 'EUR');
  assert.equal(r.benchmark.label, 'MSCI ACWI');
  await t.report('msci_acwi', { person: pid });
  assert.equal(calls.length, 4, 'cours en cache pour la journée (un appel par symbole)');
  // Comparaison de deux ETF : départ au plus jeune des deux.
  const two = await t.report('msci_acwi', { person: pid, selected: ['FR0014017NX3', 'IE00B44Z5B48'] });
  assert.ok(two.selection.start >= '2022-01-01' && two.selection.start < '2022-02-15', two.selection.start);
  const [mine, spdr] = two.selection.rows;
  assert.ok(mine.diff < spdr.diff, `${mine.diff} ${spdr.diff}`);
  // Retirer un ajout ; ajouter un ETF de la liste l'épingle (sans doublon), le retirer le désépingle.
  t.removeEtf('msci_acwi', 'FR0000120271');
  await t.addEtf('msci_acwi', { isin: 'IE00B44Z5B48' });
  const pinned = await t.report('msci_acwi', { person: pid });
  assert.deepEqual(pinned.etfs.map((e) => e.isin).sort(), ['FR0014017NX3', 'IE00B44Z5B48', 'IE00B6R52259']);
  assert.equal(pinned.etfs.find((e) => e.isin === 'IE00B44Z5B48').extra, true);
  t.removeEtf('msci_acwi', 'IE00B44Z5B48');
  assert.equal((await t.report('msci_acwi', { person: pid })).etfs.find((e) => e.isin === 'IE00B44Z5B48').extra, false);
  // Cours figés depuis plus de 10 jours : justETF en secours (ici en échec : on garde Yahoo).
  const late = openTracking({ store, backtestDirs: [dir], fetchHistory, searchIsin, listed, fetchRaw: async () => [], fetchTotalReturn: async () => rowsOf(series('2022-01-01', '2026-12-18', 7.9)), now: () => new Date('2026-12-19T12:00:00Z') });
  const lr = await late.report('msci_acwi', { person: pid });
  assert.equal(lr.etfs.find((e) => e.isin === 'FR0014017NX3').source, 'justetf');
  // Indice du catalogue sans série (EURO STOXX 50) : pas d'indice de référence.
  assert.equal((await t.report('euro_stoxx_50', { person: pid })).hasSeries, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('indice à levier (MSCI USA ×2) : ses lignes ×2, sa liste, la série de base mise à levier', async () => {
  const store = await openStore(':memory:');
  const pid = store.createPerson({ name: 'Test' }).id;
  store.write(pid, 'positions', [
    { label: 'Amundi MSCI USA 2x', envelope: 'PEA', isin: 'FR0010755611', indexKey: 'msci_usa', leverage: 2, assetClass: 'Actions', quantity: 3, price: 30 },
    { label: 'Xtrackers MSCI USA', envelope: 'CTO', isin: 'IE00BJ0KDR00', indexKey: 'msci_usa', assetClass: 'Actions', quantity: 1, price: 100 },
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-lev-'));
  const usa = series('2018-01-01', '2026-12-01', 10);
  const rate = { dates: ['2017-12-29'], levels: [2] };
  fs.writeFileSync(path.join(dir, 'msci_usa.json'), JSON.stringify({ id: 'msci_usa', ...usa }));
  fs.writeFileSync(path.join(dir, 'eur_rate.json'), JSON.stringify({ id: 'eur_rate', ...rate }));
  const lev = leveragedSeries(usa, 2, rate);
  const fetchHistory = async (symbol) => (symbol === 'CL2.PA'
    ? lev.dates.map((date, i) => ({ date, price: lev.levels[i] * (1 - 0.005) ** ((Date.parse(date) - Date.parse(lev.dates[0])) / (365.25 * DAY)) }))
    : rowsOf(series('2018-01-01', '2026-12-01', 10)));
  const { leveraged } = loadCatalog();
  const t = openTracking({
    store, backtestDirs: [dir], fetchHistory, searchIsin: async (isin) => ({ symbol: `${isin}.PA` }),
    listed: async (k) => (leveraged[k]?.trackingEtfs || loadCatalog().indices[k]?.trackingEtfs || []),
    leveragedIndices: () => Object.values(leveraged),
    fetchRaw: async () => [], fetchTotalReturn: async () => { throw new Error('réseau interdit'); }, now: () => new Date('2026-12-02T12:00:00Z'),
  });
  const base = await t.report('msci_usa', { person: pid });
  assert.equal(base.etfs.some((e) => e.isin === 'FR0010755611'), false, 'CL2 n’est plus sur la fiche du MSCI USA');
  assert.deepEqual(base.selection.ids, ['IE00BJ0KDR00']);
  const x2 = await t.report('msci_usa_x2', { person: pid });
  assert.deepEqual([x2.benchmarkKey, x2.leveraged, x2.benchmark.label], ['msci_usa', { base: 'msci_usa', leverage: 2 }, 'MSCI USA']);
  assert.deepEqual(x2.etfs.map((e) => [e.isin, e.mine, e.leverage, e.leverageBase]), [['FR0010755611', true, 2, 'EUR']]);
  const row = x2.selection.rows[0];
  assert.ok(Math.abs(row.diff - -0.5 * (1 + row.indexAnnual / 100)) < 0.05, `${row.diff}`);
  // Un ISIN ajouté sur la fiche ×2 est un ETF ×2.
  await t.addEtf('msci_usa_x2', { isin: 'IE00B4L5Y983' });
  assert.equal(t.extras('msci_usa_x2')[0].leverage, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('API : GET /api/indices/:key/tracking (sélection), ajout/retrait, liste complète de l’indice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-api-'));
  fs.mkdirSync(path.join(dir, 'backtest'));
  fs.writeFileSync(path.join(dir, 'backtest', 'msci_world.json'), JSON.stringify({ id: 'msci_world', ...series('2018-01-01', '2026-12-01', 9) }));
  const pages = [];
  const server = createAppServer({
    patrimoineDb: path.join(dir, 'p.db'), dataDir: dir, access: null,
    fetchHistory: async () => rowsOf(series('2019-01-01', '2026-12-01', 8.8)),
    searchIsin: async () => ({ symbol: 'SWDA.L', name: 'iShares Core MSCI World' }),
    etfFetchText: async (url) => {
      pages.push(url);
      return /how-to/.test(url) ? '<table><tr><td>Un autre World</td><td>IE00BFY0GT14</td><td>3 000</td><td>0,12%</td><td>Capitalisation</td><td>Irlande</td><td>Physique</td></tr></table>' : null;
    },
    updatesOptions: { env: { WEALTH_LENS_UPDATE_CHECK: 'false' } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const listedIsins = loadCatalog().indices.msci_world.trackingEtfs.map((x) => x.isin);
    const r = await (await fetch(`${base}/api/indices/msci_world/tracking?lang=en`)).json();
    assert.deepEqual(r.etfs.map((e) => e.isin).sort(), [...listedIsins].sort());
    assert.ok(r.etfs.every((e) => e.listed && !e.extra));
    assert.equal(r.selection.ids.length, 1);
    assert.ok(Math.abs(r.selection.rows[0].diff - -0.2) < 0.03, `${r.selection.rows[0].diff}`);
    const pick = r.etfs.filter((e) => e.leverage === 1).slice(0, 2).map((e) => e.id);
    const two = await (await fetch(`${base}/api/indices/msci_world/tracking?selected=${pick.join(',')}`)).json();
    assert.deepEqual(two.selection.ids, pick);
    assert.equal(two.selection.rows.length, 2);
    assert.equal((await post('/api/indices/msci_world/tracking', { op: 'add', isin: 'nope' })).status >= 400, true);
    assert.equal((await post('/api/indices/msci_world/tracking', { op: 'add', isin: 'IE00B60SX394' })).status, 200);
    const added = await (await fetch(`${base}/api/indices/msci_world/tracking`)).json();
    assert.equal(added.etfs.find((e) => e.isin === 'IE00B60SX394').extra, true);
    assert.deepEqual((await (await post('/api/indices/msci_world/tracking', { op: 'remove', isin: 'IE00B60SX394' })).json()).etfs, []);
    const uni = await (await fetch(`${base}/api/indices/msci_world/tracking-universe`)).json();
    assert.deepEqual(uni.etfs.map((x) => [x.isin, x.known]), [['IE00BFY0GT14', true]]);
    assert.ok(pages.some((u) => /how-to\/msci-world-etfs/.test(u)), pages.join(' '));
    // S&P 500 : toute la liste du catalogue.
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

test('préchargement nocturne des fiches : une fois par jour à partir de 5 h (Paris), à part, fonds actifs exclus', async () => {
  const seen = [];
  const pages = [];
  const n = await warmIndexPages({
    getIndicesData: async () => ({
      listIndices: async () => ({ indices: [{ key: 'msci_world' }, { key: 'msci_world_x2', leveragedOf: 'msci_world' }, { key: 'independance_europe_small', kind: 'active' }, { key: 'boom' }] }),
      getIndex: async (key, { fetchIfMissing }) => { pages.push(`${key}:${fetchIfMissing}`); if (key === 'boom') throw new Error('x'); return {}; },
    }),
    getTracking: async () => ({ report: async (key, { person }) => { seen.push(`${key}:${person}`); if (key === 'boom') throw new Error('x'); return {}; } }),
    getStore: async () => ({ defaultPerson: () => 'eliott' }),
    pauseMs: 0,
  });
  assert.equal(n, 2);
  assert.deepEqual(seen, ['msci_world:eliott', 'msci_world_x2:eliott', 'boom:eliott']);
  // Fiches d'indice (fonds actifs compris) calculées d'avance, sans téléchargement.
  assert.deepEqual(pages, ['msci_world:false', 'msci_world_x2:false', 'independance_europe_small:false', 'boom:false']);

  const state = {};
  let runs = 0;
  let release;
  const warm = () => { runs++; return new Promise((r) => { release = () => r(3); }); };
  const store = await openStore(':memory:', { people: [{ id: 'alex', name: 'Alex' }] });
  try {
    // 03:59 UTC = 04:59 à Paris : trop tôt.
    assert.deepEqual(await runPeriodicJobs(store, { state, warmIndexPages: warm, now: new Date('2026-12-01T03:59:00Z') }), []);
    // 05:00 à Paris : lancé sans être attendu.
    const done = await runPeriodicJobs(store, { state, warmIndexPages: warm, now: new Date('2026-12-01T04:00:00Z') });
    assert.ok(done.includes('index pages warm-up started'));
    assert.equal(runs, 1);
    release();
    await new Promise((r) => setTimeout(r, 0));
    await runPeriodicJobs(store, { state, warmIndexPages: warm, now: new Date('2026-12-01T15:00:00Z') });
    assert.equal(runs, 1);
    await runPeriodicJobs(store, { state, warmIndexPages: warm, now: new Date('2026-12-02T05:00:00Z') });
    assert.equal(runs, 2);
    release();
  } finally {
    store.close?.();
  }
});
