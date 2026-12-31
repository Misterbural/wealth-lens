import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ledger, positionKey } from '../src/patrimoine-ledger.js';
import { openStore } from '../src/patrimoine-store.js';
import { parseHyperliquidRewards } from '../src/quotes.js';
import { applyRewards, endOfParisDay, isStakingImport, monthStartTime, nextMonthStart, parseStaking, stakingNetworkOf } from '../src/staking.js';
import { activateStaking, previewStaking, stopStaking, syncStaking } from '../src/staking-sync.js';

// Adresses, quantités et cours inventés.
const ADDRESS = `0x${'ab'.repeat(20)}`;
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);
const at = (date) => Date.parse(`${date}T00:00:00.073Z`); // versement à minuit UTC
const reward = (date, amount) => ({ time: at(date), amount });
const NOW = new Date('2026-03-10T09:00:00Z');
const LINE = { envelope: 'Wallet', label: 'Hyperliquid', assetClass: 'Crypto', scope: 'invest', quoteSymbol: 'coingecko:hyperliquid', price: 30, priceDate: '2026-03-10' };
const KEY = positionKey(LINE);
const buy = (date, quantity, extra) => ({ date, type: 'achat', envelope: 'Wallet', label: 'Hyperliquid', quantity, price: 20, ...extra });
const manual = (date, quantity) => buy(date, quantity, { type: 'reinvesti', note: 'Saisi à la main' });
const HISTORY = [reward('2026-01-30', 0.1), reward('2026-01-31', 0.1), reward('2026-02-01', 0.2), reward('2026-03-09', 0.3), reward('2026-03-10', 0.4)];

async function setup({ movements = [buy('2026-01-10', 100)], quantity = null, rewards = HISTORY } = {}) {
  const store = await openStore(':memory:', { people: [{ id: 'alice', name: 'Alice' }] });
  const q = quantity ?? movements.reduce((s, m) => s + m.quantity, 0);
  store.write('alice', 'movements', movements);
  store.write('alice', 'positions', [{ ...LINE, quantity: q }]);
  const net = {
    rewards,
    calls: 0,
    fetchRewards: async (a) => { net.calls++; assert.equal(a, ADDRESS); return net.rewards; },
    now: NOW,
  };
  return { store, net };
}
const imported = (data) => data.movements.filter(isStakingImport);

test('staking : réseau reconnu, adresse publique vérifiée', () => {
  assert.equal(stakingNetworkOf(LINE), 'hyperliquid');
  assert.equal(stakingNetworkOf({ assetClass: 'Crypto', label: 'HYPE' }), 'hyperliquid');
  assert.equal(stakingNetworkOf({ assetClass: 'Crypto', label: 'Bitcoin', quoteSymbol: 'coingecko:bitcoin' }), null);
  assert.equal(stakingNetworkOf({ assetClass: 'Actions', label: 'Hyperliquid' }), null);
  assert.equal(parseStaking(`hyperliquid:0x${'AB'.repeat(20)}`).source, `hyperliquid:${ADDRESS}`);
  for (const bad of [null, '', ADDRESS, 'hyperliquid:0x12', `constructor:${ADDRESS}`, `hyperliquid:0x${'ab'.repeat(32)}`, 'hyperliquid:one two three']) assert.equal(parseStaking(bad), null);
});

test('staking : réponse Hyperliquid, lignes vides ou illisibles écartées', () => {
  assert.deepEqual(parseHyperliquidRewards([
    { time: 2000, source: 'delegation', totalAmount: '0.5' }, { time: 1000, source: 'commission', totalAmount: '1.25' }, { time: 3000, totalAmount: '0.0' }, { totalAmount: 'x' },
  ]), [{ time: 1000, amount: 1.25 }, { time: 2000, amount: 0.5 }]);
  assert.throws(() => parseHyperliquidRewards({ error: 'x' }));
});

test('staking : jours et mois à l’heure de Paris, hiver et été', () => {
  assert.equal(new Date(endOfParisDay('2026-01-31')).toISOString(), '2026-01-31T22:59:59.999Z');
  assert.equal(new Date(endOfParisDay('2026-07-01')).toISOString(), '2026-07-01T21:59:59.999Z');
  assert.equal(new Date(monthStartTime(new Date('2026-06-30T22:30:00Z'))).toISOString(), '2026-06-30T22:00:00.000Z'); // déjà juillet à Paris
  assert.equal(new Date(monthStartTime(new Date('2027-01-01T00:30:00Z'))).toISOString(), '2026-12-31T23:00:00.000Z');
  assert.equal(nextMonthStart('2026-12-31'), '2027-01-01');
  assert.equal(nextMonthStart('2026-01-31'), '2026-02-01');
});

test('staking : aperçu sans rien écrire, puis un mouvement par mois terminé, daté du 1er suivant', async () => {
  const { store, net } = await setup();
  const before = JSON.stringify(store.read('alice'));
  const v = await previewStaking(store, 'alice', { key: KEY, address: ADDRESS }, net);
  assert.equal(JSON.stringify(store.read('alice')), before);
  near(v.total, 1.1);
  assert.equal(v.nextDate, '2026-04-01');
  assert.deepEqual([v.next.months, v.next.open], [0, 0]);
  assert.equal(v.all.months, 2);
  near(v.all.total, 0.4);
  near(v.all.open, 0.7);
  near(v.all.quantity, 100.4);

  const data = await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, net);
  const rows = imported(data);
  assert.deepEqual(rows.map((m) => [m.date, m.quantity, m.price]), [['2026-02-01', 0.2, 0], ['2026-03-01', 0.2, 0]]);
  near(data.positions[0].quantity, 100.4);
  const line = ledger(data.movements).get(KEY);
  near(line.quantity, 100.4);
  near(line.cost, 2000); // rien de payé : même coût, PRU plus bas
  near(line.pru, 2000 / 100.4);
  near(data.staking[0].pending, 0.7); // mars : au journal le 1er avril
});

test('staking : rien avant le 1er, puis un seul mouvement pour le mois, sans doublon ; rattrapage de plusieurs mois', async () => {
  const { store, net } = await setup();
  await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, net);
  net.rewards = [...HISTORY, reward('2026-03-31', 0.5)];
  const on = (date) => ({ ...net, force: true, now: new Date(date) });
  assert.deepEqual(await syncStaking(store, on('2026-03-31T21:00:00Z')), []);
  near(store.read('alice').staking[0].pending, 1.2);
  net.rewards.push(reward('2026-04-01', 0.6));
  assert.deepEqual(await syncStaking(store, on('2026-04-01T00:05:00Z')), ['alice: staking HYPE (3)']);
  assert.deepEqual(await syncStaking(store, on('2026-04-01T06:00:00Z')), []);
  let data = store.read('alice');
  assert.deepEqual(imported(data).map((m) => [m.date, m.quantity]), [['2026-02-01', 0.2], ['2026-03-01', 0.2], ['2026-04-01', 1.2]]);
  near(data.positions[0].quantity, 101.6);
  near(data.staking[0].pending, 0.6);
  // Serveur arrêté deux mois : un mouvement par mois manqué, daté du 1er.
  net.rewards.push(reward('2026-05-20', 0.1));
  await syncStaking(store, on('2026-06-12T06:00:00Z'));
  data = store.read('alice');
  assert.deepEqual(imported(data).slice(3).map((m) => [m.date, m.quantity]), [['2026-05-01', 0.6], ['2026-06-01', 0.1]]);
});

test('staking : arrêté puis repris, la récompense du 1er n’est ni perdue ni doublée', async () => {
  const { store, net } = await setup();
  await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, net);
  stopStaking(store, 'alice', { key: KEY });
  net.rewards = [...HISTORY, reward('2026-03-01', 0.05)].sort((a, b) => a.time - b.time);
  const data = await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'next' }, net);
  near(data.positions[0].quantity, 100.4);
  near(data.staking[0].pending, 0.75);
});

test('staking : mouvement mensuel saisi à la main (prix 0, daté du 1er), la récompense du 1er est importée', async () => {
  const { store, net } = await setup({ movements: [buy('2026-01-10', 100), { ...manual('2026-02-01', 0.2), price: 0 }] });
  const data = await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'next' }, net);
  assert.deepEqual(imported(data).map((m) => [m.date, m.quantity]), [['2026-03-01', 0.2]]);
  near(data.positions[0].quantity, 100.4);
  near(data.staking[0].pending, 0.7);
});

test('staking : lecture espacée, une erreur est gardée puis effacée', async () => {
  const { store, net } = await setup();
  await activateStaking(store, 'alice', { key: KEY, address: ADDRESS }, net);
  net.calls = 0;
  await syncStaking(store, { ...net, now: new Date(+NOW + 3_600_000) });
  assert.equal(net.calls, 0);
  const down = { ...net, fetchRewards: async () => { throw new Error('HTTP 503'); } };
  await syncStaking(store, { ...down, now: new Date(+NOW + 4 * 3_600_000) });
  assert.equal(store.read('alice').staking[0].error, 'HTTP 503');
  await syncStaking(store, { ...net, now: new Date(+NOW + 5.5 * 3_600_000) });
  assert.equal(store.read('alice').staking[0].error, null);
});

test('staking : récompenses déjà saisies, continuer après elles ou les remplacer', async () => {
  const movements = [buy('2026-01-10', 100), manual('2026-02-15', 0.35)];
  const first = await setup({ movements });
  const v = await previewStaking(first.store, 'alice', { key: KEY, address: ADDRESS }, first.net);
  assert.deepEqual(v.entered, { count: 1, total: 0.35, last: '2026-02-15' });
  const next = await activateStaking(first.store, 'alice', { key: KEY, address: ADDRESS, mode: 'next' }, first.net);
  near(next.positions[0].quantity, 100.35);
  near(next.staking[0].pending, 0.7);
  assert.ok(next.movements.some((m) => m.note === 'Saisi à la main'));

  const second = await setup({ movements });
  const all = await activateStaking(second.store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, second.net);
  assert.ok(!all.movements.some((m) => m.note === 'Saisi à la main'));
  assert.equal(imported(all).length, 2);
  near(all.positions[0].quantity, 100.4);
  assert.equal(all.movements.filter((m) => m.type === 'achat').length, 1);

  // Toutes les récompenses sont du mois en cours : la saisie manuelle est retirée quand même,
  // sinon elle compterait deux fois le 1er du mois suivant.
  const third = await setup({ movements: [buy('2026-01-10', 100), manual('2026-03-10', 0.7)], rewards: HISTORY.slice(3) });
  const open = await activateStaking(third.store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, third.net);
  near(open.positions[0].quantity, 100);
  near(open.staking[0].pending, 0.7);
});

test('staking : la position de départ contient déjà les récompenses d’avant', async () => {
  const { store, net } = await setup({ movements: [buy('2026-02-01', 100, { type: 'reprise' })] });
  const data = await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, net);
  near(data.positions[0].quantity, 100);
  near(data.staking[0].pending, 0.7); // seulement mars
});

test('staking : écart voulu entre la ligne et le journal gardé', () => {
  const r = applyRewards({ position: { ...LINE, quantity: 105 }, movements: [buy('2026-01-10', 100)], rewards: [reward('2026-02-10', 1)] });
  assert.equal(r.quantity, 106);
});

test('staking : mouvement importé puis supprimé, pas recréé ; arrêt garde les mouvements', async () => {
  const { store, net } = await setup();
  let data = await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, net);
  store.write('alice', 'movements', data.movements.filter((m) => m.date !== '2026-03-01'));
  await syncStaking(store, { ...net, force: true });
  assert.equal(imported(store.read('alice')).length, 1);
  data = stopStaking(store, 'alice', { key: KEY });
  assert.equal(data.positions[0].staking, null);
  assert.deepEqual(data.staking, []);
  assert.equal(imported(data).length, 1);
  net.calls = 0;
  await syncStaking(store, { ...net, force: true });
  assert.equal(net.calls, 0);
});

test('staking : adresse oubliée dès qu’aucune ligne du profil ne la suit (base et export)', async () => {
  const { store, net } = await setup();
  store.createPerson({ id: 'bob', name: 'Bob' });
  for (const id of ['alice', 'bob']) {
    store.write(id, 'movements', [buy('2026-01-10', 100)]);
    store.write(id, 'positions', [{ ...LINE, quantity: 100 }]);
    await activateStaking(store, id, { key: KEY, address: ADDRESS, mode: 'all' }, net);
  }
  const backup = JSON.parse(JSON.stringify(store.exportAll()));
  const { positions } = store.read('alice');
  // Ligne modifiée, autre ligne ajoutée : l'adresse est toujours suivie.
  store.write('alice', 'positions', [{ ...positions[0], comment: 'x' }, { ...LINE, envelope: 'Autre', quantity: 5 }]);
  assert.equal(store.read('alice').staking.length, 1);
  store.write('alice', 'positions', [{ ...LINE, envelope: 'Autre', quantity: 5 }]);
  assert.deepEqual(store.read('alice').staking, []);
  assert.ok(!JSON.stringify(store.exportAll().people.alice).includes(ADDRESS));
  assert.equal(store.read('bob').staking.length, 1); // même adresse, autre profil : gardée
  // Sauvegarde faite avant, avec une adresse que plus aucune ligne ne suit : elle ne revient pas.
  backup.people.alice.positions = [];
  store.importAll(backup);
  assert.deepEqual(store.read('alice').staking, []);
  assert.equal(store.read('bob').staking.length, 1);
  // Adresse changée sur la ligne : l'ancienne est oubliée.
  const other = `0x${'cd'.repeat(20)}`;
  const data = await activateStaking(store, 'bob', { key: KEY, address: other }, { ...net, fetchRewards: async () => HISTORY });
  assert.deepEqual(data.staking.map((s) => s.source), [`hyperliquid:${other}`]);
});

test('staking : refus sans rien écrire (adresse, crypto non prise en charge, ligne sans journal)', async () => {
  const { store, net } = await setup();
  const before = JSON.stringify(store.read('alice'));
  net.calls = 0;
  await assert.rejects(activateStaking(store, 'alice', { key: KEY, address: 'mot mot mot mot' }, net), /invalide/);
  assert.equal(net.calls, 0); // rien n'est envoyé
  await assert.rejects(activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, { ...net, fetchRewards: async () => [] }), /Aucune récompense/);
  assert.equal(JSON.stringify(store.read('alice')), before);
  const bare = await setup({ movements: [], quantity: 100 });
  await assert.rejects(previewStaking(bare.store, 'alice', { key: KEY, address: ADDRESS }, bare.net), /position de départ/);
  await assert.rejects(activateStaking(bare.store, 'alice', { key: KEY, address: ADDRESS }, bare.net), /position de départ/);
});

test('journal : prix 0 admis pour un dividende réinvesti seulement', async () => {
  const { store } = await setup();
  store.write('alice', 'movements', [buy('2026-01-10', 100), { ...manual('2026-02-15', 1), price: 0 }]);
  assert.equal(store.read('alice').movements[1].price, 0);
  assert.throws(() => store.write('alice', 'movements', [{ ...buy('2026-01-10', 100), price: 0 }]), /price or amount/);
  assert.throws(() => store.write('alice', 'movements', [{ ...manual('2026-02-15', 1), price: null }]), /price or amount/);
});

test('staking : une adresse par ligne, sauvegarde et restauration sans réimport', async () => {
  const { store, net } = await setup();
  let data = await activateStaking(store, 'alice', { key: KEY, address: ADDRESS, mode: 'all' }, net);
  store.write('alice', 'positions', [...data.positions, { ...LINE, envelope: 'Autre', quantity: 5 }]);
  store.write('alice', 'movements', [...data.movements, buy('2026-01-10', 5, { envelope: 'Autre' })]);
  await assert.rejects(activateStaking(store, 'alice', { key: 'autre|hyperliquid', address: ADDRESS }, net), /déjà suivie/);
  const other = await openStore(':memory:', { people: [{ id: 'alice', name: 'Alice' }] });
  other.importAll(JSON.parse(JSON.stringify(store.exportAll())));
  assert.deepEqual(await syncStaking(other, { ...net, force: true }), []);
  data = other.read('alice');
  assert.equal(data.positions[0].staking, `hyperliquid:${ADDRESS}`);
  near(data.positions[0].quantity, 100.4);
  // Adresse illisible dans un fichier importé : la ligne reste, sans import.
  other.write('alice', 'positions', [{ ...data.positions[0], staking: 'hyperliquid:x' }]);
  assert.equal(other.read('alice').positions[0].staking, null);
});
