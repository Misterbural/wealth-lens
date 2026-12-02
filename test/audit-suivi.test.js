// Non-régression du second passage de l'audit (après la PR #133) : variantes de A1, A2, A3, A4,
// A7, A8 et A9 qui donnaient encore un résultat faux. Données fictives, base en mémoire.
import './people.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { managementFees, mergeRefreshedPrices, performance, positionKey } from '../src/patrimoine-ledger.js';
import { monthlyReport } from '../src/patrimoine-report.js';
import { DEFAULT_SETTINGS, openStore } from '../src/patrimoine-store.js';
import { refreshPrices } from '../src/patrimoine-sync.js';
import { convertDated, fetchHistory } from '../src/quotes.js';
import { createAppServer } from '../src/server.js';

const pos = { envelope: 'CTO', label: 'ETF test', isin: 'IE00TEST00001', assetClass: 'Actions', quantity: 10, price: 100, priceDate: '2026-10-01', quoteSymbol: 'AAA' };
const key = positionKey(pos);
const mv = { date: '2026-10-01', type: 'achat', envelope: pos.envelope, label: pos.label, isin: pos.isin, quantity: 10, price: 100, fees: 0 };
const ts = (d) => Date.parse(d) / 1000;
const report = (positions, movements, prices) => monthlyReport({ data: { person: { id: 'alice', name: 'Alice' }, positions, movements, settings: structuredClone(DEFAULT_SETTINGS) }, month: '2026-10', prices, today: '2026-11-18' });

// ------------------------------------------------------------------ A1 + A9

test('A1 : clôture passée = dernier cours daté connu, avec ou sans mouvement ultérieur', () => {
  const prices = [{ key, date: '2026-10-01', price: 100 }, { key, date: '2026-10-31', price: 110 }];
  // Ligne au cours du 1er octobre, cours enregistré de 110 € le 31 : 1 100 €, pas 1 000 €.
  const stale = report([pos], [mv], prices);
  assert.equal(stale.bench.month.endValue, 1100);
  assert.equal(stale.bench.month.gain, 100);
  // Prix manuel actuel de 130 € sans date : ne vaut pas pour le 31 octobre.
  const undated = report([{ ...pos, price: 130, priceDate: null }], [mv], prices);
  assert.equal(undated.bench.month.endValue, 1100);
  // Même chose avec un mouvement en novembre.
  const moved = report([{ ...pos, quantity: 15, price: 130, priceDate: null }], [mv, { ...mv, date: '2026-11-03', quantity: 5, price: 125 }], prices);
  assert.equal(moved.bench.month.endValue, 1100);
  // Calcul du jour (fin = aujourd'hui) : le prix sans date reste la valeur de la ligne.
  assert.equal(performance({ keys: [key], positions: [{ ...pos, price: 130, priceDate: null }], movements: [mv], prices, end: '2026-11-18', asOf: '2026-11-18' }).endValue, 1300);
});

test('A9 : frais d’un mois passé au dernier cours daté connu, même sans mouvement ultérieur', () => {
  const accounts = [{ name: 'AV', kind: 'AV', fee: 1.2 }];
  const p = { ...pos, envelope: 'AV' };
  const ms = [{ ...mv, envelope: 'AV' }];
  const prices = [{ key: positionKey(p), date: '2026-10-31', price: 110 }];
  const fees = managementFees({ positions: [p], movements: ms, accounts, month: '2026-10', prices });
  assert.equal(fees[0].movement.price, 110);
  assert.equal(fees[0].movement.amount, 1.1); // 10 × 110 € × 1,2 % / 12
  // Prix sans date : seulement en dernier recours, après les cours datés.
  const undated = managementFees({ positions: [{ ...p, price: 130, priceDate: null }], movements: ms, accounts, month: '2026-10', prices });
  assert.equal(undated[0].movement.price, 110);
});

// ------------------------------------------------------------------ A8

test('A8 : une note enregistrée avant l’arrivée des cours n’est pas remplacée par l’ancienne', async () => {
  const source = readFileSync(new URL('../public/mobile.js', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('async function refreshPrices(ifStale)'), source.indexOf('hooks.refreshPrices = refreshPrices;'));
  let release;
  const response = new Promise((r) => (release = r));
  const state = { live: true, data: { notes: [{ body: 'Nouvelle note' }], positions: [{ ...pos }] } };
  const noop = () => {};
  const context = { state, pending: new Map(), edits: { seq: 0, inFlight: 0 }, api: () => response, base: () => '/api', render: noop, refreshSheet: noop, writeCache: noop, toast: noop, loadToday: async () => {}, mergeRefreshedPrices };
  vm.createContext(context);
  vm.runInContext(fn, context);
  // La note attendait déjà sa sauvegarde ; la sauvegarde finit (plus rien en attente), puis la
  // réponse de cours arrive avec l'ancienne note.
  const running = context.refreshPrices(true);
  release({ updated: 1, data: { notes: [{ body: 'Ancienne note' }], positions: [{ ...pos, price: 120, priceDate: '2026-11-17' }] } });
  await running;
  assert.equal(state.data.notes[0].body, 'Nouvelle note');
  assert.equal(state.data.positions[0].price, 120);
});

test('A8 : la révision n’est reprise que si la page et la réponse ne diffèrent que par les cours', () => {
  const page = { positions: [{ ...pos, comment: 'local' }], revisions: { positions: 'r1' } };
  mergeRefreshedPrices(page, { positions: [{ ...pos, price: 120 }], revisions: { positions: 'r2' } });
  assert.equal(page.revisions.positions, 'r1');
  const same = { positions: [{ ...pos, quoteSymbol: null }], revisions: { positions: 'r1' } };
  mergeRefreshedPrices(same, { positions: [{ ...pos, price: 120 }], revisions: { positions: 'r2' } });
  assert.equal(same.revisions.positions, 'r2');
  assert.equal(same.positions[0].quoteSymbol, 'AAA');
  // Symbole changé sur la page : le cours de l'ancien symbole n'est pas repris.
  const changed = { positions: [{ ...pos, quoteSymbol: 'BBB' }] };
  mergeRefreshedPrices(changed, { positions: [{ ...pos, price: 120 }] });
  assert.equal(changed.positions[0].price, 100);
});

// ------------------------------------------------------------------ A2

test('A2 : une ancienne page ne ramène pas l’ancien symbole', async () => {
  const s = await openStore(':memory:');
  try {
    s.write('alice', 'positions', [pos]);
    const old = s.read('alice');
    s.write('alice', 'positions', [{ ...pos, quoteSymbol: 'BBB' }], s.read('alice').revisions.positions);
    assert.throws(() => s.write('alice', 'positions', old.positions.map((p) => ({ ...p, comment: 'Note' })), old.revisions.positions), (e) => e.status === 409);
    assert.equal(s.read('alice').positions[0].quoteSymbol, 'BBB');
  } finally {
    s.close();
  }
});

test('A2 : passage en « manuel » ou changement de symbole pendant une synchro → cours ignoré', async () => {
  for (const change of [{ quoteSymbol: 'manuel', price: 95 }, { quoteSymbol: 'BBB', price: 95 }]) {
    const s = await openStore(':memory:');
    try {
      s.write('alice', 'positions', [pos]);
      const fetchQuotes = async (ps) => {
        s.write('alice', 'positions', [{ ...pos, ...change }]);
        return ps.map((_, index) => ({ index, price: 120, date: '2026-11-17', symbol: 'AAA' }));
      };
      const r = await refreshPrices(s, 'alice', { fetchQuotes, now: new Date('2026-11-17T19:00:00Z') });
      assert.equal(r.updated, 0);
      assert.equal(s.read('alice').positions[0].price, 95, change.quoteSymbol);
      assert.equal(s.read('alice').positions[0].quoteSymbol, change.quoteSymbol);
    } finally {
      s.close();
    }
  }
});

// ------------------------------------------------------------------ A3

test('A3 : la route journal exige les deux révisions', async () => {
  const server = createAppServer({ patrimoineDb: ':memory:', lensFile: null, computeLens: async () => ({ positions: [], rows: [] }), access: null });
  const s = await server.patrimoineStore();
  const id = s.defaultPerson();
  s.write(id, 'positions', [pos]);
  s.write(id, 'movements', [mv]);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const d = s.read(id);
    const post = (revs) => fetch(`http://127.0.0.1:${server.address().port}/api/patrimoine/${id}/journal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ movements: [...d.movements, { ...mv, date: '2026-11-02' }], positions: [{ ...pos, quantity: 20 }], ...(revs && { revs }) }) });
    for (const revs of [null, {}, { movements: d.revisions.movements }, { positions: d.revisions.positions }]) assert.equal((await post(revs)).status, 400);
    assert.equal(s.read(id).movements.length, 1);
    assert.equal((await post(d.revisions)).status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ------------------------------------------------------------------ A4

test('A4 : dates sans taux antérieur laissées de côté, pas de taux du jour en secours', async () => {
  const r = convertDated([{ date: '2025-06-02', price: 100 }, { date: '2026-02-02', price: 100 }], [{ date: '2026-01-02', price: 0.8 }]);
  assert.deepEqual(r.map((x) => [x.date, x.price]), [['2026-02-02', 80]]);
  assert.equal(r.incomplete, 1);
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => Response.json({ chart: { result: [String(url).includes('USDEUR')
    ? { meta: { currency: 'EUR', regularMarketPrice: 0.8 }, timestamp: [], indicators: { quote: [{ close: [] }] } }
    : { meta: { currency: 'USD' }, timestamp: [ts('2025-01-02')], indicators: { quote: [{ close: [100] }] } }] } });
  try {
    await assert.rejects(() => fetchHistory('USDTEST', '2025-01-01'), /change/);
  } finally {
    globalThis.fetch = original;
  }
});

// ------------------------------------------------------------------ A7

test('A7 : cours cotés demandés mais seulement des cours ajustés → rien plutôt que faux', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ chart: { result: [{ meta: { currency: 'EUR' }, timestamp: [ts('2026-01-31')], indicators: { quote: [{}], adjclose: [{ adjclose: [90] }] } }] } });
  try {
    assert.deepEqual(await fetchHistory('DIVTEST', '2026-01-31', '1d', { adjusted: false }), []);
    assert.deepEqual((await fetchHistory('DIVTEST', '2026-01-31')).map((x) => x.price), [90]);
  } finally {
    globalThis.fetch = original;
  }
});
