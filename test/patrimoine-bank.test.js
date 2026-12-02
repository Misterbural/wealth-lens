import './people.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { appToken, bankConfigFromEnv, openBank, pickBalance } from '../src/patrimoine-bank.js';
import { openAlerts } from '../src/patrimoine-alerts.js';
import { openStore } from '../src/patrimoine-store.js';
import { createAppServer } from '../src/server.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
const config = { appId: 'app-123', key: KEY, redirectUrl: null, syncTimes: ['08:00', '12:30', '17:15', '21:30'], country: 'FR' };

async function tmpStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-'));
  const store = await openStore(path.join(dir, 'p.db'));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

/** Faux Enable Banking : sessions numérotées, comptes BoursoBank (courant + livret). */
function fakeApi({ balances = { 'uid-cc': 1234.56, 'uid-la': 22950 }, sessionAccounts = null } = {}) {
  const calls = [];
  let session = 0;
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path: u.pathname + u.search, body, auth: init.headers?.Authorization, headers: init.headers });
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/aspsps') return json({ aspsps: [{ name: 'Societe Generale', country: 'FR', maximum_consent_validity: 15552000 }, { name: 'BoursoBank', country: 'FR', maximum_consent_validity: 7776000 }] });
    if (u.pathname === '/auth') return json({ url: `https://bank.example/auth?state=${body.state}`, authorization_id: 'a1' });
    if (u.pathname === '/sessions' && init.method === 'POST') {
      session++;
      return json({
        session_id: `s${session}`,
        access: { valid_until: '2027-02-02T22:00:00+00:00' },
        accounts: sessionAccounts?.(session) || [
          { uid: `uid-cc${session > 1 ? session : ''}`, identification_hash: 'h-cc', account_id: { iban: 'FR7612345000001234567890123' }, name: 'M ALICE MARTIN', product: 'Compte courant', cash_account_type: 'CACC', currency: 'EUR' },
          { uid: `uid-la${session > 1 ? session : ''}`, identification_hash: 'h-la', account_id: { iban: 'FR7612345000009999999999999' }, name: 'M ALICE MARTIN', product: 'Livret A', cash_account_type: 'SVGS', currency: 'EUR' },
        ],
      });
    }
    if (u.pathname.startsWith('/sessions/') && init.method === 'DELETE') return json({ message: 'OK' });
    const m = u.pathname.match(/^\/accounts\/([^/]+)\/balances$/);
    if (m) {
      const uid = decodeURIComponent(m[1]).replace(/\d+$/, '');
      if (balances[uid] === 'expired') return json({ message: 'Session expired', error: 'EXPIRED_SESSION' }, 401);
      return json({
        balances: [
          { name: 'Disponible', balance_amount: { currency: 'EUR', amount: String(balances[uid] + 100) }, balance_type: 'ITAV', reference_date: '2026-11-04' },
          { name: 'Comptable', balance_amount: { currency: 'EUR', amount: String(balances[uid]) }, balance_type: 'CLBD', reference_date: '2026-11-04' },
        ],
      });
    }
    if (/^\/accounts\/[^/]+\/transactions$/.test(u.pathname)) return json({ transactions: [] });
    return json({ message: 'introuvable' }, 404);
  };
  return { fetch, calls };
}

test('jeton signé RS256 avec l’identifiant de l’application', () => {
  const now = new Date('2026-11-04T20:00:00Z');
  const [head, body, sig] = appToken(config, now).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { typ: 'JWT', alg: 'RS256', kid: 'app-123' });
  const claims = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(claims.iss, 'enablebanking.com');
  assert.equal(claims.aud, 'api.enablebanking.com');
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(sig, 'base64url')));
});

test('solde retenu : comptabilisé avant disponible', () => {
  assert.deepEqual(pickBalance([
    { balance_amount: { amount: '10', currency: 'EUR' }, balance_type: 'ITAV' },
    { balance_amount: { amount: '8.5', currency: 'EUR' }, balance_type: 'CLBD', reference_date: '2026-11-03' },
  ]), { amount: 8.5, currency: 'EUR', type: 'CLBD', date: '2026-11-03' });
  assert.equal(pickBalance([]), null);
});

test('configuration : clé dans un fichier ou en ligne, 2 créneaux combinés par défaut (4 au plus)', () => {
  assert.deepEqual(bankConfigFromEnv({}).syncTimes, ['08:00', '17:15']);
  assert.deepEqual(bankConfigFromEnv({}).txSyncTimes, ['08:00', '17:15']);
  const c = bankConfigFromEnv({ ENABLE_BANKING_APP_ID: 'x', ENABLE_BANKING_KEY: 'a\\nb', BANK_SYNC_TIME: '21:00' });
  assert.equal(c.key, 'a\nb');
  assert.deepEqual(c.syncTimes, ['21:00']);
  assert.deepEqual(bankConfigFromEnv({ BANK_SYNC_TIMES: '18:00, 07:00,xx,25:00' }).syncTimes, ['07:00', '18:00']);
  assert.equal(bankConfigFromEnv({ BANK_SYNC_TIMES: '01:00,02:00,03:00,04:00,05:00,06:00' }).syncTimes.length, 4);
  assert.match(bankConfigFromEnv({ ENABLE_BANKING_KEY_FILE: '/nexiste/pas.pem' }).keyError, /illisible/);
});

test('connexion, rattachement, synchro du soir et renouvellement', async (t) => {
  const store = await tmpStore(t);
  store.write('alice', 'positions', [
    { envelope: 'PEA', label: 'ACWI', isin: 'FR1', assetClass: 'Actions', quantity: 10, price: 100 },
    { envelope: 'BoursoBank', label: 'Livret A', assetClass: 'Liquidités', scope: 'epargne', value: 20000 },
  ]);
  const api = fakeApi();
  const bank = openBank(store, { config, fetch: api.fetch, log: () => {} });
  const now = new Date('2026-11-04T19:00:00Z');

  const { url } = await bank.connect('alice', { aspsp: 'BoursoBank', redirectUrl: 'https://invest.example/patrimoine/banque/retour' }, now);
  const auth = api.calls.find((c) => c.path === '/auth');
  assert.equal(auth.body.redirect_url, 'https://invest.example/patrimoine/banque/retour');
  assert.deepEqual(auth.body.aspsp, { name: 'BoursoBank', country: 'FR' });
  // 90 jours au plus pour BoursoBank (maximum de la banque).
  assert.equal(auth.body.access.valid_until.slice(0, 10), '2027-02-02');
  const state = new URL(url).searchParams.get('state');

  await assert.rejects(bank.callback({ code: 'c', state: 'inconnu' }, now), /inconnue/);
  const r = await bank.callback({ code: 'c1', state }, now);
  assert.deepEqual(r, { person: 'alice', linkId: 1, accounts: 2, renewed: false });
  // État réutilisable une seule fois.
  await assert.rejects(bank.callback({ code: 'c1', state }, now), /inconnue/);

  let s = bank.status('alice', now);
  assert.equal(s.links[0].accounts[0].balance, 1234.56);
  assert.equal(s.links[0].accounts[0].iban, 'FR76 ••• 0123');
  const [cc, la] = s.links[0].accounts;

  // Livret rattaché à la ligne existante, compte courant à une ligne créée.
  bank.link('alice', la.id, 'boursobank|livret a');
  bank.link('alice', cc.id, 'new');
  let positions = store.read('alice').positions;
  assert.equal(positions.find((p) => p.label === 'Livret A').value, 22950);
  const created = positions.find((p) => p.label === 'Compte courant');
  assert.equal(created.envelope, 'BoursoBank');
  assert.equal(created.assetClass, 'Liquidités');
  assert.equal(created.scope, 'securite');
  assert.equal(created.value, 1234.56);
  assert.throws(() => bank.link('alice', cc.id, 'nulle|part'), /introuvable/);

  // Synchro planifiée : rien avant le premier créneau, une fois par créneau ensuite.
  assert.deepEqual(await bank.tick(new Date('2026-11-05T06:30:00Z')), []);
  api.calls.length = 0;
  const done = await bank.tick(new Date('2026-11-05T16:20:00Z'));
  assert.deepEqual(done, ['alice: soldes BoursoBank (ok)']);
  assert.equal(api.calls.filter((c) => c.path.endsWith('/balances')).length, 2);
  assert.ok(api.calls.every((c) => !c.headers?.['PSU-IP-Address']), 'pas d’en-têtes PSU en tâche de fond');
  assert.deepEqual(await bank.tick(new Date('2026-11-05T19:00:00Z')), []);
  // Synchro manuelle : en-têtes PSU transmis, ne consomme pas le créneau suivant.
  api.calls.length = 0;
  await bank.sync('alice', { now: new Date('2026-11-05T20:00:00Z'), psu: { 'PSU-IP-Address': '1.2.3.4', 'PSU-User-Agent': 'UA' } });
  assert.ok(api.calls.filter((c) => c.path.endsWith('/balances')).every((c) => c.headers['PSU-IP-Address'] === '1.2.3.4'));
  assert.deepEqual(await bank.tick(new Date('2026-11-05T20:00:00Z')), []);
  assert.deepEqual(await bank.tick(new Date('2026-11-05T20:40:00Z')), ['alice: soldes BoursoBank (ok)']);
  // 4 lectures planifiées au plus sur une journée entière.
  let runs = 0;
  for (let m = 0; m < 24 * 60; m += 10) runs += (await bank.tick(new Date(Date.parse('2026-11-06T00:00:00Z') + m * 60_000))).length;
  assert.equal(runs, 4);

  // Renouvellement : nouvelle session, mêmes comptes (empreinte), rattachements gardés.
  const again = await bank.connect('alice', { aspsp: 'BoursoBank', redirectUrl: 'https://x/r' }, now);
  const r2 = await bank.callback({ code: 'c2', state: new URL(again.url).searchParams.get('state') }, now);
  assert.equal(r2.renewed, true);
  s = bank.status('alice', now);
  assert.equal(s.links.length, 1);
  assert.deepEqual(s.links[0].accounts.map((a) => a.position), ['boursobank|compte courant', 'boursobank|livret a']);
  assert.ok(api.calls.some((c) => c.method === 'DELETE' && c.path === '/sessions/s1'));

  // Retrait : accord fermé, lignes conservées.
  await bank.remove('alice', s.links[0].id, now);
  assert.equal(bank.status('alice').links.length, 0);
  assert.equal(store.read('alice').positions.length, 3);
});

test('alertes : accès bientôt expiré, expiré, synchro en échec', async (t) => {
  const store = await tmpStore(t);
  store.write('alice', 'positions', [{ envelope: 'SG', label: 'Compte', assetClass: 'Liquidités', scope: 'epargne', value: 100 }]);
  const balances = { 'uid-cc': 10, 'uid-la': 20 };
  const api = fakeApi({ balances });
  const bank = openBank(store, { config, fetch: api.fetch, log: () => {} });
  const now = new Date('2026-11-04T19:00:00Z');
  const { url } = await bank.connect('alice', { aspsp: 'Societe Generale', redirectUrl: 'https://x/r' }, now);
  await bank.callback({ code: 'c', state: new URL(url).searchParams.get('state') }, now);

  assert.deepEqual(bank.conditions('alice', '2026-11-04', now), []);
  const soon = bank.conditions('alice', '2027-01-25', new Date('2027-01-25T12:00:00Z'));
  assert.equal(soon[0].key, 'bank:expiring:1');
  assert.match(soon[0].title, /Societe Generale à renouveler avant le 02\/02\/2027/);
  const gone = bank.conditions('alice', '2027-02-03', new Date('2027-02-03T12:00:00Z'));
  assert.equal(gone[0].key, 'bank:expired:1');
  assert.equal(gone[0].level, 'alert');

  // Accord retiré côté banque : lien marqué expiré.
  balances['uid-cc'] = 'expired';
  balances['uid-la'] = 'expired';
  const r = await bank.sync('alice', { now: new Date('2026-11-10T19:00:00Z') });
  assert.equal(r.failed.length, 2);
  assert.equal(r.status.links[0].status, 'expired');

  // Les conditions passent par le moteur d'alertes (ouvertes, puis closes).
  const alerts = openAlerts(store, { extra: (id, today) => bank.conditions(id, today, new Date('2026-11-10T19:00:00Z')) });
  const opened = await alerts.check('alice', { today: '2026-11-10' });
  assert.ok(opened.some((a) => a.key === 'bank:expired:1'));
});

test('serveur : retour de la banque puis redirection vers Réglages', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-srv-'));
  const api = fakeApi();
  const server = createAppServer({ patrimoineDb: path.join(dir, 'p.db'), bankConfig: config, bankFetch: api.fetch });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const banks = await post('/api/patrimoine/alice/bank', { op: 'banks' });
  assert.deepEqual(banks.banks.map((b) => b.name), ['BoursoBank', 'Societe Generale']);
  const { url } = await post('/api/patrimoine/alice/bank', { op: 'connect', aspsp: 'Societe Generale' });
  assert.match(api.calls.find((c) => c.path === '/auth').body.redirect_url, /^http:\/\/127\.0\.0\.1:\d+\/bank\/callback$/);
  const res = await fetch(`${base}/bank/callback?code=x&state=${new URL(url).searchParams.get('state')}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/?p=alice&onglet=reglages&banque=ok#banque');
  const bad = await fetch(`${base}/patrimoine/banque/retour?code=x&state=zzz`, { redirect: 'manual' });
  assert.match(bad.headers.get('location'), /banque_erreur=/);
  const status = await fetch(`${base}/api/patrimoine/alice/bank`).then((r) => r.json());
  const data = await fetch(`${base}/api/patrimoine/alice`).then((r) => r.json());
  assert.deepEqual(data.bankSynced, {});
  assert.equal(status.links[0].accounts.length, 2);
  const txCalls = api.calls.filter((c) => c.path.includes('/transactions'));
  assert.equal(txCalls.length, 2);
  assert.ok(txCalls.every((c) => c.path.includes('transaction_status=BOOK')));
  assert.ok(status.links[0].accounts.every((a) => a.txError === null));
});

test('lignes synchronisées et email d’avertissement une fois par accord', async (t) => {
  const store = await tmpStore(t);
  store.write('alice', 'positions', [{ envelope: 'BoursoBank', label: 'Compte', assetClass: 'Liquidités', scope: 'epargne', value: 1 }]);
  const api = fakeApi();
  const mails = [];
  let mailOn = true;
  const bank = openBank(store, { config: { ...config, siteUrl: 'https://invest.example' }, fetch: api.fetch, log: () => {}, mail: async (id, m) => (mailOn ? (mails.push({ id, ...m }), true) : false) });
  const now = new Date('2026-11-04T19:00:00Z');
  const { url } = await bank.connect('alice', { aspsp: 'BoursoBank', redirectUrl: 'https://x/r' }, now);
  await bank.callback({ code: 'c', state: new URL(url).searchParams.get('state') }, now);
  const [cc] = bank.status('alice', now).links[0].accounts;
  bank.link('alice', cc.id, 'boursobank|compte');
  const sync = bank.synced('alice', now)['boursobank|compte'];
  assert.deepEqual({ bank: sync.bank, date: sync.date, state: sync.state }, { bank: 'BoursoBank', date: '2026-11-04', state: 'ok' });
  assert.ok(sync.validUntil && sync.syncedAt);
  assert.equal(bank.synced('alice', new Date('2027-01-25T17:00:00Z'))['boursobank|compte'].state, 'warn');
  assert.equal(bank.synced('alice', new Date('2027-03-01T17:00:00Z'))['boursobank|compte'].state, 'alert');

  // Rien à signaler loin de l'échéance ; non configuré : rien d'enregistré, nouvel essai plus tard.
  assert.equal(await bank.mailWarnings('alice', '2026-11-05', now), 0);
  const soon = new Date('2027-01-25T17:00:00Z');
  mailOn = false;
  assert.equal(await bank.mailWarnings('alice', '2027-01-25', soon), 0);
  mailOn = true;
  assert.equal(await bank.mailWarnings('alice', '2027-01-25', soon), 1);
  assert.match(mails[0].subject, /BoursoBank à renouveler avant le 02\/02\/2027/);
  assert.match(mails[0].text, /https:\/\/invest\.example\/patrimoine\?p=alice&onglet=reglages#banque/);
  assert.equal(await bank.mailWarnings('alice', '2027-01-26', soon), 0);
  // Puis un second à l'expiration.
  assert.equal(await bank.mailWarnings('alice', '2027-02-03', new Date('2027-02-03T17:00:00Z')), 1);
  assert.match(mails[1].subject, /expiré/);
});
