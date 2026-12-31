import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  accountList, addYears, ALL_BENCHMARKS, BOND_BENCHMARKS, bondSleeveOfKey, buyPriceAt, canSwap, deferredGains, groupClass, isBondKey, orderGroups, isCryptoKey, isEquityKey, isScpiKey, priceChanges, stepSeries, startingMovements, swapLinks, groupKeys, guessKind, immoAllowance, ledger, managementFees, performance, perfMovements, positionKey, priceIndex, priceSeries, saleTax, saleTaxes, saleTaxSummary, sessionPerformance, sessionStart, xirr,
} from '../src/patrimoine-ledger.js';
import { openStore } from '../src/patrimoine-store.js';
import { backfillPrices, refreshPrices, runSchedule } from '../src/patrimoine-sync.js';
import { parseCoingeckoChart, parseHyperliquidCandles, parseJustEtfChart, toEur } from '../src/quotes.js';

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b} (±${tol})`);
const mv = (date, type, extra) => ({ date, type, envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', ...extra });

test('échange crypto : relie ce qui est vendu à ce qui est acheté le même jour', () => {
  const day = '2024-06-02';
  const c = (type, label, amount, extra) => ({ date: day, type, envelope: 'Portefeuille', label, quantity: 1, amount, ...extra });
  const sell = (label, amount, extra) => c('vente', label, amount, { swap: true, ...extra });
  const buy = (label, amount, extra) => c('achat', label, amount, extra);
  const context = { accounts: [{ name: 'Portefeuille', kind: 'Crypto' }, { name: 'Titres', kind: 'CTO' }] };
  const shown = (ms) => {
    const links = swapLinks(ms, context);
    return ms.map((_, i) => (links.has(i) ? `${links.get(i).sold.map((k) => ms[k].label).join('+')}>${links.get(i).bought.map((k) => ms[k].label).join('+')}` : null));
  };
  // Un pour un ; l'ordre dans le journal ne compte pas.
  assert.deepEqual(shown([buy('ETH', 800), sell('BTC', 800)]), ['BTC>ETH', 'BTC>ETH']);
  // Deux ventes pour un achat.
  assert.deepEqual(shown([sell('SOL', 1200), sell('DOT', 300), buy('BTC', 1500)]), Array(3).fill('SOL+DOT>BTC'));
  // Achats en euros le même jour : laissés de côté.
  assert.deepEqual(shown([buy('SOL', 200), sell('BTC', 90), sell('DOT', 160), buy('SOL', 250), buy('SOL', 300)]), [null, 'BTC+DOT>SOL', 'BTC+DOT>SOL', 'BTC+DOT>SOL', null]);
  // Une vente pour deux achats, complétés par un peu d'argent.
  assert.deepEqual(shown([sell('ETH', 1000), buy('BTC', 500), buy('SOL', 510)]), Array(3).fill('ETH>BTC+SOL'));
  // Deux échanges distincts le même jour.
  assert.deepEqual(shown([sell('ETH', 1000), sell('DOT', 400), buy('BTC', 1000), buy('SOL', 400)]), ['ETH>BTC', 'DOT>SOL', 'ETH>BTC', 'DOT>SOL']);
  // Frais : on compare l'argent net des deux côtés.
  assert.deepEqual(shown([sell('ETH', 1000, { fees: 40 }), buy('BTC', 960)]), ['ETH>BTC', 'ETH>BTC']);
  // Rien de sûr : montants différents, autre jour, même crypto, vente en euros, achat d'actions, ou deux achats possibles.
  for (const ms of [
    [sell('ETH', 1000), buy('BTC', 900)],
    [sell('ETH', 1000), buy('BTC', 1000, { date: '2024-06-03' })],
    [sell('ETH', 1000), buy('ETH', 1000)],
    [c('vente', 'ETH', 1000), buy('BTC', 1000)],
    [sell('ETH', 1000), buy('ETF Monde', 1000, { envelope: 'Titres' })],
    [sell('ETH', 1000), buy('BTC', 1000), buy('SOL', 1000)],
  ]) assert.deepEqual(shown(ms), ms.map(() => null));
  // Deux ventes et deux achats de même montant : impossible de les séparer, l'échange est montré en entier.
  assert.deepEqual(shown([sell('ETH', 1000), sell('DOT', 1000), buy('BTC', 1000), buy('SOL', 1000)]), Array(4).fill('ETH+DOT>BTC+SOL'));
});

test('échange crypto : gain non réalisé, reporté dans la plus-value imposable jusqu’à une vraie vente', () => {
  const c = (date, type, label, quantity, amount, extra) => ({ date, type, envelope: 'Ledger', label, isin: null, quantity, amount, ...extra });
  const buys = [c('2024-01-02', 'achat', 'Bitcoin', 1, 1000), c('2024-06-02', 'vente', 'Bitcoin', 0.5, 800, { swap: true }), c('2024-06-02', 'achat', 'Hyperliquid', 40, 800)];
  const positions = [
    { envelope: 'Ledger', label: 'Bitcoin', assetClass: 'Crypto', quantity: 0.5, price: 2000 },
    { envelope: 'Ledger', label: 'Hyperliquid', assetClass: 'Crypto', quantity: 40, price: 30 },
  ];
  const tax = (movements, ps = positions) => saleTax({ account: { name: 'Ledger', kind: 'Crypto' }, positions: ps, movements });

  const btc = ledger(buys).get('ledger|bitcoin');
  near(btc.realized, 0);
  near(btc.deferred, 300);
  // Base = les 1 000 € vraiment dépensés, pas les 1 300 € de coûts affichés ligne par ligne.
  const r = tax(buys);
  near(r.basis, 1000);
  near(r.gain, 1200);
  near(r.deferred, 300);
  assert.ok(r.notes.some((n) => n.includes('300')));

  // La même vente en euros : gain réalisé, rien de reporté.
  const sold = buys.map(({ swap: _s, ...m }) => m);
  near(ledger(sold).get('ledger|bitcoin').realized, 300);
  near(tax(sold).basis, 1300);
  assert.equal(tax(sold).deferred, 0);

  // Vraie vente ensuite de 20 HYPE (coût 400 sur 1 300) : la même part du report sort de la base.
  const later = [...buys, c('2025-01-02', 'vente', 'Hyperliquid', 20, 600)];
  near(deferredGains(later).get('ledger'), 300 * (900 / 1300));
  const hype = ledger(later).get('ledger|hyperliquid');
  near(hype.realized, 200);
  near(hype.realized + hype.recaptured, 292.31); // gain imposable : 200 + 300 × 400 / 1 300
  near(tax(later, [positions[0], { ...positions[1], quantity: 20 }]).basis, 1000 * (900 / 1300));
  // Tout vendu : plus rien à reporter.
  const end = [...later, c('2025-02-02', 'vente', 'Hyperliquid', 20, 600), c('2025-02-02', 'vente', 'Bitcoin', 0.5, 900)];
  assert.equal(deferredGains(end).size, 0);
  // Gain imposable total = euros reçus (2 100) − euros dépensés (1 000).
  near([...ledger(end).values()].reduce((s, l) => s + l.realized + l.recaptured, 0), 1100);

  // Échange à perte : la perte est reportée elle aussi.
  near(tax([buys[0], c('2024-06-02', 'vente', 'Bitcoin', 0.5, 200, { swap: true }), c('2024-06-02', 'achat', 'Hyperliquid', 40, 200)]).basis, 1000);

  // Réservé aux ventes de cryptos, y compris une ligne absente de Positions.
  assert.equal(canSwap(buys[1], { positions }), true);
  assert.equal(canSwap(buys[1]), true);
  assert.equal(canSwap(buys[0], { positions }), false);
  assert.equal(canSwap(mv('2024-01-01', 'vente', { quantity: 1 })), false);
});

test('échange crypto : report suivi quand la crypto reçue est dans une autre enveloppe', () => {
  const c = (envelope, date, type, label, quantity, amount, extra) => ({ date, type, envelope, label, isin: null, quantity, amount, ...extra });
  const movements = [
    c('Clé', '2024-01-02', 'achat', 'Bitcoin', 1, 1000),
    c('Clé', '2024-06-02', 'vente', 'Bitcoin', 0.5, 800, { swap: true }),
    c('Plateforme', '2024-06-02', 'achat', 'Hyperliquid', 40, 800),
    c('Titres', '2024-01-02', 'achat', 'ETF', 10, 1000),
    c('Titres', '2024-07-02', 'vente', 'ETF', 5, 700),
  ];
  const pos = (envelope, label, assetClass, quantity, price) => ({ envelope, label, assetClass, quantity, price });
  const positions = [pos('Clé', 'Bitcoin', 'Crypto', 0.5, 2000), pos('Plateforme', 'Hyperliquid', 'Crypto', 40, 30), pos('Titres', 'ETF', 'Actions', 5, 140)];
  const taxes = (ms, ps = positions) => Object.fromEntries(saleTaxes({ accounts: accountList({ positions: ps, movements: ms }), positions: ps, movements: ms }).map((r) => [r.name, r]));

  const r = taxes(movements);
  near(r['Clé'].basis + r.Plateforme.basis, 1000);
  near(r.Plateforme.deferred, 300 * (800 / 1300));
  assert.ok(r.Plateforme.notes.some((n) => n.includes('toutes vos enveloppes crypto')));
  near(r.Titres.basis, 500); // la vente de l'ETF ne touche pas au report
  assert.equal(r.Titres.deferred, 0);

  // Bitcoin échangé en entier : tout le report suit la crypto reçue, dans l'autre enveloppe.
  const all = [movements[0], { ...movements[1], quantity: 1, amount: 1600 }, { ...movements[2], quantity: 80, amount: 1600 }];
  const ps = [{ ...positions[0], quantity: 0 }, { ...positions[1], quantity: 80 }];
  near(taxes(all, ps).Plateforme.basis, 1000);
  const sold = ledger([...all, c('Plateforme', '2025-01-02', 'vente', 'Hyperliquid', 80, 2000)], { positions: ps }).get('plateforme|hyperliquid');
  near(sold.realized + sold.recaptured, 1000);

  // Crypto logée dans un compte-titres : même suivi.
  near(taxes(movements.map((m) => (m.envelope === 'Plateforme' ? { ...m, envelope: 'Titres' } : m)), [positions[0], { ...positions[1], envelope: 'Titres' }, positions[2]]).Titres.deferred, 300 * (800 / 1300));
});

test('PRU : prix moyen pondéré frais compris, vente sans effet sur le PRU', () => {
  const book = ledger([
    mv('2024-01-10', 'achat', { quantity: 10, price: 100, fees: 2 }),
    mv('2024-06-10', 'achat', { quantity: 10, price: 120, fees: 2 }),
    mv('2024-09-10', 'vente', { quantity: 5, price: 130, fees: 1 }),
    mv('2024-10-10', 'dividende', { amount: 12 }),
  ]);
  const l = book.get(positionKey({ envelope: 'CTO', isin: 'FR0000000001' }));
  near(l.pru, 110.2);
  assert.equal(l.quantity, 15);
  near(l.cost, 1653);
  near(l.realized, 649 - 5 * 110.2);
  assert.equal(l.dividends, 12);
  assert.equal(l.lots[0].quantity, 5); // vente sur le premier lot (FIFO pour la durée de détention)
});

test('position de départ : PRU repris tel quel', () => {
  const l = [...ledger([mv('2023-01-01', 'reprise', { quantity: 50, price: 80, amount: 5000 })]).values()][0];
  assert.equal(l.pru, 80);
  assert.equal(l.invested, 5000); // valeur de marché ce jour-là pour la performance
});

test('TRI : un achat, doublé en un an', () => {
  near(xirr([{ date: '2023-01-01', amount: -100 }, { date: '2024-01-01', amount: 200 }]), 100, 0.01);
  assert.equal(xirr([{ date: '2023-01-01', amount: -100 }]), null);
});

test('série de cours : interpolation géométrique', () => {
  const s = priceSeries([{ date: '2024-01-01', price: 100 }, { date: '2024-01-03', price: 121 }]);
  near(s('2024-01-02'), 110);
  assert.equal(s('2023-01-01'), 100);
  assert.equal(s('2025-01-01'), 121);
});

test('TWR indépendant des apports, TRI pondéré par les montants', () => {
  // 100 € à 100, le cours passe à 50, on remet 1 000 € à 50, le cours revient à 100.
  const movements = [mv('2023-01-01', 'achat', { quantity: 1, price: 100 }), mv('2024-01-01', 'achat', { quantity: 20, price: 50 })];
  const positions = [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', quantity: 21, price: 100, priceDate: '2025-01-01' }];
  const r = performance({ keys: [positionKey(positions[0])], positions, movements, end: '2025-01-01' });
  near(r.twr, 0, 1e-9); // le support n'a rien gagné
  assert.ok(r.irr > 50); // mais l'argent mis au plus bas a doublé
  near(r.gain, 2100 - 1100);
  assert.equal(r.warnings.length, 0);
});

test('performance sur une période : valeur de départ tirée des cours', () => {
  const movements = [mv('2022-01-01', 'achat', { quantity: 10, price: 100 })];
  const positions = [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', quantity: 10, price: 121, priceDate: '2025-01-01' }];
  const prices = [{ key: positionKey(positions[0]), date: '2024-01-01', price: 110 }];
  const r = performance({ keys: [positionKey(positions[0])], positions, movements, prices, period: '1y', end: '2025-01-01' });
  assert.equal(r.start, '2024-01-01');
  near(r.startValue, 1100);
  near(r.twr, 10);
  near(r.twrYearly, 10, 0.05);
  near(r.irr, 10, 0.05);
});

test('support sans cours (fonds euros) : TRI seulement', () => {
  const m = [{ date: '2023-01-01', type: 'versement', envelope: 'AV', label: 'Fonds euros', amount: 1000 }, { date: '2024-01-01', type: 'versement', envelope: 'AV', label: 'Fonds euros', amount: 1000 }];
  const positions = [{ envelope: 'AV', label: 'Fonds euros', value: 2080 }];
  const r = performance({ keys: [positionKey(positions[0])], positions, movements: m, end: '2025-01-01', asOf: '2025-01-01' });
  assert.equal(r.twr, null);
  assert.ok(r.irr > 2 && r.irr < 3.5);
});

test('groupes par enveloppe et par poche', () => {
  const movements = [mv('2023-01-01', 'achat', { quantity: 1, price: 10 }), { ...mv('2023-01-01', 'achat', { quantity: 1, price: 10 }), envelope: 'PEA', label: 'B', isin: null }];
  const positions = [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', pocket: 'World' }, { envelope: 'PEA', label: 'B', pocket: 'World' }];
  assert.deepEqual(groupKeys({ positions, movements, by: 'envelope' }).map((g) => g.name), ['CTO', 'PEA']);
  const pockets = groupKeys({ positions, movements, by: 'pocket' });
  assert.equal(pockets.length, 1);
  assert.equal(pockets[0].keys.length, 2);
});

test('type d’enveloppe deviné', () => {
  assert.equal(guessKind('PEA-PME'), 'PEA-PME');
  assert.equal(guessKind('Contrat Generali'), 'AV');
  assert.equal(guessKind('Ledger'), 'Crypto');
  assert.equal(guessKind('BoursoBank', [{ assetClass: 'Liquidités' }]), 'Compte');
  assert.equal(guessKind('Direct', [{ assetClass: 'SCPI' }]), 'SCPI');
  assert.equal(guessKind('PEE'), 'PEE');
  assert.equal(addYears('2024-02-29', 1), '2025-02-28');
});

test('fiscalité PEA : moins de 5 ans, gain à attendre', () => {
  const positions = [{ envelope: 'PEA', label: 'X', quantity: 10, price: 150 }];
  const r = saleTax({ account: { name: 'PEA', kind: 'PEA', opened: '2023-03-01', contributions: 1000 }, positions, movements: [], date: '2026-11-04' });
  assert.equal(r.gain, 500);
  near(r.tax, 500 * 0.314);
  near(r.waitSaving, 500 * 0.128);
  assert.equal(r.unlockDate, '2028-03-01');
  assert.match(r.warning, /clôture du plan/);
  const later = saleTax({ account: { name: 'PEA', kind: 'PEA', opened: '2020-03-01', contributions: 1000 }, positions, movements: [], date: '2026-11-04' });
  near(later.tax, 500 * 0.186);
  assert.equal(later.warning, null);
});

test('fiscalité assurance-vie : abattement après 8 ans, versements du journal', () => {
  const positions = [{ envelope: 'AV', label: 'Fonds euros', value: 20000 }];
  const movements = [{ date: '2015-01-01', type: 'versement', envelope: 'AV', amount: 12000 }];
  const r = saleTax({ account: { name: 'AV', kind: 'AV', opened: '2015-01-01' }, positions, movements, date: '2026-11-04' });
  assert.equal(r.gain, 8000);
  near(r.tax, 8000 * 0.172 + 3400 * 0.075);
  const young = saleTax({ account: { name: 'AV', kind: 'AV', opened: '2022-01-01' }, positions, movements, date: '2026-11-04' });
  near(young.tax, 8000 * 0.3);
  near(young.waitSaving, 8000 * 0.128 - 3400 * 0.075);
});

test('fiscalité CTO par le PRU, données manquantes signalées', () => {
  const movements = [mv('2024-01-01', 'achat', { quantity: 10, price: 100 })];
  const positions = [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', quantity: 10, price: 130 }];
  const r = saleTax({ account: { name: 'CTO', kind: 'CTO' }, positions, movements });
  near(r.tax, 300 * 0.314);
  const missing = saleTax({ account: { name: 'CTO', kind: 'CTO' }, positions: [...positions, { envelope: 'CTO', label: 'Autre', quantity: 1, price: 10 }], movements });
  assert.equal(missing.tax, null);
  assert.deepEqual(missing.missing, ['PRU des lignes']);
});

test('fiscalité SCPI : abattements pour durée de détention', () => {
  assert.deepEqual(immoAllowance(5.9), { ir: 0, ps: 0 });
  near(immoAllowance(22).ir, 100);
  near(immoAllowance(30).ps, 100);
  const movements = [{ date: '2018-01-01', type: 'achat', envelope: 'Direct', label: 'SCPI', quantity: 10, price: 100 }];
  const positions = [{ envelope: 'Direct', label: 'SCPI', quantity: 10, price: 200, assetClass: 'SCPI' }];
  const r = saleTax({ account: { name: 'Direct' }, positions, movements, date: '2026-11-04' });
  assert.equal(r.kind, 'SCPI');
  // 8 ans de détention : abattements 18 % (impôt) et 4,95 % (prélèvements sociaux).
  near(r.tax, 1000 * 0.19 * 0.82 + 1000 * 0.172 * (1 - 0.0495));
  assert.ok(r.waitSaving > 0);
});

test('liste des enveloppes : réglages enregistrés et noms des positions', () => {
  const list = accountList({ positions: [{ envelope: 'PEA' }, { envelope: 'Ledger', assetClass: 'Crypto' }], movements: [], accounts: [{ name: 'PEA', kind: 'PEA', opened: '2019-01-01' }] });
  assert.deepEqual(list.map((a) => [a.name, a.kind, a.opened]), [['Ledger', 'Crypto', null], ['PEA', 'PEA', '2019-01-01']]);
});

test('stockage : mouvements, enveloppes, cours du jour et historique', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', assetClass: 'Actions', quantity: 10, price: 100, quoteSymbol: 'AAA.PA' }]);
  const data = store.write('alice', 'movements', [mv('2024-01-01', 'achat', { quantity: 10, price: 90 })]);
  assert.equal(data.movements.length, 1);
  assert.throws(() => store.write('alice', 'movements', [mv('2024-01-01', 'achat', { quantity: 0, price: 90 })]), /quantity/i);
  assert.throws(() => store.write('alice', 'movements', [mv('2024-13-01', 'achat', { quantity: 1, price: 90 })]), /date/i);
  store.write('alice', 'accounts', [{ name: 'CTO', kind: 'CTO', opened: '2020-01-01' }]);
  assert.equal(store.read('alice').accounts[0].opened, '2020-01-01');
  assert.throws(() => store.write('alice', 'accounts', [{ name: 'X', kind: 'Inconnu' }]), /unknown.*kind|invalid.*kind|unknown.*type/i);
  assert.equal(store.read('bob').movements.length, 0); // patrimoines indépendants

  await refreshPrices(store, 'alice', { fetchQuotes: async (ps) => ps.map((p, index) => ({ index, symbol: 'AAA.PA', price: 105, date: '2026-11-03' })) });
  assert.deepEqual(store.prices('alice').map((p) => [p.date, p.price]), [['2026-11-03', 105]]);

  const calls = [];
  const fetchHistory = async (symbol, from, interval) => {
    calls.push([symbol, from, interval]);
    return symbol === 'AAA.PA' ? [{ date: '2024-06-01', price: 95 }] : [];
  };
  const r = await backfillPrices(store, 'alice', { fetchHistory });
  assert.equal(r.added, 1);
  // Ligne suivie puis indices de comparaison, cours quotidiens.
  assert.deepEqual(calls, [['AAA.PA', '2024-01-01', '1d'], ['EUNL.DE', '2024-01-01', '1d'], ['SXR8.DE', '2024-01-01', '1d'], ['SXRV.DE', '2024-01-01', '1d'], ['XSX6.DE', '2024-01-01', '1d'], ['BTC-EUR', '2024-01-01', '1d'],
    // Indices obligataires : Yahoo, puis justETF par l'ISIN quand Yahoo ne renvoie rien.
    ['DBXP.DE', '2024-01-01', '1d'], ['justetf:LU0290356871', '2024-01-01', '1d'], ['DBXN.DE', '2024-01-01', '1d'], ['justetf:LU0290355717', '2024-01-01', '1d']]);
  assert.equal((await backfillPrices(store, 'alice', { fetchHistory })).skipped, true);

  const exported = store.exportAll();
  assert.equal(exported.people.alice.prices.length, 2);
  const other = await openStore(':memory:');
  other.importAll(exported);
  assert.equal(other.read('alice').movements.length, 1);
  assert.equal(other.prices('alice').length, 2);
});

test('démarrage sans historique : une position de départ par ligne, au cours du jour', async () => {
  const positions = [
    { envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', assetClass: 'Actions', quantity: 10, price: 50 },
    { envelope: 'PEE', label: 'FCPE', assetClass: 'Actions', value: 7000 },
    { envelope: 'BoursoBank', label: 'Compte courant', assetClass: 'Liquidités', value: 1000 },
    { envelope: 'CTO', label: 'Vide', assetClass: 'Actions', quantity: 0, price: 10 },
  ];
  const starts = startingMovements(positions, [], '2026-11-04');
  assert.deepEqual(starts.map((m) => [m.label, m.quantity, m.price, m.amount]), [['Fonds A', 10, 50, 500], ['FCPE', null, null, 7000]]);
  assert.equal(startingMovements(positions, starts, '2026-11-04').length, 0);
  const book = ledger(starts);
  assert.equal(book.get(positionKey(positions[1])).cost, 7000);
  // PRU corrigé ensuite à la main : la plus-value latente apparaît, la performance part de la valeur du jour.
  starts[0].price = 40;
  const r = saleTax({ account: { name: 'CTO', kind: 'CTO' }, positions: [positions[0]], movements: starts });
  near(r.gain, 100);
  const perf = performance({ keys: [positionKey(positions[0])], positions, movements: starts, end: '2026-11-04' });
  near(perf.gain, 0);
  const store = await openStore(':memory:');
  assert.equal(store.write('alice', 'movements', starts).movements.length, 2);
});

test('PEA sans versements connus : impôt non estimé plutôt que faux', () => {
  const positions = [{ envelope: 'PEA', label: 'X', quantity: 10, price: 150 }];
  const movements = [{ date: '2026-11-04', type: 'reprise', envelope: 'PEA', label: 'X', quantity: 10, price: 150, amount: 1500 }];
  const r = saleTax({ account: { name: 'PEA', kind: 'PEA', opened: '2020-01-01' }, positions, movements, date: '2026-11-04' });
  assert.equal(r.tax, null);
  assert.deepEqual(r.missing, ['versements cumulés']);
});

test('SCPI : loyers réinvestis comptés comme gain, impôt payé de sa poche comme apport', () => {
  const scpi = (date, type, extra) => ({ date, type, envelope: 'Direct', label: 'SCPI', ...extra });
  const movements = [
    scpi('2024-01-01', 'achat', { quantity: 100, price: 200 }),
    scpi('2025-01-01', 'reinvesti', { quantity: 5, price: 200 }),
  ];
  const positions = [{ envelope: 'Direct', label: 'SCPI', assetClass: 'SCPI', quantity: 105, price: 200, priceDate: '2026-01-01' }];
  const key = positionKey(positions[0]);
  const book = ledger(movements).get(key);
  assert.equal(book.quantity, 105);
  near(book.pru, 200); // les parts réinvesties entrent dans le prix de revient
  assert.equal(book.dividends, 1000);
  const gross = performance({ keys: [key], positions, movements, end: '2026-01-01' });
  near(gross.twr, 5); // prix stable : tout le gain vient du loyer réinvesti
  near(gross.gain, 1000);
  const net = performance({ keys: [key], positions, movements: [...movements, scpi('2025-06-01', 'impot', { amount: 300 })], end: '2026-01-01' });
  near(net.gain, 700);
  assert.ok(net.irr < gross.irr);
  assert.equal(ledger([...movements, scpi('2025-06-01', 'impot', { amount: 300 })]).get(key).pru, 200); // l'impôt ne change pas le PRU
});

test('loyer non réinvesti un mois : versé hors de la ligne, compté comme gain', () => {
  const m = [
    { date: '2024-01-01', type: 'achat', envelope: 'Direct', label: 'SCPI', quantity: 100, price: 200 },
    { date: '2025-01-01', type: 'dividende', envelope: 'Direct', label: 'SCPI', amount: 1000 },
  ];
  const positions = [{ envelope: 'Direct', label: 'SCPI', quantity: 100, price: 200, priceDate: '2026-01-01' }];
  const r = performance({ keys: [positionKey(positions[0])], positions, movements: m, end: '2026-01-01' });
  // Le loyer sorti compte comme un revenu de la période, sans baisser une seconde fois la valeur
  // des parts (audit A7) : 20 000 € → 20 000 € + 1 000 € versés = +5 %.
  near(r.twr, (21000 / 20000 - 1) * 100);
  near(r.gain, 1000);
});

test('ligne soldée : TWR de l’aller-retour, pas −100 %', () => {
  const ms = [mv('2026-01-02', 'achat', { quantity: 10, amount: 1000, fees: 2 }), mv('2026-06-02', 'vente', { quantity: 10, amount: 1100, fees: 2 })];
  const p = performance({ keys: [positionKey(ms[0])], positions: [], movements: ms, end: '2026-11-04' });
  near(p.twr, (1098 / 1002 - 1) * 100, 0.01);
  near(p.gain, 96);
});

const av = (date, type, extra) => ({ date, type, envelope: 'Horizon', label: 'Fonds B', isin: 'LU0000000002', ...extra });

test('frais de gestion en parts : moins de parts, aucun argent sorti, performance nette', () => {
  const ms = [av('2026-01-08', 'achat', { quantity: 50, amount: 5000 }), av('2026-01-31', 'frais', { quantity: 0.01, amount: 1 })];
  const l = [...ledger(ms).values()][0];
  near(l.quantity, 49.99, 1e-9);
  near(l.cost, 5000);
  assert.equal(l.withdrawn, 0);
  const pos = [{ envelope: 'Horizon', label: 'Fonds B', isin: 'LU0000000002', assetClass: 'Actions', quantity: 49.99, price: 100 }];
  const p = performance({ keys: [positionKey(pos[0])], positions: pos, movements: ms, end: '2026-02-01' });
  near(p.gain, -1);
  near(p.twr, -0.02, 0.001);
  assert.deepEqual(p.warnings, []);
});

test('frais de gestion du mois : taux annuel / 12, prorata le premier mois, une fois par mois', () => {
  const positions = [
    { envelope: 'Horizon', label: 'Fonds B', isin: 'LU0000000002', assetClass: 'Actions', quantity: 40, price: 140, priceDate: '2026-01-20' },
    { envelope: 'Horizon', label: 'SCPI C', assetClass: 'SCPI', quantity: 10, price: 0 },
    { envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', assetClass: 'Actions', quantity: 10, price: 100 },
  ];
  const accounts = [{ name: 'Horizon', kind: 'AV', fee: 0.35 }, { name: 'CTO', kind: 'CTO', fee: 1 }];
  const ms = [av('2026-01-08', 'achat', { quantity: 40, amount: 5000 }), mv('2026-01-02', 'achat', { quantity: 10, amount: 1000 })];
  const jan = managementFees({ positions, movements: ms, accounts, month: '2026-01' });
  assert.equal(jan.length, 1); // CTO : pas de frais de gestion ; SCPI sans cours laissée
  assert.equal(jan[0].movement.date, '2026-01-31');
  near(jan[0].movement.amount, Math.round(5600 * 0.0035 / 12 * (24 / 31) * 100) / 100, 1e-9);
  near(jan[0].quantity, jan[0].movement.amount / 140, 1e-6);
  const feb = managementFees({ positions, movements: ms, accounts, month: '2026-02' });
  near(feb[0].movement.amount, 1.63, 1e-9); // 5 600 € × 0,35 % / 12
  assert.equal(managementFees({ positions, movements: [...ms, feb[0].movement], accounts, month: '2026-02' }).length, 0);
  assert.equal(managementFees({ positions, movements: ms, accounts, month: '2025-12' }).length, 0); // ligne pas encore détenue
  assert.equal(managementFees({ positions, movements: [], accounts, month: '2026-02' }).length, 0); // ligne hors journal
});

test('frais de gestion automatiques : le dernier jour du mois, quantité de la position diminuée', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [{ envelope: 'Horizon', label: 'Fonds B', isin: 'LU0000000002', assetClass: 'Actions', quantity: 40, price: 140, quoteSymbol: 'manuel' }]);
  store.write('alice', 'movements', [av('2026-09-01', 'achat', { quantity: 40, amount: 5000 })]);
  store.write('alice', 'accounts', [{ name: 'Horizon', kind: 'AV', fee: 0.35 }]);
  assert.equal(store.read('alice').accounts[0].fee, 0.35);
  assert.throws(() => store.write('alice', 'accounts', [{ name: 'Horizon', kind: 'AV', fee: 35 }]), /fee/i);
  // 30 novembre 2026 après la clôture : rattrapage d'octobre puis novembre (septembre n'est plus rattrapé).
  const done = await runSchedule(store, { now: new Date('2026-11-30T17:00:00Z'), fetchQuotes: async () => [] });
  assert.ok(done.some((d) => d.includes('frais de gestion 2026-10')), done.join(' ; '));
  assert.ok(done.some((d) => d.includes('frais de gestion 2026-11')), done.join(' ; '));
  const data = store.read('alice');
  const fees = data.movements.filter((m) => m.type === 'frais');
  assert.deepEqual(fees.map((m) => m.date), ['2026-10-31', '2026-11-30']);
  near(data.positions[0].quantity, 40 - fees.reduce((s, m) => s + m.quantity, 0), 1e-6);
  const again = await runSchedule(store, { now: new Date('2026-11-30T17:10:00Z'), fetchQuotes: async () => [] });
  assert.ok(!again.some((d) => d.includes('frais')));
  assert.equal(store.read('alice').movements.filter((m) => m.type === 'frais').length, 2);
});

test('frais de gestion par trimestre : fin mars, juin, septembre, décembre, taux / 4', () => {
  const positions = [{ envelope: 'Spirit', label: 'SCPI D', assetClass: 'SCPI', quantity: 10, price: 200 }];
  const accounts = [{ name: 'Spirit', kind: 'AV', fee: 0.5, feePeriod: 'trimestre' }];
  const ms = [{ date: '2026-08-16', type: 'reprise', envelope: 'Spirit', label: 'SCPI D', quantity: 10, price: 200, amount: 2000 }];
  assert.equal(managementFees({ positions, movements: ms, accounts, month: '2026-08' }).length, 0);
  const sep = managementFees({ positions, movements: ms, accounts, month: '2026-09' });
  near(sep[0].movement.amount, Math.round(2000 * 0.005 / 4 * (46 / 92) * 100) / 100, 1e-9); // 16/08 → 30/09 sur 92 jours
  assert.equal(sep[0].movement.price, 200);
  const dec = managementFees({ positions, movements: ms, accounts, month: '2026-12' });
  near(dec[0].movement.amount, 2.5, 1e-9);
  assert.equal(managementFees({ positions, movements: [...ms, { ...dec[0].movement, date: '2026-11-30' }], accounts, month: '2026-12' }).length, 0);
});

test('indice de comparaison : mêmes montants aux mêmes dates, en euros', () => {
  const pos = [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', assetClass: 'Actions', quantity: 15, price: 120 }];
  const ms = [
    mv('2024-01-01', 'achat', { quantity: 10, price: 100 }),
    mv('2025-01-01', 'achat', { quantity: 10, price: 100 }),
    mv('2025-07-01', 'vente', { quantity: 5, price: 110 }),
  ];
  // Indice (en euros) : 100 → 150 → 120 → 180.
  const benchmark = [{ date: '2024-01-01', price: 100 }, { date: '2025-01-01', price: 150 }, { date: '2025-07-01', price: 120 }, { date: '2026-01-01', price: 180 }];
  // Prix des positions sans date : valables au jour du calcul (asOf), ici la fin de période.
  const r = performance({ keys: [positionKey(pos[0])], positions: pos, movements: ms, end: '2026-01-01', benchmark, asOf: '2026-01-01' });
  // Parts d'indice : 10 + 1000/150 − 550/120 ; valeur finale × 180.
  const units = 10 + 1000 / 150 - 550 / 120;
  near(r.bench.endValue, units * 180);
  near(r.gain, 1800 + 550 - 2000);
  near(r.bench.gain, units * 180 + 550 - 2000);
  near(r.bench.diff, r.gain - r.bench.gain);
  near(r.bench.twr, 80);
  assert.ok(r.bench.irr !== null && r.bench.irr > r.irr);
  // Courbe : une date par semaine, valeur finale réelle, indice et investi net cohérents.
  const c = performance({ keys: [positionKey(pos[0])], positions: pos, movements: ms, end: '2026-01-01', benchmark, withCurve: true, asOf: '2026-01-01' }).curve;
  assert.equal(c[0].date, '2024-01-01');
  assert.equal(c.at(-1).date, '2026-01-01');
  near(c.at(-1).value, 1800);
  near(c.at(-1).bench, r.bench.endValue);
  near(c.at(-1).net, 1450);
  near(c[0].bench, 1000);
  assert.ok(c.some((p) => p.date === '2025-07-01' && Math.abs(p.net - 1450) < 0.01));
  // Sans cours de l'indice avant le départ : pas de comparaison.
  assert.equal(performance({ keys: [positionKey(pos[0])], positions: pos, movements: ms, end: '2026-01-01', benchmark: benchmark.slice(1) }).bench, null);
  // Un fonds qui suit exactement l'indice : écart nul.
  const same = performance({ keys: [positionKey(pos[0])], positions: [{ ...pos[0], quantity: 10, price: 180 }], movements: [mv('2024-01-01', 'achat', { quantity: 10, price: 100 })], end: '2026-01-01', benchmark, asOf: '2026-01-01' });
  near(same.bench.diff, 0);
  near(same.bench.irr, same.irr, 1e-4);
});

test('performance : cours groupés par ligne (priceIndex) et cache partagé = même résultat que le tableau', () => {
  const ms = [mv('2024-01-02', 'achat', { quantity: 10, price: 100 }), mv('2024-06-03', 'achat', { quantity: 5, price: 110 }), { ...mv('2024-03-01', 'achat', { quantity: 2, price: 50 }), label: 'Fonds B', isin: 'FR0000000002' }];
  const positions = [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', quantity: 15, price: 130, assetClass: 'Actions' }, { envelope: 'CTO', label: 'Fonds B', isin: 'FR0000000002', quantity: 2, price: 60, assetClass: 'Actions' }];
  const keys = [...new Set(ms.map(positionKey))];
  const prices = [];
  for (const [i, d] of ['2024-02-01', '2024-04-01', '2024-08-01', '2024-10-01'].entries()) for (const k of keys) prices.push({ key: k, date: d, price: 100 + 5 * i });
  const opts = { keys, positions, movements: ms, end: '2024-12-31', withCurve: true, asOf: '2024-12-31' };
  const a = performance({ ...opts, prices });
  const cache = new Map();
  const b = performance({ ...opts, prices: priceIndex(prices), cache });
  const c = performance({ ...opts, prices: priceIndex(prices), cache });
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.ok(cache.size === keys.length);
  // Courbe quotidienne (jours ouvrés) et non plus hebdomadaire.
  assert.ok(a.curve.length > 200);
  // Rendement cumulé de la courbe : finit sur le TWR de la période.
  near(a.curve.at(-1).pct, a.twr, 1e-6);
  assert.equal(a.curve[0].pct, 0);
  // % argent : plus-value / sommes investies ; finit sur gain / (investi + valeur de départ).
  near(a.curve.at(-1).moneyPct, (a.gain / (a.invested + a.startValue)) * 100, 1e-6);
  assert.ok(a.curve.every((p) => ![0, 6].includes(new Date(`${p.date}T00:00:00Z`).getUTCDay()) || ms.some((m) => m.date === p.date) || p.date === a.end));
});

test('historique : lignes entièrement vendues retrouvées par leur ISIN, courbe justETF', async () => {
  const store = await openStore(':memory:');
  store.write('alice', 'positions', [{ envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', assetClass: 'Actions', quantity: 10, price: 100, quoteSymbol: 'AAA.PA' }]);
  store.write('alice', 'movements', [
    mv('2024-01-01', 'achat', { quantity: 10, price: 90 }),
    { ...mv('2023-05-02', 'achat', { quantity: 3, price: 40 }), label: 'Vendu', isin: 'IE00B4L5Y983' },
    { ...mv('2024-02-02', 'vente', { quantity: 3, price: 45 }), label: 'Vendu', isin: 'IE00B4L5Y983' },
  ]);
  const calls = [];
  const r = await backfillPrices(store, 'alice', {
    force: true,
    findSymbol: async (isin) => `justetf:${isin}`,
    fetchHistory: async (symbol, from, interval) => {
      calls.push([symbol, from, interval]);
      return [{ date: from, price: 42 }];
    },
  });
  assert.deepEqual(calls.slice(0, 2), [['AAA.PA', '2024-01-01', '1d'], ['justetf:IE00B4L5Y983', '2023-05-02', '1d']]);
  assert.equal(r.failed.length, 0);
  assert.ok(store.prices('alice').some((p) => p.key === 'cto|ie00b4l5y983' && p.price === 42));

  assert.deepEqual(parseJustEtfChart({ series: [{ date: '2024-01-02', value: { raw: 101.5, localized: '101,50' } }, { date: '2024-01-03', value: { raw: 0 } }, { date: '2024-01-04', value: 102 }] }), [
    { date: '2024-01-02', price: 101.5 },
    { date: '2024-01-04', price: 102 },
  ]);
});

test('enveloppe limitée à ses supports actuels : lignes vendues ignorées, arbitrages comptés comme achats', () => {
  const pee = (date, type, label, extra) => ({ date, type, envelope: 'PEE', label, isin: label === 'Actions' ? 'QS1' : label === 'Prudent' ? 'QS2' : null, ...extra });
  const ms = [
    { date: '2020-01-02', type: 'versement', envelope: 'PEE', amount: 1000 },
    pee('2020-01-02', 'achat', 'Prudent', { quantity: 100, price: 10 }),
    pee('2022-01-03', 'vente', 'Prudent', { quantity: 100, price: 9 }),
    pee('2022-01-03', 'achat', 'Actions', { quantity: 9, price: 100 }),
    pee('2023-01-02', 'achat', 'Actions', { quantity: 1, price: 120 }),
    mv('2021-01-04', 'achat', { quantity: 1, price: 50 }),
  ];
  const out = perfMovements(ms, [{ name: 'PEE', kind: 'PEE', perfHeldOnly: true }]);
  assert.deepEqual(out.map((m) => [m.date, m.envelope, m.label]), [['2022-01-03', 'PEE', 'Actions'], ['2023-01-02', 'PEE', 'Actions'], ['2021-01-04', 'CTO', 'Fonds A']]);
  const positions = [{ envelope: 'PEE', label: 'Actions', isin: 'QS1', quantity: 10, price: 130, assetClass: 'Actions' }];
  const pe = out.filter((m) => m.envelope === 'PEE');
  const r = performance({ keys: [...ledger(pe).keys()], positions, movements: pe, end: '2024-01-02', asOf: '2024-01-02' });
  assert.equal(r.start, '2022-01-03');
  near(r.invested, 1020);
  near(r.gain, 280);
  // Option non cochée : journal complet.
  assert.equal(perfMovements(ms, [{ name: 'PEE' }]), ms);
});

test('ligne vendue : un nom de fonds euros, monétaire ou SCPI n\'est pas un fonds actions', () => {
  const positions = [{ envelope: 'Horizon', label: 'MSCI World', isin: 'IE00X', assetClass: 'Actions', quantity: 10, price: 100 }];
  assert.equal(isEquityKey(positions, 'horizon|lu0000000001', 'CORUM EuroLife (fonds euros)'), false);
  assert.equal(isEquityKey(positions, 'horizon|etf monétaire'), false);
  assert.equal(isEquityKey(positions, 'horizon|lu0000000002', 'Amundi Nasdaq-100'), true);
});

test('cryptos : ligne vendue du Ledger reconnue comme crypto, historique CoinGecko un cours par jour', () => {
  const positions = [{ envelope: 'Ledger', label: 'Bitcoin', assetClass: 'Crypto', quantity: 0.4, price: 90000 }, { envelope: 'PEA', label: 'ETF', isin: 'FR1', assetClass: 'Actions', quantity: 1, price: 100 }];
  assert.equal(isCryptoKey(positions, 'ledger|hyperliquid', 'Hyperliquid'), true);
  assert.equal(isCryptoKey(positions, 'pea|fr2', 'Autre ETF'), false);
  assert.equal(isEquityKey(positions, 'ledger|hyperliquid'), false);
  const day = Date.parse('2026-01-01T00:00:00Z');
  assert.deepEqual(parseCoingeckoChart({ prices: [[day, 10], [day + 3600e3, 11], [day + 86400e3, 12], [day + 2 * 86400e3, 0]] }), [{ date: '2026-01-01', price: 11 }, { date: '2026-01-02', price: 12 }]);
});

test('Hyperliquid : bougies quotidiennes en dollars converties en euros au cours EUR/USD du jour', () => {
  const day = (d) => Date.parse(`${d}T00:00:00Z`);
  const usd = parseHyperliquidCandles([
    { t: day('2025-02-08'), c: '26.0' },
    { t: day('2025-02-06'), c: '20.8' },
    { t: day('2025-02-07'), c: '0' },
    { t: 'x', c: '5' },
  ]);
  assert.deepEqual(usd, [{ date: '2025-02-06', price: 20.8 }, { date: '2025-02-08', price: 26 }]);
  assert.deepEqual(parseHyperliquidCandles({ error: 'x' }), []);
  // Samedi 08/02 : cours EUR/USD du vendredi 07/02 ; avant le premier cours : premier cours connu.
  const eur = toEur([{ date: '2025-02-05', price: 10.4 }, ...usd], [{ date: '2025-02-07', price: 1.04 }, { date: '2025-02-06', price: 1.0 }]);
  near(eur[0].price, 10.4);
  near(eur[1].price, 20.8);
  near(eur[2].price, 25);
  assert.throws(() => toEur(usd, []), /EUR\/USD/);
});

test('SCPI : reconnue (même vendue), courbe sans indice, loyers réinvestis = gain, pas un versement', () => {
  const scpi = (date, type, extra) => ({ date, type, envelope: 'SCPI en direct', label: 'SCPI Atlantique', ...extra });
  const positions = [
    { envelope: 'SCPI en direct', label: 'SCPI Atlantique', assetClass: 'SCPI', quantity: 110, price: 200, priceDate: '2026-01-01' },
    { envelope: 'PEA', label: 'ETF', isin: 'FR1', assetClass: 'Actions', quantity: 1, price: 100 },
  ];
  const key = positionKey(positions[0]);
  assert.equal(isScpiKey(positions, key), true);
  assert.equal(isScpiKey(positions, 'av|scpi pierre zen', 'SCPI Pierre Zen'), true); // vendue, reconnue à son nom
  assert.equal(isScpiKey(positions, 'pea|fr1'), false);
  assert.equal(isEquityKey(positions, key), false);
  const movements = [
    scpi('2024-01-01', 'achat', { quantity: 100, price: 200 }),
    scpi('2024-07-01', 'reinvesti', { quantity: 5, price: 200 }),
    scpi('2025-01-01', 'reinvesti', { quantity: 5, price: 200 }),
  ];
  const r = performance({ keys: [key], positions, movements, end: '2026-01-01', withCurve: true });
  assert.equal(r.bench, null);
  near(r.invested, 20000); // les loyers réinvestis ne sont pas des versements
  near(r.gain, 2000);
  near(r.twr, 10);
  assert.ok(r.curve.length > 2);
  assert.ok(r.curve.every((p) => Math.abs(p.net - 20000) < 1e-6)); // investi net plat
  const after = r.curve.find((p) => p.date === '2024-07-01');
  near(after.value, 21000); // les parts réinvesties gonflent la valeur
  near(after.pct, 5);
  near(r.curve.at(-1).moneyPct, 10);
});

test('SCPI : changements de prix de part datés, en escalier, jamais écrasés par les cours du soir', async () => {
  const s = stepSeries([{ date: '2024-01-01', price: 200 }, { date: '2025-07-01', price: 205 }]);
  assert.equal(s('2023-06-01'), 200);
  assert.equal(s('2025-06-30'), 200);
  assert.equal(s('2025-07-01'), 205);
  assert.equal(s('2026-01-01'), 205);

  const scpi = (date, type, extra) => ({ date, type, envelope: 'SCPI en direct', label: 'SCPI Atlantique', ...extra });
  const positions = [{ envelope: 'SCPI en direct', label: 'SCPI Atlantique', assetClass: 'SCPI', quantity: 100, price: 205 }];
  const key = positionKey(positions[0]);
  const movements = [scpi('2024-01-01', 'achat', { quantity: 100, price: 200 })];
  const prices = [
    { key, date: '2024-01-01', price: 200, source: 'saisi' },
    { key, date: '2025-07-01', price: 205, source: 'saisi' },
    { key, date: '2025-07-10', price: 200, source: 'cours' }, // prix pas encore mis à jour ce soir-là : ignoré
  ];
  assert.deepEqual(priceChanges(prices, key), [{ date: '2024-01-01', price: 200, buy: null }, { date: '2025-07-01', price: 205, buy: null }]);
  const r = performance({ keys: [key], positions, movements, prices: priceIndex(prices), end: '2026-01-01', withCurve: true });
  const at = (d) => r.curve.find((p) => p.date === d).value;
  near(at('2025-06-30'), 20000); // pas de hausse étalée avant la date d'effet
  near(at('2025-07-01'), 20500); // tout le saut le jour du changement
  near(at('2025-07-10'), 20500);
  near(r.twr, 2.5);

  // Stockage : liste remplacée, protégée des cours enregistrés chaque soir.
  const store = await openStore(':memory:');
  store.write('alice', 'positions', positions);
  assert.deepEqual(store.setPriceChanges('alice', key, [{ date: '2025-07-01', price: 205 }, { date: '2024-01-01', price: 200, buy: 220 }]), [{ date: '2024-01-01', price: 200, buy: 220 }, { date: '2025-07-01', price: 205, buy: null }]);
  store.addPrices('alice', [{ key, date: '2025-07-01', price: 200, source: 'cours' }, { key, date: '2025-07-02', price: 205, source: 'cours' }]);
  assert.deepEqual(store.priceChangesAll('alice')[key], [{ date: '2024-01-01', price: 200, buy: 220 }, { date: '2025-07-01', price: 205, buy: null }]);
  assert.equal(store.prices('alice').find((p) => p.date === '2024-01-01').buy, 220); // export / import
  assert.equal(store.read('alice').positions[0].price, 205); // prix actuel = dernier prix de retrait
  assert.throws(() => store.setPriceChanges('alice', key, [{ date: '2025-07-01', price: 205 }, { date: '2025-07-01', price: 206 }]), /même date/);
  store.setPriceChanges('alice', key, [{ date: '2024-01-01', price: 200 }]);
  assert.deepEqual(store.priceChangesAll('alice')[key], [{ date: '2024-01-01', price: 200, buy: null }]);
  assert.equal(store.prices('alice').find((p) => p.date === '2025-07-02').source, 'cours'); // les autres cours restent
});

test('SCPI : parts au prix de retrait, achats au prix de souscription (perf négative des frais juste après l’achat)', () => {
  const positions = [{ envelope: 'SCPI en direct', label: 'SCPI Atlantique', assetClass: 'SCPI', quantity: 100, price: 180 }];
  const key = positionKey(positions[0]);
  const prices = [{ key, date: '2026-11-01', price: 180, buy: 200, source: 'saisi' }];
  const movements = [{ date: '2026-11-01', type: 'achat', envelope: 'SCPI en direct', label: 'SCPI Atlantique', quantity: 100, price: 200 }];
  const r = performance({ keys: [key], positions, movements, prices: priceIndex(prices), end: '2026-11-10', withCurve: true });
  near(r.invested, 20000);
  near(r.endValue, 18000);
  near(r.gain, -2000); // 10 % de frais de souscription
  near(r.twr, -10);
  near(r.curve[0].value, 18000);
  assert.equal(buyPriceAt([{ date: '2026-11-01', price: 180, buy: 200 }, { date: '2027-01-01', price: 185, buy: null }], '2027-02-01'), 200);
  assert.equal(buyPriceAt([{ date: '2026-11-01', price: 180, buy: 200 }], '2026-10-01'), null);
});

test('historique à une autre échelle que les cours payés : remis à l’échelle, pas de faux trou', () => {
  // Ligne achetée puis revendue cinq semaines plus tard ; la source d'historique donne des cours
  // 100 fois plus petits (part ajustée d'un regroupement survenu depuis, autre cotation…).
  const ms = [
    mv('2025-11-27', 'achat', { quantity: 6, price: 1486 }),
    mv('2025-12-31', 'vente', { quantity: 6, price: 1489.8 }),
  ];
  const key = positionKey(ms[0]);
  const prices = [];
  for (let d = Date.parse('2025-11-24'); d <= Date.parse('2026-01-05'); d += 86400000) {
    const date = new Date(d).toISOString().slice(0, 10);
    prices.push({ key, date, price: 14.86 + (date > '2025-12-15' ? 0.05 : 0) });
  }
  const c = performance({ keys: [key], positions: [], movements: ms, prices, end: '2026-01-05', withCurve: true }).curve;
  const mid = c.find((p) => p.date === '2025-12-10');
  near(mid.value, 6 * 1486, 1);
  assert.ok(c.filter((p) => p.date > '2025-11-27' && p.date < '2025-12-31').every((p) => p.pct > -1 && p.pct < 1));
  // Même échelle (écart normal de marché) : historique gardé tel quel.
  const same = prices.map((p) => ({ ...p, price: p.price * 100 * 1.02 }));
  const c2 = performance({ keys: [key], positions: [], movements: ms, prices: same, end: '2026-01-05', withCurve: true }).curve;
  near(c2.find((p) => p.date === '2025-12-10').value, 6 * 1486 * 1.02, 1);
});

test('Performance : lignes triées par classe (actions, cryptos, SCPI, obligations) puis par valeur', () => {
  const positions = [
    { envelope: 'AV', label: 'Fonds euros', assetClass: 'Fonds euros', value: 9000 },
    { envelope: 'AV', label: 'Obligations court terme', isin: 'FR0000000001', assetClass: 'Obligations', pocket: 'Court terme', value: 5000 },
    { envelope: 'AV', label: 'Bond long', isin: 'FR0000000002', assetClass: 'Obligations', pocket: 'Long terme', value: 4000 },
    { envelope: 'SCPI en direct', label: 'SCPI Pierre', assetClass: 'SCPI', value: 3000 },
    { envelope: 'Ledger', label: 'Bitcoin', assetClass: 'Crypto', value: 2000 },
    { envelope: 'PEA', label: 'Petit ETF', assetClass: 'Actions', value: 100 },
    { envelope: 'PEA', label: 'Gros ETF', assetClass: 'Actions', value: 50000 },
  ];
  const groups = positions.map((p) => ({ name: `${p.label} · ${p.envelope}`, keys: [positionKey(p)] }));
  groups.push({ name: 'Vieux fonds obligataire · AV', keys: ['av|vieux fonds obligataire'] });
  const labels = new Map([['av|vieux fonds obligataire', 'Vieux fonds obligataire']]);
  const sorted = orderGroups(groups, positions, labels);
  assert.deepEqual(sorted.map((g) => g.name), [
    'Gros ETF · PEA', 'Petit ETF · PEA', 'Bitcoin · Ledger', 'SCPI Pierre · SCPI en direct',
    'Obligations court terme · AV', 'Bond long · AV', 'Vieux fonds obligataire · AV', 'Fonds euros · AV',
  ]);
  assert.equal(groupClass(positions, ['av|vieux fonds obligataire'], labels), 'Obligations');
});

test('Performance : fonds obligataires reconnus et rangés dans leur poche (indice court / long terme)', () => {
  const positions = [
    { envelope: 'AV', label: 'Obligations court terme', isin: 'FR0000000001', assetClass: 'Obligations', pocket: 'Court terme', value: 5000 },
    { envelope: 'AV', label: 'Fonds oblig', isin: 'FR0000000002', assetClass: 'Obligations', pocket: 'Obligations long terme', value: 4000 },
    { envelope: 'AV', label: 'Fonds sans poche', assetClass: 'Obligations', value: 1000 },
  ];
  const k = positions.map(positionKey);
  assert.ok(isBondKey(positions, k[0]));
  assert.equal(bondSleeveOfKey(positions, k[0]), 'Court terme');
  assert.equal(bondSleeveOfKey(positions, k[1]), 'Long terme');
  assert.equal(bondSleeveOfKey(positions, k[2]), 'Long terme');
  // Ligne vendue : d'après son nom.
  assert.ok(isBondKey(positions, 'av|euro bond 1-3', 'Euro Bond 1-3'));
  assert.equal(bondSleeveOfKey(positions, 'av|euro bond 1-3', 'Euro Bond 1-3'), 'Court terme');
  assert.ok(!isEquityKey(positions, 'av|euro bond 1-3', 'Euro Bond 1-3'));
  assert.deepEqual(Object.keys(BOND_BENCHMARKS), ['Court terme', 'Long terme']);
  assert.ok(ALL_BENCHMARKS().some(([id]) => id === BOND_BENCHMARKS['Court terme'].id));
});

test('Performance : TRI annualisé masqué (null, irrShort) sous 90 jours de détention, calculé dès 90 jours', () => {
  // Position ouverte il y a 5 jours à -5 % : sans garde-fou, xirr extrapole à -97,7 %/an.
  const posShort = [{ envelope: 'CTO', label: 'ETF Récent', isin: 'FR0000000099', assetClass: 'Actions', quantity: 10, price: 95, priceDate: '2026-11-24' }];
  const msShort = [{ date: '2026-11-19', type: 'achat', envelope: 'CTO', label: 'ETF Récent', isin: 'FR0000000099', quantity: 10, price: 100 }];
  const bench = [{ date: '2026-11-19', price: 100 }, { date: '2026-11-24', price: 98 }];
  const rShort = performance({ keys: [positionKey(posShort[0])], positions: posShort, movements: msShort, end: '2026-11-24', asOf: '2026-11-24', benchmark: bench });
  near(rShort.gain, -50);
  near(rShort.twr, -5, 0.01);
  assert.equal(rShort.irr, null);
  assert.equal(rShort.irrShort, true);
  assert.equal(rShort.days, 5);
  assert.equal(rShort.bench.irr, null);

  // À 89 jours : toujours trop court (< 90 j).
  const ms89 = [{ date: '2026-08-27', type: 'achat', envelope: 'CTO', label: 'ETF Récent', isin: 'FR0000000099', quantity: 10, price: 100 }];
  const r89 = performance({ keys: [positionKey(posShort[0])], positions: posShort, movements: ms89, end: '2026-11-24', asOf: '2026-11-24' });
  assert.equal(r89.days, 89);
  assert.equal(r89.irr, null);
  assert.equal(r89.irrShort, true);

  // À 90 jours : TRI annualisé calculé normalement.
  const ms90 = [{ date: '2026-08-26', type: 'achat', envelope: 'CTO', label: 'ETF Récent', isin: 'FR0000000099', quantity: 10, price: 100 }];
  const r90 = performance({ keys: [positionKey(posShort[0])], positions: posShort, movements: ms90, end: '2026-11-24', asOf: '2026-11-24' });
  assert.equal(r90.days, 90);
  assert.equal(r90.irrShort, false);
  assert.ok(Number.isFinite(r90.irr) && r90.irr < 0);
});

test('saleTaxSummary sépare bien le ratio d’impôt (taxPct) et le ratio de plus-values imposables (gainPct)', () => {
  // 8 000 € d'impôt, 40 000 € de plus-values imposables, 200 000 € de patrimoine.
  const s = saleTaxSummary([
    { tax: 5000, gain: 25000, waitSaving: 500 },
    { tax: 3000, gain: 15000, waitSaving: 0 },
    { tax: 0, gain: -2000, waitSaving: 0 },
    { tax: null, gain: 10000, waitSaving: 0 }, // enveloppe inconnue : exclue des totaux connus
  ], 200000);
  assert.equal(s.knownCount, 3);
  assert.equal(s.totalCount, 4);
  assert.equal(s.totalTax, 8000);
  assert.equal(s.totalGain, 40000);
  assert.equal(s.totalWait, 500);
  assert.equal(s.netAfterTax, 200000 - 8000);
  near(s.taxPct, 4, 0.05);
  near(s.gainPct, 20, 0.05);
  assert.ok(s.gainPct > s.taxPct * 4);
});

test('départ de période un jour sans cotation : dernière clôture connue, pas un cours interpolé', () => {
  const run = ({ prices: pts, from, end, price, crypto = false }) => {
    const pos = { envelope: 'PEA', label: crypto ? 'Bitcoin' : 'ETF démo', isin: crypto ? '' : 'FR0000000001', quantity: 100, price, priceDate: end, assetClass: crypto ? 'Crypto' : 'Actions' };
    const key = positionKey(pos);
    const movements = [{ date: '2026-10-01', type: 'achat', envelope: 'PEA', label: pos.label, isin: pos.isin, quantity: 100, price: 30, amount: 3000 }];
    return performance({ keys: [key], positions: [pos], movements, prices: new Map([[key, pts]]), from, end, asOf: end }).twr;
  };
  const near = (a, b) => Math.abs(a - b) < 0.01;
  // Lundi 30/11 en « 1J » (départ dimanche) : +1,88 % depuis la clôture de vendredi, pas les 2/3 de la hausse comptés d'avance.
  assert.ok(near(run({ prices: [{ date: '2026-11-26', price: 31.2 }, { date: '2026-11-27', price: 31.095 }], from: '2026-11-29', end: '2026-11-30', price: 31.68 }), 1.88));
  // Lendemain de Noël (bourse fermée le 25) : départ le 25 = clôture du 24.
  assert.ok(near(run({ prices: [{ date: '2026-12-24', price: 30 }, { date: '2026-12-28', price: 31 }], from: '2026-12-25', end: '2026-12-28', price: 31 }), 3.33));
  // Crypto (cote le week-end) : le cours du dimanche enregistré sert de départ.
  assert.ok(near(run({ prices: [{ date: '2026-11-27', price: 30 }, { date: '2026-11-29', price: 33 }], from: '2026-11-29', end: '2026-11-30', price: 33.33, crypto: true }), 1));
});

test('plafond de versements : PEA 150 000 €, PEA-PME limité au reste des 225 000 €, retraits sans effet', async () => {
  const { contributionCeilings } = await import('../src/patrimoine-ledger.js');
  const c = contributionCeilings({
    positions: [{ envelope: 'PEA', label: 'ETF' }, { envelope: 'PEA-PME', label: 'ETF PME' }, { envelope: 'CTO', label: 'Action' }],
    movements: [
      { date: '2025-11-26', type: 'versement', envelope: 'PEA', amount: 40000 },
      { date: '2026-03-01', type: 'retrait', envelope: 'PEA', amount: 5000 },
      { date: '2025-08-04', type: 'versement', envelope: 'PEA-PME', amount: 5000 },
      { date: '2025-01-01', type: 'versement', envelope: 'CTO', amount: 1000 },
    ],
    accounts: [{ name: 'PEA', kind: 'PEA', opened: '2018-03-12', contributions: 20000 }, { name: 'PEA-PME', kind: 'PEA-PME', opened: '2023-02-06' }],
  });
  assert.deepEqual(Object.keys(c).sort(), ['PEA', 'PEA-PME']);
  assert.equal(c.PEA.ceiling, 150000);
  assert.equal(c.PEA.paid, 60000);
  assert.equal(c.PEA.remaining, 90000);
  assert.ok(Math.abs(c.PEA.pct - 40) < 0.01);
  assert.equal(c.PEA.incomplete, false);
  assert.equal(c['PEA-PME'].ceiling, 225000 - 60000);
  assert.equal(c['PEA-PME'].paid, 5000);
  // Ouvert deux ans avant le premier versement du journal, sans versements antérieurs saisis.
  assert.equal(c['PEA-PME'].incomplete, true);
  const full = contributionCeilings({ positions: [], movements: [{ date: '2020-01-02', type: 'versement', envelope: 'PEA', amount: 160000 }], accounts: [{ name: 'PEA', kind: 'PEA', opened: '2020-01-01' }] });
  assert.equal(full.PEA.pct, 100);
  assert.equal(full.PEA.remaining, 0);
  assert.equal(full.PEA.incomplete, false);
});

test('période 1 jour : la dernière séance, y compris après minuit et le week-end ; cryptos sur la veille', () => {
  const etf = { envelope: 'PEA', label: 'ETF', isin: 'FR0000000001', quantity: 10, price: 110, priceDate: '2026-12-18', assetClass: 'Actions' };
  const btc = { envelope: 'Crypto', label: 'Bitcoin', isin: '', quantity: 1, price: 90, priceDate: '2026-12-20', assetClass: 'Crypto' };
  const [kEtf, kBtc] = [etf, btc].map(positionKey);
  const positions = [etf, btc];
  const movements = [
    { date: '2026-10-01', type: 'achat', envelope: 'PEA', label: 'ETF', isin: 'FR0000000001', quantity: 10, price: 80, amount: 800 },
    { date: '2026-10-01', type: 'achat', envelope: 'Crypto', label: 'Bitcoin', isin: '', quantity: 1, price: 50, amount: 50 },
  ];
  const prices = [
    { key: kEtf, date: '2026-12-17', price: 100 }, { key: kEtf, date: '2026-12-18', price: 110 },
    { key: kBtc, date: '2026-12-19', price: 100 }, { key: kBtc, date: '2026-12-20', price: 90 },
  ];
  const asOf = '2026-12-20'; // dimanche
  assert.equal(sessionStart(positions, asOf), '2026-12-17');
  assert.equal(sessionStart([btc], asOf), '2026-12-19');
  assert.equal(sessionStart([{ ...etf, priceDate: '2026-11-01' }], asOf), '2026-12-19'); // cours périmé ignoré
  const run = (keys) => sessionPerformance({ keys, positions, movements, prices, asOf });
  near(run([kEtf]).gain, 100);
  near(run([kEtf]).twr, 10);
  near(run([kBtc]).gain, -10);
  near(run([kEtf, kBtc]).gain, 90);
  near(run([kEtf, kBtc]).twr, (10 * 1000 - 10 * 100) / 1100);

  // Avec le détail « Aujourd'hui » : la crypto suit ses 24 dernières heures, comme dans ce détail.
  const day = { lines: [{ name: 'Bitcoin', crypto: true, change: 20 }, { name: 'ETF', crypto: false, change: 3 }] };
  const live = (keys, d = day) => sessionPerformance({ keys, positions, movements, prices, asOf, day: d });
  near(live([kBtc]).gain, 15); // 90 € contre 75 € il y a 24 h
  near(live([kBtc]).twr, 20);
  near(live([kEtf]).gain, 100); // bourse : inchangé
  near(live([kEtf, kBtc]).gain, 115);
  near(live([kEtf, kBtc]).twr, (100 + 15) / (1000 + 75) * 100);
  near(live([kBtc], { lines: [] }).gain, -10); // crypto absente du détail : depuis la veille
});

test('ligne achetée puis vendue le même jour : le rendement est celui de l’aller-retour', () => {
  const sold = { envelope: 'CTO', label: 'Fonds A', isin: 'FR0000000001', quantity: 0, price: 124, priceDate: '2026-06-10', assetClass: 'Actions' };
  const movements = [
    mv('2026-06-10', 'achat', { quantity: 10, price: 100, amount: 1000 }),
    mv('2026-06-10', 'vente', { quantity: 10, price: 124, amount: 1240 }),
  ];
  const r = performance({ keys: [positionKey(sold)], positions: [sold], movements, end: '2026-06-20', asOf: '2026-06-20' });
  near(r.gain, 240);
  near(r.twr, 24);
});

test('saleTaxSummary ne compte pas les enveloppes vides', () => {
  const s = saleTaxSummary([{ tax: 10, gain: 100, value: 1000, basis: 900 }, { tax: 0, gain: 0, value: 0, basis: 0 }], 1000);
  assert.deepEqual([s.knownCount, s.totalCount], [1, 1]);
});
