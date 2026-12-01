import './people.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { openBank, parseEnableBankingTransactions } from '../src/patrimoine-bank.js';
import { extractCardDate, openBudgetStore } from '../src/budget-store.js';
import { openStore } from '../src/patrimoine-store.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
const config = { appId: 'app-123', key: KEY, redirectUrl: null, syncTimes: ['08:00', '17:15'], txSyncTimes: ['08:00', '17:15'], country: 'FR' };

async function tmpEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-tx-'));
  const store = await openStore(path.join(dir, 'p.db'));
  const budgetStore = openBudgetStore(store);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, budgetStore };
}

test('parseEnableBankingTransactions : signes CRDT/DBIT, filtre strict PDNG, déduplication entry_reference/transaction_id/doublons même jour', () => {
  const items = parseEnableBankingTransactions([
    { entry_reference: 'E1', booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '42.50', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'CARREFOUR' }, remittance_information: ['CB CARREFOUR'] },
    { transaction_id: 'T2', booking_date: '2026-11-10', credit_debit_indicator: 'CRDT', transaction_amount: { amount: '2500', currency: 'EUR' }, status: 'BOOK', debtor: { name: 'EMPLOYEUR SA' }, remittance_information: ['VIR SALAIRE'] },
    // Opérations PDNG (majuscules ou minuscules) strictement ignorées même si l'ASPSP les renvoie.
    { entry_reference: 'P1', booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '10.00', currency: 'EUR' }, status: 'PDNG', creditor: { name: 'AcmeGaming\\paris\\ FR' } },
    { booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '3.50', currency: 'EUR' }, status: 'pdng', creditor: { name: 'BOULANGERIE' } },
    // Statut absent : traité comme BOOK ; deux achats identiques le même jour sans ID externe : clés distinctes.
    { booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '3.50', currency: 'EUR' }, creditor: { name: 'BOULANGERIE' } },
    { booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '3.50', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'BOULANGERIE' } },
  ]);
  assert.equal(items.length, 4);
  assert.ok(items.every((x) => x.status === 'BOOK'));
  assert.equal(items[0].amount, -42.5);
  assert.equal(items[0].externalId, 'ref:E1');
  assert.equal(items[1].amount, 2500);
  assert.equal(items[1].externalId, 'tx:T2');
  assert.notEqual(items[2].externalId, items[3].externalId);
});

test('synchro DSP2 transactions (BOOK only) : transaction_status=BOOK, pagination continuation_key, PDNG ignorées, 429 isolé et 2 créneaux/jour', async (t) => {
  const { store, budgetStore } = await tmpEnv(t);
  let phase = 1;
  let rateLimitLa = false;
  const calls = [];
  const logs = [];
  let postSyncCount = 0;

  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path: u.pathname + u.search, url: u, body });
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/aspsps') {
      return json({
        aspsps: [
          { name: 'BoursoBank', country: 'FR', maximum_consent_validity: 7776000, psu_types: ['personal'] },
          { name: 'Swan', country: 'FR', maximum_consent_validity: 7776000, psu_types: ['business'] },
        ],
      });
    }
    if (u.pathname === '/auth') return json({ url: `https://bank.example/auth?state=${body.state}`, authorization_id: 'a1' });
    if (u.pathname === '/sessions' && init.method === 'POST') {
      return json({
        session_id: 's1',
        access: { valid_until: '2027-02-02T22:00:00+00:00' },
        accounts: [
          { uid: 'uid-cc', identification_hash: 'h-cc', account_id: { iban: 'FR7612345000001234567890123' }, name: 'Courant', product: 'Compte courant', cash_account_type: 'CACC', currency: 'EUR' },
          { uid: 'uid-la', identification_hash: 'h-la', account_id: { iban: 'FR7612345000009999999999999' }, name: 'Livret A', product: 'Livret A', cash_account_type: 'SVGS', currency: 'EUR' },
        ],
      });
    }
    if (u.pathname === '/accounts/uid-cc/balances') return json({ balances: [{ balance_amount: { currency: 'EUR', amount: '1500.00' }, balance_type: 'CLBD', reference_date: '2026-11-10' }] });
    if (u.pathname === '/accounts/uid-la/balances') return json({ balances: [{ balance_amount: { currency: 'EUR', amount: '10000.00' }, balance_type: 'CLBD', reference_date: '2026-11-10' }] });
    if (u.pathname === '/accounts/uid-la/transactions') {
      if (rateLimitLa) return json({ message: 'ASPSP_RATE_LIMIT_EXCEEDED' }, 429);
      return json({ transactions: [] });
    }
    if (u.pathname === '/accounts/uid-cc/transactions') {
      const key = u.searchParams.get('continuation_key');
      if (phase === 1 && !key) {
        return json({
          continuation_key: 'page-2',
          transactions: [
            { entry_reference: 'REF-1', booking_date: '2026-11-08', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '54.20', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'CB CARREFOUR MARKET 08/11' } },
          ],
        });
      }
      if (phase === 1 && key === 'page-2') {
        // Banque qui ignore transaction_status=BOOK et renvoie tout de même une PDNG.
        return json({
          transactions: [
            { entry_reference: 'PDNG-TMP-1', booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '19.90', currency: 'EUR' }, status: 'PDNG', creditor: { name: 'FNAC PARIS' } },
          ],
        });
      }
      // Phase 2 : l'opération FNAC arrive enfin comptabilisée en BOOK.
      return json({
        transactions: [
          { entry_reference: 'REF-1', booking_date: '2026-11-08', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '54.20', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'CB CARREFOUR MARKET 08/11' } },
          { entry_reference: 'BOOK-FINAL-2', booking_date: '2026-11-12', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '19.90', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'CARTE 10/11/26 FNAC PARIS' } },
        ],
      });
    }
    return json({ message: 'introuvable' }, 404);
  };

  const bank = openBank(store, {
    config,
    fetch,
    log: (m) => logs.push(m),
    budgetStore,
    onTransactions: () => { postSyncCount++; },
  });

  // Banque business-only : psu_type = 'business'.
  const now = new Date('2026-11-10T10:00:00Z');
  await bank.connect('alice', { aspsp: 'Swan', redirectUrl: 'https://x/r' }, now);
  assert.equal(calls.find((c) => c.path === '/auth').body.psu_type, 'business');

  // Connexion BoursoBank + synchro initiale paginée (2 pages).
  const { url } = await bank.connect('alice', { aspsp: 'BoursoBank', redirectUrl: 'https://x/r' }, now);
  await bank.callback({ code: 'c1', state: new URL(url).searchParams.get('state') }, now);
  assert.equal(postSyncCount, 1);

  const txCalls = calls.filter((c) => c.url.pathname.endsWith('/transactions'));
  assert.equal(txCalls.length, 3, '2 pages sur uid-cc + 1 page sur uid-la');
  assert.ok(txCalls.every((c) => c.url.searchParams.get('transaction_status') === 'BOOK'), 'transaction_status=BOOK envoyé sur chaque appel');

  let list = budgetStore.listTransactions('alice').items;
  assert.equal(list.length, 1, 'aucune opération PDNG ingérée même si renvoyée par la banque');
  assert.equal(list[0].externalId, 'ref:REF-1');
  assert.equal(list[0].status, 'BOOK');

  // Verrouillage manuel sur l'opération BOOK existante.
  const courses = budgetStore.categoryBySlug('alice', 'courses');
  budgetStore.updateTransaction('alice', list[0].id, { categoryId: courses.id, merchantLabel: 'Carrefour Bio', note: 'Courses hebdo' });

  // Phase 2 : arrivée en BOOK de FNAC + HTTP 429 sur le Livret A (ne casse pas les soldes !).
  phase = 2;
  rateLimitLa = true;
  const syncRes = await bank.sync('alice', { now: new Date('2026-11-12T10:00:00Z'), psu: { 'PSU-IP-Address': '1.2.3.4' } });
  assert.equal(syncRes.failed.length, 0, 'un 429 transactions ne met pas le lien en échec');
  assert.equal(syncRes.txInserted, 1);
  assert.equal(syncRes.status.links[0].status, 'ok');
  const laAcc = syncRes.status.links[0].accounts.find((a) => a.product === 'Livret A');
  assert.ok(laAcc.txCooldownUntil, 'cooldown 429 posé sur le compte en 429');

  list = budgetStore.listTransactions('alice').items;
  assert.equal(list.length, 2, 'uniquement les opérations BOOK, zéro doublon');
  assert.ok(list.every((x) => x.status === 'BOOK'));
  const ref1 = list.find((x) => x.externalId === 'ref:REF-1');
  assert.equal(ref1.categoryId, courses.id, 'verrou catégorie préservé');
  assert.equal(ref1.merchantLabel, 'Carrefour Bio', 'verrou libellé marchand préservé');
  assert.equal(ref1.categoryManual, true);
  assert.equal(ref1.merchantManual, true);
  assert.equal(ref1.note, 'Courses hebdo');
  const settled = list.find((x) => x.externalId === 'ref:BOOK-FINAL-2');
  assert.equal(settled.status, 'BOOK');
  assert.equal(settled.amount, -19.9);

  // Option par compte : désactiver syncTx et inBudget purge immédiatement les opérations DSP2 de ce compte.
  const ccAcc = syncRes.status.links[0].accounts.find((a) => a.product === 'Compte courant');
  const stCfg = bank.configureAccount('alice', ccAcc.id, { syncTx: false, inBudget: false });
  const ccAfter = stCfg.links[0].accounts.find((a) => a.id === ccAcc.id);
  assert.equal(ccAfter.syncTx, false);
  assert.equal(ccAfter.inBudget, false);
  assert.equal(ccAfter.txSyncedAt, null);
  assert.equal(budgetStore.listTransactions('alice').items.length, 0, 'opérations DSP2 purgées dès syncTx=false');

  // Planificateur : exactement 2 créneaux combinés sur une journée entière (08:00 et 17:15).
  rateLimitLa = false;
  let runs = 0;
  for (let m = 0; m < 24 * 60; m += 15) {
    runs += (await bank.tick(new Date(Date.parse('2026-11-15T00:00:00Z') + m * 60_000))).length;
  }
  assert.equal(runs, 2);

  // Aucune PII (libellé marchand, IBAN complet) dans les logs.
  const allLogs = logs.join('\n');
  assert.ok(!allLogs.includes('CARREFOUR'));
  assert.ok(!allLogs.includes('FNAC'));
  assert.ok(!allLogs.includes('FR7612345000001234567890123'));
});

test('fetchTransactions : repli défensif sans transaction_status sur HTTP 400/422 lié au paramètre (et zéro PDNG ingérée)', async (t) => {
  const { store, budgetStore } = await tmpEnv(t);
  const txRequests = [];
  let failUnrelated400 = false;

  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/aspsps') {
      return json({ aspsps: [{ name: 'Banque Strict', country: 'FR', maximum_consent_validity: 7776000, psu_types: ['personal'] }] });
    }
    if (u.pathname === '/auth') return json({ url: `https://bank.example/auth?state=${body.state}` });
    if (u.pathname === '/sessions') {
      return json({
        session_id: 's-strict',
        access: { valid_until: '2027-02-02T22:00:00+00:00' },
        accounts: [
          { uid: 'uid-strict', identification_hash: 'h-strict', account_id: { iban: 'FR7699990000001234567890123' }, name: 'Courant', product: 'Compte courant', cash_account_type: 'CACC', currency: 'EUR' },
        ],
      });
    }
    if (u.pathname === '/accounts/uid-strict/balances') {
      return json({ balances: [{ balance_amount: { currency: 'EUR', amount: '800.00' }, balance_type: 'CLBD', reference_date: '2026-11-10' }] });
    }
    if (u.pathname === '/accounts/uid-strict/transactions') {
      txRequests.push(u.searchParams.toString());
      if (failUnrelated400) {
        return json({ message: 'WRONG_TRANSACTIONS_PERIOD' }, 400);
      }
      if (u.searchParams.has('transaction_status')) {
        return json({ message: 'Unsupported parameter transaction_status' }, 400);
      }
      const key = u.searchParams.get('continuation_key');
      if (!key) {
        return json({
          continuation_key: 'p2',
          transactions: [
            { entry_reference: 'OK-1', booking_date: '2026-11-09', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '12.50', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'BOULANGERIE' } },
            { entry_reference: 'NOPE-PDNG-1', booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '10.00', currency: 'EUR' }, status: 'PDNG', creditor: { name: 'AcmeGaming\\paris\\ FR' } },
          ],
        });
      }
      return json({
        transactions: [
          { entry_reference: 'OK-2', booking_date: '2026-11-10', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '25.00', currency: 'EUR' }, status: 'BOOK', creditor: { name: 'PHARMACIE' } },
        ],
      });
    }
    return json({ message: 'introuvable' }, 404);
  };

  const bank = openBank(store, { config, fetch, budgetStore, log: () => {} });
  const now = new Date('2026-11-10T10:00:00Z');
  const { url } = await bank.connect('alice', { aspsp: 'Banque Strict', redirectUrl: 'https://x/r' }, now);
  await bank.callback({ code: 'c1', state: new URL(url).searchParams.get('state') }, now);

  // 1er essai avec transaction_status=BOOK (400), puis repli page 1 + page 2 sans transaction_status.
  assert.equal(txRequests.length, 3);
  assert.match(txRequests[0], /transaction_status=BOOK/);
  assert.ok(!txRequests[1].includes('transaction_status'));
  assert.ok(!txRequests[2].includes('transaction_status'));
  assert.match(txRequests[2], /continuation_key=p2/);

  const items = budgetStore.listTransactions('alice').items;
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((x) => x.externalId).sort(), ['ref:OK-1', 'ref:OK-2']);
  assert.ok(items.every((x) => x.status === 'BOOK'));

  // Une erreur 400 sans rapport avec transaction_status ne déclenche pas de repli inutile.
  txRequests.length = 0;
  failUnrelated400 = true;
  const res = await bank.sync('alice', { now: new Date('2026-11-11T10:00:00Z') });
  assert.equal(txRequests.length, 1);
  assert.match(res.status.links[0].accounts[0].txError, /WRONG_TRANSACTIONS_PERIOD/);
});

test('openBank : carte à débit immédiat (CARD) désactivée par défaut si la banque partage aussi un compte courant (CACC)', async (t) => {
  const { store, budgetStore } = await tmpEnv(t);
  const jsonRes = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const txFetched = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.pathname === '/aspsps') {
      return jsonRes({ aspsps: [{ name: 'Boursorama Banque', country: 'FR', maximum_consent_validity: 180 * 86400, psu_types: ['personal'] }] });
    }
    if (u.pathname === '/auth') return jsonRes({ url: `https://bank.example/a?state=${body.state}` });
    if (u.pathname === '/sessions') {
      return jsonRes({
        session_id: 's-card',
        access: { valid_until: '2027-05-04T00:00:00Z' },
        accounts: [
          { uid: 'u-cacc', identification_hash: 'h-cacc', account_id: { iban: 'FR7600000000000000000009999' }, name: 'Checking Account', product: 'Checking Account', cash_account_type: 'CACC', currency: 'EUR' },
          { uid: 'u-card-imm', identification_hash: 'h-card-imm', name: 'Carte bancaire à débit immédiat', product: 'Carte bancaire à débit immédiat', cash_account_type: 'CARD', currency: 'EUR' },
          { uid: 'u-card-def', identification_hash: 'h-card-def', name: 'Carte bancaire à débit différé', product: 'Carte bancaire à débit différé', cash_account_type: 'CARD', currency: 'EUR' },
        ],
      });
    }
    if (u.pathname.endsWith('/balances')) return jsonRes({ balances: [{ balance_type: 'CLBD', balance_amount: { amount: '0', currency: 'EUR' }, reference_date: '2026-11-21' }] });
    if (u.pathname.endsWith('/transactions')) {
      assert.equal(u.searchParams.get('transaction_status'), 'BOOK');
      txFetched.push(u.pathname.split('/')[2]);
      return jsonRes({ transactions: [] });
    }
    throw new Error(`Unexpected ${url}`);
  };
  const bank = openBank(store, { config, fetch, budgetStore, log: () => {} });
  const now = new Date('2026-11-21T10:00:00Z');
  const { url } = await bank.connect('alice', { aspsp: 'Boursorama Banque', redirectUrl: 'https://x/r' }, now);
  await bank.callback({ code: 'c1', state: new URL(url).searchParams.get('state') }, now);
  const accs = bank.status('alice', now).links[0].accounts;
  const cacc = accs.find((a) => a.product === 'Checking Account');
  const imm = accs.find((a) => a.product === 'Carte bancaire à débit immédiat');
  const def = accs.find((a) => a.product === 'Carte bancaire à débit différé');
  assert.equal(cacc.syncTx, true);
  assert.equal(cacc.inBudget, true);
  assert.equal(imm.syncTx, false, 'carte à débit immédiat désactivée par défaut (évite les doublons CACC)');
  assert.equal(imm.inBudget, false);
  assert.equal(def.syncTx, true, 'carte à débit différé conservée active');
  assert.equal(def.inBudget, true);
  assert.ok(!txFetched.includes('u-card-imm'), 'aucun appel transactions sur la carte à débit immédiat');
  assert.ok(txFetched.includes('u-cacc'));
  assert.ok(txFetched.includes('u-card-def'));
});

test('Purge des PDNG résiduelles sur synchro complète (cas AcmeGaming #101/#102 + BOOK #103 avec verrous manuels) et garde sur erreur/synchro partielle', async (t) => {
  const { store, budgetStore } = await tmpEnv(t);
  const loisirs = budgetStore.categoryBySlug('alice', 'loisirs');
  let failTx = false;
  let returnEmpty = false;

  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/aspsps') return json({ aspsps: [{ name: 'BoursoBank', country: 'FR', maximum_consent_validity: 7776000, psu_types: ['personal'] }] });
    if (u.pathname === '/auth') return json({ url: `https://bank.example/auth?state=${body.state}` });
    if (u.pathname === '/sessions') {
      return json({
        session_id: 's-purge',
        access: { valid_until: '2027-02-02T22:00:00+00:00' },
        accounts: [
          { uid: 'uid-cc', identification_hash: 'h-cc', account_id: { iban: 'FR7612345000001234567890123' }, name: 'Courant', product: 'Compte courant', cash_account_type: 'CACC', currency: 'EUR' },
          { uid: 'uid-other', identification_hash: 'h-other', account_id: { iban: 'FR7612345000009999999999999' }, name: 'Livret A', product: 'Livret A', cash_account_type: 'SVGS', currency: 'EUR' },
        ],
      });
    }
    if (u.pathname.endsWith('/balances')) {
      return json({ balances: [{ balance_amount: { currency: 'EUR', amount: '1200.00' }, balance_type: 'CLBD', reference_date: '2026-11-24' }] });
    }
    if (u.pathname === '/accounts/uid-cc/transactions') {
      assert.equal(u.searchParams.get('transaction_status'), 'BOOK');
      if (failTx) return json({ message: 'UPSTREAM_ERROR' }, 503);
      if (returnEmpty) return json({ transactions: [] });
      return json({
        transactions: [
          { entry_reference: 'BOOK-103', booking_date: '2026-11-23', credit_debit_indicator: 'DBIT', transaction_amount: { amount: '10.00', currency: 'EUR' }, status: 'BOOK', remittance_information: ['CARTE 21/11/26 AcmeGaming CB*1234'] },
        ],
      });
    }
    if (u.pathname === '/accounts/uid-other/transactions') {
      return json({ transactions: [] });
    }
    return json({ message: 'introuvable' }, 404);
  };

  let postSyncCount = 0;
  const bank = openBank(store, { config, fetch, budgetStore, log: () => {}, onTransactions: () => { postSyncCount++; } });
  const now = new Date('2026-11-23T18:00:00Z');
  const { url } = await bank.connect('alice', { aspsp: 'BoursoBank', redirectUrl: 'https://x/r' }, now);
  await bank.callback({ code: 'c1', state: new URL(url).searchParams.get('state') }, now);

  const accs = bank.status('alice', now).links[0].accounts;
  const ccId = accs.find((a) => a.product === 'Compte courant').id;
  const otherId = accs.find((a) => a.product === 'Livret A').id;

  // Verrouillage manuel sur l'opération BOOK #103 déjà importée.
  const tx456 = budgetStore.listTransactions('alice').items.find((x) => x.externalId === 'ref:BOOK-103');
  assert.ok(tx456);
  budgetStore.updateTransaction('alice', tx456.id, { categoryId: loisirs.id, merchantLabel: 'AcmeGaming Pro', note: 'Verrouillé' });

  // Injecte deux lignes PDNG historiques résiduelles (#101 et #102) sur le compte courant + une sur un autre compte (99).
  budgetStore.upsertBankTransactions('alice', ccId, [
    { externalId: 'pdng-101', date: '2026-11-21', amount: -10, currency: 'EUR', status: 'PDNG', counterparty: 'AcmeGaming\\paris\\ FR', description: 'AcmeGaming\\paris\\ FR' },
    { externalId: 'pdng-102', date: '2026-11-23', amount: -10, currency: 'EUR', status: 'PDNG', counterparty: 'AcmeGaming\\paris\\ FR', description: 'AcmeGaming\\paris\\ FR' },
  ], { now, complete: false });
  budgetStore.upsertBankTransactions('alice', 99, [
    { externalId: 'pdng-other-account', date: '2026-11-23', amount: -15, currency: 'EUR', status: 'PDNG', counterparty: 'AUTRE', description: 'AUTRE' },
  ], { now, complete: false });

  // 1. Garde de sécurité : une synchro en échec (HTTP 503) ne purge PAS les PDNG.
  failTx = true;
  await bank.sync('alice', { now: new Date('2026-11-24T08:00:00Z') });
  assert.equal(budgetStore.listTransactions('alice', { status: 'PDNG' }).items.length, 3);

  // 2. Garde de sécurité : une synchro partielle (complete: false) ne purge PAS les PDNG.
  const resPartial = budgetStore.upsertBankTransactions('alice', ccId, [], { now: new Date('2026-11-24T09:00:00Z'), complete: false });
  assert.equal(resPartial.purgedPending, 0);
  assert.equal(budgetStore.listTransactions('alice', { status: 'PDNG' }).items.length, 3);

  // 3. Synchro complète réussie : purge #101 et #102 sur ccId sans toucher à #103, ses verrous manuels, ni au compte 99.
  failTx = false;
  postSyncCount = 0;
  const syncRes = await bank.sync('alice', { now: new Date('2026-11-24T10:00:00Z') });
  assert.equal(syncRes.txPurgedPending, 2);
  assert.equal(postSyncCount, 1, 'post-traitement budget déclenché après purge des PDNG résiduelles');

  const remainingCc = budgetStore.listTransactions('alice', { accountKey: `bank:${ccId}` }).items;
  assert.equal(remainingCc.length, 1);
  assert.equal(remainingCc[0].id, tx456.id);
  assert.equal(remainingCc[0].status, 'BOOK');
  assert.equal(remainingCc[0].categoryId, loisirs.id);
  assert.equal(remainingCc[0].categoryManual, true);
  assert.equal(remainingCc[0].merchantLabel, 'AcmeGaming Pro');
  assert.equal(remainingCc[0].merchantManual, true);
  assert.equal(remainingCc[0].note, 'Verrouillé');
  assert.equal(budgetStore.listTransactions('alice', { status: 'PDNG' }).items.length, 1, 'seule la PDNG du compte 99 subsiste');

  // 4. Synchro complète réussie avec réponse API vide ([]) : purge aussi les PDNG résiduelles du compte.
  budgetStore.upsertBankTransactions('alice', otherId, [
    { externalId: 'pdng-la-1', date: '2026-11-24', amount: -20, currency: 'EUR', status: 'PDNG', counterparty: 'TEST', description: 'TEST' },
  ], { now: new Date('2026-11-24T11:00:00Z'), complete: false });
  returnEmpty = true;
  const syncEmpty = await bank.sync('alice', { now: new Date('2026-11-24T12:00:00Z') });
  assert.equal(syncEmpty.txPurgedPending, 1);
  assert.equal(budgetStore.listTransactions('alice', { accountKey: `bank:${otherId}`, status: 'PDNG' }).items.length, 0);
  // #103 BOOK toujours intact même sur réponse API vide !
  assert.ok(budgetStore.getTransaction('alice', tx456.id));
});

test('Lot 4 : extractCardDate et réconciliation de transition PDNG → BOOK puis purge du reliquat sur complete=true', async (t) => {
  assert.equal(extractCardDate('CARTE 21/11/26 AcmeGaming CB*1234', null, '2026-11-23'), '2026-11-21');
  assert.equal(extractCardDate('CARTE 21/11/2026 AcmeGaming CB*1234', null, '2026-11-23'), '2026-11-21');
  assert.equal(extractCardDate('CB 31/12 CARREFOUR', null, '2027-01-02'), '2026-12-31');
  assert.equal(extractCardDate('Libellé sans date', '2026-11-21', '2026-11-23'), '2026-11-21');
  assert.equal(extractCardDate('Libellé sans date', '2026-11-23', '2026-11-23'), null);

  const { budgetStore } = await tmpEnv(t);
  const loisirs = budgetStore.categoryBySlug('alice', 'loisirs');

  // Deux empreintes PDNG Acme Gaming historiques coexistent : #101 (21/11) et #102 (23/11).
  budgetStore.upsertBankTransactions('alice', 10, [
    { externalId: 'pdng-101', date: '2026-11-21', amount: -10, currency: 'EUR', status: 'PDNG', counterparty: 'Acme Gaming\\paris\\ FR', description: 'Acme Gaming\\paris\\ FR' },
    { externalId: 'pdng-102', date: '2026-11-23', amount: -10, currency: 'EUR', status: 'PDNG', counterparty: 'Acme Gaming\\paris\\ FR', description: 'Acme Gaming\\paris\\ FR' },
  ], { now: new Date('2026-11-23T08:00:00Z'), complete: false });

  const initial = budgetStore.listTransactions('alice').items;
  const tx453 = initial.find((x) => x.externalId === 'pdng-101');
  budgetStore.updateTransaction('alice', tx453.id, { categoryId: loisirs.id, note: 'Mise week-end' });

  // Arrivée en synchro complète BOOK-only de #103 (21/11) : #101 promue en BOOK (catégorie conservée), #102 purgée.
  const res = budgetStore.upsertBankTransactions('alice', 10, [
    { externalId: 'book-103', date: '2026-11-23', amount: -10, currency: 'EUR', status: 'BOOK', counterparty: null, description: 'CARTE 21/11/26 Acme Gaming CB*1234' },
  ], { now: new Date('2026-11-23T17:15:00Z'), complete: true });

  assert.equal(res.reconciled, 1);
  assert.equal(res.inserted, 0);
  assert.equal(res.purgedPending, 1);

  const after = budgetStore.listTransactions('alice').items;
  assert.equal(after.length, 1, 'zéro doublon et zéro PDNG résiduelle après synchro complète');
  assert.equal(after[0].id, tx453.id);
  assert.equal(after[0].status, 'BOOK');
  assert.equal(after[0].externalId, 'book-103');
  assert.equal(after[0].merchantLabel, 'Acme Gaming');
  assert.equal(after[0].categoryId, loisirs.id);
  assert.equal(after[0].note, 'Mise week-end');
});

test('Resynchro DSP2 : préservation des descriptions riches (BOOK → BOOK) et des renommages de règles (BOOK → BOOK & PDNG → BOOK)', async (t) => {
  const { store, budgetStore } = await tmpEnv(t);
  const telecom = budgetStore.categoryBySlug('alice', 'telecom');
  const sante = budgetStore.categoryBySlug('alice', 'sante');
  const now1 = new Date('2026-11-30T08:00:00Z');
  const now2 = new Date('2026-12-01T08:00:00Z');

  // 1. BOOK → BOOK : variation d'espaces et troncature SEPA sur opérations déjà renommées par règle (category_source = 'rule', sans verrou manuel).
  budgetStore.upsertBankTransactions('alice', 10, [
    { externalId: 'guard-1', date: '2026-11-28', amount: -9.9, currency: 'EUR', status: 'BOOK', counterparty: 'ACME SPORT GUARD', description: 'CARTE 27/11/26 ACME SPORT GUARD CB*1234' },
    { externalId: 'orange-1', date: '2026-11-30', amount: -34.99, currency: 'EUR', status: 'BOOK', counterparty: 'ORANGE SA', description: 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123456789' },
    { externalId: 'orange-short', date: '2026-11-30', amount: -34.99, currency: 'EUR', status: 'BOOK', counterparty: 'ORANGE SA', description: 'PRLV SEPA ORANGE SA' },
  ], { now: now1, complete: true });

  const txGuard = budgetStore.listTransactions('alice').items.find((x) => x.externalId === 'guard-1');
  const txOrange = budgetStore.listTransactions('alice').items.find((x) => x.externalId === 'orange-1');
  const txOrangeShort = budgetStore.listTransactions('alice').items.find((x) => x.externalId === 'orange-short');

  // Simule une catégorisation + renommage appliqués par règle (merchant_manual = 0, category_manual = 0, category_source = 'rule').
  store.db.prepare("UPDATE bank_transactions SET category_id = ?, category_source = 'rule', merchant_label = ?, merchant_key = ? WHERE id = ?")
    .run(telecom.id, 'Gear Insurance', 'gear insurance', txGuard.id);
  store.db.prepare("UPDATE bank_transactions SET category_id = ?, category_source = 'rule', merchant_label = ?, merchant_key = ? WHERE id = ?")
    .run(telecom.id, 'Orange Fibre', 'orange fibre', txOrange.id);

  // Resynchro BOOK → BOOK :
  // - guard-1 : espaces multiples supplémentaires
  // - orange-1 : description SEPA tronquée
  // - orange-short : enrichissement réel de la description
  const resBook = budgetStore.upsertBankTransactions('alice', 10, [
    { externalId: 'guard-1', date: '2026-11-28', amount: -9.9, currency: 'EUR', status: 'BOOK', counterparty: 'ACME  SPORT  GUARD', description: 'CARTE 27/11/26 ACME SPORT GUARD   CB*1234' },
    { externalId: 'orange-1', date: '2026-11-30', amount: -34.99, currency: 'EUR', status: 'BOOK', counterparty: 'ORANGE SA', description: 'PRLV SEPA ORANGE SA' },
    { externalId: 'orange-short', date: '2026-11-30', amount: -34.99, currency: 'EUR', status: 'BOOK', counterparty: 'ORANGE SA', description: 'PRLV SEPA ORANGE SA · Votre abonnement fibre 9876543210' },
  ], { now: now2, complete: true });

  assert.equal(resBook.updated, 1, 'seule la transaction réellement enrichie (orange-short) déclenche une mise à jour');

  const guardAfter = budgetStore.getTransaction('alice', txGuard.id);
  assert.equal(guardAfter.merchantLabel, 'Gear Insurance');
  assert.equal(guardAfter.merchantKey, 'gear insurance');
  assert.equal(guardAfter.description, 'CARTE 27/11/26 ACME SPORT GUARD CB*1234');

  const orangeAfter = budgetStore.getTransaction('alice', txOrange.id);
  assert.equal(orangeAfter.description, 'PRLV SEPA ORANGE SA · Votre abonnement fibre 0123456789');
  assert.equal(orangeAfter.merchantLabel, 'Orange Fibre');
  assert.equal(orangeAfter.merchantKey, 'orange fibre');

  const orangeShortAfter = budgetStore.getTransaction('alice', txOrangeShort.id);
  assert.equal(orangeShortAfter.description, 'PRLV SEPA ORANGE SA · Votre abonnement fibre 9876543210');

  // 2. PDNG → BOOK avec règle déjà appliquée (promotePending via nouvel externalId + updExt via même externalId).
  budgetStore.upsertBankTransactions('alice', 10, [
    { externalId: 'pdng-opt-1', date: '2026-11-29', amount: -89, currency: 'EUR', status: 'PDNG', counterparty: 'CITY OPTICS ST01', description: 'CITY OPTICS ST01' },
    { externalId: 'same-opt-2', date: '2026-11-29', amount: -45, currency: 'EUR', status: 'PDNG', counterparty: 'CITY OPTICS ST02', description: 'CITY OPTICS ST02' },
  ], { now: now1, complete: false });

  const pdng1 = budgetStore.listTransactions('alice').items.find((x) => x.externalId === 'pdng-opt-1');
  const pdng2 = budgetStore.listTransactions('alice').items.find((x) => x.externalId === 'same-opt-2');
  store.db.prepare("UPDATE bank_transactions SET category_id = ?, category_source = 'rule', merchant_label = ?, merchant_key = ? WHERE id = ?")
    .run(sante.id, 'GrandOptical', 'grandoptical', pdng1.id);
  store.db.prepare("UPDATE bank_transactions SET category_id = ?, category_source = 'rule', merchant_label = ?, merchant_key = ? WHERE id = ?")
    .run(sante.id, 'GrandOptical', 'grandoptical', pdng2.id);

  const resPromote = budgetStore.upsertBankTransactions('alice', 10, [
    { externalId: 'book-opt-1', date: '2026-12-01', amount: -89, currency: 'EUR', status: 'BOOK', counterparty: null, description: 'CARTE 29/11/26 CITY OPTICS ST01 CB*1234' },
    { externalId: 'same-opt-2', date: '2026-12-01', amount: -45, currency: 'EUR', status: 'BOOK', counterparty: null, description: 'CARTE 29/11/26 CITY OPTICS ST02 CB*1234' },
  ], { now: now2, complete: true });

  assert.equal(resPromote.reconciled, 1);
  assert.equal(resPromote.updated, 1);

  const opt1After = budgetStore.getTransaction('alice', pdng1.id);
  assert.equal(opt1After.status, 'BOOK');
  assert.equal(opt1After.merchantLabel, 'GrandOptical');
  assert.equal(opt1After.merchantKey, 'grandoptical');

  const opt2After = budgetStore.getTransaction('alice', pdng2.id);
  assert.equal(opt2After.status, 'BOOK');
  assert.equal(opt2After.merchantLabel, 'GrandOptical');
  assert.equal(opt2After.merchantKey, 'grandoptical');
});

