// Non-régression de l'audit de novembre 2026, lot 2 (A3) : un mouvement et les positions qui en
// découlent s'enregistrent ensemble ou pas du tout. Données fictives, base en mémoire.
import './people.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ledger, positionKey } from '../src/patrimoine-ledger.js';
import { createAppServer } from '../src/server.js';

const pos = { envelope: 'CTO', label: 'ETF test', isin: 'IE00TEST00001', assetClass: 'Actions', quantity: 10, price: 100, priceDate: '2026-10-01', quoteSymbol: 'TEST' };
const key = positionKey(pos);
const mv = { date: '2026-10-01', type: 'achat', envelope: pos.envelope, label: pos.label, isin: pos.isin, quantity: 10, price: 100, fees: 0 };

async function withServer(fn) {
  const server = createAppServer({ patrimoineDb: ':memory:', lensFile: null, computeLens: async () => ({ positions: [], rows: [] }), access: null });
  const s = await server.patrimoineStore();
  const id = s.defaultPerson();
  s.write(id, 'positions', [pos]);
  s.write(id, 'movements', [mv]);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = (action, body) => fetch(`http://127.0.0.1:${server.address().port}/api/patrimoine/${id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const state = () => {
    const d = s.read(id);
    return { journal: ledger(d.movements).get(key)?.quantity ?? 0, position: d.positions[0]?.quantity ?? null, movements: d.movements.length };
  };
  try {
    await fn({ s, id, post, state });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('A3 : achat après une modification faite sur un autre appareil → rien n’est écrit', () =>
  withServer(async ({ s, id, post, state }) => {
    const old = s.read(id);
    s.write(id, 'positions', old.positions.map((p) => ({ ...p, comment: 'Autre appareil' })));
    const r = await post('journal', {
      movements: [...old.movements, { ...mv, date: '2026-11-02' }],
      positions: old.positions.map((p) => ({ ...p, quantity: 20 })),
      revs: old.revisions,
    });
    assert.equal(r.status, 409);
    assert.deepEqual(state(), { journal: 10, position: 10, movements: 1 });
    assert.equal(s.read(id).positions[0].comment, 'Autre appareil');
  }));

test('A3 : achat, vente, modification et suppression d’un mouvement → journal et positions ensemble', () =>
  withServer(async ({ s, id, post, state }) => {
    const step = async (movements, quantity) => {
      const d = s.read(id);
      const r = await post('journal', { movements: movements(d.movements), positions: d.positions.map((p) => ({ ...p, quantity })), revs: d.revisions });
      assert.equal(r.status, 200);
      return r.json();
    };
    await step((ms) => [...ms, { ...mv, date: '2026-11-02' }], 20); // achat
    assert.deepEqual(state(), { journal: 20, position: 20, movements: 2 });
    await step((ms) => [...ms, { ...mv, type: 'vente', date: '2026-11-03', quantity: 5 }], 15); // vente
    assert.deepEqual(state(), { journal: 15, position: 15, movements: 3 });
    await step((ms) => ms.map((m) => (m.type === 'vente' ? { ...m, quantity: 4 } : m)), 16); // modification
    assert.deepEqual(state(), { journal: 16, position: 16, movements: 3 });
    await step((ms) => ms.filter((m) => m.type !== 'vente'), 20); // suppression
    assert.deepEqual(state(), { journal: 20, position: 20, movements: 2 });
  }));

test('A3 : une requête répétée ne s’applique pas deux fois, une erreur au milieu n’écrit rien', () =>
  withServer(async ({ s, id, post, state }) => {
    const old = s.read(id);
    const body = { movements: [...old.movements, { ...mv, date: '2026-11-02' }], positions: old.positions.map((p) => ({ ...p, quantity: 20 })), revs: old.revisions };
    assert.equal((await post('journal', body)).status, 200);
    // Réponse perdue, l'appareil renvoie la même requête : refusée, pas de deuxième achat.
    assert.equal((await post('journal', body)).status, 409);
    assert.deepEqual(state(), { journal: 20, position: 20, movements: 2 });
    // Positions invalides : les mouvements, valides, ne sont pas écrits non plus.
    const d = s.read(id);
    const bad = await post('journal', { movements: [...d.movements, { ...mv, date: '2026-11-04' }], positions: [{ ...pos, label: '' }], revs: d.revisions });
    assert.equal(bad.status, 400);
    assert.deepEqual(state(), { journal: 20, position: 20, movements: 2 });
  }));

test('A3 : l’appli et le site envoient mouvement et positions en une seule requête', () => {
  for (const file of ['../public/mobile-core.js', '../public/patrimoine-core.js']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(src, /\/journal`/, file);
    assert.match(src, /JOURNAL_PAIR = \{ movements: 'positions', positions: 'movements' \}/, file);
  }
});
