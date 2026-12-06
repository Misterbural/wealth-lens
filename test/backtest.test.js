import assert from 'node:assert/strict';
import test from 'node:test';

import { alignSeries, annualReturns, computeMetrics, drawdowns, maxDrawdown, cleanFees, lineDrag, migrateLine, runBacktest, simulate, strategyFromTargets, tradeCost, twrIndex, xirr } from '../src/backtest-engine.js';
import { asOf, mergePoints, parseEcbCsv, parseMsciLevels, splice, withYield } from '../src/backtest-data.js';

// Calendrier fictif : jours ouvrés à partir d'une date, niveaux donnés par une fonction.
function fake(from, n, level) {
  const dates = [];
  const levels = [];
  let t = Date.parse(`${from}T00:00:00Z`);
  while (dates.length < n) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0) {
      dates.push(d.toISOString().slice(0, 10));
      levels.push(level(dates.length - 1));
    }
    t += 86400000;
  }
  return { dates, levels };
}
const flatRate = (s, r) => ({ dates: s.dates, levels: s.dates.map(() => r) });
const noFees = { commissionPct: 0, commissionMin: 0, spreadPct: 0 };

test('ligne à levier : L × rendement − (L − 1) × taux, sans frais', () => {
  const s = fake('2020-01-06', 3, (i) => [100, 110, 99][i]);
  const market = alignSeries({ x: s }, ['x'], flatRate(s, 0));
  const sim = simulate({ lines: [{ index: 'x', leverage: 2, weight: 100 }] }, market, { initial: 1000, monthly: 0, fees: noFees });
  // +10 % puis −10 % : x2 donne +20 % puis −20 % → 1000 × 1,2 × 0,8 = 960 (effet de la volatilité).
  assert.ok(Math.abs(sim.value[1] - 1200) < 1e-9);
  assert.ok(Math.abs(sim.value[2] - 960) < 1e-9);
});

test('coût de financement : taux au jour le jour en base 360 sur la part empruntée', () => {
  const s = fake('2020-01-06', 2, () => 100); // lundi puis mardi : 1 jour
  const market = alignSeries({ x: s }, ['x'], flatRate(s, 3.6));
  const sim = simulate({ lines: [{ index: 'x', leverage: 3, weight: 100 }] }, market, { initial: 1000, monthly: 0, fees: noFees });
  assert.ok(Math.abs(sim.value[1] - 1000 * (1 - 2 * 0.036 / 360)) < 1e-9);
});

test('écart de suivi : un seul retard annuel déterministe, ancien format frais + surcoût repris', () => {
  const s = fake('2020-01-06', 262, () => 100);
  const market = alignSeries({ x: s }, ['x'], flatRate(s, 0));
  const run = (line) => simulate({ lines: [{ index: 'x', weight: 100, ...line }] }, market, { initial: 1000, monthly: 0, fees: noFees });
  const a = run({ td: 0.5 });
  const days = (Date.parse(s.dates.at(-1)) - Date.parse(s.dates[0])) / 86400000;
  assert.ok(Math.abs(a.value.at(-1) - 1000 * (1 - 0.005 / 365) ** days) < 0.01);
  // Pas de bruit : même résultat à chaque fois, et l'ancien réglage (ter + extraCost, te ignoré) donne la même chose.
  assert.equal(run({ td: 0.5 }).value.at(-1), a.value.at(-1));
  assert.equal(run({ ter: 0.2, extraCost: 0.3, te: 2 }).value.at(-1), a.value.at(-1));
  assert.equal(lineDrag({ td: 0 }), 0);
  assert.deepEqual(migrateLine({ index: 'x', leverage: 2, weight: 20, ter: 0.5, extraCost: 0.3, te: 0.5 }), { index: 'x', leverage: 2, weight: 20, td: 0.8 });
  assert.deepEqual(migrateLine({ index: 'x', td: 0.3 }), { index: 'x', td: 0.3 });
});

test('frais : commission en % avec minimum, plus l\'écart achat-vente', () => {
  assert.equal(tradeCost(0, { commissionPct: 0.08, commissionMin: 1 }), 0);
  assert.equal(tradeCost(100, { commissionPct: 0.08, commissionMin: 1 }), 1);
  assert.ok(Math.abs(tradeCost(-10000, { commissionPct: 0.08, commissionMin: 1, spreadPct: 0.05 }) - 13) < 1e-9);
});

test('versement mensuel sur la ligne la plus en retard sur sa cible', () => {
  // A monte, B reste plat : B passe sous sa cible et reçoit le versement du mois suivant.
  const a = fake('2020-01-01', 40, (i) => 100 * (1 + 0.01 * i));
  const b = fake('2020-01-01', 40, () => 100);
  const market = alignSeries({ a, b }, ['a', 'b'], flatRate(a, 0));
  const sim = simulate({ dca: 'laggard', lines: [{ index: 'a', weight: 50 }, { index: 'b', weight: 50 }] }, market, { initial: 1000, monthly: 100, fees: noFees });
  const dca = sim.events.filter((e) => e.type === 'dca');
  assert.equal(dca.length, 1);
  assert.equal(dca[0].line, 1);
  assert.equal(sim.invested.at(-1), 1100);
});

test('rééquilibrage hors fourchette, avec délai minimum entre deux', () => {
  // La ligne x2 monte vite : elle sort de 20 % ± 4 et revient à la cible.
  const s = fake('2020-01-01', 260, (i) => 100 * 1.004 ** i);
  const market = alignSeries({ x: s }, ['x'], flatRate(s, 0));
  const strat = (gap) => ({ rebalance: { band: true, minGapMonths: gap }, lines: [{ index: 'x', leverage: 1, weight: 80, band: 4 }, { index: 'x', leverage: 2, weight: 20, band: 4 }] });
  const free = simulate(strat(0), market, { initial: 10000, monthly: 0, fees: noFees });
  const slow = simulate(strat(6), market, { initial: 10000, monthly: 0, fees: noFees });
  const n1 = free.events.filter((e) => e.type === 'rebalance').length;
  const n2 = slow.events.filter((e) => e.type === 'rebalance').length;
  assert.ok(n1 >= 2, `rééquilibrages : ${n1}`);
  assert.ok(n2 < n1);
  const e = free.events.find((x) => x.type === 'rebalance');
  assert.ok(Math.abs(free.weights[1][e.i] - 0.2) < 1e-6);
  for (let i = 0; i < s.dates.length; i++) assert.ok(free.weights[1][i] <= 0.24 + 1e-6);
});

test('frais de rééquilibrage retirés du portefeuille', () => {
  const s = fake('2020-01-01', 100, (i) => 100 * 1.01 ** i);
  const market = alignSeries({ x: s }, ['x'], flatRate(s, 0));
  const fees = { commissionPct: 0.1, commissionMin: 0, spreadPct: 0 };
  const strat = { rebalance: { band: true }, lines: [{ index: 'x', leverage: 1, weight: 50, band: 5 }, { index: 'x', leverage: 2, weight: 50, band: 5 }] };
  const sim = simulate(strat, market, { initial: 10000, monthly: 0, fees });
  const rb = sim.events.filter((e) => e.type === 'rebalance');
  assert.ok(rb.length > 0);
  assert.ok(Math.abs(sim.feesPaid - 10 - rb.reduce((t, e) => t + e.cost, 0)) < 1e-6); // 10 € à l'achat initial
});

test('TWR, baisses, rendement annuel et TRI', () => {
  const value = Float64Array.from([100, 110, 99, 300]);
  const flows = Float64Array.from([100, 0, 0, 200]);
  const { idx } = twrIndex(value, flows);
  assert.ok(Math.abs(idx[3] - 100) < 1e-9); // 99 → 300 avec 200 apportés = +1 %… depuis 99
  const dd = drawdowns(Float64Array.from([100, 120, 90, 130]));
  assert.ok(Math.abs(dd[2] + 25) < 1e-9);
  const mdd = maxDrawdown(Float64Array.from([100, 120, 90, 130]), ['2020-01-01', '2020-02-01', '2020-03-01', '2020-04-01']);
  assert.equal(mdd.peakDate, '2020-02-01');
  assert.equal(mdd.recoveryDate, '2020-04-01');
  const ann = annualReturns(Float64Array.from([100, 110, 121]), ['2019-12-31', '2020-12-31', '2021-12-31']);
  assert.ok(Math.abs(ann[1].ret - 10) < 1e-9 && Math.abs(ann[2].ret - 10) < 1e-9);
  const r = xirr([{ date: '2020-01-01', amount: 1000 }], 1100, '2021-01-01');
  assert.ok(Math.abs(r - 10) < 0.05, `TRI ${r}`);
});

test('runBacktest : deux stratégies sur le même calendrier, indicateurs complets', () => {
  const s = fake('2018-01-01', 1500, (i) => 100 * (1 + 0.0003 * i) * (1 + 0.05 * Math.sin(i / 20)));
  const res = runBacktest({
    start: '2018-01-01', initial: 10000, monthly: 1500, seed: 3,
    fees: { commissionPct: 0.08, commissionMin: 0.085, spreadPct: 0.05 },
    strategies: [
      { name: 'A', dca: 'laggard', rebalance: { band: true, minGapMonths: 3 }, lines: [{ index: 'w', weight: 80, band: 4, ter: 0.2 }, { index: 'w', leverage: 2, weight: 20, band: 4, ter: 0.5, extraCost: 0.3, te: 0.5 }] },
      { name: 'B', lines: [{ index: 'w', weight: 100, ter: 0.2 }] },
    ],
  }, { series: { w: s }, rate: flatRate(s, 2) });
  const [a, b] = res.results.map((r) => r.metrics);
  assert.equal(a.invested, b.invested);
  assert.ok(a.mdd.depth < b.mdd.depth, 'le levier creuse les baisses');
  assert.ok(a.levAvg > 1.15 && a.levAvg < 1.25);
  for (const k of ['cagr', 'vol', 'sharpe', 'sortino', 'calmar', 'irr']) assert.ok(Number.isFinite(a[k]), k);
  assert.ok(res.correlation > 0.9);
  // Même graine : même résultat.
  const again = runBacktest({ ...res.results[0], start: '2018-01-01', initial: 10000, monthly: 1500, seed: 3, fees: { commissionPct: 0.08, commissionMin: 0.085, spreadPct: 0.05 }, strategies: [res.results[0].strategy] }, { series: { w: s }, rate: flatRate(s, 2) });
  assert.equal(again.results[0].metrics.finalValue, a.finalValue);
});

test('calendrier commun : dates réunies, niveaux reportés les jours fériés', () => {
  const a = { dates: ['2020-01-02', '2020-01-03', '2020-01-06'], levels: [1, 2, 3] };
  const b = { dates: ['2020-01-02', '2020-01-06'], levels: [10, 30] };
  const m = alignSeries({ a, b }, ['a', 'b'], null);
  assert.deepEqual(m.dates, ['2020-01-02', '2020-01-03', '2020-01-06']);
  assert.deepEqual([...m.levels.b], [10, 10, 30]);
});

test('lecture des sources : MSCI, BCE, raccord et dividende estimé', () => {
  assert.deepEqual(parseMsciLevels({ indexes: { INDEX_LEVELS: [{ level_eod: 135.6, calc_date: 20001229 }] } }), [{ date: '2000-12-29', level: 135.6 }]);
  assert.deepEqual(parseEcbCsv('KEY,FREQ,TIME_PERIOD,OBS_VALUE\nA,D,2020-01-03,1.1\nA,D,2020-01-02,1.2\n'), [{ date: '2020-01-02', value: 1.2 }, { date: '2020-01-03', value: 1.1 }]);
  assert.deepEqual(asOf([{ date: '2020-01-02', value: 1 }], ['2020-01-01', '2020-01-05']), [null, 1]);
  const sp = splice([{ date: '2020-01-03', level: 200 }], [{ date: '2020-01-02', level: 50 }, { date: '2020-01-03', level: 100 }]);
  assert.deepEqual(sp, [{ date: '2020-01-02', level: 100 }, { date: '2020-01-03', level: 200 }]);
  assert.deepEqual(mergePoints([{ date: 'a', level: 1 }, { date: 'b', level: 2 }], [{ date: 'b', level: 3 }]), [{ date: 'a', level: 1 }, { date: 'b', level: 3 }]);
  const y = withYield([{ date: '2000-01-01', level: 100 }, { date: '2001-01-01', level: 100 }], 1);
  assert.ok(Math.abs(y[1].level - 101) < 0.01);
});

test('stratégie tirée de la cible : une ligne par poche, levier et fourchette repris', () => {
  const targets = [
    { kind: 'class', name: 'Actions', pct: 100 },
    { kind: 'pocket', name: 'Monde', pct: 70, min: 65, max: 75 },
    { kind: 'pocket', name: 'USA x2', pct: 20, min: 16, max: 24 },
    { kind: 'pocket', name: 'Europe Small', pct: 10 },
    { kind: 'pocket', name: 'Vide', pct: 0 },
  ];
  const positions = [
    { pocket: 'Monde', indexKey: 'msci_acwi', quantity: 10, price: 100 },
    { pocket: 'USA x2', indexKey: 'msci_usa', leverage: 2, quantity: 1, price: 50 },
    { pocket: 'Europe Small', label: 'Fonds Europe', quantity: 1, price: 30 },
  ];
  const { strategy, substitutes } = strategyFromTargets(targets, positions, ['msci_acwi', 'msci_usa', 'msci_europe', 'msci_world']);
  assert.deepEqual(strategy.lines.map((l) => [l.index, l.leverage, l.weight, l.band]), [['msci_acwi', 1, 70, 5], ['msci_usa', 2, 20, 4], ['msci_europe', 1, 10, 0]]);
  assert.equal(strategy.lines[1].td, 0.5);
  assert.equal(strategy.rebalance.band, true);
  assert.deepEqual(substitutes, [{ pocket: 'Europe Small', index: 'msci_europe' }]);
});

test('stratégie tirée de la cible : indice et levier cibles de la poche prioritaires sur les lignes détenues', () => {
  const targets = [
    { kind: 'pocket', name: 'Monde', pct: 60, indexKey: 'msci_acwi', leverage: 1 },
    { kind: 'pocket', name: 'USA x2', pct: 25, indexKey: 'msci_usa', leverage: 2 },
    { kind: 'pocket', name: 'Émergents', pct: 15, indexKey: 'msci_em' },
  ];
  const positions = [
    // Plus grosse ligne en MSCI World, mais la poche vise MSCI ACWI.
    { pocket: 'Monde', indexKey: 'msci_world', quantity: 10, price: 100 },
    { pocket: 'Monde', indexKey: 'msci_acwi', quantity: 2, price: 100 },
    // Ligne sans levier, mais la poche vise levier x2.
    { pocket: 'USA x2', indexKey: 'msci_usa', leverage: 1, quantity: 5, price: 100 },
    // Émergents : aucune position détenue.
  ];
  const { strategy, substitutes } = strategyFromTargets(targets, positions, ['msci_acwi', 'msci_usa', 'msci_em', 'msci_world']);
  assert.deepEqual(strategy.lines.map((l) => [l.index, l.leverage, l.weight]), [
    ['msci_acwi', 1, 60],
    ['msci_usa', 2, 25],
    ['msci_em', 1, 15],
  ]);
  assert.equal(strategy.lines[1].td, 0.5);
  assert.deepEqual(substitutes, []);
});

test('frais aberrants : bornés, et jamais plus que le montant de l’ordre (pas de valeur négative)', () => {
  assert.equal(tradeCost(1500, { commissionMin: 200000 }), 1500);
  assert.deepEqual(cleanFees({ commissionPct: '0.08', commissionMin: 200000, spreadPct: -1 }), { commissionPct: 0.08, commissionMin: 100, spreadPct: 0 });
  const s = { dates: [], levels: [] };
  for (let i = 0; i < 400; i++) {
    s.dates.push(new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10));
    s.levels.push(100 * 1.0003 ** i);
  }
  const rate = { dates: s.dates, levels: s.dates.map(() => 1) };
  const res = runBacktest({ start: '2020-01-01', initial: 200000, monthly: 1500, fees: { commissionPct: 0.08, commissionMin: 200000, spreadPct: 0.05 }, strategies: [{ name: 'B', lines: [{ index: 'w', leverage: 1, weight: 100 }], dca: 'laggard', rebalance: {} }] }, { series: { w: s }, rate });
  assert.ok(Math.min(...res.results[0].sim.value) >= 0);
  assert.ok(res.results[0].metrics.finalValue > 150000);
});
