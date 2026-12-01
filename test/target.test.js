import assert from 'node:assert/strict';
import { test } from 'node:test';

import { computeBreakdown } from '../src/portfolio.js';
import { buildModel, checkRules, EACH_COMPANY, exposure, planOrders, shifts, suggestFixes } from '../src/target.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

// Deux lignes détenues (Monde, Europe) et une ligne envisagée (Émergents).
const HOLDINGS = {
  world: [
    { name: 'NVIDIA CORP', country: 'United States', sector: 'Information Technology', weight: 0.6 },
    { name: 'ASML HOLDING', country: 'Netherlands', sector: 'Information Technology', weight: 0.2 },
    { name: 'TOYOTA MOTOR', country: 'Japan', sector: 'Consumer Discretionary', weight: 0.2 },
  ],
  europe: [
    { name: 'ASML HOLDING NV', country: 'Netherlands', sector: 'Information Technology', weight: 0.5 },
    { name: 'LVMH', country: 'France', sector: 'Consumer Discretionary', weight: 0.5 },
  ],
  em: [
    { name: 'TAIWAN SEMICONDUCTOR MFG', country: 'Taiwan', sector: 'Information Technology', weight: 0.7 },
    { name: 'RELIANCE INDUSTRIES', country: 'India', sector: 'Energy', weight: 0.3 },
  ],
};

function sample() {
  const positions = [
    { key: 'world', label: 'Monde', amount: 8000 },
    { key: 'europe', label: 'Europe', amount: 2000 },
    { key: 'em', label: 'Émergents', amount: 0 },
  ];
  const b = computeBreakdown(positions, HOLDINGS);
  return {
    rows: b.rows,
    candidateRows: b.candidateRows,
    positions: b.positions.filter((p) => p.amount > 0),
    candidates: b.positions.filter((p) => !(p.amount > 0)),
  };
}

test('computeBreakdown : ligne envisagée (montant nul) sans effet sur le portefeuille actuel', () => {
  const r = sample();
  assert.equal(r.rows.length, 4); // NVIDIA, ASML (regroupée), Toyota, LVMH
  assert.deepEqual(r.candidateRows.map((x) => x.company).sort(), ['Reliance Industries', 'Taiwan Semiconductor Mfg']);
  const asml = r.rows.find((x) => /ASML/.test(x.company));
  close(asml.weights.Monde, 0.2);
  close(asml.weights.Europe, 0.5);
  assert.equal(asml.market, 'Développés');
  assert.equal(asml.region, 'Europe');
  assert.equal(r.candidateRows.find((x) => /TAIWAN/i.test(x.company)).market, 'Émergents');
});

test('exposure reproduit le portefeuille actuel puis simule d’autres montants', () => {
  const model = buildModel(sample());
  const now = exposure(model, { Monde: 8000, Europe: 2000 });
  close(now.total, 10000);
  close(now.by.company.find((c) => /ASML/.test(c.label)).amount, 8000 * 0.2 + 2000 * 0.5);
  close(now.by.market.find((g) => g.label === 'Développés').pct, 100);

  const later = exposure(model, { Monde: 8000, Europe: 2000, 'Émergents': 2500 });
  close(later.total, 12500);
  close(later.by.market.find((g) => g.label === 'Émergents').pct, 20);
  const s = shifts(now, later, 'market');
  close(s.find((x) => x.label === 'Émergents').diff, 20);
  close(s.find((x) => x.label === 'Développés').diff, -20);
});

test('planOrders, arbitrage : achats et ventes pour atteindre la cible', () => {
  const p = planOrders({ Monde: 8000, Europe: 2000 }, { Monde: 70, Europe: 15, 'Émergents': 15 }, { contribution: 0 });
  const by = Object.fromEntries(p.orders.map((o) => [o.label, o]));
  close(by.Monde.delta, -1000);
  close(by.Europe.delta, -500);
  close(by['Émergents'].delta, 1500);
  close(p.buys, 1500);
  close(p.sells, 1500);
  close(p.distanceAfter, 0);
  close(p.distanceBefore, 15);
  assert.equal(p.orders[0].label, 'Émergents'); // plus gros mouvement en premier
});

test('planOrders, versement seul : aucune vente, les lignes en retard d’abord', () => {
  // Cible sur 12 000 € : Monde 8 400, Europe 1 800, Émergents 1 800.
  const p = planOrders({ Monde: 8000, Europe: 2000 }, { Monde: 70, Europe: 15, 'Émergents': 15 }, { contribution: 2000, mode: 'buy' });
  const by = Object.fromEntries(p.orders.map((o) => [o.label, o]));
  assert.ok(p.orders.every((o) => o.delta >= -1e-9));
  close(p.buys, 2000);
  close(p.sells, 0);
  // Écarts : Monde +400, Europe −200, Émergents +1 800 → μ = 100 : 300 et 1 700.
  close(by['Émergents'].delta, 1700);
  close(by.Monde.delta, 300);
  close(by.Europe.delta, 0);
});

test('planOrders ramène les cibles à 100 % et refuse des cibles vides', () => {
  const p = planOrders({ A: 50, B: 50 }, { A: 1, B: 3 });
  close(p.after.A, 25);
  close(p.after.B, 75);
  assert.equal(p.targetsEntered, 4);
  assert.throws(() => planOrders({ A: 1 }, { A: 0 }), /cible/);
});

test('checkRules et suggestFixes : émergents ≥ 15 %, 30 % maximum par société', () => {
  const model = buildModel(sample());
  const amounts = { Monde: 8000, Europe: 2000 };
  const now = exposure(model, amounts);
  const rules = [
    { dim: 'market', value: 'Émergents', op: 'min', pct: 15 },
    { dim: 'company', value: EACH_COMPANY, op: 'max', pct: 30 },
  ];
  const checks = checkRules(now, now, rules);
  assert.equal(checks[0].okBefore, false);
  assert.equal(checks[1].okBefore, false); // NVIDIA 48 %
  assert.equal(checks[1].beforeLabel, 'Nvidia Corp');
  assert.equal(checks[1].overBefore.length, 1);

  // Émergents : seule la ligne Émergents (w = 100 %) aide ; x = 0,15·10 000 / 0,85.
  const em = suggestFixes(model, amounts, rules[0]);
  assert.equal(em[0].label, 'Émergents');
  assert.equal(em[0].action, 'buy');
  close(em[0].amount, 1500 / 0.85, 1e-6);

  // NVIDIA ≤ 30 % : la plus petite correction est la vente sur Monde
  // (0,48·T − 0,3·T)/(0,6 − 0,3) = 6 000 € ; acheter Europe : 1 800/0,3 = 6 000 € aussi,
  // mais l’achat sur Europe ferait passer ASML au-dessus de 30 % ? (2 600 + 3 000)/16 000 = 35 % → écarté.
  const cap = suggestFixes(model, amounts, rules[1], { limit: 5 });
  assert.ok(cap.length > 0);
  for (const s of cap) {
    const moved = { ...amounts, [s.label]: (amounts[s.label] || 0) + (s.action === 'buy' ? s.amount : -s.amount) * 1.001 };
    const after = exposure(model, moved);
    assert.ok(after.by.company[0].pct <= 30 + 1e-6, `${s.action} ${s.label}`);
  }
  assert.ok(!cap.some((s) => s.label === 'Europe' && s.action === 'buy'));
});
