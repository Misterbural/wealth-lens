import './people.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  adviceFor, allocation, contributionBySupport, contributionPlan, rebalanceHow, buildCurve, defaultMonteCarlo, equityLines, targetEquityLines, gainShareAt, monteCarlo, toTodayEuros, monthlyLogReturns, monthlyRate, pendingCash, portfolioVolatility, positionValue, realSeries, ruleAlerts, thinSeries,
  renteVerdict, settingsPatch, simulateRente, splitContribution, status, taxGroup, totals, weightedReturn, withdrawalTax, yearlyReview, rebasedCurve, monthEnd,
} from '../src/patrimoine-model.js';
import { openStore, peopleFromEnv } from '../src/patrimoine-store.js';
import { lastClose, marketOpen, parisNow, pricesStale, refreshPrices, runSchedule } from '../src/patrimoine-sync.js';
import { createAppServer } from '../src/server.js';
import { syntheticMsciMonthly } from './helpers/synthetic-datasets.js';

const near = (a, b, tol = 1) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b} (±${tol})`);

// Cas fictif : capital de départ 50 000 € en 12/2022, 1 000 €/mois jusqu'à fin 2026 puis
// 1 200 €, 3 000 €/an de primes, cible 75 % actions / 15 % SCPI / 10 % crypto.
const settings = {
  projection: {
    startMonth: '2022-12', startCapital: 50000,
    contributions: [{ until: '2026-12', monthly: 1000 }, { until: null, monthly: 1200 }],
    extraYearly: 3000,
    returns: { Actions: 7.5, SCPI: 5, Crypto: 8 },
    goalMonth: '2040-06',
  },
  rente: { birthMonth: '1990-06', incomeMonthly: 1200, inflation: 2, withdrawalRate: 3.5, tax: 20, returnNominal: 5, endAge: 90, reserveYears: 2 },
};
const targets = [
  { kind: 'class', name: 'Actions', pct: 75 }, { kind: 'class', name: 'SCPI', pct: 15 }, { kind: 'class', name: 'Crypto', pct: 10 },
  { kind: 'pocket', name: 'ACWI', pct: 60 }, { kind: 'pocket', name: 'Nasdaq-100', pct: 40 },
];
const history = [
  ['2022-12', 50000], ['2023-06', 61500], ['2023-12', 70200], ['2024-12', 98400], ['2025-12', 121300], ['2026-10', 150800],
].map(([month, total]) => ({ month, total }));

test('valeur d’une position : quantité × prix, sinon valeur saisie', () => {
  assert.equal(positionValue({ quantity: 10, price: 5, value: 1 }), 50);
  assert.equal(positionValue({ quantity: null, price: null, value: 123 }), 123);
  assert.equal(positionValue({ quantity: 0, price: 118, value: 0 }), 0);
});

test('allocation : épargne hors cible, poches actions, répartition d’un versement', () => {
  const positions = [
    { assetClass: 'Actions', pocket: 'ACWI', value: 600 },
    { assetClass: 'Actions', pocket: 'Nasdaq-100', value: 200 },
    { assetClass: 'SCPI', pocket: 'SCPI', value: 200 },
    { assetClass: 'Liquidités', scope: 'epargne', value: 500 },
  ];
  assert.deepEqual(totals(positions), { total: 1500, invested: 1000, savings: 500 });
  const cls = allocation(positions, targets, 'class');
  assert.equal(cls.base, 1000);
  const actions = cls.rows.find((r) => r.name === 'Actions');
  assert.equal(actions.pct, 80);
  assert.equal(actions.gap, -50);
  assert.equal(cls.rows.find((r) => r.name === 'Crypto').gap, 100);
  const pockets = allocation(positions, targets, 'pocket');
  assert.equal(pockets.base, 800);
  // 200 € à placer : la poche Nasdaq (cible 40 % de 1 000 = 400) prend tout.
  assert.deepEqual(splitContribution(pockets.rows, 200), [{ name: 'Nasdaq-100', amount: 200 }]);
  const split = splitContribution(pockets.rows, 1200);
  near(split.reduce((s, x) => s + x.amount, 0), 1200, 1e-6);
  near(split.find((x) => x.name === 'ACWI').amount, 600, 1e-6);
});

test('allocation : liquidités long terme dans la partie actions, cible 0 %, masquées sans liquidités', () => {
  const tg = [{ kind: 'pocket', name: 'ACWI', pct: 100 }];
  const positions = [
    { assetClass: 'Actions', pocket: 'ACWI', value: 800 },
    { assetClass: 'Liquidités', envelope: 'CTO', label: 'Liquidités', scope: 'invest', value: 200 },
    { assetClass: 'Liquidités', label: 'Livret A', scope: 'securite', value: 5000 },
  ];
  const pockets = allocation(positions, tg, 'pocket');
  assert.equal(pockets.base, 1000);
  const cash = pockets.rows.find((r) => r.name === 'Liquidités');
  assert.equal(cash.targetPct, 0);
  assert.equal(cash.pct, 20);
  assert.equal(pockets.rows.find((r) => r.name === 'ACWI').pct, 80);
  // Pas d'alerte d'écart pour les liquidités (déjà signalées comme « à investir »).
  assert.ok(!adviceFor({ positions, targets: tg, history: [], todos: [], settings: { driftThreshold: 5 } }).some((a) => a.title.startsWith('Liquidités :')));
  // Le versement ne va jamais sur les liquidités.
  assert.ok(!splitContribution(pockets.rows, 500).some((x) => x.name === 'Liquidités'));
  // Sans liquidités long terme : pas de ligne.
  assert.ok(!allocation(positions.filter((p) => p.scope !== 'invest'), tg, 'pocket').rows.some((r) => r.name === 'Liquidités'));
});

test('allocation : liquidités réservées aux obligations dans la poche obligations, cible 0 %', () => {
  const tg = [{ kind: 'pocket', name: 'ACWI', pct: 100 }, { kind: 'bond', name: 'Moyen terme', pct: 100 }];
  const positions = [
    { assetClass: 'Actions', pocket: 'ACWI', value: 800 },
    { assetClass: 'Liquidités', label: 'Liquidités actions', pocket: 'Actions', scope: 'invest', value: 200 },
    { assetClass: 'Obligations', pocket: 'Obligations moyen terme', value: 700 },
    { assetClass: 'Liquidités', label: 'Liquidités obligations', pocket: 'Obligations', scope: 'invest', value: 300 },
  ];
  const pockets = allocation(positions, tg, 'pocket');
  assert.equal(pockets.base, 1000);
  assert.equal(pockets.rows.find((r) => r.name === 'Liquidités').current, 200);
  const bonds = allocation(positions, tg, 'bond');
  assert.equal(bonds.base, 1000);
  const cash = bonds.rows.find((r) => r.name === 'Liquidités');
  assert.equal(cash.current, 300);
  assert.equal(cash.targetPct, 0);
  assert.equal(bonds.rows.find((r) => r.name === 'Moyen terme').pct, 70);
  assert.ok(!adviceFor({ positions, targets: tg, history: [], todos: [], settings: { driftThreshold: 5 } }).some((a) => a.title.startsWith('Liquidités :')));
  assert.ok(!allocation(positions.slice(0, 3), tg, 'bond').rows.some((r) => r.name === 'Liquidités'));
  // Liquidités avec une durée (« Court terme ») : dans cette durée, jamais dans la partie actions.
  const sleeve = [...positions, { assetClass: 'Liquidités', label: 'Monétaire', pocket: 'Court terme', scope: 'invest', value: 500 }];
  assert.equal(allocation(sleeve, tg, 'pocket').base, 1000);
  assert.equal(allocation(sleeve, tg, 'bond').rows.find((r) => r.name === 'Court terme').current, 500);
});

test('courbe attendue et projection : valeurs de référence', () => {
  near(weightedReturn(settings, targets), 7.175, 1e-9);
  near(monthlyRate(7.175), 0.0057915, 1e-6);
  const c = buildCurve(settings, targets, history);
  assert.equal(c.rows[0].theoretical, 50000);
  near(c.rows.find((r) => r.month === '2023-01').theoretical, 51539.56, 0.05);
  near(c.rows.find((r) => r.month === '2026-10').theoretical, 130882.36, 0.05);
  near(c.rows.find((r) => r.month === '2027-01').contribution, 1450, 0.01);
  near(c.rows.find((r) => r.month === '2026-11').projection, 152923.30, 0.05);
  const st = status(c, '2040-06');
  near(st.goalTheoretical, 731486.55, 0.05);
  near(st.goalProjection, 782833.61, 0.05);
  near(st.gap, 19917.64, 0.05);
});

test('bilan par année : progression attendue depuis le réel de début d’année', () => {
  const review = yearlyReview(buildCurve(settings, targets, history));
  const y2024 = review.find((r) => r.label === '2024');
  near(y2024.expected, 20523.96, 0.05);
  near(y2024.gap, 7676.04, 0.05);
  assert.equal(y2024.verdict, 'Nettement plus vite');
  assert.equal(review.find((r) => r.label === '2025').verdict, 'Un peu plus vite');
  assert.equal(review.at(-1).label, 'Depuis 12/2022');
});

test('simulation de rente', () => {
  const c = buildCurve(settings, targets, history);
  const atGoal = c.rows.find((r) => r.month === '2040-06');
  const r = simulateRente(settings.rente, {
    fiMonth: '2040-06', today: '2026-11', projectionRows: c.rows,
    scenarios: [{ label: 'Courbe', capital: atGoal.theoretical }, { label: 'Réel', capital: atGoal.projection }],
  });
  near(r.grossYearly, 18000, 1e-6);
  near(r.needed, 514285.71, 0.01);
  near(r.realReturn, 2.94, 0.01);
  assert.equal(r.ageAtFi, 50);
  assert.equal(r.reached.month, '2038-06');
  assert.ok(r.scenarios[0].coverage < r.scenarios[1].coverage);
  // Revenu possible = même calcul que la courbe : couvert à 100 % ou plus ⇔ capital non épuisé.
  const opts = { fiMonth: '2040-06', today: '2026-11', projectionRows: c.rows, scenarios: [{ key: 'a', label: 'Courbe', capital: atGoal.theoretical }, { key: 'b', label: 'Réel', capital: atGoal.projection }] };
  for (const key of ['a', 'b']) {
    const s = simulateRente(settings.rente, { ...opts, mainKey: key });
    assert.equal(s.main, key);
    assert.deepEqual(s.scenarios.map((x) => x.key), ['a', 'b']); // ordre inchangé
    const cov = s.scenarios.find((x) => x.key === key).coverage;
    assert.equal(cov >= 1, s.depletedAge === null);
    // Au revenu possible exact, le capital tient jusqu'au bout et finit vers 0.
    const exact = simulateRente({ ...settings.rente, incomeMonthly: settings.rente.incomeMonthly * cov * 0.999 }, { ...opts, mainKey: key });
    assert.equal(exact.depletedAge, null);
    assert.ok(exact.endRatio < 0.05);
  }
  near(simulateRente(settings.rente, { ...opts, scenarios: [{ key: 'x', label: 'x', capital: r.lastingCapital * (1 + 0.02) ** 13.5833 }] }).scenarios[0].coverage, 1, 0.01);
  // Rendement sous l'inflation (rendement réel négatif) : le capital nécessaire tient vraiment
  // jusqu'au bout (avant, la recherche plafonnait à n années de besoin, qui ne suffisent plus).
  const negative = { ...settings.rente, returnNominal: 1, reserveReturn: 1, inflation: 3 };
  const neg = simulateRente(negative, opts);
  assert.ok(neg.lastingCapital > neg.grossYearly * (neg.table.length + 1));
  const atNeed = simulateRente(negative, { ...opts, scenarios: [{ key: 'n', label: 'n', capital: neg.lastingCapital * 1.001 * (1 + 0.03) ** neg.years }] });
  assert.equal(atNeed.depletedAge, null);
  assert.equal(r.table[0].age, 50);
  assert.equal(r.table.at(-1).age, 89);
  assert.equal(r.depletedAge, null);
  // Retrait trop élevé : capital épuisé.
  const poor = simulateRente({ ...settings.rente, incomeMonthly: 6000 }, { fiMonth: '2040-06', today: '2026-11', scenarios: [{ label: 'x', capital: 500000 }] });
  assert.ok(poor.depletedAge !== null);
  assert.equal(poor.status, 'echec');
  assert.equal(renteVerdict(poor).level, 'bad');
  assert.equal(poor.points.at(-1).capital, 0);
});

test('rente : courbe en début d’année, réserve et trois verdicts', () => {
  const base = { birthMonth: '1990-06', incomeMonthly: 2000, tax: 0, inflation: 2, returnNominal: 5, endAge: 105, reserveYears: 0 };
  const run = (r, capital) => simulateRente({ ...base, ...r }, { fiMonth: '2040-06', today: '2040-06', taxRate: 0, scenarios: [{ label: 'x', capital }] });
  // Courbe : premier point = capital de départ, dernier = capital final à l'âge de fin.
  const a = run({ withdrawalRate: 3 }, 800000);
  assert.equal(a.points[0].capital, 800000);
  assert.equal(a.points[0].age, 50);
  assert.equal(a.points.at(-1).age, 105);
  near(a.points.at(-1).capital, a.endCapital, 1e-6);
  // 5 % − 2 % d'inflation = 2,94 % réels ; retrait en début d'année : stable jusqu'à 2,86 %.
  // À 3 % (retrait fixe en euros), l'écart se cumule sur 55 ans : il reste 80 %.
  near(a.stableRate, 2.857, 0.01);
  near(a.endRatio, 0.804, 0.005);
  assert.equal(a.status, 'baisse');
  assert.equal(run({ withdrawalRate: 2.8 }, 24000 / 0.028).status, 'durable');
  // Retrait égal au taux stable : capital constant.
  const flat = run({ withdrawalRate: 1 }, (24000 / a.stableRate) * 100);
  near(flat.endRatio, 1, 1e-9);
  assert.equal(renteVerdict(a).level, 'warn');
  assert.ok(a.endCapital > 0);
  // Réserve à 3 % : rendement moyen plus bas, capital final plus faible.
  const withReserve = run({ withdrawalRate: 3, reserveYears: 4, reserveReturn: 3 }, 800000);
  assert.ok(withReserve.endCapital < a.endCapital);
  near(withReserve.table[0].reserve, 96000, 1e-6);
  assert.ok(withReserve.blendedRealReturn < a.blendedRealReturn);
});

test('rente : startAge unifié avec la courbe quand ageAtFi est fractionnaire (ex. 44,75 → 45 ans)', () => {
  const r = simulateRente(
    { birthMonth: '1994-03', incomeMonthly: 2000, inflation: 2, withdrawalRate: 3.5, tax: 20, returnNominal: 5, endAge: 95, reserveYears: 2 },
    { fiMonth: '2038-12', today: '2026-11', scenarios: [{ key: 'p', label: 'Projection', capital: 1_160_000 }] },
  );
  near(r.ageAtFi, 44.75, 1e-6);
  assert.equal(r.startAge, 45);
  assert.equal(r.table[0].age, r.startAge);
  assert.equal(r.points[0].age, r.startAge);

  // Sans birthMonth : ageAtFi et startAge valent null.
  const noBirth = simulateRente(
    { birthMonth: null, incomeMonthly: 2000, inflation: 2, withdrawalRate: 3.5, tax: 20, returnNominal: 5, endAge: 95, reserveYears: 2 },
    { fiMonth: '2038-12', today: '2026-11', scenarios: [{ key: 'p', label: 'Projection', capital: 1_160_000 }] },
  );
  assert.equal(noBirth.ageAtFi, null);
  assert.equal(noBirth.startAge, null);
});

test('réglages : seules les valeurs changées partent au serveur', () => {
  const before = { rente: { inflation: 2, endAge: 90 }, alerts: { drift: 5 }, projection: { contributions: [{ monthly: 1 }] } };
  assert.equal(settingsPatch(before, structuredClone(before)), null);
  const after = structuredClone(before);
  after.alerts.drift = 7;
  after.projection.contributions[0].monthly = 2;
  assert.deepEqual(settingsPatch(before, after), { alerts: { drift: 7 }, projection: { contributions: [{ monthly: 2 }] } });
});

test('portefeuille actions : montants par indice, levier et lignes sans indice', () => {
  const { lines, unmapped } = equityLines([
    { assetClass: 'Actions', indexKey: 'msci_acwi', value: 100 },
    { assetClass: 'Actions', indexKey: 'msci_acwi', quantity: 2, price: 50 },
    { assetClass: 'Actions', indexKey: 'msci_world', value: 100, leverage: 2 },
    { assetClass: 'Actions', value: 30 },
    { assetClass: 'SCPI', indexKey: 'msci_acwi', value: 999 },
  ]);
  assert.deepEqual(lines, [{ key: 'msci_acwi', value: 200 }, { key: 'msci_world', value: 200 }]);
  assert.equal(unmapped, 30);
});

test('portefeuille actions cible : capital constant, levier, proportions dans une poche', () => {
  const positions = [
    { assetClass: 'Actions', pocket: 'ACWI', indexKey: 'msci_acwi', value: 300 },
    { assetClass: 'Actions', pocket: 'ACWI', indexKey: 'msci_acwi', value: 100 },
    { assetClass: 'Actions', pocket: 'Europe', indexKey: 'small', value: 150 },
    { assetClass: 'Actions', pocket: 'Europe', indexKey: 'mid', value: 50 },
    { assetClass: 'Actions', pocket: 'World x2', indexKey: 'msci_world', value: 0, leverage: 2 },
    { assetClass: 'Actions', pocket: 'Ancienne', indexKey: 'quality', value: 200 },
    { assetClass: 'Actions', pocket: 'Vide', indexKey: 'a', value: 0 },
    { assetClass: 'Actions', pocket: 'Vide', indexKey: 'b', value: 0 },
    { assetClass: 'SCPI', pocket: 'ACWI', indexKey: 'msci_acwi', value: 999 },
  ];
  const targets = [
    { kind: 'class', name: 'Actions', pct: 80 },
    { kind: 'pocket', name: 'ACWI', pct: 40 },
    { kind: 'pocket', name: 'Europe', pct: 20 },
    { kind: 'pocket', name: 'World x2', pct: 15 },
    { kind: 'pocket', name: 'Vide', pct: 10 },
    { kind: 'pocket', name: 'Ancienne', pct: 0 },
    { kind: 'pocket', name: 'Sans ligne', pct: 15 },
  ];
  const r = targetEquityLines(positions, targets);
  assert.equal(r.capital, 800);
  assert.deepEqual(r.unmapped, ['Sans ligne']);
  const v = Object.fromEntries(r.lines.map((l) => [l.key, Math.round(l.value * 100) / 100]));
  // Poches reliées : 85 % ramenés à 100 %.
  assert.equal(v.msci_acwi, Math.round(((800 * 40) / 85) * 100) / 100);
  assert.equal(v.small, Math.round(((800 * 20 * 0.75) / 85) * 100) / 100);
  assert.equal(v.mid, Math.round(((800 * 20 * 0.25) / 85) * 100) / 100);
  assert.equal(v.msci_world, Math.round(((800 * 15 * 2) / 85) * 100) / 100);
  assert.equal(v.a, v.b);
  assert.equal(v.quality, undefined);
  assert.ok(Math.abs(r.exposure - 800 * (1 + 15 / 85)) < 1e-9);
});

test('targetEquityLines : indice et levier cibles définis sur la poche', () => {
  const positions = [
    // Poche Monde en transition (World + ACWI), cible purement ACWI.
    { assetClass: 'Actions', pocket: 'Monde', indexKey: 'msci_world', value: 600 },
    { assetClass: 'Actions', pocket: 'Monde', indexKey: 'msci_acwi', value: 200 },
    // Poche USA x2 vide ou sans levier détenu, cible MSCI USA ×2.
    { assetClass: 'Actions', pocket: 'USA x2', indexKey: 'msci_usa', value: 100, leverage: 1 },
    // Poche avec levier hérité des lignes (levier cible auto) mais indice imposé.
    { assetClass: 'Actions', pocket: 'AutoLev', indexKey: 'msci_world', value: 100, leverage: 2 },
  ];
  const targets = [
    { kind: 'pocket', name: 'Monde', pct: 50, indexKey: 'msci_acwi' },
    { kind: 'pocket', name: 'USA x2', pct: 20, indexKey: 'msci_usa', leverage: 2 },
    { kind: 'pocket', name: 'AutoLev', pct: 10, indexKey: 'msci_acwi', leverage: null },
    // Poche vide (aucune ligne détenue) mais avec indice + levier cibles : bien incluse.
    { kind: 'pocket', name: 'Émergents', pct: 20, indexKey: 'msci_em', leverage: 1 },
  ];
  const r = targetEquityLines(positions, targets);
  assert.equal(r.capital, 1000);
  assert.deepEqual(r.unmapped, []);
  const v = Object.fromEntries(r.lines.map((l) => [l.key, Math.round(l.value * 100) / 100]));
  // Monde : 500 € (×1) + AutoLev : 100 € × 2 = 200 € → 700 € sur msci_acwi, 0 sur msci_world.
  assert.equal(v.msci_acwi, 700);
  assert.equal(v.msci_world, undefined);
  // USA x2 : 200 € × 2 = 400 € sur msci_usa.
  assert.equal(v.msci_usa, 400);
  // Émergents (poche vide) : 200 € × 1 = 200 € sur msci_em.
  assert.equal(v.msci_em, 200);
  assert.equal(r.exposure, 1300);

  // Levier cible explicite ×1 qui remplace un ETF ×2 détenu, et levier sans indice imposé.
  const r2 = targetEquityLines(
    [{ assetClass: 'Actions', pocket: 'P1', indexKey: 'msci_usa', value: 100, leverage: 2 }],
    [{ kind: 'pocket', name: 'P1', pct: 100, indexKey: 'msci_usa', leverage: 1 }],
  );
  assert.deepEqual(r2.lines, [{ key: 'msci_usa', value: 100 }]);
  const r3 = targetEquityLines(
    [
      { assetClass: 'Actions', pocket: 'Mix', indexKey: 'a', value: 300, leverage: 1 },
      { assetClass: 'Actions', pocket: 'Mix', indexKey: 'b', value: 100, leverage: 1 },
    ],
    [{ kind: 'pocket', name: 'Mix', pct: 100, leverage: 2 }],
  );
  assert.deepEqual(Object.fromEntries(r3.lines.map((l) => [l.key, l.value])), { a: 600, b: 200 });
});

test('base : patrimoines indépendants, validation, relevé du mois, export / import', async () => {
  const store = await openStore(':memory:');
  assert.deepEqual(store.people().map((p) => p.id), ['alice', 'bob']);
  store.write('alice', 'positions', [{ label: 'ETF', assetClass: 'Actions', quantity: 10, price: 100 }, { label: 'Livret', assetClass: 'Liquidités', scope: 'epargne', value: 500 }]);
  store.write('alice', 'todos', [{ text: 'Acheter', amount: 1000 }]);
  assert.equal(store.read('bob').positions.length, 0);
  // Compte courant compté comme épargne : gardé à l'écriture, ignoré hors liquidités.
  store.write('bob', 'positions', [{ label: 'Compte pro', assetClass: 'Liquidités', value: 100, asSavings: true }, { label: 'ETF', assetClass: 'Actions', value: 1, asSavings: true }]);
  assert.deepEqual(store.read('bob').positions.map((p) => p.asSavings), [true, false]);
  store.write('bob', 'positions', []);
  assert.equal(store.read('alice').todos[0].done, false);
  assert.throws(() => store.write('alice', 'targets', [{ kind: 'class', name: 'Actions', pct: 150 }]), /between 0 and 100/i);
  assert.throws(() => store.write('alice', 'history', [{ month: '2026-13', total: 1 }]), /invalid month/i);
  assert.throws(() => store.write('alice', 'nope', []), /unknown collection|collection inconnue/i);
  assert.throws(() => store.read('inconnu'), /unknown/i);
  const after = store.snapshot('alice', '2026-11');
  assert.deepEqual(after.history.map((h) => [h.month, h.total, h.invested]), [['2026-11', 1500, 1000]]);
  store.write('alice', 'settings', { projection: { goalMonth: '2040-06' } });
  assert.equal(store.read('alice').settings.projection.goalMonth, '2040-06');
  assert.equal(store.read('alice').settings.rente.withdrawalRate, 3.5); // valeurs par défaut conservées
  // Patch : une page ancienne qui change un autre réglage ne remet pas l'ancienne rente.
  store.write('alice', 'settings', { rente: { endAge: 100 } });
  store.write('alice', 'settings-patch', { alerts: { drift: 8 } });
  assert.equal(store.read('alice').settings.rente.endAge, 100);
  assert.equal(store.read('alice').settings.alerts.drift, 8);
  const dump = store.exportAll();
  const other = await openStore(':memory:');
  other.importAll(dump);
  assert.deepEqual(other.read('alice').positions.map((p) => p.label), ['ETF', 'Livret']);
  assert.equal(other.read('alice').history[0].total, 1500);
  // Un import invalide ne modifie rien.
  assert.throws(() => other.importAll({ people: { alice: { positions: [{ label: '' }] } } }));
  assert.equal(other.read('alice').positions.length, 2);
  store.close();
  other.close();
});

function request(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('API patrimoine : page, lecture, écriture, relevé, export', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-'));
  const fetchQuotes = async (ps) => ps.map((p, index) => ({ index, symbol: 'X.PA', price: 42, date: '2026-11-02' }));
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), fetchQuotes });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    assert.equal((await request(port, 'GET', '/patrimoine')).status, 200);
    assert.equal((await request(port, 'GET', '/patrimoine-model.js')).status, 200);
    assert.equal(JSON.parse((await request(port, 'GET', '/api/patrimoine')).body).people.length, 2);
    const w = await request(port, 'POST', '/api/patrimoine/bob/positions', { value: [{ label: 'PEA', assetClass: 'Actions', value: 1000 }] });
    assert.equal(w.status, 200);
    const snap = JSON.parse((await request(port, 'POST', '/api/patrimoine/bob/snapshot', { month: '2026-11' })).body);
    assert.equal(snap.history[0].total, 1000);
    assert.equal(JSON.parse((await request(port, 'GET', '/api/patrimoine/alice')).body).positions.length, 0);
    const bad = await request(port, 'POST', '/api/patrimoine/bob/targets', { value: [{ kind: 'x', name: 'a', pct: 1 }] });
    assert.equal(bad.status, 400);
    const dump = JSON.parse((await request(port, 'GET', '/api/patrimoine-export')).body);
    assert.equal(dump.people.bob.positions[0].label, 'PEA');
    await request(port, 'POST', '/api/patrimoine/bob/positions', { value: [{ label: 'ETF', isin: 'FR0011871110', assetClass: 'Actions', quantity: 3, price: 10 }] });
    const q = JSON.parse((await request(port, 'POST', '/api/patrimoine/bob/refresh-prices', {})).body);
    assert.equal(q.updated, 1);
    assert.equal(q.data.positions[0].price, 42);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('règles d’allocation : alerte quand une poche sort de ses seuils', () => {
  const positions = [
    { label: 'ACWI', assetClass: 'Actions', pocket: 'ACWI', value: 8000 },
    { label: 'World x2', assetClass: 'Actions', pocket: 'World x2', value: 2000 },
  ];
  const t = [
    { kind: 'pocket', name: 'ACWI', pct: 90 },
    { kind: 'pocket', name: 'World x2', pct: 10, min: 4, max: 14 },
  ];
  const alerts = ruleAlerts(positions, t);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].name, 'World x2');
  assert.equal(alerts[0].side, 'max');
  near(alerts[0].gap, -1000);
  const advice = adviceFor({ positions, targets: t, history: [], todos: [], settings: {}, today: '2026-11' });
  assert.equal(advice[0].level, 'alert');
  assert.match(advice[0].title, /au-dessus de 14 %/);
  // Une poche bornée ne déclenche pas en plus l’alerte d’écart générique.
  assert.equal(advice.filter((a) => a.title.startsWith('World x2')).length, 1);
  positions[1].value = 1200; // 1 200 / 9 200 = 13 % : dans la fourchette
  assert.equal(ruleAlerts(positions, t).length, 0);
});

test('versement mensuel : tout sur la ligne du PEA la plus en retard, levier 15 % (8–21 %)', () => {
  const positions = [
    { label: 'Amundi Nasdaq-100', envelope: 'PEA', assetClass: 'Actions', pocket: 'Nasdaq-100', value: 37000 },
    { label: 'Amundi MSCI ACWI', envelope: 'PEA', assetClass: 'Actions', pocket: 'ACWI', value: 24000 },
    { label: 'Amundi Nasdaq-100 Daily 2x', envelope: 'PEA', assetClass: 'Actions', pocket: 'World x2', value: 0 },
    { label: 'FCPE ACWI', envelope: 'PEE', assetClass: 'Actions', pocket: 'ACWI', value: 72000 },
    { label: 'Momentum', envelope: 'Assurance-vie', assetClass: 'Actions', pocket: 'World Momentum', value: 0 },
  ];
  const t = [
    { kind: 'pocket', name: 'ACWI', pct: 55 },
    { kind: 'pocket', name: 'Nasdaq-100', pct: 15 },
    { kind: 'pocket', name: 'World Momentum', pct: 15 },
    { kind: 'pocket', name: 'World x2', pct: 15, min: 8, max: 21 },
  ];
  // World Momentum est plus en retard mais hors PEA : le versement va au World x2.
  const plan = contributionPlan(positions, t, { amount: 1500, envelope: 'PEA', mode: 'single' });
  assert.deepEqual(plan, [{ name: 'World x2', amount: 1500, lines: ['Amundi Nasdaq-100 Daily 2x'] }]);
  // Sans enveloppe imposée : la poche la plus en retard, où qu'elle soit, avec son enveloppe.
  assert.deepEqual(contributionPlan(positions, t, { amount: 1500, mode: 'single' }), [{ name: 'World Momentum', amount: 1500, lines: ['Momentum · Assurance-vie'] }]);
  const all = adviceFor({ positions, targets: t, history: [], todos: [], settings: { contribution: { envelope: '', mode: 'single', amount: 1500 } }, today: '2026-11' });
  assert.match(all.find((a) => a.title === 'Prochain apport actions').text, /^Poche la plus en retard : World Momentum \(Momentum · Assurance-vie\)/);
  // Sans enveloppe choisie, l'apport va à la poche : le texte ne parle pas d'une ligne.
  assert.doesNotMatch(all.find((a) => a.title === 'Prochain apport actions').text, /entièrement sur cette ligne/);
  const split = contributionPlan(positions, t, { amount: 1500, envelope: 'PEA', mode: 'split' });
  near(split.reduce((s, x) => s + x.amount, 0), 1500, 1e-6);
  assert.ok(split.every((x) => x.name !== 'World Momentum'));
  const advice = adviceFor({ positions, targets: t, history: [], todos: [], settings: { contribution: { envelope: 'PEA', mode: 'single', amount: 1500 } }, today: '2026-11' });
  assert.match(advice.find((a) => a.title === 'Prochain apport actions').text, /PEA la plus en retard : World x2 \(Amundi Nasdaq-100 Daily 2x\).*1\s500 €/);
  // Sous 8 % : alerte et retour à 15 % par arbitrage dans le PEA, sans impôt.
  const [alert] = ruleAlerts(positions, t);
  assert.equal(alert.name, 'World x2');
  assert.equal(alert.side, 'min');
  assert.match(rebalanceHow(alert), /^acheter pour environ .* dans le PEA, sans impôt$/);
  // Dans la fourchette (12 000 sur 145 000 = 8,3 %) : aucune alerte, rien à vendre.
  positions[2].value = 12000;
  assert.equal(ruleAlerts(positions, t).length, 0);
});

test('Monte-Carlo : seuil de rente et montants dans la même unité (euros courants ou d’aujourd’hui)', () => {
  const base = { settings, targets, startMonth: '2026-11', startCapital: 150000, endMonth: '2040-06', paths: 800, threshold: 605000, thresholdGrowth: 2 };
  const r = monteCarlo(base);
  const years = 163 / 12;
  // Seuil en euros d'aujourd'hui indexé sur l'inflation jusqu'à l'objectif.
  near(r.goal, 605000 * 1.02 ** years, 1e-6);
  near(r.rows[0].needed, 605000, 1e-6);
  near(r.rows.at(-1).needed, r.goal, 1e-6);
  // La probabilité est cohérente avec les centiles affichés.
  if (r.goal <= r.final.p25) assert.ok(r.probability >= 0.75);
  if (r.goal >= r.final.p50) assert.ok(r.probability <= 0.5);
  assert.ok(r.belowContributed >= 0 && r.belowContributed < 0.5);
  assert.equal(r.final.contributed, r.rows.at(-1).contributed);
  // En euros d'aujourd'hui : tout est divisé par la même inflation, le seuil redevient 605 000, la probabilité ne change pas.
  const t = toTodayEuros(r, '2026-11');
  near(t.goal, 605000, 1e-6);
  near(t.rows.at(-1).needed, 605000, 1e-6);
  near(t.final.p50, r.final.p50 / 1.02 ** years, 1e-6);
  near(t.final.contributed, r.final.contributed / 1.02 ** years, 1e-6);
  near(t.deflate('2040-06', r.final.p25), t.final.p25, 1e-6);
  assert.equal(t.probability, r.probability);
  assert.equal(t.belowContributed, r.belowContributed);
  assert.equal(t.unit, 'aujourdhui');
  assert.equal(toTodayEuros(t, '2026-11'), t);
  // Sans rente paramétrée : pas de seuil.
  const none = monteCarlo({ ...base, threshold: null });
  assert.equal(none.goal, null);
  assert.equal(none.probability, null);
  assert.equal(none.rows[0].needed, null);
});

test('Monte-Carlo : reproductible, sans volatilité = courbe attendue', () => {
  const base = { settings, targets, startMonth: '2026-11', startCapital: 150000, endMonth: '2040-06', paths: 500 };
  const a = monteCarlo({ ...base, threshold: 857143, thresholdGrowth: 2 });
  const b = monteCarlo({ ...base, threshold: 857143, thresholdGrowth: 2 });
  assert.deepEqual(a.final, b.final);
  assert.ok(a.final.p10 < a.final.p50 && a.final.p50 < a.final.p90);
  assert.ok(a.probability > 0 && a.probability < 1);
  assert.ok(a.rows.at(-1).contributed > 150000);
  near(portfolioVolatility(settings, targets), a.volatility, 1e-9);
  const calm = { ...settings, monteCarlo: { volatility: { Actions: 0, SCPI: 0, Crypto: 0 } } };
  const flat = monteCarlo({ ...base, settings: calm, paths: 100 });
  // Rendement certain : chaque tirage suit la courbe déterministe.
  const r = monthlyRate(weightedReturn(settings, targets));
  let v = 150000;
  for (let m = 1; m <= 163; m++) v = v * (1 + r) + (m <= 1 ? 1000 : 1200) + 3000 / 12;
  near(flat.final.p10, flat.final.p90, 1e-6);
  near(flat.final.p50, v, 1);
});

test('fiscalité des retraits : PEA, assurance-vie avec abattement, CTO, SCPI', () => {
  assert.equal(taxGroup({ envelope: 'PEA-PME', assetClass: 'Actions' }), 'PEA');
  assert.equal(taxGroup({ envelope: 'Assurance-vie Exemple', assetClass: 'Actions' }), 'AV');
  assert.equal(taxGroup({ envelope: 'Assurance-vie Horizon', assetClass: 'SCPI' }), 'AV');
  assert.equal(taxGroup({ envelope: 'Direct', assetClass: 'SCPI' }), 'SCPI');
  assert.equal(taxGroup({ envelope: 'Ledger', assetClass: 'Crypto' }), 'CTO');
  // PEA seul, moitié de gains : 18,6 % × 50 % = 9,3 % du retrait.
  const pea = withdrawalTax({ mix: [{ group: 'PEA', value: 1 }], gainShare: 0.5, netYearly: 24000 });
  near(pea.rate, 9.3, 0.01);
  near(pea.gross - pea.tax, 24000, 0.05);
  // Assurance-vie : 7,5 % seulement sur les gains au-delà de 4 600 €.
  const av = withdrawalTax({ mix: [{ group: 'AV', value: 1 }], gainShare: 0.5, netYearly: 24000, avAllowance: 4600 });
  const gains = av.gross * 0.5;
  near(av.tax, gains * 0.172 + (gains - 4600) * 0.075, 0.05);
  const couple = withdrawalTax({ mix: [{ group: 'AV', value: 1 }], gainShare: 0.5, netYearly: 24000, avAllowance: 9200 });
  assert.ok(couple.rate < av.rate);
  const scpi = withdrawalTax({ mix: [{ group: 'SCPI', value: 1 }], gainShare: 0, netYearly: 8000, scpiTax: 20 });
  near(scpi.rate, 20, 0.01);
  const mix = withdrawalTax({ mix: [{ group: 'PEA', value: 3 }, { group: 'CTO', value: 1 }], gainShare: 1, netYearly: 10000 });
  near(mix.rate, 0.75 * 18.6 + 0.25 * 31.4, 0.01);
  // Part de gains tirée de la courbe : entre 0 et 1, plus forte à long terme.
  const curve = buildCurve(settings, targets, history, '2040-06');
  const g = gainShareAt(curve, '2040-06');
  assert.ok(g > gainShareAt(curve, '2030-01') && g < 1);
  // Taux effectif transmis à la simulation de rente.
  const sim = simulateRente(settings.rente, { fiMonth: '2040-06', today: '2026-11', scenarios: [], taxRate: 10 });
  near(sim.grossYearly, 14400 / 0.9, 0.01);
});

test('courbe datée : points datés prioritaires sur le relevé du même mois', () => {
  const s = realSeries(
    [{ month: '2026-09', total: 100 }, { month: '2026-10', total: 200 }],
    [{ date: '2026-10-05', total: 190 }, { date: '2026-10-30', total: 210 }],
  );
  assert.deepEqual(s, [{ date: '2026-09-30', total: 100 }, { date: '2026-10-05', total: 190 }, { date: '2026-10-30', total: 210 }]);
});

test('courbe datée allégée : quotidienne sur une période courte, hebdomadaire puis mensuelle au-delà', () => {
  const day = 86400000;
  const start = Date.UTC(2023, 0, 2); // lundi
  const pts = Array.from({ length: 1000 }, (_, i) => ({ x: start + i * day, y: i }));
  // Peu de points dans la période : tout est gardé.
  assert.equal(thinSeries(pts, { min: start + 900 * day, max: start + 999 * day }), pts);
  // Toute la période : le dernier point de chaque semaine (dimanche), premier et dernier gardés.
  const weekly = thinSeries(pts, { maxPoints: 500 });
  assert.equal(weekly.length, 144);
  assert.equal(weekly[0], pts[0]);
  assert.equal(weekly[1], pts[6]);
  assert.equal(weekly.at(-1), pts[999]);
  // Trop de semaines : un point par mois (fin de mois).
  const monthly = thinSeries(pts, { maxPoints: 100 });
  assert.equal(monthly.length, 34);
  assert.equal(new Date(monthly[1].x).toISOString().slice(0, 10), '2023-01-31');
  // Les points hors période restent (marge d'affichage).
  const part = thinSeries(pts, { min: start + 10 * day, max: start + 999 * day, maxPoints: 500 });
  assert.deepEqual(part.slice(0, 11), pts.slice(0, 11));
});

test('base : migration, seuils, cotation, points datés et relevé mensuel automatique', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-'));
  const file = path.join(dir, 'old.db');
  // Base créée par la première version (sans les nouvelles colonnes).
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE positions (id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
    envelope TEXT, label TEXT NOT NULL, isin TEXT, pocket TEXT, asset_class TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'invest',
    quantity REAL, price REAL, value REAL, index_key TEXT, leverage REAL, comment TEXT);
    CREATE TABLE targets (person TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, pct REAL NOT NULL, comment TEXT, sort INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (person, kind, name));
    INSERT INTO positions (person, label, asset_class, quantity, price) VALUES ('alice', 'ETF', 'Actions', 10, 100);`);
  old.close();
  const store = await openStore(file);
  try {
    assert.equal(store.read('alice').positions[0].label, 'ETF');
    store.write('alice', 'targets', [
      { kind: 'pocket', name: 'World x2', pct: 10, min: 4, max: 14, indexKey: 'msci_usa', leverage: 2 },
      { kind: 'class', name: 'Actions', pct: 80, indexKey: 'msci_acwi', leverage: 2 },
    ]);
    assert.deepEqual(
      store.read('alice').targets.map((t) => [t.kind, t.min, t.max, t.indexKey, t.leverage]),
      [['class', null, null, null, null], ['pocket', 4, 14, 'msci_usa', 2]],
    );
    assert.throws(() => store.write('alice', 'targets', [{ kind: 'pocket', name: 'X', pct: 10, min: 20, max: 14 }]), /min threshold/i);
    assert.throws(() => store.write('alice', 'targets', [{ kind: 'pocket', name: 'X', pct: 10, leverage: 0 }]), /leverage/i);
    assert.throws(() => store.write('alice', 'targets', [{ kind: 'pocket', name: 'X', pct: 10, leverage: 12 }]), /leverage/i);
    store.write('alice', 'positions', [{ label: 'ETF', assetClass: 'Actions', quantity: 10, price: 100, quoteSymbol: 'PUST.PA', priceDate: '2026-11-02' }]);
    assert.equal(store.read('alice').positions[0].quoteSymbol, 'PUST.PA');
    store.recordPoint('alice', '2026-10-15', 'auto');
    store.write('alice', 'positions', [{ label: 'ETF', assetClass: 'Actions', quantity: 10, price: 110 }], null, { quotes: true });
    store.recordPoint('alice', '2026-10-29', 'auto');
    assert.equal(store.closeMonth('alice', '2026-10'), true);
    assert.equal(store.closeMonth('alice', '2026-10'), false); // déjà fait
    assert.deepEqual(store.read('alice').history.map((h) => [h.month, h.total]), [['2026-10', 1100]]);
    assert.throws(() => store.write('alice', 'points', [{ date: '2026-02-30x', total: 1 }]), /invalid date/i);
    const dump = store.exportAll();
    assert.equal(dump.people.alice.points.length, 2);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mise à jour des cours : une saisie faite pendant la requête n’est pas écrasée', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [
    { envelope: 'PEA', label: 'ACWI', isin: 'FR0000000003', assetClass: 'Actions', quantity: 4200, price: 5.1 },
    { envelope: 'PEA', label: 'World 2x', isin: 'FR0010342592', assetClass: 'Actions', quantity: 0, price: null, value: 0 },
  ]);
  // Pendant que les cours arrivent, la page enregistre l'achat : ACWI vendu en partie, World x2 acheté.
  const fetchQuotes = async (ps) => {
    store.write('alice', 'positions', [
      { envelope: 'PEA', label: 'ACWI', isin: 'FR0000000003', assetClass: 'Actions', quantity: 3000, price: 5.1 },
      { envelope: 'PEA', label: 'World 2x', isin: 'FR0010342592', assetClass: 'Actions', quantity: 400, price: 50 },
    ]);
    return ps.map((p, index) => ({ index, symbol: 'X.PA', price: 5.2, date: '2026-11-05' }));
  };
  const r = await refreshPrices(store, 'alice', { fetchQuotes, now: new Date('2026-11-05T09:00:00Z') });
  assert.equal(r.updated, 1);
  const ps = store.read('alice').positions;
  assert.deepEqual(ps.map((p) => [p.quantity, p.price]), [[3000, 5.2], [400, 50]]);
});

test('mise à jour automatique : cours et point chaque jour de bourse, relevé de fin de mois', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [
    { label: 'ETF', isin: 'FR0011871110', assetClass: 'Actions', quantity: 10, price: 100 },
    { label: 'Bitcoin', assetClass: 'Crypto', quantity: 0.5, price: 60000 },
    { label: 'Fonds', isin: 'LU0000000000', assetClass: 'Actions', quantity: 2, price: 50, quoteSymbol: 'manuel' },
    { label: 'PEE', assetClass: 'Actions', value: 1000 },
  ]);
  let calls = 0;
  const fetchQuotes = async (ps) => {
    calls++;
    return ps.map((p, index) => (p.assetClass === 'Crypto' ? { index, symbol: 'coingecko:bitcoin', error: 'HTTP 429' } : { index, symbol: 'PUST.PA', price: 120, date: '2026-11-02' }));
  };
  const r = await refreshPrices(store, 'alice', { fetchQuotes, now: new Date('2026-11-02T10:00:00Z') });
  assert.equal(r.updated, 1);
  assert.deepEqual(r.failed.map((f) => f.label), ['Bitcoin']);
  const ps = store.read('alice').positions;
  assert.deepEqual([ps[0].price, ps[0].quoteSymbol, ps[0].priceDate], [120, 'PUST.PA', '2026-11-02']);
  assert.equal(ps[2].price, 50); // « manuel » : jamais mis à jour
  assert.equal(store.read('alice').pricesAt, '2026-11-02T10:00:00.000Z');

  assert.deepEqual(parisNow(new Date('2026-11-30T18:30:00Z')), {
    date: '2026-11-30', time: '19:30', local: '2026-11-30 19:30', month: '2026-11', weekday: 1, lastDayOfMonth: true,
  });
  // Mardi soir : cours de clôture puis point. Une seule fois.
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-03T19:00:00Z'), fetchQuotes }), ['alice: cours (1)', 'alice: point 2026-11-03']);
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-03T19:30:00Z'), fetchQuotes }), []);
  // Samedi (pas fin de mois) : ni cours ni point.
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-07T19:00:00Z'), fetchQuotes }), []);
  // Jours choisis (PATRIMOINE_SNAPSHOT_DAYS) : le mercredi n'est plus retenu.
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-04T19:00:00Z'), fetchQuotes, days: [1, 4] }), ['alice: cours (1)']);
  // Lundi avant la clôture : rien. Lundi après : cours puis point, une seule fois.
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-09T15:00:00Z'), fetchQuotes }), []);
  const done = await runSchedule(store, { now: new Date('2026-11-09T16:56:00Z'), fetchQuotes });
  assert.deepEqual(done, ['alice: cours (1)', 'alice: point 2026-11-09']); // Bob n'a pas de positions
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-09T20:00:00Z'), fetchQuotes }), []);
  // Cours injoignables le jeudi : point repoussé, puis enregistré quand même à 19 h.
  const down = async () => {
    throw new Error('réseau');
  };
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-12T17:00:00Z'), fetchQuotes: down }), []);
  assert.deepEqual(await runSchedule(store, { now: new Date('2026-11-12T18:10:00Z'), fetchQuotes: down }), ['alice: point 2026-11-12']);
  // Dernier jour du mois : cours, point et relevé mensuel.
  const end = await runSchedule(store, { now: new Date('2026-11-30T18:30:00Z'), fetchQuotes });
  assert.deepEqual(end, ['alice: cours (1)', 'alice: point 2026-11-30', 'alice: relevé 2026-11']);
  const data = store.read('alice');
  assert.equal(data.history.at(-1).month, '2026-11');
  assert.equal(data.history.at(-1).total, totals(data.positions).total);
  assert.equal(calls, 5);
  store.close();
});

test('cache des cours : 10 minutes en bourse, jusqu’à la réouverture sinon', () => {
  const at = (iso) => new Date(iso);
  assert.equal(marketOpen(at('2026-11-04T10:00:00Z')), true); // mercredi 11 h
  assert.equal(marketOpen(at('2026-11-04T16:40:00Z')), true); // 17 h 40 : clôture pas encore publiée (différé)
  assert.equal(marketOpen(at('2026-11-04T16:56:00Z')), false); // 17 h 56
  assert.equal(marketOpen(at('2026-11-07T10:00:00Z')), false); // samedi
  assert.equal(lastClose(at('2026-11-04T10:00:00Z')), '2026-11-03 17:55');
  assert.equal(lastClose(at('2026-11-09T07:00:00Z')), '2026-11-06 17:55'); // lundi matin → vendredi
  assert.equal(pricesStale(null), true);
  assert.equal(pricesStale('2026-11-04T09:55:00Z', at('2026-11-04T10:00:00Z')), false);
  assert.equal(pricesStale('2026-11-04T09:45:00Z', at('2026-11-04T10:00:00Z')), true);
  // Week-end : cours pris après la clôture de vendredi encore valables lundi à 8 h.
  assert.equal(pricesStale('2026-11-06T16:56:00Z', at('2026-11-09T07:00:00Z')), false);
  // Cours pris à 17 h 40 : différés, ce n'est pas encore la clôture.
  assert.equal(pricesStale('2026-11-06T16:40:00Z', at('2026-11-06T17:00:00Z')), true);
  assert.equal(pricesStale('2026-11-06T16:00:00Z', at('2026-11-09T07:00:00Z')), true);
});

test('Monte-Carlo historique : blocs tirés dans une série mensuelle, recentrés sur le rendement attendu', () => {
  const file = syntheticMsciMonthly();
  const h = monthlyLogReturns(file.levels);
  // Prolongement 1971-2000 (S&P 500 en euros, open data Shiller/Fed) : se raccorde au mois 2000-12.
  const sp = JSON.parse(fs.readFileSync(new URL('../data/sp500-eur-tr-monthly-1971-2000.json', import.meta.url)));
  assert.equal(sp.start, '1971-01');
  assert.equal(sp.end, file.start);
  assert.equal(sp.levels.length, 360);
  assert.equal(h.length, file.levels.length - 1);
  assert.ok(h.length >= 300);
  const noContrib = { ...settings.projection, contributions: [{ until: null, monthly: 0 }], extraYearly: 0 };
  const actionsOnly = { ...settings, projection: noContrib, monteCarlo: { volatility: { Actions: 16 } } };
  const t = [{ kind: 'class', name: 'Actions', pct: 100 }];
  const base = { settings: actionsOnly, targets: t, startMonth: '2026-11', startCapital: 100000, endMonth: '2046-11', paths: 3000, equityHistory: h };
  const a = monteCarlo(base);
  assert.equal(a.method, 'historique');
  assert.equal(a.blockMonths, 12);
  assert.deepEqual(monteCarlo(base).final, a.final); // reproductible
  // Volatilité : celle de l'historique (≈ 14 %), pas l'hypothèse de 16 %.
  near(a.volatility, 13.9, 1.5);
  // Recentrage : la trajectoire médiane suit le rendement attendu des actions (7,5 % composés).
  near(a.final.p50 / (100000 * 1.075 ** 20), 1, 0.12);
  assert.ok(a.historicalReturn > 2 && a.historicalReturn < 14);
  // Série constante : plus aucun aléa, chaque trajectoire suit le rendement attendu.
  const flat = monteCarlo({ ...base, equityHistory: Array(120).fill(0.004), paths: 200 });
  near(flat.final.p10, flat.final.p90, 1e-6);
  near(flat.final.p50, 100000 * 1.075 ** 20, 1);
  // Choix de la loi normale dans les réglages.
  const normal = monteCarlo({ ...base, settings: { ...actionsOnly, monteCarlo: { method: 'normale', volatility: { Actions: 16 } } } });
  assert.equal(normal.method, 'normale');
  near(normal.volatility, 16, 1e-9);
});

test('Monte-Carlo : paramètres par défaut calculés pour la cible', () => {
  const t = [
    { kind: 'class', name: 'Actions', pct: 75 }, { kind: 'class', name: 'Crypto', pct: 10 }, { kind: 'class', name: 'SCPI', pct: 15 },
    { kind: 'pocket', name: 'ACWI', pct: 40 }, { kind: 'pocket', name: 'Nasdaq-100', pct: 20 }, { kind: 'pocket', name: 'World Momentum', pct: 15 },
    { kind: 'pocket', name: 'Indépendance AM', pct: 15 }, { kind: 'pocket', name: 'World x2', pct: 10 }, { kind: 'pocket', name: 'USA Quality', pct: 0 },
  ];
  const mc = defaultMonteCarlo(t);
  assert.deepEqual(mc.pockets.map((p) => p.vol), [15, 22, 17, 19, 31]);
  assert.equal(mc.volatility.Actions, 18); // plus risqué qu’un MSCI World seul (≈ 15 %)
  assert.equal(mc.method, 'historique');
  assert.equal(defaultMonteCarlo([{ kind: 'pocket', name: 'ACWI', pct: 100 }]).volatility.Actions, 15);
  assert.equal(defaultMonteCarlo([]).volatility.Actions, 16);
});

test('base : enveloppe « Direct » renommée « SCPI en direct » une seule fois (positions, mouvements, cours)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-'));
  const file = path.join(dir, 'p.db');
  let store = await openStore(file);
  const scpi = { envelope: 'Direct', label: 'SCPI Atlantique', assetClass: 'SCPI', quantity: 10, price: 200 };
  store.write('alice', 'positions', [scpi]);
  store.write('alice', 'movements', [{ date: '2026-01-02', type: 'achat', envelope: 'Direct', label: 'SCPI Atlantique', quantity: 10, price: 200 }]);
  store.write('alice', 'accounts', [{ name: 'Direct', kind: 'SCPI', opened: '2026-01-02' }]);
  store.recordPrices('alice', '2026-11-03');
  store.close();
  // Base d'avant la reprise : on efface la trace de la migration.
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(file);
  raw.exec('DELETE FROM meta');
  raw.close();
  store = await openStore(file);
  try {
    const d = store.read('alice');
    assert.equal(d.positions[0].envelope, 'SCPI en direct');
    assert.equal(d.movements[0].envelope, 'SCPI en direct');
    assert.deepEqual(d.accounts.map((a) => a.name), ['SCPI en direct']);
    assert.deepEqual(store.prices('alice').map((p) => p.key), ['scpi en direct|scpi atlantique']);
    // Déjà faite : une enveloppe « Direct » créée ensuite n'est plus renommée.
    store.write('alice', 'positions', [scpi]);
  } finally {
    store.close();
  }
  store = await openStore(file);
  try {
    assert.equal(store.read('alice').positions[0].envelope, 'Direct');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fonds euros : classe à part des liquidités (saisie, migration, fiscalité)', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pat-')), 'p.db');
  let store = await openStore(file);
  store.write('alice', 'positions', [
    { envelope: 'Horizon', label: 'Fonds euros Horizon', assetClass: 'Liquidités', scope: 'securite', value: 500 },
    { envelope: 'BoursoBank', label: 'Livret A', assetClass: 'Liquidités', scope: 'securite', value: 1000 },
  ]);
  assert.deepEqual(store.read('alice').positions.map((p) => p.assetClass), ['Fonds euros', 'Liquidités']);
  store.close?.();
  // Base d'avant la séparation : la ligne repasse en Liquidités et la migration n'a pas encore tourné.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec("UPDATE positions SET asset_class = 'Liquidités'; DELETE FROM meta WHERE key = 'class:fonds-euros'");
  db.close();
  store = await openStore(file);
  assert.deepEqual(store.read('alice').positions.map((p) => p.assetClass), ['Fonds euros', 'Liquidités']);
  assert.equal(store.read('alice').settings.projection.returns['Fonds euros'], 2.5);
  assert.equal(taxGroup({ envelope: 'Assurance-vie Horizon', assetClass: 'Fonds euros' }), 'AV');
  assert.equal(taxGroup({ envelope: 'BoursoBank', assetClass: 'Liquidités' }), 'Liquidités');
  // Conseil « liquidités à investir » : le fonds euros n'en fait pas partie.
  const advice = adviceFor({ positions: [{ assetClass: 'Actions', quantity: 10, price: 100 }, { label: 'Fonds euros', assetClass: 'Fonds euros', value: 500 }], targets: [], history: [], todos: [], settings: {} });
  assert.ok(!advice.some((a) => a.title === 'Liquidités à investir'));
});

test('Monte-Carlo : 10 000 tirages par défaut, résultats stables d’une graine à l’autre (crypto comprise)', () => {
  const file = syntheticMsciMonthly();
  const h = monthlyLogReturns(file.levels);
  const noContrib = { ...settings.projection, contributions: [{ until: null, monthly: 0 }], extraYearly: 0 };
  const s = { ...settings, projection: noContrib, monteCarlo: { volatility: { Crypto: 70 } } };
  const t = [{ kind: 'class', name: 'Actions', pct: 85 }, { kind: 'class', name: 'Crypto', pct: 10 }, { kind: 'class', name: 'Liquidités', pct: 5 }];
  const base = { settings: s, targets: t, startMonth: '2026-11', startCapital: 100000, endMonth: '2041-11', equityHistory: h };
  const a = monteCarlo({ ...base, seed: 1 });
  const b = monteCarlo({ ...base, seed: 2 });
  assert.equal(a.paths, 10000);
  // Le recalage de la dérive ne dépend plus des tirages : deux graines donnent la même médiane à ~1 % près.
  near(a.final.p50 / b.final.p50, 1, 0.025);
  near(a.final.p10 / b.final.p10, 1, 0.03);
});

test('liquidités en attente de règlement : gardées, comptées dans le total, hors conseil « à investir »', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [
    { envelope: 'CTO', label: 'ETF', assetClass: 'Actions', quantity: 10, price: 100 },
    { envelope: 'CTO', label: 'Vente Momentum en attente de règlement', assetClass: 'Liquidités', scope: 'invest', value: 10158.07, pending: true },
    { envelope: 'CTO', label: 'Pas des liquidités', assetClass: 'Actions', quantity: 1, price: 1, pending: true },
  ]);
  const { positions } = store.read('alice');
  assert.deepEqual(positions.map((p) => p.pending), [false, true, false]);
  assert.equal(pendingCash(positions).total, 10158.07);
  assert.equal(totals(positions).invested, 1000 + 10158.07 + 1);
  assert.ok(!adviceFor({ positions, history: [], todos: [], targets: [], today: '2026-11' }).some((a) => a.title === 'Liquidités à investir'));
  assert.equal(store.recordPoint('alice', '2026-11-10').total, 11159.07);
  store.close();
});

test('rebasedCurve : attendu recalé sur le réel au début de la période', () => {
  const settings = { projection: { contributions: [{ monthly: 1000 }] } };
  const mts = (m) => Date.parse(monthEnd(m));
  const start = Date.parse('2025-12-31');
  const pts = rebasedCurve(settings, 12, start, 100000, Date.parse('2026-03-31'), mts);
  assert.deepEqual(pts[0], { x: start, y: 100000 });
  // Fin décembre déjà passée : premier mois versé fin janvier.
  assert.deepEqual(pts.map((p) => new Date(p.x).toISOString().slice(0, 10)), ['2025-12-31', '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  const r = 1.12 ** (1 / 12);
  assert.ok(Math.abs(pts[1].y - (100000 * r ** (31 / 30.4375) + 1000)) < 1e-6);
  // Sans rendement ni apport : plat au niveau de départ.
  const flat = rebasedCurve({}, 0, start, 5000, Date.parse('2026-06-30'), mts);
  assert.ok(flat.every((p) => p.y === 5000));
});

test('versement par support : classes puis poches actions, sans montant nul', () => {
  const positions = [
    { label: 'Amundi MSCI ACWI', envelope: 'PEA', assetClass: 'Actions', pocket: 'ACWI', value: 60000 },
    { label: 'Amundi Nasdaq-100', envelope: 'PEA', assetClass: 'Actions', pocket: 'Nasdaq-100', value: 10000 },
    { label: 'Fonds obligataire', envelope: 'AV', assetClass: 'Obligations', pocket: 'Obligations', value: 10000 },
    { label: 'SCPI Remake', envelope: 'AV', assetClass: 'SCPI', pocket: 'SCPI', value: 20000 },
  ];
  const t = [
    { kind: 'class', name: 'Actions', pct: 70 },
    { kind: 'class', name: 'Obligations', pct: 15 },
    { kind: 'class', name: 'SCPI', pct: 15 },
    { kind: 'pocket', name: 'ACWI', pct: 80 },
    { kind: 'pocket', name: 'Nasdaq-100', pct: 20 },
  ];
  const plan = contributionBySupport(positions, t, { amount: 3000, mode: 'split' });
  near(plan.reduce((s, x) => s + x.amount, 0), 3000, 1e-6);
  // SCPI et ACWI au-dessus de leur cible : rien, et ces lignes n'apparaissent pas.
  assert.deepEqual(plan.map((x) => [x.name, x.assetClass]).sort(), [['Nasdaq-100', 'Actions'], ['Obligations', 'Obligations']]);
  assert.deepEqual(plan.find((x) => x.name === 'Obligations').lines, ['Fonds obligataire · AV']);
  // Sans cible par classe : comme les poches actions.
  const pockets = t.filter((x) => x.kind === 'pocket');
  assert.deepEqual(contributionBySupport(positions, pockets, { amount: 1000, mode: 'single' }), [{ name: 'Nasdaq-100', amount: 1000, lines: ['Amundi Nasdaq-100 · PEA'], assetClass: 'Actions' }]);
});

test('répartition Synthèse : seules les liquidités sont détaillées, sans suffixe « épargne »', async () => {
  const { repartitionLabel } = await import('../src/patrimoine-model.js');
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'Compte courant', scope: 'securite' }), 'Comptes courants');
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'Compte pro', envelope: 'Compte pro', scope: 'securite' }), 'Comptes courants');
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'Livret A', scope: 'securite' }), 'Épargne');
  // Exception par ligne : compte courant (compte pro…) compté comme épargne.
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'Compte pro', envelope: 'Compte pro', scope: 'securite', asSavings: true }), 'Épargne');
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'Compte pro', scope: 'invest', asSavings: true }), 'Épargne');
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'LDDS', scope: 'projet' }), 'Épargne');
  assert.equal(repartitionLabel({ assetClass: 'Liquidités', label: 'Espèces PEA', envelope: 'PEA' }), 'Liquidités à investir');
  assert.equal(repartitionLabel({ assetClass: 'Fonds euros', label: 'Fonds euros', scope: 'projet' }), 'Fonds euros');
  assert.equal(repartitionLabel({ assetClass: 'Obligations', label: 'Fonds obligataire 2028', scope: 'projet' }), 'Obligations');
});

test('patrimoines suivis : PATRIMOINE_PEOPLE, 0 profil par défaut, base existante gardée', async () => {
  assert.deepEqual(peopleFromEnv('alice:Alice Martin, bob ,Bad Id:X,alice:Doublon'), [{ id: 'alice', name: 'Alice Martin' }, { id: 'bob', name: 'Bob' }]);
  assert.deepEqual(peopleFromEnv(''), []);
  const blank = await openStore(':memory:', { people: [] });
  assert.deepEqual(blank.people(), []);
  assert.equal(blank.defaultPerson(), null);
  blank.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patrimoine-'));
  const file = path.join(dir, 'p.db');
  (await openStore(file, { people: [{ id: 'alice', name: 'Alice' }] })).close();
  let store = await openStore(file, { people: [] });
  assert.deepEqual(store.people().map((p) => p.id), ['alice']);
  store.close();
  store = await openStore(file, { people: [{ id: 'bob', name: 'Bob' }] });
  assert.deepEqual(store.people().map((p) => p.id), ['alice', 'bob']);
  assert.equal(store.defaultPerson(), 'alice');
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
