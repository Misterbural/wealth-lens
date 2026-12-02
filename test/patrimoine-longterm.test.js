import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { allocation, allocLines, bondSleeve, contributionBySupport, linkToGoal, normalizeScope, ruleAlerts, totals } from '../src/patrimoine-model.js';
import { equityCap, goalAllocation, goalAllocationAdvice, goalStatus } from '../src/patrimoine-goals.js';
import { openStore } from '../src/patrimoine-store.js';

const returns = { Actions: 7.5, Obligations: 3, SCPI: 5, Immobilier: 4, Crypto: 8, Liquidités: 2, Autre: 3 };

// Profil type : un portefeuille long terme et un objectif voyage hors long terme.
const positions = [
  { label: 'ACWI', assetClass: 'Actions', pocket: 'ACWI', value: 60000 },
  { label: 'Ligne obligataire court terme', assetClass: 'Obligations', pocket: 'Court terme', value: 6000 },
  { label: 'Obligations d’entreprises', assetClass: 'Obligations', pocket: 'Obligations long terme', value: 12000 },
  { label: 'Obligations sans poche', assetClass: 'Obligations', pocket: 'Obligations', value: 2000 },
  { label: 'Fonds euros boosté', assetClass: 'Liquidités', pocket: 'Court terme', value: 4000 },
  { label: 'Fonds obligataire 2028', assetClass: 'Obligations', pocket: 'Court terme', value: 5000, scope: 'epargne', goal: 'voyage' },
];

test('poche obligations : court terme et long terme du seul portefeuille long terme', () => {
  assert.equal(bondSleeve({ pocket: 'Obligations long terme' }), 'Long terme');
  assert.equal(bondSleeve({ pocket: 'court terme' }), 'Court terme');
  assert.equal(bondSleeve({ pocket: 'Obligations moyen terme' }), 'Moyen terme');
  const targets = [{ kind: 'bond', name: 'Court terme', pct: 50, min: 45, max: 60 }, { kind: 'bond', name: 'Long terme', pct: 50 }];
  const a = allocation(positions, targets, 'bond');
  // L'objectif voyage (hors long terme) n'entre pas ; le fonds euros « Court terme » oui.
  assert.equal(a.base, 6000 + 12000 + 2000 + 4000);
  const row = (n) => a.rows.find((r) => r.name === n);
  assert.equal(row('Court terme').current, 10000);
  assert.equal(row('Long terme').current, 12000);
  assert.equal(row('À classer').current, 2000);
  assert.equal(a.targetSum, 100);
  // Les classes d'actifs ignorent aussi l'objectif.
  assert.equal(allocation(positions, [], 'class').rows.find((r) => r.name === 'Obligations').current, 20000);
  assert.equal(totals(positions).invested, 84000);
  // Règle de fourchette sur la poche obligations.
  const alert = ruleAlerts(positions, targets).find((x) => x.kind === 'bond');
  assert.equal(alert.name, 'Court terme');
  assert.equal(alert.side, 'min');
});

test('poche obligations : part « Fonds euros » et moyen terme', () => {
  const ps = [
    { label: 'ACWI', assetClass: 'Actions', pocket: 'ACWI', value: 70000 },
    { label: 'Fonds euros bonifié', envelope: 'AV', assetClass: 'Fonds euros', pocket: 'Fonds euros', value: 6000 },
    { label: 'Fonds euros projet', assetClass: 'Fonds euros', pocket: 'Fonds euros', value: 9000, scope: 'projet' },
    { label: 'Aggregate 3-5 ans', envelope: 'AV', assetClass: 'Obligations', pocket: 'Obligations moyen terme', value: 3000 },
    { label: 'Govt 1-3 ans', assetClass: 'Obligations', pocket: 'Obligations court terme', value: 1000 },
  ];
  const targets = [
    { kind: 'class', name: 'Actions', pct: 70 }, { kind: 'class', name: 'Obligations', pct: 30 },
    { kind: 'bond', name: 'Fonds euros', pct: 65, min: 60, max: 70 }, { kind: 'bond', name: 'Moyen terme', pct: 35, min: 30, max: 40 },
  ];
  const a = allocation(ps, targets, 'bond');
  const row = (n) => a.rows.find((r) => r.name === n);
  // Le fonds euros du projet reste hors du long terme.
  assert.equal(a.base, 10000);
  assert.equal(row('Fonds euros').current, 6000);
  assert.equal(row('Moyen terme').current, 3000);
  assert.equal(row('Court terme').current, 1000);
  assert.equal(row('Court terme').targetPct, null);
  assert.deepEqual(allocLines(ps, 'bond', 'Fonds euros', targets).map((p) => p.label), ['Fonds euros bonifié']);
  // Par classe, le fonds euros compte comme des obligations.
  const cls = allocation(ps, targets, 'class');
  assert.equal(cls.rows.find((r) => r.name === 'Obligations').current, 10000);
  assert.equal(cls.rows.find((r) => r.name === 'Fonds euros'), undefined);
  assert.ok(contributionBySupport(ps, targets, { amount: 20000, level: 'support' }).find((x) => x.name === 'Obligations').lines.includes('Fonds euros bonifié · AV'));
  // Sans part « Fonds euros » dans la cible, ou avec une cible « Fonds euros » par classe, il reste à part.
  assert.equal(allocation(ps, targets.filter((t) => t.name !== 'Fonds euros'), 'bond').base, 4000);
  assert.ok(allocation(ps, [...targets, { kind: 'class', name: 'Fonds euros', pct: 0 }], 'class').rows.find((r) => r.name === 'Fonds euros'));
});

test('rattacher une ligne à un objectif la sort du long terme', () => {
  const p = { label: 'Fonds euros', assetClass: 'Liquidités', value: 1000, scope: 'invest' };
  linkToGoal(p, 'immo');
  assert.equal(p.goal, 'immo');
  assert.equal(p.scope, 'projet');
  linkToGoal(p, null);
  assert.equal(p.goal, null);
  assert.equal(p.scope, 'projet');
});

test('allocation d’un objectif : actuel contre cible, conseil selon l’horizon', () => {
  assert.equal(equityCap(null), 0);
  assert.equal(equityCap(12), 0);
  assert.equal(equityCap(40), 30);
  assert.equal(equityCap(120), 100);
  const goal = { key: 'voyage', name: 'Voyage', target: 10000, due: '2027-12', initial: 5000, monthly: 300, start: '2026-11', alloc: { Obligations: 60, Liquidités: 40 } };
  const ga = goalAllocation(goal, positions);
  assert.equal(ga.base, 5000);
  assert.equal(ga.rows.find((r) => r.name === 'Obligations').pct, 100);
  assert.equal(ga.rows.find((r) => r.name === 'Liquidités').gap, 2000);
  // 13 mois : pas d'actions, dosage monétaire / obligations pour viser le rendement nécessaire.
  const st = goalStatus(goal, positions, returns, '2026-11');
  const adv = goalAllocationAdvice(st, returns);
  assert.ok(!adv.mix.some((m) => m.name === 'Actions'));
  assert.equal(adv.mix.reduce((s, m) => s + m.pct, 0), 100);
  // Sans échéance (en cas d'opportunité) : disponible, sans actions.
  const immo = goalStatus({ key: 'immo', name: 'Immo', target: 50000 }, [], returns, '2026-11');
  assert.equal(immo.verdict, 'Sans échéance');
  assert.deepEqual(goalAllocationAdvice(immo, returns).mix, [{ name: 'Liquidités', pct: 100 }]);
  // Horizon long et rendement nécessaire élevé : actions, dans la limite permise.
  const long = goalStatus({ key: 'l', name: 'L', target: 100000, due: '2036-11', initial: 20000, monthly: 300 }, [], returns, '2026-11');
  const advLong = goalAllocationAdvice(long, returns);
  assert.ok(advLong.mix.find((m) => m.name === 'Actions').pct > 0);
  // Trop ambitieux pour 3 ans : plafond d'actions et apport mensuel conseillé.
  const tight = goalStatus({ key: 't', name: 'T', target: 30000, due: '2029-11', initial: 10000, monthly: 100 }, [], returns, '2026-11');
  const advTight = goalAllocationAdvice(tight, returns);
  assert.equal(advTight.level, 'bad');
  assert.equal(advTight.mix.find((m) => m.name === 'Actions').pct, 30);
  assert.ok(advTight.monthlyNeeded > 100);
});

test('base : cible obligations et allocation d’un objectif enregistrées', async () => {
  const store = await openStore(':memory:');
  store.write('bob', 'targets', [{ kind: 'bond', name: 'Court terme', pct: 40 }, { kind: 'bond', name: 'Long terme', pct: 60 }]);
  assert.equal(store.read('bob').targets.filter((t) => t.kind === 'bond').length, 2);
  assert.throws(() => store.write('bob', 'targets', [{ kind: 'autre', name: 'X', pct: 1 }]), /kind|type/i);
  store.write('bob', 'goals', [{ key: 'voyage', name: 'Voyage', target: 10000, alloc: { Obligations: 60, Liquidités: 40 } }, { key: 'immo', name: 'Immo' }]);
  const goals = store.read('bob').goals;
  assert.deepEqual(goals[0].alloc, { Obligations: 60, Liquidités: 40 });
  assert.equal(goals[1].alloc, null);
  assert.throws(() => store.write('bob', 'goals', [{ key: 'x', name: 'X', alloc: { Actions: 120 } }]), /between 0 and 100/i);
  store.close();
});

test('portefeuille : long terme, sécurité ou projet (ancienne valeur « epargne » reprise)', async () => {
  assert.equal(normalizeScope({}), 'invest');
  assert.equal(normalizeScope({ scope: 'epargne', pocket: 'Épargne de précaution' }), 'securite');
  assert.equal(normalizeScope({ scope: 'epargne', pocket: 'Budget loisirs/vacances' }), 'projet');
  assert.equal(normalizeScope({ scope: 'epargne', goal: 'voyage' }), 'projet');
  assert.equal(totals([{ value: 10, scope: 'securite' }, { value: 5, scope: 'projet' }, { value: 1 }]).invested, 1);
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [{ label: 'Livret A', assetClass: 'Liquidités', scope: 'epargne', value: 100 }, { label: 'X', assetClass: 'Actions', scope: 'projet', value: 1 }]);
  assert.deepEqual(store.read('alice').positions.map((p) => p.scope), ['securite', 'projet']);
  store.close();
});

test('poches rangées par classe : la plus grosse classe d’abord, puis les poches par valeur, sans poche en dernier', async () => {
  const { sortPocketsByClass } = await import('../src/patrimoine-model.js');
  const pos = (pocket, assetClass, value) => ({ pocket, assetClass, value });
  const groups = [
    { key: 'Court terme', name: 'Court terme', rows: [[pos('Court terme', 'Obligations', 900)]] },
    { key: 'Monde', name: 'Monde', rows: [[pos('Monde', 'Actions', 500)], [pos('Monde', 'Liquidités', 50)]] },
    { key: 'Long terme', name: 'Long terme', rows: [[pos('Long terme', 'Obligations', 200)]] },
    { key: 'Tech', name: 'Tech', rows: [[pos('Tech', 'Actions', 300)]] },
    { key: 'Bitcoin', name: 'Bitcoin', rows: [[pos('Bitcoin', 'Crypto', 2000)]] },
    { key: '', name: 'Sans poche', rows: [[pos('', 'Liquidités', 5000)]] },
  ];
  const out = sortPocketsByClass(groups);
  assert.deepEqual(out.map((g) => g.key), ['Bitcoin', 'Court terme', 'Long terme', 'Monde', 'Tech', '']);
  assert.deepEqual(out.map((g) => g.cls), ['Crypto', 'Obligations', 'Obligations', 'Actions', 'Actions', null]);
});
