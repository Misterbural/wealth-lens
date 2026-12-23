// Constats de l'audit des calculs (décembre 2026) : un test par correction.
import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  billingDay, buildCashflowGraph, debitDate, estimateEssentialExpenses, nextBusinessDay, nextCadenceDate, predictNextSalaryDate, recurringRuntimeStatus, recurringSummary, subscriptionCalendar,
} from '../src/budget-model.js';
import { openBudgetEngine } from '../src/budget-engine.js';
import { openBudgetStore } from '../src/budget-store.js';
import { goalAllocationAdvice } from '../src/patrimoine-goals.js';
import { benchmarkKey, contributionCeilings, gainStart, mergeIndexQuotes, mergeRefreshedPrices, peaFullMonth, performance, positionKey, priceIndex, remainingContributions, renteProfile, saleTax, saleTaxes, saleTaxSummary, sessionPerformance } from '../src/patrimoine-ledger.js';
import { contributionTool } from '../src/patrimoine-mcp-calc.js';
import { adviceFor, contributionBySupport, monteCarlo, nextContribution, pocketLeverages, RENTE_DEFAULTS, renteVerdict, simulateRente, targetLeverage } from '../src/patrimoine-model.js';
import { monthlyReport } from '../src/patrimoine-report.js';
import { DEFAULT_SETTINGS, openStore } from '../src/patrimoine-store.js';
import { backfillPrices, refreshPrices, runSchedule } from '../src/patrimoine-sync.js';
import { closePayload, dayMoves } from '../src/patrimoine-today.js';

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b} (±${tol})`);

// ------------------------------------------------------------------ indice de comparaison

const INDEX = [
  ['2025-12-29', 100], ['2025-12-30', 101], ['2026-01-02', 98], ['2026-06-01', 110], ['2026-12-16', 120], ['2026-12-17', 124], ['2026-12-21', 126],
].map(([date, price]) => ({ date, price }));
const line = (envelope, isin, priceDate) => {
  const price = INDEX.find((p) => p.date === priceDate).price;
  return { envelope, label: isin, isin, assetClass: 'Actions', quantity: 10, price, priceDate };
};
const bought = (p, id = 1) => ({ id, date: '2025-12-29', type: 'achat', envelope: p.envelope, label: p.label, isin: p.isin, quantity: 10, price: 100 });
const perf = (positions, options = {}) => performance({
  keys: positions.map(positionKey), positions, movements: positions.map((p, i) => bought(p, i + 1)),
  prices: positions.flatMap((p) => INDEX.filter((x) => x.date <= p.priceDate).map((x) => ({ ...x, key: positionKey(p) }))),
  end: '2026-12-21', asOf: '2026-12-21', benchmark: INDEX, ...options,
});

test('indice arrêté à la date du dernier cours : un fonds publié en retard qui copie l’indice a un écart nul', () => {
  for (const period of ['all', 'ytd']) {
    const r = perf([line('PEE', 'FR1', '2026-12-16')], { period });
    near(r.bench.diff, 0);
    near(r.bench.twr, r.twr);
    assert.equal(r.bench.asOf, '2026-12-16');
  }
  // Ligne à jour : indice jusqu'au bout.
  const live = perf([line('PEA', 'FR2', '2026-12-21')], { period: 'ytd' });
  near(live.bench.diff, 0);
  assert.equal(live.bench.asOf, null);
});

test('indice : chaque ligne d’un groupe garde sa propre date, et la courbe finit sur les mêmes chiffres', () => {
  const r = perf([line('PEE', 'FR1', '2026-12-16'), line('PEA', 'FR2', '2026-12-21')], { period: 'ytd', withCurve: true });
  near(r.bench.diff, 0);
  near(r.bench.twr, r.twr);
  const first = r.curve[0];
  near(first.value, r.startValue);
  near(first.bench, r.startValue);
  assert.equal(first.benchPct, 0);
  const last = r.curve.at(-1);
  near(last.bench, r.bench.endValue);
  near(last.benchPct, r.bench.twr);
  // Aucun saut le dernier jour : fonds et indice avancent ensemble.
  for (const p of r.curve.filter((x) => x.date >= '2026-12-16')) near(p.value, p.bench);
});

test('indice : un début de période sans cotation part de la clôture précédente, comme les lignes', () => {
  const r = perf([line('PEA', 'FR2', '2026-12-21')], { period: 'ytd' });
  near(r.twr, (126 / 101 - 1) * 100);
  near(r.bench.twr, (126 / 101 - 1) * 100);
});

// ------------------------------------------------------------------ fiscalité

test('retrait partiel : capital rendu au prorata, pas en entier', () => {
  const positions = [{ envelope: 'PEA', label: 'ETF', isin: 'FR1', assetClass: 'Actions', quantity: 100, price: 100 }];
  const movements = [
    { id: 1, date: '2015-01-01', type: 'versement', envelope: 'PEA', amount: 10000 },
    { id: 2, date: '2015-01-01', type: 'achat', envelope: 'PEA', label: 'ETF', isin: 'FR1', quantity: 200, price: 50 },
    { id: 3, date: '2026-01-05', type: 'vente', envelope: 'PEA', label: 'ETF', isin: 'FR1', quantity: 100, price: 100 },
    { id: 4, date: '2026-01-08', type: 'retrait', envelope: 'PEA', amount: 10000 }, // trois jours après la vente
  ];
  const account = { name: 'PEA', kind: 'PEA', opened: '2015-01-01' };
  const r = saleTax({ account, positions, movements, date: '2026-12-21' });
  near(r.basis, 5000);
  near(r.tax, 5000 * 0.186);
  // Arbitrage sans retrait : rien ne change.
  near(saleTax({ account, positions, movements: movements.slice(0, 3), date: '2026-12-21' }).basis, 10000);
  // Retrait total, puis nouveau versement : seul le nouveau capital reste.
  const emptied = [...movements, { id: 5, date: '2026-02-01', type: 'vente', envelope: 'PEA', label: 'ETF', isin: 'FR1', quantity: 100, price: 110 }, { id: 6, date: '2026-02-01', type: 'retrait', envelope: 'PEA', amount: 11000 }, { id: 7, date: '2026-03-01', type: 'versement', envelope: 'PEA', amount: 700 }];
  near(remainingContributions({ movements: emptied, date: '2026-12-21' }).basis, 700);
});

test('retrait d’une enveloppe sans cours (fonds euros) : estimation prudente, signalée', () => {
  const positions = [{ envelope: 'AV', label: 'Fonds euros', value: 9000 }];
  const movements = [
    { id: 1, date: '2015-01-01', type: 'versement', envelope: 'AV', amount: 10000 },
    { id: 2, date: '2015-01-01', type: 'reprise', envelope: 'AV', label: 'Fonds euros', amount: 10000 },
    { id: 3, date: '2020-01-01', type: 'retrait', envelope: 'AV', amount: 3000 },
  ];
  const r = saleTax({ account: { name: 'AV', kind: 'AV', opened: '2015-01-01' }, positions, movements, date: '2026-12-21' });
  assert.equal(r.basis, 7000);
  assert.ok(r.notes.some((n) => /surestimé/.test(n)));
});

test('assurance-vie : un seul abattement de 4 600 € pour tous les contrats', () => {
  const av = (name, opened) => ({
    account: { name, kind: 'AV', opened }, position: { envelope: name, label: `F ${name}`, assetClass: 'Actions', quantity: 1, price: 20000 },
    movement: { date: opened, type: 'versement', envelope: name, amount: 15000 },
  });
  const run = (list) => saleTaxes({ accounts: list.map((x) => x.account), positions: list.map((x) => x.position), movements: list.map((x) => x.movement), date: '2026-12-21' });
  const both = run([av('A', '2010-01-01'), av('B', '2010-01-01')]);
  near(saleTaxSummary(both, 40000).totalTax, 10000 * 0.172 + (10000 - 4600) * 0.075);
  // Un contrat de moins de 8 ans ne prend rien à l'abattement de l'ancien.
  const [old, young] = run([av('A', '2010-01-01'), av('B', '2024-01-01')]);
  near(old.tax, 5000 * 0.172 + 400 * 0.075);
  near(young.tax, 5000 * 0.3);
});

// ------------------------------------------------------------------ rente

test('rente : capital nécessaire, objectif atteint et verdict ne se contredisent plus', () => {
  const rente = { ...RENTE_DEFAULTS, withdrawalRate: 3.5, returnNominal: 5, inflation: 2.5, endAge: 101, birthMonth: '1994-04' };
  const run = (capital) => simulateRente(rente, { fiMonth: '2038-12', today: '2026-12', taxRate: 12, scenarios: [{ key: 'p', label: 'p', capital }], projectionRows: [{ month: '2038-12', projection: capital }] });
  const base = run(1);
  assert.ok(base.lastingCapital > base.neededByRate); // 3,5 % est trop pour 56 ans de rente
  assert.equal(base.needed, base.lastingCapital);
  const under = run(base.neededNominal * 0.98);
  assert.equal(under.reached, null);
  assert.equal(renteVerdict(under).level, 'bad');
  const over = run(base.neededNominal * 1.001);
  assert.equal(over.reached.month, '2038-12');
  assert.equal(over.depletedAge, null);
  // Taux de retrait plus prudent que la durée : il décide.
  const strict = simulateRente({ ...rente, withdrawalRate: 2 }, { fiMonth: '2038-12', today: '2026-12', taxRate: 12 });
  assert.equal(strict.needed, strict.neededByRate);
});

// ------------------------------------------------------------------ prochain apport

test('prochain apport : même montant et même ligne dans les conseils, le connecteur et le bilan', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.projection = { ...settings.projection, startMonth: '2026-01', startCapital: 20000, contributions: [{ until: null, monthly: 1500 }], extraYearly: 5000 };
  settings.contribution = { envelope: '', mode: 'single' };
  const positions = [
    { envelope: 'PEA', label: 'ETF A', isin: 'FR1', pocket: 'A', assetClass: 'Actions', scope: 'invest', quantity: 90, price: 100 },
    { envelope: 'PEA', label: 'ETF B', isin: 'FR2', pocket: 'B', assetClass: 'Actions', scope: 'invest', quantity: 100, price: 100 },
    { envelope: 'S', label: 'SCPI X', assetClass: 'SCPI', scope: 'invest', value: 100 },
  ];
  const targets = [['class', 'Actions', 90], ['class', 'SCPI', 10], ['pocket', 'A', 50], ['pocket', 'B', 50]].map(([kind, name, pct]) => ({ kind, name, pct, min: null, max: null }));
  const data = { person: { id: 'alice' }, positions, targets, settings, history: [{ month: '2026-11', total: 19100 }], movements: [], todos: [] };
  assert.equal(nextContribution(settings, '2026-12'), 1500); // sans le douzième de l'apport annuel
  const plan = contributionTool(data, {});
  assert.equal(plan.montant, 1500);
  assert.equal(plan.repartition[0].poche, 'SCPI');
  const advice = adviceFor({ ...data, today: '2026-12' }).find((a) => a.title.startsWith('Prochain apport'));
  assert.match(advice.text, /SCPI.*1\s500 €/);
  assert.deepEqual(monthlyReport({ data, month: '2026-11', today: '2026-12-01' }).contribution.plan, contributionBySupport(positions, targets, { amount: 1500, mode: 'single' }));
  // Montant saisi dans « Répartir un versement » : il l'emporte partout.
  settings.contribution.amount = 800;
  assert.equal(contributionTool(data, {}).montant, 800);
  assert.equal(monthlyReport({ data, month: '2026-11', today: '2026-12-01' }).contribution.amount, 800);
});

test('bilan mensuel : la projection suit les changements de cible programmés', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.projection = { ...settings.projection, startMonth: '2026-01', startCapital: 20000, goalMonth: '2040-12', returns: { Actions: 7.5, Obligations: 3 } };
  const targets = [{ kind: 'class', name: 'Actions', pct: 100, min: null, max: null }, { kind: 'class', name: 'Obligations', pct: 0, min: null, max: null }];
  const data = { person: { id: 'alice' }, positions: [], targets, settings, history: [{ month: '2026-11', total: 25000 }], movements: [], todos: [] };
  const targetPlan = [{ id: 1, date: '2030-01-01', changes: [{ kind: 'class', name: 'Actions', pct: 40 }, { kind: 'class', name: 'Obligations', pct: 60 }], appliedAt: null }];
  const goal = (extra) => monthlyReport({ data: { ...data, ...extra }, month: '2026-11', today: '2026-12-01' }).trajectory.goalProjection;
  assert.ok(goal({ targetPlan }) < goal({}) * 0.9);
});

// ------------------------------------------------------------------ objectifs et séance

test('conseil d’objectif : plafond d’actions dépassé, le texte ne promet plus le rendement visé', () => {
  const advice = goalAllocationAdvice({ due: '2030-06', monthsLeft: 42, target: 40000, current: 20000, initial: 20000, linked: [{}], requiredNow: 6.5 }, { Actions: 7.5, Obligations: 3, 'Fonds euros': 2.5, Liquidités: 2 });
  assert.equal(advice.level, 'bad');
  assert.ok(advice.expected < 6.5);
  assert.doesNotMatch(advice.text, /qui vise/);
});

test('récapitulatif de séance : une ligne sans cours du jour n’entre pas dans le total', () => {
  const p = (label) => ({ envelope: 'PEA', label, isin: `FR${label}`, pocket: label, assetClass: 'Actions', quantity: 100, price: 100, priceDate: '2026-12-21' });
  const positions = [p('A'), p('B')];
  const quotes = [{ key: positionKey(positions[0]), price: 100, prev: 100, date: '2026-12-21' }, { key: positionKey(positions[1]), price: 100, prev: 97, date: '2026-12-18' }];
  const moves = dayMoves(positions, quotes, '2026-12-21', { amounts: true });
  assert.equal(moves.total, 0);
  assert.equal(moves.gain, 0);
  assert.equal(moves.lines.length, 2); // toujours affichée, avec sa date
  assert.equal(closePayload(moves, '2026-12-21').body, 'A 0,00 %');
});

test('« Aujourd’hui » : des parts achetées ou vendues pendant la séance ne gagnent que depuis ou jusqu’à leur prix', () => {
  const line = { envelope: 'PEA', label: 'A', isin: 'FRA', pocket: 'A', assetClass: 'Actions', price: 102, priceDate: '2026-12-21' };
  const start = { id: 1, date: '2026-11-02', type: 'achat', envelope: 'PEA', label: 'A', isin: 'FRA', quantity: 100, price: 90 };
  const trade = (type, quantity, price) => ({ ...start, id: 2, date: '2026-12-21', type, quantity, price });
  const key = positionKey(line);
  const prices = [{ key, date: '2026-12-18', price: 100 }, { key, date: '2026-12-21', price: 102 }];
  for (const [movement, quantity, gain] of [
    [trade('achat', 50, 101), 150, 250], // 100 × 2 € + 50 × 1 €, et non 150 × 2 €
    [trade('vente', 50, 101), 50, 150], // 50 × 2 € + 50 × 1 €, et non 50 × 2 €
  ]) {
    const positions = [{ ...line, quantity }];
    const movements = [start, movement];
    const day = dayMoves(positions, [{ key, price: 102, prev: 100, date: '2026-12-21' }], '2026-12-21', { amounts: true, movements });
    near(day.gain, gain);
    near(day.lines[0].gain, gain);
    assert.equal(day.lines[0].change, 2); // le cours, lui, a pris 2 %
    near(sessionPerformance({ keys: [key], positions, movements, prices, asOf: '2026-12-21' }).gain, gain);
  }
});

test('périodes de la page Positions : mêmes dates sur ordinateur, mobile et page Performance', () => {
  assert.equal(gainStart('1w', '2027-01-03'), '2026-12-27');
  assert.equal(gainStart('1m', '2027-01-23'), '2026-12-23'); // 30 jours donnaient le 24
  assert.equal(gainStart('1m', '2027-03-31'), '2027-02-28'); // le mobile partait du 3 mars
  assert.equal(gainStart('3y', '2026-12-23'), '2023-12-23'); // 1 095 jours donnaient le 24 (année bissextile)
  assert.equal(gainStart('1y', '2028-02-29'), '2027-02-28');
  assert.equal(gainStart('ytd', '2026-12-23'), '2026-01-01');
  assert.equal(gainStart('all'), null);
});

test('courbe quotidienne : un point enregistré avec un cours en retard est corrigé quand ce cours arrive', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'moi', name: 'Moi' }] });
  const fund = { envelope: 'PEE', label: 'Fonds', isin: 'QS0000000001', assetClass: 'Actions', scope: 'invest', quantity: 100, price: 40, quoteSymbol: '0PFONDS.F', priceDate: '2026-11-26' };
  const etf = { envelope: 'PEA', label: 'ETF', isin: 'FR0000000001', assetClass: 'Actions', scope: 'invest', quantity: 10, price: 100, quoteSymbol: 'ETF.PA', priceDate: '2026-11-27' };
  const cash = { envelope: 'Banque', label: 'Livret', assetClass: 'Liquidités', scope: 'securite', value: 500 };
  store.write('moi', 'positions', [fund, etf, cash]);
  store.write('moi', 'movements', [fund, etf].map((p) => ({ date: '2026-11-02', type: 'achat', envelope: p.envelope, label: p.label, isin: p.isin, quantity: p.quantity, price: p.price })));
  const quotes = (fundPrice, fundDate, etfPrice, etfDate) => async (list) => list.map((p, index) => (p.label === 'Fonds' ? { index, price: fundPrice, date: fundDate } : { index, price: etfPrice, date: etfDate }));
  const points = () => store.read('moi').points.map((p) => [p.date, p.total, p.invested]);
  const month = () => store.read('moi').history.map((h) => [h.month, h.total, h.invested]);
  // Vendredi 27 et lundi 30 novembre à la clôture : le fonds en est resté au 26.
  await runSchedule(store, { now: new Date('2026-11-27T17:00:00Z'), fetchQuotes: quotes(40, '2026-11-26', 100, '2026-11-27') });
  await runSchedule(store, { now: new Date('2026-11-30T17:00:00Z'), fetchQuotes: quotes(40, '2026-11-26', 101, '2026-11-30') });
  assert.deepEqual(points(), [['2026-11-27', 5500, 5000], ['2026-11-30', 5510, 5010]]);
  assert.deepEqual(month(), [['2026-11', 5510, 5010]]);
  // Le cours du 30 arrive le lendemain, alors que l'ETF et la quantité du fonds ont changé.
  store.write('moi', 'positions', store.read('moi').positions.map((p) => (p.label === 'Fonds' ? { ...p, quantity: 200 } : p)));
  await refreshPrices(store, 'moi', { now: new Date('2026-12-01T10:00:00Z'), fetchQuotes: quotes(42, '2026-11-30', 150, '2026-12-01') });
  assert.deepEqual(points(), [['2026-11-27', 5500, 5000], ['2026-11-30', 5710, 5210]]);
  assert.deepEqual(month(), [['2026-11', 5710, 5210]]); // le relevé du mois suit
  // L'historique apporte ensuite le cours du 27, une seule correction même si on le relit.
  const fetchHistory = async (symbol) => (symbol === '0PFONDS.F' ? [{ date: '2026-11-26', price: 40 }, { date: '2026-11-27', price: 41 }, { date: '2026-11-30', price: 42 }] : []);
  for (let i = 0; i < 2; i++) await backfillPrices(store, 'moi', { fetchHistory, force: true, now: new Date('2026-12-01T17:00:00Z') });
  assert.deepEqual(points(), [['2026-11-27', 5600, 5100], ['2026-11-30', 5710, 5210]]);
  store.close();
});

test('courbe quotidienne : point saisi ou modifié, écart énorme et cours trop tardif ne corrigent rien', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'moi', name: 'Moi' }] });
  store.write('moi', 'positions', [{ envelope: 'PEE', label: 'Fonds', isin: 'QS0000000001', assetClass: 'Actions', scope: 'invest', quantity: 100, price: 40, quoteSymbol: '0PFONDS.F', priceDate: '2026-11-26' }]);
  const key = positionKey(store.read('moi').positions[0]);
  const total = (date) => store.read('moi').points.find((p) => p.date === date).total;
  store.recordPoint('moi', '2026-11-27', 'manuel');
  store.recordPoint('moi', '2026-11-30', 'auto');
  store.recordPoint('moi', '2026-12-01', 'auto');
  store.recordPoint('moi', '2026-12-02', 'auto');
  store.write('moi', 'points', store.read('moi').points.map((p) => (p.date === '2026-11-30' ? { ...p, total: 4100 } : p)));
  store.addPrices('moi', [{ key, date: '2026-11-27', price: 41 }, { key, date: '2026-11-30', price: 42 }, { key, date: '2026-12-02', price: 20 }]);
  assert.deepEqual(store.correctLatePoints('moi', '2026-12-03'), ['2026-12-01']);
  assert.deepEqual(['2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02'].map(total), [4000, 4100, 4200, 4000]);
  store.addPrices('moi', [{ key, date: '2026-12-01', price: 43 }]);
  assert.deepEqual(store.correctLatePoints('moi', '2027-02-01'), []); // plus de 31 jours après
  assert.equal(total('2026-12-01'), 4200);
  store.close();
});

test('indice : son cours suit la séance avec celui des lignes, sans le retard de la veille', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'moi', name: 'Moi' }] });
  const etf = { envelope: 'PEA', label: 'ETF Monde', isin: 'FR0000000001', assetClass: 'Actions', scope: 'invest', quantity: 100, price: 100, quoteSymbol: 'ETF.PA', priceDate: '2026-12-01' };
  store.write('moi', 'positions', [etf]);
  store.write('moi', 'movements', [{ date: '2026-12-01', type: 'achat', envelope: 'PEA', label: 'ETF Monde', isin: 'FR0000000001', quantity: 100, price: 100 }]);
  const asked = [];
  const fetchQuotes = async (list) => list.map((p, index) => {
    asked.push(p.quoteSymbol);
    return p.quoteSymbol === 'SXR8.DE' ? { index, error: 'Pas de réponse' } : { index, price: p.quoteSymbol === 'ETF.PA' ? 102 : 51, date: '2026-12-03' };
  });
  const now = new Date('2026-12-03T10:00:00Z');
  // Aucun historique d'indice encore téléchargé : rien n'est demandé pour lui.
  await refreshPrices(store, 'moi', { now, fetchQuotes });
  assert.deepEqual(asked, ['ETF.PA']);
  const world = benchmarkKey('msci-world');
  store.addPrices('moi', ['msci-world', 'sp500'].flatMap((id) => [['2026-12-01', 50], ['2026-12-02', 50]].map(([date, price]) => ({ key: benchmarkKey(id), date, price, source: 'indice' }))));
  const before = priceIndex(store.prices('moi'));
  const r = await refreshPrices(store, 'moi', { now, fetchQuotes });
  assert.deepEqual(asked.slice(1).sort(), ['ETF.PA', 'EUNL.DE', 'SXR8.DE']); // ni obligations ni Bitcoin
  assert.deepEqual(r.data.indexQuotes, [{ key: world, date: '2026-12-03', price: 51 }, { key: benchmarkKey('sp500'), date: '2026-12-02', price: 50 }]);
  const diff = (index) => performance({ keys: [positionKey(etf)], positions: r.data.positions, movements: r.data.movements, prices: index, end: '2026-12-03', asOf: '2026-12-03', benchmark: index.get(world) }).bench.diff;
  // L'ETF copie l'indice : +2 % des deux côtés, donc aucun écart.
  assert.ok(Math.abs(diff(priceIndex(store.prices('moi')))) < 1e-6);
  // Page déjà ouverte : ses cours en mémoire reçoivent le dernier cours de l'indice avec les positions.
  assert.ok(Math.abs(diff(before) - 200) < 1e-6);
  const page = mergeRefreshedPrices({ positions: [], indexQuotes: [] }, r.data);
  assert.ok(Math.abs(diff(mergeIndexQuotes(before, page.indexQuotes))) < 1e-6);
  assert.equal(before.get(world).length, 3);
  mergeIndexQuotes(before, [{ key: world, date: '2026-12-02', price: 40 }, { key: 'indice|inconnu', date: '2026-12-03', price: 1 }]);
  assert.deepEqual([before.get(world).at(-1).price, before.has('indice|inconnu')], [51, false]);
  store.close();
});

// ------------------------------------------------------------------ budget

const CATS = [{ id: 1, name: 'Loyer', kind: 'expense', essential: true }, { id: 2, name: 'Salaire', kind: 'income', slug: 'salaire' }];
const tx = (date, amount, categoryId) => ({ date, amount, categoryId, status: 'BOOK' });

test('dépenses essentielles : un mois qui ne contient que le salaire ne compte pas', () => {
  const months = ['09', '10', '11'].map((m) => tx(`2026-${m}-01`, -1700, 1));
  const r = estimateEssentialExpenses({ transactions: [tx('2026-08-28', 3000, 2), ...months], categories: CATS, today: '2026-12-21' });
  assert.deepEqual([r.monthly, r.monthsCount], [1700, 3]);
  // Historique commencé en fin de mois : ce mois entamé est écarté.
  const partial = estimateEssentialExpenses({ transactions: [tx('2026-08-27', -50, 1), ...months], categories: CATS, today: '2026-12-21' });
  assert.deepEqual([partial.monthly, partial.monthsCount], [1700, 3]);
});

test('reste à payer avant salaire : un prélèvement en retard reste dû, comme au calendrier', () => {
  const items = [{ id: 1, label: 'Énergie', direction: 'expense', cadence: 'monthly', amount: 74, status: 'confirmed', lastDate: '2026-11-25', nextDueDate: '2026-12-25', previousAmount: null, occurrences: 4 }];
  for (const today of ['2026-12-25', '2026-12-26', '2026-12-27']) {
    const r = recurringSummary(items, today, { nextSalary: { date: '2026-12-28' } });
    assert.equal(r.untilSalary.expense, 74, today);
    assert.equal(subscriptionCalendar({ items: r.items, salary: r.salary, yearMonth: '2026-12', today }).remainingExpense, 74, today);
  }
  // Une échéance entière sautée : la série n'est plus avancée en silence.
  assert.equal(recurringSummary(items, '2027-01-26', { nextSalary: { date: '2027-01-28' } }).untilSalary.expense, 0);
  // Abonnement annuel résilié : à payer un mois au plus après l'échéance, pas toute l'année.
  const yearly = [{ ...items[0], cadence: 'annual', lastDate: '2025-11-26', nextDueDate: '2026-11-26' }];
  assert.equal(recurringSummary(yearly, '2026-12-05', { nextSalary: { date: '2026-12-28' } }).untilSalary.expense, 74);
  const later = recurringSummary(yearly, '2027-03-05', { nextSalary: { date: '2027-03-29' } });
  assert.equal(later.untilSalary.expense, 0);
  assert.equal(later.next30Net, 0);
});

test('salaire : une prime de plus du double ne fait pas disparaître la prochaine date', () => {
  const months = ['07', '08', '09', '10', '11'].map((m) => ({ date: `2026-${m}-28`, amount: 3000 }));
  const bonus = [...months, { date: '2026-07-15', amount: 7000 }];
  assert.equal(predictNextSalaryDate({ salaryTxs: bonus, today: '2026-12-10' }).date, '2026-12-28');
  // Un acompte seul dans le mois ne passe toujours pas pour le salaire.
  assert.equal(predictNextSalaryDate({ salaryTxs: [...months, { date: '2026-12-05', amount: 500 }], today: '2026-12-10' }).date, '2026-12-28');
});

test('échéance du 31 : revient au 31 après un mois court', () => {
  const seq = ['2027-01-31'];
  for (let i = 0; i < 3; i++) seq.push(nextCadenceDate(seq.at(-1), 'monthly', 31));
  assert.deepEqual(seq, ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.equal(billingDay(['2026-12-31', '2027-01-31', '2027-02-28']), 31);
  assert.equal(billingDay(['2026-12-31', '2027-01-28']), 28); // pas une fin de mois : la date a changé
  const items = [{ id: 1, label: 'Loyer', direction: 'expense', cadence: 'monthly', amount: 10, status: 'confirmed', runtimeStatus: 'scheduled', lastDate: '2027-01-31', nextDueDate: '2027-02-28', occurrences: 3 }];
  const march = subscriptionCalendar({ items, yearMonth: '2027-03', today: '2027-02-01' });
  assert.deepEqual(march.cells?.filter((c) => c.items.length).map((c) => c.date) ?? march.weeks.flat().filter((c) => c.items.length).map((c) => c.date), ['2027-03-01', '2027-03-31']); // 28 février 2027 : dimanche, débité le lundi 1er mars
});

test('flux d’argent : le regroupement ne porte pas le nom de la catégorie « Autres dépenses »', () => {
  const categories = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: i ? `Cat ${i}` : 'Autres dépenses', kind: 'expense', color: '#000' }));
  const flow = buildCashflowGraph({ transactions: categories.map((c) => tx('2026-12-01', -100 + c.id, c.id)), categories, accounts: [] });
  const labels = flow.sinks.map((s) => s.label);
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(labels.includes('Autres catégories'));
});

async function budget() {
  const store = await openStore(':memory:', { people: [{ id: 'moi', name: 'Moi' }] });
  const budgetStore = openBudgetStore(store);
  const engine = openBudgetEngine(store, budgetStore);
  const account = budgetStore.saveManualAccount('moi', { name: 'CC', kind: 'CACC' });
  const add = (merchantLabel, list) => { for (const [date, amount] of list) budgetStore.createManualTransaction('moi', { date, amount, merchantLabel, manualAccountId: account.id }); };
  const series = () => budgetStore.listRecurring('moi').map((r) => [r.status, r.amount, r.previousAmount, r.nextDueDate]);
  return { store, budgetStore, engine, add, series };
}

test('abonnement confirmé automatiquement : hausse forte, mois sauté et achat isolé ne le suppriment plus', async () => {
  const base = [['2026-08-05', -9.99], ['2026-09-05', -9.99], ['2026-10-05', -9.99], ['2026-11-05', -9.99]];
  const cases = [
    ['hausse', '2026-12-06', [['2026-12-05', -14.99]], ['confirmed', 14.99, 9.99, '2027-01-05']],
    ['mois sauté', '2027-01-06', [['2027-01-05', -9.99]], ['confirmed', 9.99, null, '2027-02-05']],
    ['achat isolé', '2026-11-20', [['2026-11-18', -9.99]], ['confirmed', 9.99, null, '2026-12-05']],
    ['gros achat à la bonne date', '2026-12-06', [['2026-12-05', -250]], ['confirmed', 9.99, null, '2026-12-05']],
  ];
  for (const [name, today, more, expected] of cases) {
    const b = await budget();
    b.add('Streamflix', base);
    b.engine.detectRecurring('moi', '2026-11-06');
    assert.equal(b.series()[0][0], 'confirmed', name);
    b.add('Streamflix', more);
    const r = b.engine.detectRecurring('moi', today);
    assert.deepEqual(b.series(), [expected], name);
    assert.equal(r.priceChanges, name === 'hausse' ? 1 : 0, name);
    b.store.close();
  }
  // Marchand devenu courant (courses toutes les semaines) : la fausse série est retirée.
  const b = await budget();
  b.add('Supérette', base);
  b.engine.detectRecurring('moi', '2026-11-06');
  b.add('Supérette', ['07', '10', '13', '16', '19', '22', '25'].map((d) => [`2026-11-${d}`, -9.99]));
  b.engine.detectRecurring('moi', '2026-11-26');
  assert.deepEqual(b.series(), []);
  b.store.close();
});

test('calculs internes du budget : plus de limite à 2 000 opérations', async () => {
  const b = await budget();
  for (let i = 0; i < 2100; i++) b.add('Café', [[new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), -2]]);
  assert.equal(b.budgetStore.listTransactions('moi', { limit: 5000 }).items.length, 2000); // API : toujours bornée
  assert.equal(b.budgetStore.listTransactions('moi', { all: true }).items.length, 2100);
  b.store.close();
});

// ------------------------------------------------------------------ audit fonctionnel (1.4.0)

test('échéance un jour férié ou un week-end : débit attendu le jour ouvré suivant, en retard seulement après', () => {
  assert.equal(nextBusinessDay('2026-12-25'), '2026-12-28'); // Noël, un vendredi
  assert.equal(nextBusinessDay('2026-12-26'), '2026-12-28');
  assert.equal(nextBusinessDay('2026-12-24'), '2026-12-24');
  const sub = { id: 1, label: 'Énergie', direction: 'expense', cadence: 'monthly', amount: 60, status: 'confirmed', lastDate: '2026-11-25', nextDueDate: '2026-12-25', occurrences: 4 };
  assert.equal(recurringRuntimeStatus(sub, '2026-12-28'), 'due_soon');
  assert.equal(recurringRuntimeStatus(sub, '2026-12-29'), 'late');
  assert.equal(debitDate({ ...sub, runtimeStatus: 'due_soon' }), '2026-12-28');
  assert.equal(debitDate({ ...sub, runtimeStatus: 'late' }), '2026-12-25');
  assert.equal(debitDate({ ...sub, direction: 'income' }), '2026-12-25');
  assert.deepEqual(recurringSummary([sub], '2026-12-26').upcoming.map((u) => [u.date, Boolean(u.late)]), [['2026-12-28', false], ['2027-01-25', false]]);
});

test('Monte-Carlo historique : le levier de la cible amplifie les mois rejoués, sans changer le rendement attendu', () => {
  const positions = [
    { envelope: 'CTO', label: 'Monde', assetClass: 'Actions', pocket: 'Monde', quantity: 1, price: 6000 },
    { envelope: 'CTO', label: 'Monde levier', assetClass: 'Actions', pocket: 'Dynamique', leverage: 2, quantity: 1, price: 4000 },
  ];
  const targets = [
    { kind: 'class', name: 'Actions', pct: 100 },
    { kind: 'pocket', name: 'Monde', pct: 60 }, { kind: 'pocket', name: 'Dynamique', pct: 20 }, { kind: 'pocket', name: 'USA x2', pct: 20 },
  ];
  const leverages = pocketLeverages(positions, targets);
  // Lignes détenues, sinon le nom de la poche.
  assert.deepEqual(leverages.pockets, { Monde: 1, Dynamique: 2, 'USA x2': 2 });
  near(leverages.current, 1.4, 1e-9);
  near(targetLeverage(targets, leverages), 1.4, 1e-9);
  near(targetLeverage([targets[0]], leverages), 1.4, 1e-9);
  assert.equal(targetLeverage(targets, null), 1);

  const settings = { ...DEFAULT_SETTINGS, returns: { Actions: 7 }, projection: { contributions: [{ until: null, monthly: 0 }], extraYearly: 0 } };
  const equityHistory = Array.from({ length: 240 }, (_, i) => 0.005 + 0.04 * Math.sin(i * 1.7) + 0.02 * Math.cos(i * 0.31));
  const base = { settings, targets, startMonth: '2026-11', startCapital: 100000, endMonth: '2036-11', paths: 2000, equityHistory };
  const plain = monteCarlo(base);
  const geared = monteCarlo({ ...base, leverages });
  near(geared.volatility / plain.volatility, 1.4, 0.08);
  near(geared.final.p50 / plain.final.p50, 1, 0.08);
  assert.ok(geared.final.p10 < plain.final.p10 && geared.final.p90 > plain.final.p90);
  // Levier 1 partout : mêmes tirages qu'avant.
  assert.deepEqual(monteCarlo({ ...base, leverages: { pockets: { Monde: 1, Dynamique: 1, 'USA x2': 1 }, current: 1 } }).final, plain.final);
});

test('plafond du PEA : mois où il est plein, puis apports en assurance-vie pour l’impôt de la rente', () => {
  const settings = { ...DEFAULT_SETTINGS, projection: { contributions: [{ until: null, monthly: 1000 }], extraYearly: 0 } };
  const accounts = [{ name: 'PEA', kind: 'PEA', opened: '2020-01-01' }];
  const movements = [{ id: 1, date: '2020-01-02', type: 'versement', envelope: 'PEA', amount: 145000 }];
  const positions = [{ envelope: 'PEA', label: 'Monde', isin: 'FR0000000001', assetClass: 'Actions', scope: 'invest', quantity: 2000, price: 100, priceDate: '2026-12-01' }];
  const ceilings = contributionCeilings({ positions, movements, accounts });
  assert.equal(peaFullMonth(ceilings, settings, '2026-12'), '2027-05'); // 5 000 € restants, cinq versements
  assert.equal(peaFullMonth({}, settings, '2026-12'), null);
  assert.equal(peaFullMonth(ceilings, { ...settings, projection: { contributions: [] } }, '2026-12'), null);

  const months = Array.from({ length: 13 }, (_, i) => (i === 0 ? '2026-12' : `2027-${String(i).padStart(2, '0')}`));
  const curve = { annualReturn: 0, rows: months.map((month, i) => ({ month, contribution: i ? 1000 : 0, theoretical: 200000 + i * 1000, projection: 200000 + i * 1000 })) };
  const p = renteProfile({ positions, movements, accounts, settings, curve, goal: '2027-12', today: '2026-12' });
  assert.equal(p.known, true);
  near(p.gainShare, 1 - (145000 + 12000) / 212000, 1e-9); // versements réels + à venir, pas la courbe prévue
  assert.equal(p.peaFull, '2027-05');
  const mix = Object.fromEntries(p.mix.map((x) => [x.group, x.value]));
  near(mix.PEA, 205000);
  near(mix.AV, 7000);

  // Sans PEA : répartition actuelle, aucun plafond.
  const cto = renteProfile({ positions: positions.map((x) => ({ ...x, envelope: 'CTO' })), movements: movements.map((x) => ({ ...x, envelope: 'CTO' })), accounts: [{ name: 'CTO', kind: 'CTO' }], settings, curve, goal: '2027-12', today: '2026-12' });
  assert.deepEqual([cto.peaFull, cto.peaFirst, cto.mix.map((x) => x.group)], [null, false, ['CTO']]);
});
