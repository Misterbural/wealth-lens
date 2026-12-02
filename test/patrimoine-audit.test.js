import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openStore } from '../src/patrimoine-store.js';
import { alignHistory } from '../src/patrimoine-ledger.js';

const pos = (label, quantity, price = 100) => ({ envelope: 'PEA', label, assetClass: 'Actions', quantity, price });

test('une page périmée ne peut plus écraser une collection changée ailleurs', async () => {
  const store = await openStore(':memory:');
  const loaded = store.write('alice', 'positions', [pos('World', 10)]);
  const rev = loaded.revisions.positions;
  assert.equal(typeof rev, 'string');
  // Même révision : enregistrement accepté, nouvelle révision renvoyée.
  const saved = store.write('alice', 'positions', [pos('World', 11)], rev);
  assert.notEqual(saved.revisions.positions, rev);
  // La page qui avait encore l'ancienne révision est refusée (409), rien n'est écrasé.
  assert.throws(() => store.write('alice', 'positions', [pos('World', 9)], rev), (e) => e.status === 409);
  assert.equal(store.read('alice').positions[0].quantity, 11);
  // Sans révision (ancienne page en cache) : comportement d'avant, accepté.
  store.write('alice', 'positions', [pos('World', 12)]);
  assert.equal(store.read('alice').positions[0].quantity, 12);
  store.close();
});

test('les cours du jour ne changent pas la révision des positions', async () => {
  const store = await openStore(':memory:');
  const a = store.write('alice', 'positions', [pos('World', 10, 100)]).revisions.positions;
  const b = store.write('alice', 'positions', [{ ...pos('World', 10, 104), priceDate: '2026-11-10' }]).revisions.positions;
  assert.equal(a, b);
  assert.notEqual(a, store.write('alice', 'positions', [pos('World', 10.5, 104)]).revisions.positions);
  store.close();
});

test('alignHistory : écart d’échelle retrouvé avec le cours le plus proche (5 jours)', () => {
  const stored = [];
  for (let d = 1; d <= 28; d++) stored.push({ date: `2026-02-${String(d).padStart(2, '0')}`, price: 10 + d / 10 });
  // Cours payés 100 fois plus hauts (autre part du fonds) : historique remis à l'échelle.
  const traded = [{ date: '2026-02-05', price: 1050 }, { date: '2026-02-20', price: 1200 }];
  const out = alignHistory(stored, traded);
  assert.ok(Math.abs(out[0].price - 1010) < 1e-6);
  // Aucun cours à moins de 5 jours : historique gardé tel quel.
  assert.equal(alignHistory(stored, [{ date: '2026-04-01', price: 5000 }]), stored);
});

test('apports : plus d’apport mensuel après la date du dernier palier (vide = sans fin)', async () => {
  const { contributionFor } = await import('../src/patrimoine-model.js');
  const s = (contributions) => ({ projection: { contributions, extraYearly: 1200 } });
  const bounded = s([{ until: '2026-12', monthly: 1500 }, { until: '2030-06', monthly: 1700 }]);
  assert.equal(contributionFor(bounded, '2026-12'), 1600);
  assert.equal(contributionFor(bounded, '2030-06'), 1800);
  assert.equal(contributionFor(bounded, '2030-07'), 100); // primes annuelles lissées seulement
  assert.equal(contributionFor(s([{ until: '2026-12', monthly: 1500 }, { until: null, monthly: 1700 }]), '2045-01'), 1800);
});

test('sauvegarde quotidienne : une par jour, droits 600, 14 gardées', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-backup-'));
  const store = await openStore(path.join(dir, 'patrimoine.db'));
  store.write('alice', 'positions', [pos('World', 3)]);
  assert.equal((fs.statSync(path.join(dir, 'patrimoine.db')).mode & 0o777), 0o600);
  const first = store.backup({ date: '2026-11-01' });
  assert.ok(fs.existsSync(first));
  assert.equal(fs.statSync(first).mode & 0o777, 0o600);
  assert.equal(store.backup({ date: '2026-11-01' }), null); // déjà faite ce jour-là
  for (let d = 2; d <= 20; d++) store.backup({ date: `2026-11-${String(d).padStart(2, '0')}` });
  const kept = fs.readdirSync(path.join(dir, 'backups')).sort();
  assert.equal(kept.length, 14);
  assert.equal(kept[0], 'wealth-lens-2026-11-07.db');
  // La copie est une base complète et lisible.
  const copy = await openStore(path.join(dir, 'backups', kept.at(-1)));
  assert.equal(copy.read('alice').positions[0].quantity, 3);
  copy.close();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
