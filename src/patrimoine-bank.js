// Soldes des comptes courants et livrets par open banking (DSP2), via Enable
// Banking (https://enablebanking.com) : une application en mode « restreint »,
// gratuite, ne lit que les comptes que son propriétaire y a liés lui-même.
//
// Parcours :
// 1. Réglages → Comptes bancaires : choix de la banque, redirection vers la banque
//    (POST /auth), accord donné sur le site de la banque ;
// 2. retour sur /patrimoine/banque/retour?code=…&state=… : ouverture de la session
//    (POST /sessions), comptes enregistrés ;
// 3. chaque compte est rattaché à une ligne de Positions (ou en crée une) ;
// 4. aux heures de BANK_SYNC_TIMES (8 h, 12 h 30, 17 h 15 avant le point de clôture
//    et 21 h 30 par défaut), soldes lus (GET /accounts/<uid>/balances) et valeur des
//    lignes mise à jour.
//
// Fréquence : sans l'utilisateur présent, la DSP2 (RTS, art. 36-5) limite l'accès à
// 4 lectures par 24 h et par compte, et la plupart des banques renvoient au-delà
// ASPSP_RATE_LIMIT_EXCEEDED (HTTP 429) : 4 créneaux au plus. Le bouton « Synchroniser »
// transmet les en-têtes PSU-* (adresse IP, navigateur) : la banque sait que
// l'utilisateur est là et ne décompte pas la lecture.
//
// L'accord DSP2 expire (90 à 180 jours selon la banque) : alerte 14 jours avant,
// puis à l'expiration (voir conditions()). Le renouvellement refait le parcours
// pour la même banque et garde les rattachements des comptes.
//
// Configuration (service systemd) : ENABLE_BANKING_APP_ID, la clé privée de
// l'application dans ENABLE_BANKING_KEY_FILE (fichier .pem) ou ENABLE_BANKING_KEY
// (contenu PEM), BANK_REDIRECT_URL facultatif (sinon déduit de l'adresse du site).

import crypto from 'node:crypto';
import fs from 'node:fs';

import { positionKey } from './patrimoine-ledger.js';
import { parisNow } from './patrimoine-sync.js';

export const API = 'https://api.enablebanking.com';
export const WARN_DAYS = 14;
const MAX_CONSENT_DAYS = 180;
const PENDING_MINUTES = 60;
const ERROR_GRACE_DAYS = 2;
// Solde retenu, par ordre de préférence : comptabilisé (fin de journée, puis en cours), puis attendu / disponible.
const BALANCE_ORDER = ['CLBD', 'ITBD', 'XPCD', 'ITAV', 'CLAV', 'OPBD', 'PRCD', 'INFO', 'OTHR'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bank_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, aspsp TEXT NOT NULL, country TEXT NOT NULL,
  session_id TEXT NOT NULL, valid_until TEXT NOT NULL, created_at TEXT NOT NULL, renewed_at TEXT,
  status TEXT NOT NULL DEFAULT 'ok', error TEXT, synced_at TEXT, sync_date TEXT, ok_at TEXT, tx_sync_date TEXT);
CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, link_id INTEGER NOT NULL, person TEXT NOT NULL, uid TEXT NOT NULL,
  hash TEXT, iban TEXT, name TEXT, product TEXT, type TEXT, currency TEXT, position_key TEXT,
  balance REAL, balance_type TEXT, balance_date TEXT, synced_at TEXT, error TEXT,
  sync_tx INTEGER NOT NULL DEFAULT 1, in_budget INTEGER NOT NULL DEFAULT 1,
  tx_synced_at TEXT, tx_cursor_date TEXT, tx_error TEXT, tx_cooldown_until TEXT);
CREATE TABLE IF NOT EXISTS bank_balances (
  account_id INTEGER NOT NULL, date TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY (account_id, date));
CREATE TABLE IF NOT EXISTS bank_mails (
  person TEXT NOT NULL, key TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (person, key));
CREATE TABLE IF NOT EXISTS bank_pending (
  state TEXT PRIMARY KEY, person TEXT NOT NULL, aspsp TEXT NOT NULL, country TEXT NOT NULL, created_at TEXT NOT NULL);
`;

const BANK_MIGRATIONS = [
  ['bank_links', 'tx_sync_date', 'TEXT'],
  ['bank_accounts', 'sync_tx', 'INTEGER NOT NULL DEFAULT 1'],
  ['bank_accounts', 'in_budget', 'INTEGER NOT NULL DEFAULT 1'],
  ['bank_accounts', 'tx_synced_at', 'TEXT'],
  ['bank_accounts', 'tx_cursor_date', 'TEXT'],
  ['bank_accounts', 'tx_error', 'TEXT'],
  ['bank_accounts', 'tx_cooldown_until', 'TEXT'],
];

const round2 = (v) => Math.round(v * 100) / 100;
const dateFr = (d) => String(d).slice(0, 10).split('-').reverse().join('/');
const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86_400_000);
const addDays = (date, delta) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};
const escHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const maskIban = (iban) => (iban ? `${iban.slice(0, 4)} ••• ${iban.slice(-4)}` : null);

// 2 créneaux combinés par défaut (soldes + transactions = au plus 4 appels/compte/24 h,
// garanti sous le plafond DSP2 même pour les banques qui cumulent les deux endpoints).
export const DEFAULT_SYNC_TIMES = ['08:00', '17:15'];
const MAX_BACKGROUND_SYNCS = 4;
const MAX_TX_PAGES = 15;
const INITIAL_TX_DAYS = 90;
const INCREMENTAL_OVERLAP_DAYS = 7;
const COOLDOWN_429_HOURS = 12;

/** Heures de synchro (Paris) : BANK_SYNC_TIMES « 08:00,17:15 », ou l'ancienne BANK_SYNC_TIME seule. */
function syncTimesFrom(raw, fallback = DEFAULT_SYNC_TIMES) {
  if (!raw) return fallback;
  const times = [...new Set(String(raw).split(',').map((t) => t.trim()).filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort();
  return times.length ? times.slice(0, MAX_BACKGROUND_SYNCS) : fallback;
}

/**
 * En-têtes PSU-* d'une requête de l'utilisateur (bouton Synchroniser) : la banque
 * sait qu'il est présent et ne compte pas la lecture dans les 4 accès quotidiens.
 */
export function psuHeaders(req) {
  const h = req?.headers || {};
  const ip = String(h['cf-connecting-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || req?.socket?.remoteAddress || '').trim().replace(/^::ffff:/, '');
  if (!ip) return {};
  const out = { 'PSU-IP-Address': ip };
  const copy = { 'user-agent': 'PSU-User-Agent', referer: 'PSU-Referer', accept: 'PSU-Accept', 'accept-charset': 'PSU-Accept-Charset', 'accept-encoding': 'PSU-Accept-Encoding', 'accept-language': 'PSU-Accept-Language' };
  for (const [from, to] of Object.entries(copy)) if (h[from]) out[to] = String(h[from]);
  return out;
}

/** Configuration lue dans l'environnement du service. */
export function bankConfigFromEnv(env = process.env) {
  let key = env.ENABLE_BANKING_KEY ? env.ENABLE_BANKING_KEY.replace(/\\n/g, '\n') : null;
  let keyError = null;
  if (!key && env.ENABLE_BANKING_KEY_FILE) {
    try {
      key = fs.readFileSync(env.ENABLE_BANKING_KEY_FILE, 'utf8');
    } catch (e) {
      keyError = `clé illisible (${e.code || e.message})`;
    }
  }
  const syncTimes = syncTimesFrom(env.BANK_SYNC_TIMES ?? env.BANK_SYNC_TIME, DEFAULT_SYNC_TIMES);
  const txSyncTimes = env.BANK_TX_SYNC_TIMES ? syncTimesFrom(env.BANK_TX_SYNC_TIMES, syncTimes) : syncTimes;
  return {
    appId: env.ENABLE_BANKING_APP_ID || null,
    key,
    keyError,
    redirectUrl: env.BANK_REDIRECT_URL || null,
    syncTimes,
    txSyncTimes,
    country: env.BANK_COUNTRY || 'FR',
    siteUrl: env.REPORT_SITE_URL || (env.PUBLIC_HOSTS ? `https://${env.PUBLIC_HOSTS.split(',')[0].trim()}` : ''),
  };
}

/** Jeton d'appel signé avec la clé de l'application (RS256, une heure). */
export function appToken(config, now = new Date()) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now.getTime() / 1000);
  const head = b64({ typ: 'JWT', alg: 'RS256', kid: config.appId });
  const body = b64({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + 3600 });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), config.key).toString('base64url');
  return `${head}.${body}.${sig}`;
}

/** Solde à retenir parmi ceux que renvoie la banque. */
export function pickBalance(balances = []) {
  const usable = balances.filter((b) => Number.isFinite(Number(b?.balance_amount?.amount)));
  if (!usable.length) return null;
  const rank = (b) => {
    const i = BALANCE_ORDER.indexOf(b.balance_type);
    return i < 0 ? BALANCE_ORDER.length : i;
  };
  const b = [...usable].sort((x, y) => rank(x) - rank(y))[0];
  return {
    amount: round2(Number(b.balance_amount.amount)),
    currency: b.balance_amount.currency || 'EUR',
    type: b.balance_type || null,
    date: b.reference_date || (b.last_change_date_time ? String(b.last_change_date_time).slice(0, 10) : null),
  };
}

/**
 * Convertit un lot d'opérations brutes Enable Banking en entrées normalisées (BOOK uniquement :
 * les opérations en attente PDNG sont ignorées) avec clé de déduplication déterministe
 * (entry_reference > transaction_id > empreinte + compteur du jour).
 */
export function parseEnableBankingTransactions(rawItems = []) {
  const dayCounts = new Map();
  const out = [];
  for (const item of rawItems || []) {
    const rawStatus = String(item?.status || 'BOOK').trim().toUpperCase();
    if (rawStatus === 'PDNG') continue;
    const rawAmt = Number(item?.transaction_amount?.amount);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;
    const dir = String(item.credit_debit_indicator || '').toUpperCase();
    const amount = round2(dir === 'DBIT' ? -Math.abs(rawAmt) : Math.abs(rawAmt));
    const date = String(item.booking_date || item.transaction_date || item.value_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const valueDate = String(item.value_date || '').slice(0, 10);
    const currency = String(item.transaction_amount?.currency || 'EUR').toUpperCase();
    const status = 'BOOK';
    const counterparty = String((dir === 'DBIT' ? item.creditor?.name : item.debtor?.name) || '').trim() || null;
    const rem = Array.isArray(item.remittance_information) ? item.remittance_information : item.remittance_information ? [item.remittance_information] : [];
    const description = rem.map((x) => String(x || '').trim()).filter(Boolean).join(' · ').slice(0, 300) || null;
    const bankCode = [item.bank_transaction_code?.code, item.bank_transaction_code?.description].filter(Boolean).join(' ').trim() || null;

    let externalId = null;
    if (item.entry_reference && String(item.entry_reference).trim()) {
      externalId = `ref:${String(item.entry_reference).trim().slice(0, 140)}`;
    } else if (item.transaction_id && String(item.transaction_id).trim()) {
      externalId = `tx:${String(item.transaction_id).trim().slice(0, 140)}`;
    } else {
      const baseKey = `${date}|${amount.toFixed(2)}|${currency}|${(counterparty || '').toLowerCase()}|${(description || '').toLowerCase()}`;
      const occ = dayCounts.get(baseKey) || 0;
      dayCounts.set(baseKey, occ + 1);
      externalId = `hash:${crypto.createHash('sha256').update(`${baseKey}|${occ}`).digest('hex').slice(0, 24)}`;
    }
    out.push({
      externalId,
      date,
      valueDate: /^\d{4}-\d{2}-\d{2}$/.test(valueDate) ? valueDate : null,
      amount,
      currency,
      status,
      counterparty,
      description,
      bankCode,
    });
  }
  return out;
}

class BankError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * Comptes bancaires synchronisés, dans la base du suivi de patrimoine.
 * Options : config (bankConfigFromEnv), fetch (remplaçable pour les tests), log,
 * mail(id, { subject, text, html }) : envoi d'un email (avertissement d'expiration de
 * l'accès), renvoie false s'il n'est pas configuré pour cette personne ;
 * budgetStore : store des transactions (facultatif ; sans lui, seuls les soldes sont lus) ;
 * onTransactions(personId) : hook appelé après ingestion de nouvelles opérations.
 */
export function openBank(store, { config = bankConfigFromEnv(), fetch = globalThis.fetch, log = console.log, mail = null, budgetStore = null, onTransactions = null } = {}) {
  const { db } = store;
  db.exec(SCHEMA);
  for (const [table, column, type] of BANK_MIGRATIONS) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
  const configured = !!(config.appId && config.key);
  let aspspCache = { at: 0, country: null, list: [] };

  async function call(method, path, body, now = new Date(), extra = {}) {
    if (!configured) throw new Error(config.keyError ? `Open banking : ${config.keyError}.` : 'Open banking non configuré sur le serveur (ENABLE_BANKING_APP_ID et clé privée).');
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { ...extra, Authorization: `Bearer ${appToken(config, now)}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok) {
      const detail = data.message || data.error || data.detail || text.slice(0, 200) || `HTTP ${res.status}`;
      throw new BankError(`${typeof detail === 'string' ? detail : JSON.stringify(detail)} (HTTP ${res.status})`, res.status);
    }
    return data;
  }

  const links = (id) => db.prepare('SELECT * FROM bank_links WHERE person = ? ORDER BY id').all(id);
  const accountsOf = (linkId) => db.prepare('SELECT * FROM bank_accounts WHERE link_id = ? ORDER BY id').all(linkId);
  const expired = (link, now) => link.status === 'expired' || new Date(link.valid_until) <= now;

  /** Banques disponibles (liste Enable Banking, gardée une journée, personal + business). */
  async function aspsps(country = config.country, now = new Date()) {
    if (aspspCache.country === country && now - aspspCache.at < 86_400_000 && aspspCache.list.length) return aspspCache.list;
    const r = await call('GET', `/aspsps?country=${encodeURIComponent(country)}&service=AIS`, undefined, now);
    const list = (r.aspsps || [])
      .map((a) => {
        const psuTypes = Array.isArray(a.psu_types) && a.psu_types.length ? a.psu_types : ['personal'];
        return {
          name: a.name,
          country: a.country,
          logo: a.logo || null,
          beta: !!a.beta,
          psuTypes,
          maxDays: a.maximum_consent_validity ? Math.floor(a.maximum_consent_validity / 86400) : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    aspspCache = { at: now.getTime(), country, list };
    return list;
  }

  function pickPsuType(psuTypes) {
    if (!Array.isArray(psuTypes) || !psuTypes.length) return 'personal';
    if (psuTypes.includes('personal')) return 'personal';
    if (psuTypes.includes('business')) return 'business';
    return psuTypes[0];
  }

  /** Démarre l'accord auprès d'une banque : renvoie l'adresse de la banque où l'ouvrir. */
  async function connect(id, { aspsp, country = config.country, redirectUrl }, now = new Date()) {
    store.read(id);
    if (!aspsp) throw new Error('Choisir une banque.');
    const bank = (await aspsps(country, now)).find((a) => a.name === aspsp);
    if (!bank) throw new Error(`Banque inconnue : ${aspsp}.`);
    const days = Math.min(bank.maxDays || 90, MAX_CONSENT_DAYS);
    const state = crypto.randomBytes(18).toString('base64url');
    db.prepare('DELETE FROM bank_pending WHERE created_at < ?').run(new Date(now - PENDING_MINUTES * 60_000).toISOString());
    db.prepare('INSERT INTO bank_pending (state, person, aspsp, country, created_at) VALUES (?, ?, ?, ?, ?)').run(state, id, bank.name, bank.country, now.toISOString());
    const r = await call('POST', '/auth', {
      access: { valid_until: new Date(now.getTime() + days * 86_400_000 - 60_000).toISOString() },
      aspsp: { name: bank.name, country: bank.country },
      state,
      redirect_url: config.redirectUrl || redirectUrl,
      psu_type: pickPsuType(bank.psuTypes),
      language: 'fr',
    }, now);
    return { url: r.url };
  }

  /**
   * Retour de la banque : ouvre la session et enregistre les comptes. Un nouvel
   * accord pour une banque déjà liée la renouvelle (rattachements conservés).
   * Renvoie { person, linkId, accounts, renewed }.
   */
  async function callback({ code, state, error, error_description: description }, now = new Date()) {
    const pending = state ? db.prepare('SELECT * FROM bank_pending WHERE state = ?').get(String(state)) : null;
    if (!pending) throw new Error('Demande de connexion inconnue ou expirée : recommencer depuis Réglages → Comptes bancaires.');
    db.prepare('DELETE FROM bank_pending WHERE state = ?').run(pending.state);
    if (now - new Date(pending.created_at) > PENDING_MINUTES * 60_000) throw new Error('Connexion trop ancienne : recommencer.');
    if (error || !code) throw new Error(`La banque a refusé l'accès${description || error ? ` (${description || error})` : ''}.`);
    const s = await call('POST', '/sessions', { code: String(code) }, now);
    const iso = now.toISOString();
    const validUntil = s.access?.valid_until ? new Date(s.access.valid_until).toISOString() : new Date(now.getTime() + 90 * 86_400_000).toISOString();
    const old = db.prepare('SELECT * FROM bank_links WHERE person = ? AND aspsp = ? AND country = ? ORDER BY id DESC').get(pending.person, pending.aspsp, pending.country);
    let linkId;
    if (old) {
      linkId = old.id;
      db.prepare("UPDATE bank_links SET session_id = ?, valid_until = ?, renewed_at = ?, status = 'ok', error = NULL WHERE id = ?").run(s.session_id, validUntil, iso, linkId);
      if (old.session_id !== s.session_id) call('DELETE', `/sessions/${encodeURIComponent(old.session_id)}`, undefined, now).catch(() => {});
    } else {
      linkId = Number(db.prepare('INSERT INTO bank_links (person, aspsp, country, session_id, valid_until, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(pending.person, pending.aspsp, pending.country, s.session_id, validUntil, iso).lastInsertRowid);
    }
    const existing = accountsOf(linkId);
    const kept = new Set();
    const hasChecking = (s.accounts || []).some((x) => String(x.cash_account_type || '').toUpperCase() === 'CACC');
    for (const a of s.accounts || []) {
      const iban = a.account_id?.iban || null;
      const fields = [a.uid, a.identification_hash || null, iban, a.name || a.details || null, a.product || null, a.cash_account_type || null, a.currency || 'EUR'];
      const match = existing.find((e) => !kept.has(e.id) && ((a.identification_hash && e.hash === a.identification_hash) || (iban && e.iban === iban)))
        || existing.find((e) => !kept.has(e.id) && !e.iban && e.name && e.name === (a.name || null));
      if (match) {
        kept.add(match.id);
        db.prepare('UPDATE bank_accounts SET uid = ?, hash = ?, iban = ?, name = ?, product = ?, type = ?, currency = ?, error = NULL, tx_error = NULL WHERE id = ?').run(...fields, match.id);
      } else {
        // Les banques FR (ex. BoursoBank) exposent souvent un compte carte à débit immédiat (CARD)
        // qui duplique les paiements déjà présents sur le compte courant (CACC) : désactivé par défaut.
        const isCard = String(a.cash_account_type || '').toUpperCase() === 'CARD';
        const isDeferred = /diff[eé]r[eé]|deferred/i.test(`${a.product || ''} ${a.name || ''} ${a.details || ''}`);
        const defaultBudget = !(isCard && hasChecking && !isDeferred) ? 1 : 0;
        const r = db.prepare('INSERT INTO bank_accounts (link_id, person, uid, hash, iban, name, product, type, currency, sync_tx, in_budget) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(linkId, pending.person, ...fields, defaultBudget, defaultBudget);
        kept.add(Number(r.lastInsertRowid));
      }
    }
    // Comptes que la banque ne partage plus : retirés (leur ligne de Positions reste, en valeur manuelle).
    for (const e of existing) if (!kept.has(e.id)) removeAccount(e.id);
    // Premiers soldes + transactions tout de suite (la personne est là : pas de limite de lecture DSP2).
    await syncLink(db.prepare('SELECT * FROM bank_links WHERE id = ?').get(linkId), now, { includeTransactions: !!budgetStore }).catch((e) => log(`banque ${pending.person} : premiers soldes impossibles (${e.message})`));
    return { person: pending.person, linkId, accounts: kept.size, renewed: !!old };
  }

  function removeAccount(accountId) {
    // Préserve l'historique des transactions du budget en détachant simplement le lien vers bank_accounts.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bank_transactions'").get()) {
      db.prepare('UPDATE bank_transactions SET bank_account_id = NULL WHERE bank_account_id = ?').run(accountId);
    }
    db.prepare('DELETE FROM bank_balances WHERE account_id = ?').run(accountId);
    db.prepare('DELETE FROM bank_accounts WHERE id = ?').run(accountId);
  }

  /** Récupère les transactions comptabilisées (BOOK) paginées d'un compte Enable Banking (borné à MAX_TX_PAGES). */
  async function fetchTransactions(uid, { dateFrom, now = new Date(), psu = {} } = {}) {
    const collected = [];
    let continuationKey = null;
    let useStatusFilter = true;
    for (let page = 1; page <= MAX_TX_PAGES; page++) {
      const buildPath = () => {
        const qs = new URLSearchParams();
        if (dateFrom) qs.set('date_from', dateFrom);
        if (useStatusFilter) qs.set('transaction_status', 'BOOK');
        if (continuationKey) qs.set('continuation_key', continuationKey);
        const query = qs.toString();
        return `/accounts/${encodeURIComponent(uid)}/transactions${query ? `?${query}` : ''}`;
      };
      let res;
      try {
        res = await call('GET', buildPath(), undefined, now, psu);
      } catch (e) {
        if (page === 1 && useStatusFilter && (e.status === 400 || e.status === 422) && /transaction[_ ]?status|booking[_ ]?status/i.test(e.message)) {
          useStatusFilter = false;
          res = await call('GET', buildPath(), undefined, now, psu);
        } else {
          throw e;
        }
      }
      if (Array.isArray(res?.transactions)) collected.push(...res.transactions);
      continuationKey = res?.continuation_key || null;
      if (!continuationKey) return { items: parseEnableBankingTransactions(collected), complete: true, pages: page };
    }
    return { items: parseEnableBankingTransactions(collected), complete: false, pages: MAX_TX_PAGES };
  }

  /** Lit les transactions des comptes éligibles d'une banque liée, isolées des soldes et résilientes aux HTTP 429. */
  async function syncTransactionsLink(link, now = new Date(), { slot = null, psu = {}, forceManual = false } = {}) {
    if (!budgetStore) return { inserted: 0, updated: 0, reconciled: 0, purgedPending: 0, failed: [] };
    const iso = now.toISOString();
    const today = parisNow(now).date;
    const minDate = addDays(today, -INITIAL_TX_DAYS);
    let inserted = 0;
    let updated = 0;
    let reconciled = 0;
    let purgedPending = 0;
    const failed = [];

    for (const a of accountsOf(link.id)) {
      if (a.sync_tx === 0) continue;
      if (!forceManual && a.tx_cooldown_until && new Date(a.tx_cooldown_until) > now) continue;
      const cursorFrom = a.tx_cursor_date ? addDays(a.tx_cursor_date, -INCREMENTAL_OVERLAP_DAYS) : minDate;
      const dateFrom = cursorFrom < minDate ? minDate : cursorFrom;
      try {
        const { items, complete } = await fetchTransactions(a.uid, { dateFrom, now, psu });
        const stats = budgetStore.upsertBankTransactions(link.person, a.id, items, { now, complete });
        inserted += stats.inserted;
        updated += stats.updated;
        reconciled += stats.reconciled;
        purgedPending += stats.purgedPending || 0;
        const newestBook = items.filter((x) => x.status === 'BOOK').map((x) => x.date).sort().at(-1) || a.tx_cursor_date || today;
        db.prepare('UPDATE bank_accounts SET tx_synced_at = ?, tx_cursor_date = ?, tx_error = NULL, tx_cooldown_until = NULL WHERE id = ?')
          .run(iso, newestBook, a.id);
      } catch (e) {
        if (e.status === 429 || /RATE_LIMIT/i.test(e.message)) {
          const until = new Date(now.getTime() + COOLDOWN_429_HOURS * 3600_000).toISOString();
          db.prepare('UPDATE bank_accounts SET tx_error = ?, tx_cooldown_until = ? WHERE id = ?')
            .run('Quota DSP2 atteint (nouvel essai automatique dans 12 h)', until, a.id);
          log(`banque ${link.person} ${link.aspsp} : quota DSP2 transactions atteint sur compte #${a.id}, pause 12 h`);
        } else {
          db.prepare('UPDATE bank_accounts SET tx_error = ? WHERE id = ?').run(e.message, a.id);
          failed.push({ accountId: a.id, error: e.message });
        }
      }
    }
    if (slot) db.prepare('UPDATE bank_links SET tx_sync_date = ? WHERE id = ?').run(slot, link.id);
    if ((inserted > 0 || reconciled > 0 || purgedPending > 0) && onTransactions) {
      try {
        await onTransactions(link.person);
      } catch (e) {
        log(`banque ${link.person} : post-traitement budget en erreur (${e.message})`);
      }
    }
    return { inserted, updated, reconciled, purgedPending, failed };
  }

  /**
   * Lit les soldes (et, si demandé et configuré, les transactions) d'une banque liée.
   * slot : créneau du planificateur (« AAAA-MM-JJ HH:MM »), absent pour une synchro manuelle.
   */
  async function syncLink(link, now = new Date(), { slot = null, txSlot = null, psu = {}, includeTransactions = !!budgetStore, forceManual = false } = {}) {
    const iso = now.toISOString();
    const today = parisNow(now).date;
    if (expired(link, now)) {
      db.prepare("UPDATE bank_links SET status = 'expired', synced_at = ?, sync_date = COALESCE(?, sync_date), tx_sync_date = COALESCE(?, tx_sync_date) WHERE id = ?").run(iso, slot, txSlot, link.id);
      return { updated: 0, failed: [{ name: link.aspsp, error: 'Accès expiré' }], tx: { inserted: 0, updated: 0, reconciled: 0, purgedPending: 0, failed: [] } };
    }
    const failed = [];
    let read = 0;
    let revoked = false;
    for (const a of accountsOf(link.id)) {
      try {
        const b = pickBalance((await call('GET', `/accounts/${encodeURIComponent(a.uid)}/balances`, undefined, now, psu)).balances);
        if (!b) throw new Error('Aucun solde renvoyé');
        db.prepare('UPDATE bank_accounts SET balance = ?, balance_type = ?, balance_date = ?, currency = ?, synced_at = ?, error = NULL WHERE id = ?').run(b.amount, b.type, b.date || today, b.currency, iso, a.id);
        db.prepare('INSERT OR REPLACE INTO bank_balances (account_id, date, amount) VALUES (?, ?, ?)').run(a.id, today, b.amount);
        read++;
      } catch (e) {
        if (e.status === 401 || e.status === 403 || /EXPIRED|REVOKED|CLOSED/i.test(e.message)) revoked = true;
        db.prepare('UPDATE bank_accounts SET error = ? WHERE id = ?').run(e.message, a.id);
        failed.push({ name: a.name || a.product || a.uid, error: e.message });
      }
    }
    const status = revoked && !read ? 'expired' : 'ok';
    db.prepare(`UPDATE bank_links SET status = ?, error = ?, synced_at = ?, sync_date = COALESCE(?, sync_date)${read && !failed.length ? ', ok_at = ?' : ''} WHERE id = ?`)
      .run(status, failed.length ? failed.map((f) => `${f.name} : ${f.error}`).join(' ; ') : null, iso, slot, ...(read && !failed.length ? [iso] : []), link.id);
    const updated = applyBalances(link.person);

    let tx = { inserted: 0, updated: 0, reconciled: 0, purgedPending: 0, failed: [] };
    if (includeTransactions && budgetStore && status !== 'expired') {
      tx = await syncTransactionsLink(link, now, { slot: txSlot, psu, forceManual });
    }
    return { updated, failed, tx };
  }

  const isEur = (currency) => !currency || String(currency).toUpperCase() === 'EUR';

  /** Valeur des lignes de Positions rattachées = dernier solde connu. Renvoie le nombre de lignes changées. */
  function applyBalances(id) {
    // Comptes en euros seulement : les positions sont en euros, aucun solde étranger n'y entre sans conversion.
    const rows = db.prepare('SELECT position_key, balance, currency FROM bank_accounts WHERE person = ? AND position_key IS NOT NULL AND balance IS NOT NULL').all(id).filter((r) => isEur(r.currency));
    if (!rows.length) return 0;
    const byKey = new Map();
    for (const r of rows) byKey.set(r.position_key, (byKey.get(r.position_key) || 0) + r.balance);
    const data = store.read(id);
    let changed = 0;
    const positions = data.positions.map((p) => {
      const k = positionKey(p);
      if (!byKey.has(k)) return p;
      const value = round2(byKey.get(k));
      if (Number(p.value) === value && p.quantity === null) return p;
      changed++;
      return { ...p, value, quantity: null, price: null };
    });
    if (changed) store.write(id, 'positions', positions);
    return changed;
  }

  /** Synchronise toutes les banques liées d'une personne (ou une seule). */
  async function sync(id, { linkId = null, now = new Date(), psu = {}, includeTransactions = !!budgetStore } = {}) {
    store.read(id);
    let updated = 0;
    let txInserted = 0;
    let txReconciled = 0;
    let txPurgedPending = 0;
    const failed = [];
    for (const link of links(id)) {
      if (linkId !== null && link.id !== Number(linkId)) continue;
      try {
        const r = await syncLink(link, now, { psu, includeTransactions, forceManual: true });
        updated += r.updated;
        txInserted += r.tx?.inserted || 0;
        txReconciled += r.tx?.reconciled || 0;
        txPurgedPending += r.tx?.purgedPending || 0;
        failed.push(...r.failed.map((f) => ({ ...f, bank: link.aspsp })));
      } catch (e) {
        db.prepare('UPDATE bank_links SET error = ?, synced_at = ? WHERE id = ?').run(e.message, now.toISOString(), link.id);
        failed.push({ bank: link.aspsp, error: e.message });
      }
    }
    return { updated, txInserted, txReconciled, txPurgedPending, failed, status: status(id, now) };
  }

  /** Configure les options Budget d'un compte bancaire synchronisé (syncTx, inBudget). */
  function configureAccount(id, accountId, { syncTx, inBudget } = {}) {
    const a = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND person = ?').get(Number(accountId), id);
    if (!a) throw new Error('Compte inconnu.');
    const nextSyncTx = syncTx === undefined ? a.sync_tx : (syncTx ? 1 : 0);
    const nextInBudget = inBudget === undefined ? a.in_budget : (inBudget ? 1 : 0);
    if (nextSyncTx === 0) {
      db.prepare('UPDATE bank_accounts SET sync_tx = 0, in_budget = ?, tx_synced_at = NULL, tx_cursor_date = NULL, tx_error = NULL, tx_cooldown_until = NULL WHERE id = ?')
        .run(nextInBudget, a.id);
      if (budgetStore?.purgeBankAccountTransactions) {
        budgetStore.purgeBankAccountTransactions(id, a.id);
      }
    } else {
      db.prepare('UPDATE bank_accounts SET sync_tx = ?, in_budget = ? WHERE id = ?').run(nextSyncTx, nextInBudget, a.id);
    }
    if (onTransactions && (nextSyncTx !== a.sync_tx || nextInBudget !== a.in_budget || nextSyncTx === 0)) {
      try {
        Promise.resolve(onTransactions(id)).catch((e) => log(`banque ${id} : recalcul budget impossible (${e.message})`));
      } catch (e) {
        log(`banque ${id} : recalcul budget impossible (${e.message})`);
      }
    }
    return status(id);
  }

  /**
   * Rattache un compte à une ligne de Positions. position : clé de ligne
   * (« enveloppe|libellé »), null pour détacher, 'new' pour créer une ligne
   * Liquidités (hors portefeuille) au nom du compte.
   */
  function link(id, accountId, position) {
    const a = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND person = ?').get(Number(accountId), id);
    if (!a) throw new Error('Compte inconnu.');
    let key = position || null;
    if (key && !isEur(a.currency)) throw new Error(`Compte en ${a.currency} : seuls les comptes en euros peuvent alimenter une ligne (pas de conversion de devise).`);
    if (key === 'new') {
      const data = store.read(id);
      const bankName = db.prepare('SELECT aspsp FROM bank_links WHERE id = ?').get(a.link_id)?.aspsp || '';
      const label = a.product || a.name || (a.type === 'SVGS' ? 'Livret' : 'Compte courant');
      const line = { envelope: bankName, label, assetClass: 'Liquidités', scope: 'securite', value: a.balance ?? 0, comment: 'Solde synchronisé automatiquement (open banking).' };
      key = positionKey(line);
      if (!data.positions.some((p) => positionKey(p) === key)) store.write(id, 'positions', [...data.positions, line]);
    } else if (key && !store.read(id).positions.some((p) => positionKey(p) === key)) throw new Error('Ligne de Positions introuvable.');
    db.prepare('UPDATE bank_accounts SET position_key = ? WHERE id = ?').run(key, a.id);
    applyBalances(id);
    return status(id);
  }

  /** Supprime une banque liée (et ferme l'accord auprès d'elle). */
  async function remove(id, linkId, now = new Date()) {
    const l = db.prepare('SELECT * FROM bank_links WHERE id = ? AND person = ?').get(Number(linkId), id);
    if (!l) throw new Error('Banque inconnue.');
    await call('DELETE', `/sessions/${encodeURIComponent(l.session_id)}`, undefined, now).catch((e) => log(`banque ${id} : fermeture de l'accord ${l.aspsp} impossible (${e.message})`));
    for (const a of accountsOf(l.id)) removeAccount(a.id);
    db.prepare('DELETE FROM bank_links WHERE id = ?').run(l.id);
    return status(id, now);
  }

  /** État affiché dans Réglages → Comptes bancaires. */
  function status(id, now = new Date()) {
    store.read(id);
    const today = parisNow(now).date;
    return {
      configured,
      error: config.keyError || null,
      syncTime: config.syncTimes[0],
      syncTimes: config.syncTimes,
      txSyncTimes: config.txSyncTimes || config.syncTimes,
      links: links(id).map((l) => ({
        id: l.id,
        aspsp: l.aspsp,
        country: l.country,
        validUntil: l.valid_until,
        daysLeft: daysBetween(today, parisNow(new Date(l.valid_until)).date),
        status: expired(l, now) ? 'expired' : l.status,
        error: l.error,
        syncedAt: l.synced_at,
        okAt: l.ok_at,
        accounts: accountsOf(l.id).map((a) => ({
          id: a.id, name: a.name, product: a.product, iban: maskIban(a.iban), type: a.type, currency: a.currency,
          balance: a.balance, balanceDate: a.balance_date, syncedAt: a.synced_at, error: a.error, position: a.position_key,
          syncTx: a.sync_tx !== 0, inBudget: a.in_budget !== 0, txSyncedAt: a.tx_synced_at || null,
          txError: a.tx_error || null, txCooldownUntil: a.tx_cooldown_until || null,
        })),
      })),
    };
  }

  /**
   * Lignes de Positions dont la valeur vient de la banque : { clé de ligne: { bank, date } }.
   * La page les affiche en lecture seule.
   */
  function synced(id, now = new Date()) {
    const out = {};
    const today = parisNow(now).date;
    const levels = new Map(conditions(id, today, now).map((c) => [Number(c.key.split(':')[2]), c]));
    const rows = db
      .prepare('SELECT a.position_key, a.balance_date, l.id AS link_id, l.aspsp, l.valid_until, l.ok_at, l.synced_at, l.error FROM bank_accounts a JOIN bank_links l ON l.id = a.link_id WHERE a.person = ? AND a.position_key IS NOT NULL')
      .all(id);
    for (const r of rows) {
      const c = levels.get(r.link_id);
      // État de la synchro pour l'icône de Positions : ok (vert), warn (accès bientôt expiré ou échec récent), alert (expiré).
      out[r.position_key] = {
        bank: r.aspsp,
        date: r.balance_date,
        state: c?.level === 'alert' ? 'alert' : c ? 'warn' : 'ok',
        issue: c ? c.key.split(':')[1] : null,
        title: c?.title || null,
        syncedAt: r.ok_at || r.synced_at || null,
        validUntil: r.valid_until || null,
        error: r.error || null,
      };
    }
    return out;
  }

  /**
   * Email pour chaque accès bientôt expiré ou expiré, une seule fois par accord
   * (la date de fin fait partie de la clé : un accord renouvelé repart à zéro).
   */
  async function mailWarnings(id, today, now = new Date()) {
    if (!mail) return 0;
    let sent = 0;
    const byId = new Map(links(id).map((l) => [l.id, l]));
    for (const c of conditions(id, today, now)) {
      if (c.key.startsWith('bank:sync:')) continue;
      const link = byId.get(Number(c.key.split(':')[2]));
      const key = `${c.key}:${link?.valid_until?.slice(0, 10) || ''}`;
      if (db.prepare('SELECT 1 FROM bank_mails WHERE person = ? AND key = ?').get(id, key)) continue;
      const site = config.siteUrl ? `${config.siteUrl}/patrimoine?p=${encodeURIComponent(id)}&onglet=reglages#banque` : '';
      const text = `${c.text}${site ? `\n\n${site}` : ''}`;
      const html = `<p>${escHtml(c.text)}</p>${site ? `<p><a href="${escHtml(site)}">Renouveler l’accès</a></p>` : ''}`;
      try {
        if ((await mail(id, { subject: c.title, text, html })) === false) return sent;
        db.prepare('INSERT INTO bank_mails (person, key, sent_at) VALUES (?, ?, ?)').run(id, key, now.toISOString());
        sent++;
      } catch (e) {
        log(`banque ${id} : email d'avertissement impossible (${e.message})`);
      }
    }
    return sent;
  }

  /** Alertes d'accès bancaire (évaluées avec les autres, voir patrimoine-alerts.js). */
  function conditions(id, today, now = new Date(), lang = null) {
    const en = lang === 'en'; // langue de l'instance : français sauf 'en'
    const out = [];
    for (const l of links(id)) {
      const until = parisNow(new Date(l.valid_until)).date;
      const left = daysBetween(today, until);
      if (expired(l, now) || left <= 0) {
        out.push({
          key: `bank:expired:${l.id}`, kind: 'state', level: 'alert',
          title: en ? `${l.aspsp} access expired` : `Accès ${l.aspsp} expiré`,
          text: en
            ? `${l.aspsp} balances are no longer updated${l.ok_at ? ` since ${dateFr(l.ok_at)}` : ''}. Renew access in Settings → Bank accounts (consent to give again on the bank's site).`
            : `Les soldes ${l.aspsp} ne sont plus mis à jour${l.ok_at ? ` depuis le ${dateFr(l.ok_at)}` : ''}. Renouveler l’accès dans Réglages → Comptes bancaires (accord à redonner sur le site de la banque).`,
        });
      } else if (left <= WARN_DAYS) {
        out.push({
          key: `bank:expiring:${l.id}`, kind: 'state', level: 'warn',
          title: en ? `Renew ${l.aspsp} access before ${dateFr(until)}` : `Accès ${l.aspsp} à renouveler avant le ${dateFr(until)}`,
          text: en
            ? `The PSD2 consent given to ${l.aspsp} expires in ${left} day${left > 1 ? 's' : ''}. Renew it in Settings → Bank accounts: accounts stay linked to their lines.`
            : `L’accord DSP2 donné à ${l.aspsp} expire dans ${left} jour${left > 1 ? 's' : ''}. Le renouveler dans Réglages → Comptes bancaires : les comptes restent rattachés à leurs lignes.`,
        });
      } else if (l.error && (!l.ok_at || daysBetween(parisNow(new Date(l.ok_at)).date, today) >= ERROR_GRACE_DAYS)) {
        out.push({
          key: `bank:sync:${l.id}`, kind: 'state', level: 'warn',
          title: en ? `${l.aspsp} sync failing` : `Synchro ${l.aspsp} en échec`,
          text: `${l.ok_at ? (en ? `Last full read on ${dateFr(l.ok_at)}. ` : `Dernière lecture complète le ${dateFr(l.ok_at)}. `) : ''}${l.error}`,
        });
      }
    }
    return out;
  }

  /**
   * Passage du planificateur : une synchro par créneau (le dernier passé aujourd'hui),
   * par banque liée. Par défaut (2 créneaux combinés), soldes + transactions passent ensemble.
   */
  async function tick(now = new Date()) {
    if (!configured) return [];
    const t = parisNow(now);
    const balTime = config.syncTimes.filter((s) => s <= t.time).pop();
    const txTimes = config.txSyncTimes || config.syncTimes;
    const txTime = budgetStore ? txTimes.filter((s) => s <= t.time).pop() : null;
    if (!balTime && !txTime) return [];
    const balSlot = balTime ? `${t.date} ${balTime}` : null;
    const txSlot = txTime ? `${t.date} ${txTime}` : null;
    const done = [];
    for (const { id } of store.people()) {
      const personLinks = links(id);
      const dueLinks = personLinks.filter((l) => (balSlot && (l.sync_date || '') < balSlot) || (txSlot && (l.tx_sync_date || '') < txSlot));
      if (!dueLinks.length) continue;
      const mailed = await mailWarnings(id, t.date, now);
      if (mailed) done.push(`${id}: ${mailed} email${mailed > 1 ? 's' : ''} d'accès bancaire`);
      for (const l of dueLinks) {
        const doBal = !!(balSlot && (l.sync_date || '') < balSlot);
        const doTx = !!(txSlot && (l.tx_sync_date || '') < txSlot);
        try {
          if (doBal) {
            const r = await syncLink(l, now, { slot: balSlot, txSlot: doTx ? txSlot : null, includeTransactions: doTx });
            const txNote = doTx && r.tx?.inserted ? `, +${r.tx.inserted} op.` : '';
            done.push(`${id}: soldes ${l.aspsp} (${r.failed.length ? `${r.failed.length} en échec` : 'ok'}${txNote})`);
            if (r.failed.length) log(`banque ${id} ${l.aspsp} : ${r.failed.map((f) => `${f.name} : ${f.error}`).join(' ; ')}`);
          } else if (doTx) {
            const txRes = await syncTransactionsLink(l, now, { slot: txSlot });
            done.push(`${id}: transactions ${l.aspsp} (+${txRes.inserted})`);
          }
        } catch (e) {
          if (doBal) db.prepare('UPDATE bank_links SET error = ?, synced_at = ?, sync_date = ? WHERE id = ?').run(e.message, now.toISOString(), balSlot, l.id);
          if (doTx) db.prepare('UPDATE bank_links SET tx_sync_date = ? WHERE id = ?').run(txSlot, l.id);
          log(`banque ${id} ${l.aspsp} : synchro impossible (${e.message})`);
        }
      }
    }
    return done;
  }

  return { configured, aspsps, connect, callback, sync, link, configureAccount, remove, status, conditions, synced, mailWarnings, tick, applyBalances };
}
