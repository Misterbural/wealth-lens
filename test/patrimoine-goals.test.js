import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeRequired, expectedReturn, futureValue, goalStatus, goalsOverview, requiredMonthly, requiredReturn } from '../src/patrimoine-goals.js';
import { openStore } from '../src/patrimoine-store.js';

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b} (±${tol})`);
const returns = { Actions: 7.5, Obligations: 3, SCPI: 5, Immobilier: 4, Crypto: 8, Liquidités: 2, Autre: 3 };

test('valeur future, rendement et apport nécessaires', () => {
  assert.equal(futureValue(1000, 100, 0, 12), 2200);
  near(futureValue(1000, 0, 12, 12), 1120);
  // Rendement nécessaire : retrouve le taux qui a servi à calculer la valeur future.
  const fv = futureValue(5000, 200, 4, 24);
  near(requiredReturn(5000, 200, fv, 24), 4, 1e-6);
  // Les apports suffisent sans rendement, ou au contraire c'est inatteignable.
  assert.ok(requiredReturn(5000, 500, 10000, 12) < 0);
  assert.equal(requiredReturn(0, 10, 100000, 12), Infinity);
  assert.equal(requiredReturn(1000, 100, 2000, 0), null);
  // Apport mensuel nécessaire à 0 % : le manque divisé par la durée.
  near(requiredMonthly(4000, 10000, 0, 12), 500);
  near(futureValue(4000, requiredMonthly(4000, 10000, 3, 12), 3, 12), 10000, 1e-6);
});

test('rendement attendu selon les classes des positions rattachées', () => {
  const r = expectedReturn([{ assetClass: 'Actions', value: 3000 }, { assetClass: 'Liquidités', value: 1000 }], returns);
  near(r.pct, (3000 * 7.5 + 1000 * 2) / 4000);
  assert.deepEqual(r.byClass.map((c) => [c.name, c.share]), [['Actions', 75], ['Liquidités', 25]]);
  assert.equal(expectedReturn([], returns).pct, null);
  assert.match(describeRequired(1.5, returns).text, /monétaire/);
  assert.match(describeRequired(2.5, returns).text, /obligations/);
  assert.match(describeRequired(6, returns).text, /actions/);
  assert.match(describeRequired(4, returns).text, /actions/); // pas de SCPI pour un objectif daté
  assert.match(describeRequired(6, returns, 24).text, /moins de 5 ans/);
  assert.equal(describeRequired(20, returns).level, 'bad');
  assert.equal(describeRequired(-Infinity, returns).level, 'ok');
});

test('objectif voyage : 10 000 € en 2027, en bonne voie ou en retard', () => {
  const goal = { key: 'voyage', name: 'Voyage', target: 10000, due: '2027-12', initial: 4000, monthly: 450, start: '2026-11' };
  const positions = [
    { label: 'Livret A', assetClass: 'Liquidités', value: 4500, goal: 'voyage' },
    { label: 'PEA', assetClass: 'Actions', value: 50000 },
  ];
  const ok = goalStatus(goal, positions, returns, '2026-11');
  assert.equal(ok.linked.length, 1);
  assert.equal(ok.current, 4500);
  assert.equal(ok.monthsLeft, 13);
  near(ok.expected, 2);
  assert.ok(ok.projection > 10000);
  assert.equal(ok.verdict, 'En bonne voie');
  assert.ok(ok.requiredNow < 2);

  const late = goalStatus({ ...goal, monthly: 200 }, positions, returns, '2026-11');
  assert.equal(late.level, 'bad');
  assert.ok(late.monthlyNeeded > 200);
  assert.ok(late.notes.some((n) => /verser environ/.test(n)));

  // Échéance courte avec beaucoup d'actions : avertissement.
  const risky = goalStatus(goal, [{ label: 'ETF', assetClass: 'Actions', value: 4500, goal: 'voyage' }], returns, '2026-11');
  assert.ok(risky.notes.some((n) => /actions ou crypto/.test(n)));

  assert.equal(goalStatus(goal, [], returns, '2026-11').verdict, 'Aucune position rattachée');
  assert.equal(goalStatus(goal, [{ value: 12000, assetClass: 'Liquidités', goal: 'voyage' }], returns, '2026-11').verdict, 'Atteint');
  assert.equal(goalStatus(goal, positions, returns, '2028-01').verdict, 'Échéance passée');
  assert.deepEqual(goalsOverview([{ ...goal, key: 'b', due: '2030-01' }, goal], positions, returns, '2026-11').map((g) => g.key), ['voyage', 'b']);
});

test('base : objectifs par personne, rattachement des positions, export / import', async () => {
  const store = await openStore(':memory:');
  store.write('bob', 'goals', [{ key: 'voyage', name: 'Voyage', target: 10000, due: '2027-12', initial: 4000, monthly: 400, start: '2026-11' }]);
  store.write('bob', 'positions', [{ label: 'Livret A', assetClass: 'Liquidités', value: 4500, goal: 'voyage' }]);
  const bob = store.read('bob');
  assert.equal(bob.goals[0].name, 'Voyage');
  assert.equal(bob.goals[0].due, '2027-12');
  assert.equal(bob.positions[0].goal, 'voyage');
  assert.equal(store.read('alice').goals.length, 0);
  assert.throws(() => store.write('bob', 'goals', [{ key: 'x', name: 'A', due: '2027-13' }]), /invalid due/i);
  assert.throws(() => store.write('bob', 'goals', [{ key: 'x', name: '' }]), /name/i);
  assert.throws(() => store.write('bob', 'goals', [{ key: 'x', name: 'A' }, { key: 'x', name: 'B' }]), /duplicate/i);
  assert.throws(() => store.write('bob', 'goals', [{ key: 'a b', name: 'A' }]), /invalid id/i);
  const other = await openStore(':memory:');
  other.importAll(store.exportAll());
  assert.equal(other.read('bob').goals[0].target, 10000);
  assert.equal(other.read('bob').positions[0].goal, 'voyage');
  store.close();
  other.close();
});
