// Comparaison à l'indice : périodes non investies, mise, suivi d'un fonds d'une enveloppe à l'autre.
// Données inventées.
import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { groupKeys, isBondKey, isCryptoKey, isEquityKey, orderGroups, performance, positionKey, timeAxis } from '../src/patrimoine-ledger.js';
import { openStore } from '../src/patrimoine-store.js';
import { backfillPrices } from '../src/patrimoine-sync.js';
import { curveNotes, gapLength } from '../public/perf-gaps.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b} (±${tol})`);
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const plus = (d, n) => iso(Date.parse(d) + n * DAY);

/** Cours de clôture des jours ouvrés, marche reproductible. */
function market(from, to, seed = 7, vol = 0.02) {
  const out = [];
  let p = 100;
  let s = seed;
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const wd = new Date(t).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    p *= 1 + (s / 4294967296 - 0.48) * vol;
    out.push({ date: iso(t), price: p });
  }
  return out;
}
const END = '2026-12-01';
const INDEX = market('2023-01-02', END);
const close = (date, list = INDEX) => list.filter((p) => p.date <= date).at(-1).price;
const mv = (date, type, quantity, price, extra = {}) => ({ date, type, envelope: 'PEA', label: 'ETF Test', isin: 'FR1', quantity, price, ...extra });
const withIds = (ms) => ms.map((m, i) => ({ id: i + 1, ...m }));
const run = (movements, options = {}) => {
  const ms = withIds(movements);
  const keys = [...new Set(ms.map(positionKey))];
  return performance({ keys, positions: [], movements: ms, end: END, asOf: END, benchmark: INDEX, withCurve: true, ...options });
};
const held = (m, quantity, price = close(END)) => ({ envelope: m.envelope, label: m.label, isin: m.isin, assetClass: 'Actions', quantity, price, priceDate: END });
const asPrices = (keys, list = INDEX) => keys.flatMap((key) => list.map((p) => ({ key, ...p })));

test('indice : un fonds qui le copie a un écart nul, quels que soient achats, ventes et périodes sans rien', () => {
  let seed = 11;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  let withGaps = 0;
  for (let n = 0; n < 60; n++) {
    const ms = [];
    const qty = { PEA: 0, CTO: 0 };
    let i = Math.floor(rand() * 60);
    while (i < INDEX.length - 2) {
      const { date, price } = INDEX[i];
      const env = rand() < 0.6 ? 'PEA' : 'CTO';
      if (!qty[env] || rand() < 0.4) {
        const q = 5 + Math.floor(rand() * 20);
        ms.push(mv(date, 'achat', q, price, { envelope: env }));
        qty[env] += q;
      } else {
        const q = rand() < 0.7 ? qty[env] : Math.ceil(qty[env] / 2);
        ms.push(mv(date, 'vente', q, price, { envelope: env }));
        qty[env] -= q;
      }
      i += 1 + Math.floor(rand() * 120);
    }
    const keys = [...new Set(ms.map(positionKey))];
    const positions = Object.entries(qty).filter(([, q]) => q > 0).map(([envelope, q]) => held({ envelope, label: 'ETF Test', isin: 'FR1' }, q));
    for (const period of ['all', 'ytd', '1y']) {
      const r = run(ms, { positions, prices: asPrices(keys), period });
      if (r.gaps.length) withGaps++;
      near(r.bench.diff, 0, 1e-6);
      near(r.bench.twr, r.twr, 1e-6);
      near(r.bench.moneyPct ?? 0, r.moneyPct ?? 0, 1e-6);
      if (r.irr !== null && r.bench.irr !== null) near(r.bench.irr, r.irr, 1e-3);
      for (const p of r.curve) {
        if (p.value !== null) near(p.bench, p.value, 1e-6);
        near(p.benchPct, p.pct, 1e-6);
        near(p.benchMoneyPct, p.moneyPct, 1e-6);
      }
      if (r.curve.length) {
        const last = r.curve.at(-1);
        near(last.pct, r.twr, 1e-6);
        near(last.moneyPct, r.moneyPct, 1e-6);
      }
    }
  }
  assert.ok(withGaps > 30, `scénarios avec une période vide : ${withGaps}`);
});

test('indice : figé entre deux périodes investies, l’écart est la somme des écarts de chaque période', () => {
  const fund = market('2023-01-02', END, 99);
  const at = (d) => close(d, fund);
  const first = [mv('2024-01-02', 'achat', 10, at('2024-01-02')), mv('2024-04-02', 'vente', 10, at('2024-04-02'))];
  const second = [mv('2025-03-03', 'achat', 8, at('2025-03-03'))];
  const key = positionKey(first[0]);
  const prices = asPrices([key], fund);
  const position = held(first[0], 8, at(END));
  const all = run([...first, ...second], { positions: [position], prices });
  const a = run(first, { prices });
  const b = run(second, { positions: [position], prices });
  near(all.bench.diff, a.bench.diff + b.bench.diff);
  near(all.bench.gain, a.bench.gain + b.bench.gain);
  near(1 + all.bench.twr / 100, (1 + a.bench.twr / 100) * (1 + b.bench.twr / 100));
  near(1 + a.bench.twr / 100, close('2024-04-02') / close('2024-01-02'));
  assert.deepEqual(all.gaps, [{ from: '2024-04-02', to: '2025-03-03', days: 335 }]);
  assert.equal(all.exited, null);

  // La courbe n'a aucun point dans la période vide, sauf un repère sans montant ; les % n'y bougent pas.
  const inGap = all.curve.filter((p) => p.date > '2024-04-02' && p.date < '2025-03-03');
  assert.equal(inGap.length, 1);
  assert.equal(inGap[0].gap, true);
  assert.equal(inGap[0].value, null);
  const exit = all.curve.find((p) => p.date === '2024-04-02');
  const entry = all.curve.find((p) => p.date === '2025-03-03');
  near(entry.pct, exit.pct);
  near(entry.benchPct, exit.benchPct);
  near(exit.value, 10 * at('2024-04-02')); // valeur juste avant la vente, pas zéro
  near(exit.value - exit.bench, a.bench.diff);
  const last = all.curve.at(-1);
  near(last.value - last.bench, all.bench.diff);
});

test('indice : ligne vendue, la bourse d’après ne change plus rien', () => {
  const ms = [mv('2024-01-02', 'achat', 10, 100, { fees: 5 }), mv('2024-09-02', 'vente', 10, 120, { fees: 5 })];
  const crash = INDEX.map((p) => (p.date > '2024-09-02' ? { ...p, price: p.price * 0.5 } : p));
  const a = run(ms);
  const b = run(ms, { benchmark: crash });
  assert.deepEqual([a.bench.diff, a.bench.twr, a.bench.irr], [b.bench.diff, b.bench.twr, b.bench.irr]);
  assert.equal(a.exited, '2024-09-02');
  assert.equal(a.curve.at(-1).date, '2024-09-02');
  near(a.curve.at(-1).value, 1195); // reçu, frais déduits
  near(a.curve.at(-1).value - a.curve.at(-1).bench, a.bench.diff);
  // Rendement annuel sur la durée de détention, pas jusqu'à aujourd'hui.
  const long = run([mv('2023-01-02', 'achat', 10, 100), mv('2025-01-02', 'vente', 10, 121)]);
  near(long.twrYearly, 10, 0.05);
});

test('indice : dividende reçu après la vente compté chez vous, sans position dans l’indice', () => {
  const ms = [mv('2024-01-02', 'achat', 10, 100), mv('2024-09-02', 'vente', 10, 120)];
  const a = run(ms);
  const b = run([...ms, mv('2024-09-20', 'dividende', null, null, { amount: 30 })]);
  near(b.gain, a.gain + 30);
  near(b.bench.gain, a.bench.gain);
  near(b.curve.at(-1).value - b.curve.at(-1).bench, b.bench.diff);
  near(b.curve.at(-1).moneyPct, b.moneyPct);
});

test('TWR : petite ligne vendue avec des frais, plus jamais −100 %', () => {
  const r = run([mv('2026-01-05', 'achat', 1, 100, { fees: 1 }), mv('2026-02-05', 'vente', 1, 110, { fees: 3 })]);
  near(r.gain, 6);
  near(r.twr, (107 / 101 - 1) * 100);
  near(r.curve.at(-1).pct, r.twr);
  // Aller-retour dans la journée au milieu d'un historique : son résultat compte aussi.
  const day = run([mv('2026-01-05', 'achat', 1, 100), mv('2026-02-05', 'vente', 1, 110), mv('2026-03-05', 'achat', 1, 100), mv('2026-03-05', 'vente', 1, 90)]);
  near(day.twr, (1.1 * 0.9 - 1) * 100);
});

test('mise : une vente replacée ne compte qu’une fois, et le % a toujours le signe de la plus-value', () => {
  // 1 000 € placés, vendus 1 100 €, replacés : la mise reste 1 000 €.
  const ms = [mv('2024-01-02', 'achat', 10, 100), mv('2024-06-03', 'vente', 10, 110), mv('2024-06-04', 'achat', 11, 100)];
  const r = run(ms, { positions: [held(ms[0], 11, 110)] });
  near(r.invested, 2100);
  near(r.capital, 1000);
  near(r.gain, 210);
  near(r.moneyPct, 21);
  near(r.curve.at(-1).moneyPct, 21);

  // Petit achat au plus haut puis gros achat plus bas : support en baisse, argent en hausse.
  const dca = [mv('2026-10-01', 'achat', 5, 100), mv('2026-11-02', 'achat', 100, 88)];
  const d = run(dca, { positions: [held(dca[0], 105, 95)] });
  assert.ok(d.twr < 0 && d.gain > 0 && d.moneyPct > 0);
  const fr = { tr: (_en, f) => f, day: (x) => x, fmtPct: (v) => `${v.toFixed(1)} %`, fmtEuro: (v) => `${Math.round(v)} €`, hasBench: true };
  const notes = curveNotes(d, timeAxis(d.curve, d.gaps), fr);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /-5\.0 %.*vous gagnez 675 €/);
});

test('même fonds dans deux enveloppes : un seul suivi, sans repartir de zéro au transfert', () => {
  const ms = withIds([
    mv('2024-01-02', 'achat', 10, close('2024-01-02'), { envelope: 'CTO' }),
    mv('2026-10-05', 'vente', 10, close('2026-10-05'), { envelope: 'CTO' }),
    mv('2026-10-05', 'achat', 10, close('2026-10-05'), { envelope: 'Assurance-vie', isin: null }), // ISIN oublié : même nom
    mv('2025-01-02', 'achat', 1, 50, { envelope: 'AV 1', label: 'Fonds euros', isin: null }),
    mv('2025-01-02', 'achat', 1, 50, { envelope: 'AV 2', label: 'Fonds euros', isin: null }),
  ]);
  const positions = [held({ ...ms[2] }, 10)];
  const groups = orderGroups(groupKeys({ positions, movements: ms, by: 'support' }), positions);
  assert.deepEqual(groups.map((g) => g.name).sort(), ['ETF Test', 'Fonds euros · AV 1', 'Fonds euros · AV 2']);
  const etf = groups.find((g) => g.name === 'ETF Test');
  assert.deepEqual(etf.parts.map((p) => p.name), ['Assurance-vie', 'CTO']); // encore détenue d'abord
  const r = performance({ keys: etf.keys, positions, movements: ms, prices: asPrices(etf.keys), end: END, asOf: END, benchmark: INDEX, withCurve: true });
  assert.equal(r.start, '2024-01-02');
  assert.deepEqual(r.gaps, []);
  near(r.twr, (close(END) / close('2024-01-02') - 1) * 100);
  near(r.bench.diff, 0);
  near(r.capital, 10 * close('2024-01-02'));
});

test('cours : les frais de gestion ne font plus de pointe d’un jour sur la courbe', () => {
  const ms = [mv('2026-06-01', 'achat', 100, close('2026-06-01')), mv('2026-06-30', 'frais', 0.01, close('2026-06-30') * 1.1)];
  const key = positionKey(ms[0]);
  const r = run(ms, { positions: [held(ms[0], 99.99)], prices: asPrices([key]) });
  near(r.curve.find((p) => p.date === '2026-06-30').value, 99.99 * close('2026-06-30'), 1e-6);
  // Sans aucun autre cours autour, celui des frais sert encore.
  const alone = run(ms, { positions: [held(ms[0], 99.99)] });
  near(alone.curve.find((p) => p.date === '2026-06-30').value, 99.99 * close('2026-06-30') * 1.1, 1e-6);
});

test('indice : achat daté d’un samedi au cours du vendredi, pas à un cours glissé vers le lundi', () => {
  const index = [{ date: '2026-02-12', price: 100 }, { date: '2026-02-13', price: 100 }, { date: '2026-02-16', price: 110 }, { date: END, price: 110 }];
  const r = run([mv('2026-02-14', 'achat', 10, 100)], { benchmark: index, positions: [held(mv('', '', 0, 0), 10, 110)] });
  near(r.bench.gain, 100);
  near(r.bench.twr, 10);
});

test('axe des dates : période vide réduite à une bande, aller-retour exact, délais courts gardés', () => {
  const curve = [{ date: '2026-01-01' }, { date: END }];
  const gaps = [{ from: '2026-02-01', to: '2026-02-04', days: 3 }, { from: '2026-03-01', to: '2026-08-28', days: 180 }];
  const axis = timeAxis(curve, gaps);
  assert.equal(axis.breaks.length, 1);
  const [b] = axis.breaks;
  assert.ok((b.x1 - b.x0) / (axis.max - axis.min) < 0.05);
  for (let d = '2026-01-01'; d <= END; d = plus(d, 1)) assert.equal(axis.dateAt(axis.xOf(d) + 1), d);
  assert.equal(axis.xOf('2026-01-10'), Date.parse('2026-01-10')); // dates réelles avant la coupure
  near(axis.xOf('2026-10-11') - axis.xOf('2026-10-01'), 10 * DAY); // même échelle après
  assert.deepEqual(timeAxis(curve, []).breaks, []);
  assert.equal(gapLength(12, (_e, f) => f), '12 jours');
  assert.equal(gapLength(185, (_e, f) => f), '6 mois');
});

test('ligne vendue dans une enveloppe vidée : toujours comparée à l’indice', () => {
  assert.ok(isEquityKey([], 'pea|fr1', 'ETF Test'));
  assert.ok(isEquityKey([], 'cto|us1', 'Société Test'));
  assert.ok(!isEquityKey([], 'assurance-vie|fr1', 'ETF Test')); // une assurance-vie contient de tout
  assert.ok(!isEquityKey([], 'pierre en direct|parts atlas', 'Parts Atlas')); // enveloppe inconnue : aucune supposition
  assert.ok(isCryptoKey([], 'ledger|bitcoin', 'Bitcoin'));
  assert.ok(isBondKey([], 'pee|fr2', 'Fonds Oblig Ent EUR'));
});

test('historique : anciens cours hebdomadaires datés du dimanche retirés, cryptos intactes', async () => {
  const store = await openStore(':memory:');
  const line = (label, isin, assetClass) => ({ envelope: assetClass === 'Crypto' ? 'Ledger' : 'PEA', label, isin, assetClass, quantity: 10, price: 100, quoteSymbol: assetClass === 'Crypto' ? 'BTC-EUR' : 'TEST.PA' });
  const positions = [line('ETF Test', 'FR1', 'Actions'), line('Bitcoin', null, 'Crypto')];
  store.write('alice', 'positions', positions);
  store.write('alice', 'movements', positions.map((p) => ({ date: '2026-03-02', type: 'achat', envelope: p.envelope, label: p.label, isin: p.isin, quantity: 10, price: 100 })));
  // 2026-04-05 : dimanche de Pâques, suivi d'un lundi férié.
  const rows = positions.flatMap((p) => [['2026-02-15', 90], ['2026-03-01', 108], ['2026-04-02', 100], ['2026-04-05', 111], ['2026-04-07', 100]].map(([date, price]) => ({ key: positionKey(p), date, price, source: 'historique' })));
  store.addPrices('alice', [...rows, { key: positionKey(positions[0]), date: '2026-04-12', price: 105, source: 'cours' }]);
  await backfillPrices(store, 'alice', { force: true, fetchHistory: async () => [{ date: '2026-03-02', price: 100 }, { date: '2026-04-02', price: 100 }, { date: '2026-04-07', price: 100 }] });
  const dates = (p) => store.prices('alice').filter((x) => x.key === positionKey(p)).map((x) => x.date);
  assert.ok(!dates(positions[0]).includes('2026-04-05'));
  assert.ok(!dates(positions[0]).includes('2026-03-01')); // juste avant le premier cours quotidien
  assert.ok(dates(positions[0]).includes('2026-02-15')); // bien avant ce que la source couvre : gardé
  assert.ok(dates(positions[0]).includes('2026-04-12')); // relevé du soir : gardé
  assert.ok(dates(positions[1]).includes('2026-04-05'));
  // Source muette : rien n'est supprimé.
  store.addPrices('alice', [{ key: positionKey(positions[0]), date: '2026-04-05', price: 111, source: 'historique' }]);
  await backfillPrices(store, 'alice', { force: true, fetchHistory: async () => [] });
  assert.ok(dates(positions[0]).includes('2026-04-05'));
});

test('achat et vente le même jour : date de sortie connue, courbe et tableau d’accord', () => {
  const day = [mv('2026-06-10', 'achat', 10, 100), mv('2026-06-10', 'vente', 10, 124)];
  const r = run(day);
  assert.equal(r.start, '2026-06-10');
  assert.equal(r.exited, '2026-06-10');
  assert.equal(r.years, 0);
  assert.equal(r.curve.length, 1);
  const [p] = r.curve;
  near(p.value, 1240);
  near(p.net, 1000);
  near(p.pct, 24);
  near(p.moneyPct, r.moneyPct);
  near(p.value - p.bench, r.bench.diff);
  // Entre deux périodes investies : une étape de plus, l'écart à l'indice reste la somme des trois.
  const before = [mv('2026-01-05', 'achat', 10, 90), mv('2026-02-05', 'vente', 10, 95)];
  const after = [mv('2026-09-07', 'achat', 5, 100)];
  const all = run([...before, ...day, ...after]);
  assert.equal(all.episodes.length, 3);
  assert.equal(all.gaps.length, 2);
  near(all.bench.diff, [before, day, after].reduce((s, x) => s + run(x).bench.diff, 0), 1e-6);
  const last = all.curve.at(-1);
  near(last.value - last.bench, all.bench.diff, 1e-6);
});
