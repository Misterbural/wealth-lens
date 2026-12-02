// Non-régression de l'audit de novembre 2026, lot 1 (A1, A2, A5, A8, A9) : reproductions de
// l'annexe de l'audit, avec les résultats attendus une fois corrigé. Données fictives uniquement.
import './people.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { managementFees, performance, positionKey } from '../src/patrimoine-ledger.js';
import { monthlyReport } from '../src/patrimoine-report.js';
import { DEFAULT_SETTINGS, openStore } from '../src/patrimoine-store.js';
import { refreshPrices } from '../src/patrimoine-sync.js';
import { dayMoves } from '../src/patrimoine-today.js';

const pos = { envelope: 'CTO', label: 'ETF test', isin: 'IE00TEST00001', assetClass: 'Actions', quantity: 10, price: 100, priceDate: '2026-10-01', quoteSymbol: 'TEST' };
const key = positionKey(pos);
const mv = { date: '2026-10-01', type: 'achat', envelope: pos.envelope, label: pos.label, isin: pos.isin, quantity: 10, price: 100, fees: 0 };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);

// ------------------------------------------------------------------ A1

test('A1 : le bilan d’octobre ne bouge pas après un achat et un cours de novembre', () => {
  const data = (positions, movements) => ({ person: { id: 'alice', name: 'Alice' }, positions, movements, settings: structuredClone(DEFAULT_SETTINGS) });
  const octPrices = [{ key, date: '2026-10-01', price: 100 }, { key, date: '2026-10-31', price: 110 }];
  // Référence : bilan fait le 31 octobre au soir.
  const ref = monthlyReport({ data: data([{ ...pos, price: 110, priceDate: '2026-10-31' }], [mv]), month: '2026-10', prices: octPrices, today: '2026-10-31' });
  assert.equal(ref.bench.month.endValue, 1100);
  assert.equal(ref.bench.month.gain, 100);
  // Même bilan refait le 18 novembre, après un achat le 2 et un nouveau cours le 17.
  const later = monthlyReport({
    data: data([{ ...pos, quantity: 20, price: 130, priceDate: '2026-11-17' }], [mv, { ...mv, date: '2026-11-02', price: 130 }]),
    month: '2026-10',
    prices: [...octPrices, { key, date: '2026-11-17', price: 130 }],
    today: '2026-11-18',
  });
  assert.equal(later.bench.month.endValue, 1100);
  assert.equal(later.bench.month.gain, 100);
  near(later.bench.month.twr, ref.bench.month.twr);
});

test('A1 : un cours de novembre seul ne change pas octobre, une ligne vendue depuis reste comptée', () => {
  const octPrices = [{ key, date: '2026-10-01', price: 100 }, { key, date: '2026-10-31', price: 110 }];
  // Nouveau cours en novembre, aucun mouvement : la valeur d'octobre reste au cours du 31.
  const onlyPrice = performance({ keys: [key], positions: [{ ...pos, price: 150, priceDate: '2026-11-17' }], movements: [mv], prices: [...octPrices, { key, date: '2026-11-17', price: 150 }], end: '2026-10-31' });
  assert.equal(onlyPrice.endValue, 1100);
  assert.equal(onlyPrice.gain, 100);
  // Tout vendu le 5 novembre : plus de position, mais 10 parts détenues fin octobre.
  const sold = performance({ keys: [key], positions: [], movements: [mv, { ...mv, type: 'vente', date: '2026-11-05', price: 120 }], prices: octPrices, end: '2026-10-31' });
  assert.equal(sold.endValue, 1100);
  assert.equal(sold.gain, 100);
  assert.deepEqual(sold.warnings, []);
  // Période courante : la valeur finale reste celle des positions.
  const now = performance({ keys: [key], positions: [{ ...pos, price: 110, priceDate: '2026-10-31' }], movements: [mv], prices: octPrices, end: '2026-10-31' });
  assert.equal(now.endValue, 1100);
});

// ------------------------------------------------------------------ A2

test('A2 : une page restée ouverte ne ramène pas un ancien cours en enregistrant un commentaire', async () => {
  const s = await openStore(':memory:');
  try {
    s.write('alice', 'positions', [pos]);
    const old = s.read('alice');
    await refreshPrices(s, 'alice', { now: new Date('2026-11-17T19:00:00Z'), fetchQuotes: async () => [{ index: 0, price: 120, date: '2026-11-17', symbol: 'TEST' }] });
    const r = s.write('alice', 'positions', old.positions.map((p) => ({ ...p, comment: 'Note modifiée' })), old.revisions.positions);
    assert.equal(r.positions[0].price, 120);
    assert.equal(r.positions[0].priceDate, '2026-11-17');
    assert.equal(r.positions[0].comment, 'Note modifiée');
    // Prix saisi à la main (cotation « manuel ») : la valeur de la page fait foi.
    const manual = s.write('alice', 'positions', r.positions.map((p) => ({ ...p, quoteSymbol: 'manuel', price: 95 })));
    assert.equal(manual.positions[0].price, 95);
    // Changement de symbole : la page fait foi aussi (le cours suivra à la prochaine synchro).
    s.write('alice', 'positions', [{ ...pos, priceDate: '2026-11-17', price: 120 }], null, { quotes: true });
    const sym = s.write('alice', 'positions', [{ ...pos, quoteSymbol: 'AUTRE', price: 80 }]);
    assert.equal(sym.positions[0].price, 80);
    // Ligne sans cours synchronisé : prix saisi gardé.
    s.write('alice', 'positions', [{ ...pos, priceDate: null, quoteSymbol: null, price: 50 }], null, { quotes: true });
    assert.equal(s.write('alice', 'positions', [{ ...pos, priceDate: null, quoteSymbol: null, price: 55 }]).positions[0].price, 55);
  } finally {
    s.close();
  }
});

// ------------------------------------------------------------------ A5

test('A5 : pourcentage du jour = gain / valeur de la veille, cohérent avec le montant', () => {
  const two = [{ ...pos, label: 'A', isin: '', quantity: 1, price: 200, pocket: 'A' }, { ...pos, label: 'B', isin: '', quantity: 1, price: 100, pocket: 'B' }];
  const r = dayMoves(two, two.map((p) => ({ key: positionKey(p), date: '2026-10-01', price: p.price, prev: 100 })), '2026-10-01', { amounts: true });
  assert.equal(r.total, 50);
  assert.equal(r.gain, 100);
  assert.equal(r.value, 300);
  // Hausse et baisse qui se compensent : 0 %, 0 €.
  const comp = [{ ...two[0], price: 110 }, { ...two[1], price: 90 }];
  const c = dayMoves(comp, comp.map((p) => ({ key: positionKey(p), date: '2026-10-01', price: p.price, prev: 100 })), '2026-10-01', { amounts: true });
  assert.equal(c.total, 0);
  assert.equal(c.gain, 0);
});

// ------------------------------------------------------------------ A8

/** refreshPrices de l'appli (mobile.js) exécutée seule, avec une réponse retenue jusqu'à release. */
function mobileRefresh(data) {
  const source = readFileSync(new URL('../public/mobile.js', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('async function refreshPrices(ifStale)'), source.indexOf('hooks.refreshPrices = refreshPrices;'));
  let release;
  const response = new Promise((r) => (release = r));
  const state = { live: true, data };
  const pending = new Map();
  const edits = { seq: 0, inFlight: 0 };
  const noop = () => {};
  // Fusion des cours : même code que l'appli (patrimoine-ledger.js).
  const ledgerSrc = readFileSync(new URL('../src/patrimoine-ledger.js', import.meta.url), 'utf8');
  const merge = ledgerSrc.slice(ledgerSrc.indexOf('export function mergeRefreshedPrices'), ledgerSrc.indexOf('/** Montant brut')).replace('export ', '');
  const context = { state, pending, edits, api: () => response, base: () => '/api', render: noop, refreshSheet: noop, writeCache: noop, toast: noop, loadToday: async () => {}, positionKey };
  vm.createContext(context);
  vm.runInContext(`${merge}\n${fn}`, context);
  return { state, pending, edits, release, run: (ifStale) => context.refreshPrices(ifStale) };
}

test('A8 : une saisie faite pendant la mise à jour des cours n’est pas écrasée', async () => {
  const m = mobileRefresh({ notes: [{ body: 'Ancienne note' }], positions: [{ ...pos }] });
  const running = m.run(true);
  // Saisie pendant la requête : save() avance la génération et programme l'enregistrement.
  m.state.data.notes[0].body = 'Nouvelle note';
  m.edits.seq++;
  m.pending.set('notes', 123);
  m.release({ updated: 1, data: { notes: [{ body: 'Ancienne note' }], positions: [{ ...pos, price: 120, priceDate: '2026-11-17' }], pricesAt: '2026-11-17T19:00:00Z' } });
  await running;
  assert.equal(m.state.data.notes[0].body, 'Nouvelle note');
  // Les cours, eux, sont repris.
  assert.equal(m.state.data.positions[0].price, 120);
  assert.equal(m.state.data.pricesAt, '2026-11-17T19:00:00Z');
});

test('A8 : un enregistrement en cours protège aussi les données de l’écran', async () => {
  const m = mobileRefresh({ notes: [{ body: 'Envoyée' }], positions: [{ ...pos }] });
  m.edits.inFlight = 1;
  const running = m.run(true);
  m.release({ updated: 1, data: { notes: [{ body: 'Avant envoi' }], positions: [{ ...pos, price: 120, priceDate: '2026-11-17' }] } });
  await running;
  assert.equal(m.state.data.notes[0].body, 'Envoyée');
  assert.equal(m.state.data.positions[0].price, 120);
});

test('A8 : sans saisie entre-temps non plus, la réponse ne reprend que les cours', async () => {
  const m = mobileRefresh({ notes: [{ body: 'A' }], positions: [{ ...pos }], bankSynced: { x: 1 } });
  const running = m.run(true);
  m.release({ updated: 1, data: { notes: [{ body: 'B' }], positions: [{ ...pos, price: 120 }] } });
  await running;
  assert.equal(m.state.data.notes[0].body, 'A');
  assert.equal(m.state.data.positions[0].price, 120);
  assert.deepEqual(m.state.data.bankSynced, { x: 1 });
});

// ------------------------------------------------------------------ A9

test('A9 : frais d’octobre rattrapés après un achat de novembre, sur les parts d’octobre', async () => {
  const p = { ...pos, envelope: 'AV', quantity: 20 };
  const ms = [{ ...mv, envelope: 'AV' }, { ...mv, envelope: 'AV', date: '2026-11-02' }];
  const accounts = [{ name: 'AV', kind: 'AV', fee: 1.2 }];
  const fees = managementFees({ positions: [p], movements: ms, accounts, month: '2026-10' });
  assert.equal(fees.length, 1);
  assert.equal(fees[0].quantity, 0.01);
  // Vente totale en novembre : la ligne n'est plus dans les positions mais payait des frais en octobre.
  const sold = managementFees({ positions: [], movements: [{ ...mv, envelope: 'AV' }, { ...mv, envelope: 'AV', type: 'vente', date: '2026-11-03', price: 105 }], accounts, month: '2026-10' });
  assert.equal(sold.length, 1);
  assert.equal(sold[0].quantity, 0.01);
  // Cours de novembre plus haut : le montant d'octobre se calcule au cours connu fin octobre.
  const priced = managementFees({ positions: [{ ...p, price: 150, priceDate: '2026-11-17' }], movements: ms, accounts, month: '2026-10', prices: [{ key: positionKey(p), date: '2026-10-31', price: 110 }] });
  assert.equal(priced[0].movement.price, 110);
  assert.equal(priced[0].quantity, 0.01);

  // Par la base : premier passage prélève, deuxième passage ne prélève rien.
  const s = await openStore(':memory:');
  try {
    s.write('alice', 'accounts', accounts);
    s.write('alice', 'positions', [p]);
    s.write('alice', 'movements', ms);
    assert.equal(s.applyManagementFees('alice', '2026-10').length, 1);
    assert.equal(s.read('alice').positions[0].quantity, 19.99);
    assert.deepEqual(s.applyManagementFees('alice', '2026-10'), []);
    assert.equal(s.read('alice').positions[0].quantity, 19.99);
  } finally {
    s.close();
  }
});
