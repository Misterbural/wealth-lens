// Persistance du suivi de patrimoine dans une base SQLite (module node:sqlite
// intégré à Node 22 : aucune dépendance ni serveur de base de données à installer).
//
// File: WEALTH_LENS_DB (legacy fallback: PATRIMOINE_DB), otherwise ~/.local/share/wealth-lens/wealth-lens.db
// (stored outside the repository so deployments never overwrite it). One profile = one
// independent wealth space (positions, history, targets, todos, advice, settings).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { normalizeAssetClass, normalizeMovementType, SUPPORTED_LANGS } from './i18n.js';
import { ASSET_CLASSES, RENTE_DEFAULTS, applyTargetChanges, currentMonth, parisDate, EURO_FUND_RE, isLongTerm, isMonth, normalizeScope, pendingPlan, positionValue, totals } from './patrimoine-model.js';
import { TODO_KINDS, TODO_REPEATS } from './patrimoine-todos.js';
import { applyRewards, parseStaking, STAKING_NETWORKS } from './staking.js';
import { ACCOUNT_KINDS, FEE_PERIODS, managementFees, MOVEMENT_TYPES, positionKey, PRICE_CHANGE_SOURCE } from './patrimoine-ledger.js';

/**
 * Optional initial profiles from WEALTH_LENS_PEOPLE (legacy fallback: PATRIMOINE_PEOPLE):
 * comma-separated "id:Name" pairs (e.g. "alice:Alice,bob:Bob").
 * When unset/empty, a fresh database starts with 0 profiles so the UI prompts
 * onboarding to create the first profile or restore a backup.
 */
export const DEFAULT_PEOPLE = [];
export function peopleFromEnv(value = process.env.WEALTH_LENS_PEOPLE ?? process.env.PATRIMOINE_PEOPLE) {
  const out = [];
  for (const part of String(value || '').split(',')) {
    const [rawId, ...rest] = part.split(':');
    const id = String(rawId || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || out.some((p) => p.id === id)) continue;
    const name = rest.join(':').trim();
    out.push({ id, name: name || id.charAt(0).toUpperCase() + id.slice(1) });
  }
  return out;
}

/** Collections protected against stale-tab overwrites (optimistic revisions). */
const REVISED = ['positions', 'movements', 'history', 'points', 'goals', 'targets', 'targetPlan', 'todos', 'notes', 'accounts'];
const REVISED_LABELS = {
  positions: 'Positions', movements: 'Transactions', history: 'History', points: 'Dated points', goals: 'Goals',
  targets: 'Targets', targetPlan: 'Planned target changes', todos: 'Tasks', notes: 'Notes', accounts: 'Accounts',
};

export const DEFAULT_SETTINGS = {
  driftThreshold: 5,
  projection: {
    startMonth: null,
    startCapital: null,
    contributions: [{ until: null, monthly: 0 }],
    extraYearly: 0,
    returns: { Actions: 7.5, Obligations: 3, SCPI: 5, Immobilier: 4, Crypto: 8, 'Fonds euros': 2.5, Liquidités: 2, Autre: 3 },
    goalMonth: null,
    goalLabel: '',
  },
  rente: {
    birthMonth: null, tax: 20,
    ...RENTE_DEFAULTS, gainShare: null, scpiTax: 20, avAllowance: 4600,
  },
  contribution: { envelope: '', mode: 'split' },
  alerts: { enabled: true, rules: true, drift: 5, dayDrop: 3, drawdown: 10, drawdownDays: 30, lineDrop: 8, staleDays: 5, closeSummary: false, tasks: true },
  budget: { cycleStartDay: 1, salaryCarryoverDay: 25, alertPriceChange: true, alertNewRecurring: true },
  profile: {
    birthDate: null,
    household: null,
    taxParts: null,
    dependents: null,
    tmi: null,
    annualGrossIncome: null,
    monthlyNetBeforeTax: null,
    withholdingRatePct: null,
    retirementAge: null,
    riskProfile: null,
    safetyNetMonths: 6,
    safetyNetBasis: null,
    safetyNetAverage: 6,
    monthlyEssentialOverride: null,
  },
  pyramid: { targets: null },
  mcp: {
    writeScopes: {
      'budget:write': false,
      'suivi:write': false,
      'portefeuille:write': false,
      'sync:trigger': false,
    },
  },
};

export function defaultDbPath() {
  return process.env.WEALTH_LENS_DB || process.env.PATRIMOINE_DB || path.join(os.homedir(), '.local', 'share', 'wealth-lens', 'wealth-lens.db');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS persons (id TEXT PRIMARY KEY, name TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', is_default INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  envelope TEXT, label TEXT NOT NULL, isin TEXT, pocket TEXT, asset_class TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'invest',
  quantity REAL, price REAL, value REAL, index_key TEXT, leverage REAL, comment TEXT, quote_symbol TEXT, price_date TEXT);
CREATE TABLE IF NOT EXISTS history (
  person TEXT NOT NULL, month TEXT NOT NULL, total REAL NOT NULL, invested REAL, detail TEXT, note TEXT,
  PRIMARY KEY (person, month));
CREATE TABLE IF NOT EXISTS targets (
  person TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, pct REAL NOT NULL, comment TEXT, sort INTEGER NOT NULL DEFAULT 0,
  min_pct REAL, max_pct REAL, index_key TEXT, leverage REAL, PRIMARY KEY (person, kind, name));
CREATE TABLE IF NOT EXISTS target_plan (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  date TEXT, age REAL, note TEXT, changes TEXT NOT NULL, applied_at TEXT);
CREATE TABLE IF NOT EXISTS points (
  person TEXT NOT NULL, date TEXT NOT NULL, total REAL NOT NULL, invested REAL, source TEXT, PRIMARY KEY (person, date));
CREATE TABLE IF NOT EXISTS point_late_prices (
  person TEXT NOT NULL, date TEXT NOT NULL, total REAL NOT NULL, lines TEXT NOT NULL, PRIMARY KEY (person, date));
CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL, amount REAL, due TEXT, done INTEGER NOT NULL DEFAULT 0, done_at TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, date TEXT NOT NULL, type TEXT NOT NULL,
  envelope TEXT, label TEXT, isin TEXT, quantity REAL, price REAL, amount REAL, fees REAL, note TEXT);
CREATE TABLE IF NOT EXISTS accounts (
  person TEXT NOT NULL, name TEXT NOT NULL, kind TEXT, opened TEXT, contributions REAL, PRIMARY KEY (person, name));
CREATE TABLE IF NOT EXISTS prices (
  person TEXT NOT NULL, key TEXT NOT NULL, date TEXT NOT NULL, price REAL NOT NULL, source TEXT, PRIMARY KEY (person, key, date));
CREATE TABLE IF NOT EXISTS day_quotes (
  person TEXT NOT NULL, key TEXT NOT NULL, date TEXT NOT NULL, price REAL NOT NULL, prev REAL NOT NULL, at TEXT NOT NULL, PRIMARY KEY (person, key));
CREATE TABLE IF NOT EXISTS goals (
  person TEXT NOT NULL, key TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, target REAL, due TEXT,
  initial REAL, monthly REAL, start TEXT, comment TEXT, PRIMARY KEY (person, key));
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, title TEXT, body TEXT);
CREATE TABLE IF NOT EXISTS staking_state (
  person TEXT NOT NULL, source TEXT NOT NULL, cursor REAL NOT NULL, pending REAL,
  checked_at TEXT, error TEXT, PRIMARY KEY (person, source));
`;

const MIGRATIONS = [
  ['persons', 'prices_at', 'TEXT'],
  ['persons', 'is_default', 'INTEGER NOT NULL DEFAULT 0'],
  ['positions', 'quote_symbol', 'TEXT'],
  ['positions', 'price_date', 'TEXT'],
  ['targets', 'min_pct', 'REAL'],
  ['targets', 'max_pct', 'REAL'],
  ['targets', 'index_key', 'TEXT'],
  ['targets', 'leverage', 'REAL'],
  ['positions', 'goal', 'TEXT'],
  ['accounts', 'fee', 'REAL'],
  ['accounts', 'fee_period', 'TEXT'],
  ['accounts', 'perf_held_only', 'INTEGER'],
  ['accounts', 'broker', 'TEXT'],
  ['accounts', 'logo', 'TEXT'],
  ['goals', 'alloc', 'TEXT'],
  ['positions', 'pending', 'INTEGER'],
  ['positions', 'as_savings', 'INTEGER'],
  ['positions', 'precaution', 'INTEGER'],
  ['positions', 'staking', 'TEXT'],
  ['prices', 'buy', 'REAL'],
  ['movements', 'swap', 'INTEGER'],
  ['todos', 'repeat', 'TEXT'],
  ['todos', 'kind', 'TEXT'],
];
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const RENAMES = [
  { id: 'envelope:Direct', from: 'Direct', to: 'SCPI en direct' },
];

/** Renomme une enveloppe pour toutes les personnes (clés de cours « enveloppe|support » comprises). */
export function renameEnvelope(db, from, to) {
  const lower = (v) => String(v).trim().toLowerCase().replace(/\s+/g, ' ');
  db.prepare('UPDATE positions SET envelope = ? WHERE envelope = ?').run(to, from);
  db.prepare('UPDATE movements SET envelope = ? WHERE envelope = ?').run(to, from);
  db.prepare('UPDATE OR IGNORE accounts SET name = ? WHERE name = ?').run(to, from);
  db.prepare('DELETE FROM accounts WHERE name = ?').run(from);
  const prefix = `${lower(from)}|`;
  const rows = db.prepare('SELECT person, key, date FROM prices WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix);
  const move = db.prepare('UPDATE OR IGNORE prices SET key = ? WHERE person = ? AND key = ? AND date = ?');
  for (const r of rows) move.run(`${lower(to)}|${r.key.slice(prefix.length)}`, r.person, r.key, r.date);
  db.prepare('DELETE FROM prices WHERE substr(key, 1, ?) = ?').run(prefix.length, prefix);
  for (const p of db.prepare('SELECT id, settings FROM persons').all()) {
    const settings = JSON.parse(p.settings || '{}');
    if (settings.contribution?.envelope === from) {
      settings.contribution.envelope = to;
      db.prepare('UPDATE persons SET settings = ? WHERE id = ?').run(JSON.stringify(settings), p.id);
    }
  }
}

// ------------------------------------------------------------------ validation

const str = (v, max = 300) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
function optNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Nombre invalide : « ${v} ».`);
  return n;
}
const MAX_ITEMS = 2000;
function list(items, what, max = MAX_ITEMS) {
  if (!Array.isArray(items)) throw new Error(`${what} : liste attendue.`);
  if (items.length > max) throw new Error(`${what} : ${max} éléments au maximum.`);
  return items;
}

function cleanPosition(p) {
  const label = str(p.label, 200);
  if (!label) throw new Error('Each position must have an asset label.');
  let assetClass = ASSET_CLASSES.includes(p.assetClass) ? p.assetClass : normalizeAssetClass(p.assetClass);
  if (assetClass === 'Liquidités' && EURO_FUND_RE.test(label)) assetClass = 'Fonds euros';
  return {
    envelope: str(p.envelope, 100),
    label,
    isin: str(p.isin, 20),
    pocket: str(p.pocket, 100),
    assetClass,
    scope: normalizeScope(p),
    quantity: optNum(p.quantity),
    price: optNum(p.price),
    value: optNum(p.value),
    indexKey: str(p.indexKey, 100),
    leverage: optNum(p.leverage),
    comment: str(p.comment, 2000),
    quoteSymbol: str(p.quoteSymbol, 60),
    priceDate: DATE_RE.test(p.priceDate || '') ? p.priceDate : null,
    goal: str(p.goal, 40),
    pending: assetClass === 'Liquidités' && !!p.pending,
    asSavings: assetClass === 'Liquidités' && !!p.asSavings,
    precaution: ['Liquidités', 'Fonds euros'].includes(assetClass) && typeof p.precaution === 'boolean' ? p.precaution : null,
    // Adresse publique suivie pour les récompenses de staking (« réseau:adresse »).
    staking: assetClass === 'Crypto' ? parseStaking(p.staking)?.source ?? null : null,
  };
}
const GOAL_KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
function cleanGoalAlloc(a, name) {
  if (a === null || a === undefined || a === '') return null;
  if (typeof a !== 'object' || Array.isArray(a)) throw new Error(`Goal ${name}: invalid target allocation.`);
  const out = {};
  for (const [k, v] of Object.entries(a).slice(0, 20)) {
    const cls = str(k, 40);
    const n = optNum(v);
    if (!cls || n === null) continue;
    if (n < 0 || n > 100) throw new Error(`Goal ${name}: allocation for ${cls} must be between 0 and 100.`);
    out[cls] = n;
  }
  return Object.keys(out).length ? out : null;
}
function cleanGoal(g) {
  const name = str(g.name, 100);
  if (!name) throw new Error('Each goal must have a name.');
  if (!GOAL_KEY_RE.test(g.key || '')) throw new Error(`Goal ${name}: invalid identifier.`);
  const target = optNum(g.target);
  if (target !== null && target < 0) throw new Error(`Goal ${name}: target amount must be positive.`);
  const month = (m, label) => {
    if (m === null || m === undefined || m === '') return null;
    if (!isMonth(m)) throw new Error(`Goal ${name}: invalid ${label} (YYYY-MM expected).`);
    return m;
  };
  return {
    key: g.key, name, target, due: month(g.due, 'due date'), initial: optNum(g.initial), monthly: optNum(g.monthly),
    start: month(g.start, 'start date'), comment: str(g.comment, 2000), alloc: cleanGoalAlloc(g.alloc, name),
  };
}
function cleanHistory(h) {
  if (!isMonth(h.month)) throw new Error(`Invalid month: "${h.month}" (YYYY-MM expected).`);
  const total = optNum(h.total);
  if (total === null) throw new Error(`Missing total for ${h.month}.`);
  return { month: h.month, total, invested: optNum(h.invested), detail: h.detail && typeof h.detail === 'object' ? h.detail : null, note: str(h.note, 500) };
}
function cleanTarget(t) {
  if (!['class', 'pocket', 'bond'].includes(t.kind)) throw new Error('Target: kind must be "class", "pocket", or "bond".');
  let name = str(t.name, 100);
  if (!name) throw new Error('Target: missing name.');
  if (t.kind === 'class' && !ASSET_CLASSES.includes(name)) {
    const mapped = normalizeAssetClass(name);
    if (ASSET_CLASSES.includes(mapped) && mapped !== 'Autre') name = mapped;
  }
  const pct = optNum(t.pct);
  if (pct === null || pct < 0 || pct > 100) throw new Error(`Target ${name}: percentage must be between 0 and 100.`);
  const bound = (v, label) => {
    const n = optNum(v);
    if (n !== null && (n < 0 || n > 100)) throw new Error(`Target ${name}: ${label} must be between 0 and 100.`);
    return n;
  };
  const min = bound(t.min, 'min threshold');
  const max = bound(t.max, 'max threshold');
  if (min !== null && max !== null && min > max) throw new Error(`Target ${name}: min threshold exceeds max threshold.`);
  const indexKey = t.kind === 'pocket' ? str(t.indexKey, 100) : null;
  const leverage = t.kind === 'pocket' ? optNum(t.leverage) : null;
  if (leverage !== null && (leverage <= 0 || leverage > 10)) throw new Error(`Target ${name}: leverage must be between 0 and 10.`);
  return { kind: t.kind, name, pct, comment: str(t.comment, 2000), min, max, indexKey, leverage };
}
/** Changement de cible programmé : une date (AAAA-MM-JJ) ou un âge, et les nouvelles parts visées. */
function cleanTargetChange(e) {
  const date = str(e.date, 10);
  if (date && !DATE_RE.test(date)) throw new Error(`Planned target change: invalid date "${date}" (YYYY-MM-DD expected).`);
  const age = optNum(e.age);
  if (age !== null && !(age > 0 && age < 130)) throw new Error('Planned target change: age must be between 0 and 130.');
  if (!date && age === null) throw new Error('Planned target change: a date or an age is required.');
  if (!Array.isArray(e.changes) || !e.changes.length) throw new Error('Planned target change: at least one target line is required.');
  if (e.changes.length > 60) throw new Error('Planned target change: too many lines.');
  const seen = new Set();
  const changes = e.changes.map((c) => {
    const t = cleanTarget({ ...c, comment: null, indexKey: null, leverage: null });
    const key = `${t.kind}|${t.name}`;
    if (seen.has(key)) throw new Error(`Planned target change: ${t.name} is listed twice.`);
    seen.add(key);
    return { kind: t.kind, name: t.name, pct: t.pct, min: t.min, max: t.max };
  });
  const appliedAt = str(e.appliedAt, 10);
  return { date: date || null, age: date ? null : age, note: str(e.note, 500), changes, appliedAt: appliedAt && DATE_RE.test(appliedAt) ? appliedAt : null };
}
/** Au-delà, un point dont une ligne attend encore son cours n'est plus corrigé. */
const LATE_PRICE_DAYS = 31;
const LATE_PRICE_MAX_RATIO = 1.4;
/** Note d'un relevé mensuel tiré du point de cette date. */
const autoNote = (date) => `Relevé automatique du ${date.split('-').reverse().join('/')}`;
function cleanPoint(p) {
  if (!DATE_RE.test(p.date || '')) throw new Error(`Invalid date: "${p.date}" (YYYY-MM-DD expected).`);
  const total = optNum(p.total);
  if (total === null) throw new Error(`Missing total for ${p.date}.`);
  return { date: p.date, total, invested: optNum(p.invested), source: str(p.source, 30) };
}
function cleanTodo(t) {
  const text = str(t.text, 1000);
  if (!text) throw new Error('Task cannot be empty.');
  const due = str(t.due, 10);
  const repeat = TODO_REPEATS.includes(t.repeat) ? t.repeat : null;
  if (repeat && !DATE_RE.test(due || '')) throw new Error(`Task "${text}": a yearly task needs a due date.`);
  const kind = TODO_KINDS.includes(t.kind) ? t.kind : null;
  return { text, amount: optNum(t.amount), due, repeat, kind, done: t.done ? 1 : 0, doneAt: str(t.doneAt, 30), createdAt: str(t.createdAt, 30) || new Date().toISOString() };
}
function cleanNote(n) {
  const title = str(n.title, 200);
  const body = str(n.body, 5000);
  if (!title && !body) throw new Error('Note cannot be empty.');
  return { title, body };
}

function cleanMovement(m) {
  if (!DATE_RE.test(m.date || '')) throw new Error(`Transaction: invalid date "${m.date}" (YYYY-MM-DD expected).`);
  const type = normalizeMovementType(m.type);
  if (!Object.hasOwn(MOVEMENT_TYPES, type)) throw new Error(`Transaction: unknown type "${m.type}".`);
  const out = {
    date: m.date, type, envelope: str(m.envelope, 100), label: str(m.label, 200), isin: str(m.isin, 20),
    quantity: optNum(m.quantity), price: optNum(m.price), amount: optNum(m.amount), fees: optNum(m.fees), note: str(m.note, 500),
    swap: type === 'vente' && !!m.swap, // échange crypto, pas une vente en euros
  };
  const what = `Transaction on ${m.date}`;
  if (!out.envelope) throw new Error(`${what}: missing account/envelope.`);
  if (['reprise', 'achat', 'vente', 'dividende', 'reinvesti', 'impot', 'frais'].includes(out.type) && !out.label) throw new Error(`${what}: missing asset label.`);
  if (out.type === 'reprise' && out.quantity === null) {
    if (!(out.amount > 0)) throw new Error(`${what}: quantity or amount required.`);
  } else if (['reprise', 'achat', 'vente', 'reinvesti', 'frais'].includes(out.type)) {
    if (!(out.quantity > 0)) throw new Error(`${what}: positive quantity required.`);
    // Prix 0 admis pour des parts reçues sans rien payer (récompenses de staking) : le PRU baisse.
    const free = out.type === 'reinvesti' && out.price === 0;
    if (!free && !(out.price > 0) && !(out.amount > 0)) throw new Error(`${what}: price or amount required.`);
  } else if (!(out.amount > 0)) throw new Error(`${what}: positive amount required.`);
  if (out.fees !== null && out.fees < 0) throw new Error(`${what}: negative fees not allowed.`);
  return out;
}
function cleanAccount(a) {
  const name = str(a.name, 100);
  if (!name) throw new Error('Account: missing name.');
  if (a.kind && !Object.hasOwn(ACCOUNT_KINDS, a.kind)) throw new Error(`Account ${name}: unknown kind "${a.kind}".`);
  if (a.opened && !DATE_RE.test(a.opened)) throw new Error(`Account ${name}: invalid opening date (YYYY-MM-DD expected).`);
  const fee = optNum(a.fee);
  if (fee !== null && (fee < 0 || fee > 10)) throw new Error(`Account ${name}: annual management fee must be between 0 and 10%.`);
  if (a.feePeriod && !Object.hasOwn(FEE_PERIODS, a.feePeriod)) throw new Error(`Account ${name}: unknown fee period "${a.feePeriod}".`);
  const rawLogo = str(a.logo, 120);
  const logo = rawLogo && (/^[a-z0-9_-]{1,40}$/i.test(rawLogo) || /^custom:[a-z0-9][a-z0-9._-]{0,80}\.(png|jpg|jpeg|webp|svg)$/i.test(rawLogo)) ? rawLogo : null;
  return {
    name,
    kind: a.kind || null,
    opened: a.opened || null,
    contributions: optNum(a.contributions),
    fee,
    feePeriod: a.feePeriod && a.feePeriod !== 'mois' ? a.feePeriod : null,
    perfHeldOnly: !!a.perfHeldOnly,
    broker: str(a.broker, 100),
    logo,
  };
}
function cleanStakingState(s) {
  const source = parseStaking(s.source)?.source;
  const cursor = optNum(s.cursor);
  if (!source || cursor === null) throw new Error('Staking: invalid address or date.');
  return { source, cursor, pending: optNum(s.pending), checkedAt: str(s.checkedAt, 30), error: str(s.error, 300) };
}
function cleanPrice(p) {
  if (!DATE_RE.test(p.date || '') || !str(p.key, 400) || !(Number(p.price) > 0)) throw new Error('Invalid historical quote.');
  const buy = Number(p.buy) > 0 ? Number(p.buy) : null;
  return { key: str(p.key, 400), date: p.date, price: Number(p.price), source: str(p.source, 30), ...(buy && { buy }) };
}

function mergeSettings(base, patch) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = mergeSettings(out[k], v);
    else out[k] = v;
  }
  return out;
}

// ------------------------------------------------------------------ base

export async function openStore(file = defaultDbPath(), { people = peopleFromEnv() } = {}) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw new Error(`Le suivi de patrimoine demande Node.js 22.13 ou plus récent (version actuelle : ${process.version}).`);
  }
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  // Patrimoine et jetons bancaires : base lisible par son seul propriétaire (le journal WAL
  // reprend les droits de la base).
  if (file !== ':memory:') {
    try {
      fs.chmodSync(path.dirname(file), 0o700);
      fs.chmodSync(file, 0o600);
    } catch {
      // Système de fichiers sans droits Unix : on continue.
    }
  }
  db.exec(SCHEMA);
  for (const [table, column, type] of MIGRATIONS) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  const insertPerson = db.prepare('INSERT OR IGNORE INTO persons (id, name, settings, is_default) VALUES (?, ?, ?, ?)');
  if (people.length) {
    const hadAny = !!db.prepare('SELECT 1 FROM persons LIMIT 1').get();
    people.forEach((p, idx) => insertPerson.run(p.id, p.name, '{}', !hadAny && idx === 0 ? 1 : 0));
  }
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
  for (const r of RENAMES) {
    if (db.prepare('SELECT 1 FROM meta WHERE key = ?').get(r.id)) continue;
    db.exec('BEGIN');
    try {
      renameEnvelope(db, r.from, r.to);
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(r.id, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('class:fonds-euros')) {
    const upd = db.prepare("UPDATE positions SET asset_class = 'Fonds euros' WHERE id = ?");
    for (const r of db.prepare("SELECT id, label FROM positions WHERE asset_class = 'Liquidités'").all()) if (EURO_FUND_RE.test(r.label || '')) upd.run(r.id);
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('class:fonds-euros', new Date().toISOString());
  }

  if (!db.prepare('SELECT 1 FROM meta WHERE key = ?').get('scope:securite-projet')) {
    const upd = db.prepare('UPDATE positions SET scope = ? WHERE id = ?');
    for (const r of db.prepare("SELECT id, scope, goal, pocket FROM positions WHERE scope = 'epargne'").all()) upd.run(normalizeScope(r), r.id);
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('scope:securite-projet', new Date().toISOString());
  }

  const tx = (fn) => {
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  const stmtPerson = db.prepare('SELECT id, name, settings, prices_at, is_default FROM persons WHERE id = ?');
  const stmtHasPerson = db.prepare('SELECT 1 FROM persons WHERE id = ?');
  const person = (id) => {
    const row = stmtPerson.get(String(id));
    if (!row) throw new Error(`Unknown profile: ${id}`);
    return row;
  };
  const assertPerson = (id) => {
    if (!stmtHasPerson.get(String(id))) throw new Error(`Unknown profile: ${id}`);
  };
  const slugifyPersonId = (name, explicitId = null) => {
    if (explicitId) {
      const id = String(explicitId).trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new Error('Invalid profile ID (use lowercase letters, digits, - or _).');
      if (stmtHasPerson.get(id)) throw new Error(`Profile ID "${id}" already exists.`);
      return id;
    }
    const base = String(name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'profile';
    if (!stmtHasPerson.get(base)) return base;
    for (let n = 2; n < 1000; n++) {
      const cand = `${base}-${n}`.slice(0, 32);
      if (!stmtHasPerson.get(cand)) return cand;
    }
    return `p-${crypto.randomBytes(4).toString('hex')}`;
  };
  const mapPosition = (r) => ({
    id: r.id, envelope: r.envelope, label: r.label, isin: r.isin, pocket: r.pocket, assetClass: r.asset_class, scope: r.scope,
    quantity: r.quantity, price: r.price, value: r.value, indexKey: r.index_key, leverage: r.leverage, comment: r.comment,
    quoteSymbol: r.quote_symbol, priceDate: r.price_date, goal: r.goal, pending: !!r.pending, asSavings: !!r.as_savings, precaution: r.precaution === null ? null : !!r.precaution, staking: r.staking || null,
  });
  const readSettings = (id) => mergeSettings(DEFAULT_SETTINGS, JSON.parse(person(id).settings || '{}'));
  const readPositions = (id) => {
    assertPerson(id);
    return db.prepare('SELECT * FROM positions WHERE person = ? ORDER BY sort, id').all(id).map(mapPosition);
  };

  function read(id) {
    const data = readRaw(id);
    return { ...data, indexQuotes: indexQuotes(id), revisions: revisions(data) };
  }

  /** Dernier cours enregistré de chaque indice de comparaison : [{ key, date, price }]. */
  function indexQuotes(id) {
    return db.prepare("SELECT key, MAX(date) AS date, price FROM prices WHERE person = ? AND key >= 'indice|' AND key < 'indice}' GROUP BY key ORDER BY key").all(id).map((r) => ({ ...r }));
  }

  function readRaw(id) {
    const p = person(id);
    return {
      person: { id: p.id, name: p.name },
      pricesAt: p.prices_at || null,
      settings: mergeSettings(DEFAULT_SETTINGS, JSON.parse(p.settings || '{}')),
      positions: db.prepare('SELECT * FROM positions WHERE person = ? ORDER BY sort, id').all(id).map(mapPosition),
      goals: db.prepare('SELECT * FROM goals WHERE person = ? ORDER BY sort, key').all(id).map((r) => ({
        key: r.key, name: r.name, target: r.target, due: r.due, initial: r.initial, monthly: r.monthly, start: r.start, comment: r.comment, alloc: r.alloc ? JSON.parse(r.alloc) : null,
      })),
      history: db.prepare('SELECT * FROM history WHERE person = ? ORDER BY month').all(id).map((r) => ({
        month: r.month, total: r.total, invested: r.invested, detail: r.detail ? JSON.parse(r.detail) : null, note: r.note,
      })),
      targets: db.prepare('SELECT * FROM targets WHERE person = ? ORDER BY kind, sort').all(id).map((r) => ({
        kind: r.kind, name: r.name, pct: r.pct, comment: r.comment, min: r.min_pct, max: r.max_pct, indexKey: r.index_key || null, leverage: r.leverage ?? null,
      })),
      targetPlan: db.prepare('SELECT * FROM target_plan WHERE person = ? ORDER BY sort, id').all(id).map((r) => ({
        id: r.id, date: r.date || null, age: r.age ?? null, note: r.note || null, changes: JSON.parse(r.changes || '[]'), appliedAt: r.applied_at || null,
      })),
      points: db.prepare('SELECT date, total, invested, source FROM points WHERE person = ? ORDER BY date').all(id).map((r) => ({ ...r })),
      todos: db.prepare('SELECT * FROM todos WHERE person = ? ORDER BY sort, id').all(id).map((r) => ({
        id: r.id, text: r.text, amount: r.amount, due: r.due, repeat: r.repeat || null, kind: r.kind || null, done: !!r.done, doneAt: r.done_at, createdAt: r.created_at,
      })),
      notes: db.prepare('SELECT * FROM notes WHERE person = ? ORDER BY sort, id').all(id).map((r) => ({ id: r.id, title: r.title, body: r.body })),
      movements: db.prepare('SELECT * FROM movements WHERE person = ? ORDER BY date, id').all(id).map((r) => ({
        id: r.id, date: r.date, type: r.type, envelope: r.envelope, label: r.label, isin: r.isin, quantity: r.quantity, price: r.price, amount: r.amount, fees: r.fees, note: r.note, ...(r.swap && { swap: true }),
      })),
      accounts: db.prepare('SELECT * FROM accounts WHERE person = ? ORDER BY name').all(id).map((r) => ({
        name: r.name, kind: r.kind, opened: r.opened, contributions: r.contributions,
        fee: r.fee ?? null, feePeriod: r.fee_period || null, perfHeldOnly: !!r.perf_held_only,
        broker: r.broker || null, logo: r.logo || null,
      })),
      staking: db.prepare('SELECT source, cursor, pending, checked_at, error FROM staking_state WHERE person = ? ORDER BY source').all(id).map((r) => ({
        source: r.source, cursor: r.cursor, pending: r.pending, checkedAt: r.checked_at, error: r.error,
      })),
    };
  }

  function revisions(data) {
    const out = {};
    for (const c of REVISED) {
      const value = data[c].map(({ id: _id, ...rest }) => {
        if (c === 'positions') {
          delete rest.price;
          delete rest.priceDate;
        }
        return rest;
      });
      out[c] = crypto.createHash('sha1').update(JSON.stringify(value)).digest('base64url').slice(0, 16);
    }
    return out;
  }

  function keepQuotes(current, items) {
    if (!Array.isArray(items)) return items;
    const sym = (v) => String(v ?? '').trim().toLowerCase();
    const byKey = new Map();
    for (const p of current) if (!byKey.has(positionKey(p))) byKey.set(positionKey(p), p);
    return items.map((p) => {
      if (!p || typeof p !== 'object') return p;
      const cur = byKey.get(positionKey(p));
      if (!cur?.priceDate || !(cur.price > 0) || sym(p.quoteSymbol) === 'manuel') return p;
      if (sym(p.quoteSymbol) && sym(p.quoteSymbol) !== sym(cur.quoteSymbol)) return p;
      if (DATE_RE.test(p.priceDate || '') && p.priceDate > cur.priceDate) return p;
      if (p.price === cur.price && p.priceDate === cur.priceDate) return p;
      return { ...p, price: cur.price, priceDate: cur.priceDate, quoteSymbol: p.quoteSymbol || cur.quoteSymbol };
    });
  }

  /** Oublie les adresses de staking qu'aucune position du profil ne suit plus (ligne supprimée, import arrêté, adresse changée). */
  function forgetUnusedStaking(id) {
    db.prepare('DELETE FROM staking_state WHERE person = ? AND source NOT IN (SELECT staking FROM positions WHERE person = ? AND staking IS NOT NULL)').run(id, id);
  }

  const writers = {
    positions(id, items) {
      const rows = list(items, 'Positions').map(cleanPosition);
      db.prepare('DELETE FROM positions WHERE person = ?').run(id);
      const ins = db.prepare(`INSERT INTO positions (person, sort, envelope, label, isin, pocket, asset_class, scope, quantity, price, value, index_key, leverage, comment, quote_symbol, price_date, goal, pending, as_savings, precaution, staking)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      rows.forEach((p, i) => ins.run(id, i, p.envelope, p.label, p.isin, p.pocket, p.assetClass, p.scope, p.quantity, p.price, p.value, p.indexKey, p.leverage, p.comment, p.quoteSymbol, p.priceDate, p.goal, p.pending ? 1 : 0, p.asSavings ? 1 : 0, p.precaution === null ? null : Number(p.precaution), p.staking));
      forgetUnusedStaking(id);
    },
    goals(id, items) {
      const rows = list(items, 'Goals', 200).map(cleanGoal);
      if (new Set(rows.map((g) => g.key)).size !== rows.length) throw new Error('Goals: duplicate identifiers.');
      db.prepare('DELETE FROM goals WHERE person = ?').run(id);
      const ins = db.prepare('INSERT INTO goals (person, key, sort, name, target, due, initial, monthly, start, comment, alloc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      rows.forEach((g, i) => ins.run(id, g.key, i, g.name, g.target, g.due, g.initial, g.monthly, g.start, g.comment, g.alloc ? JSON.stringify(g.alloc) : null));
    },
    history(id, items) {
      const rows = list(items, 'History').map(cleanHistory);
      if (new Set(rows.map((r) => r.month)).size !== rows.length) throw new Error('History: only one snapshot per month.');
      db.prepare('DELETE FROM history WHERE person = ?').run(id);
      const ins = db.prepare('INSERT INTO history (person, month, total, invested, detail, note) VALUES (?, ?, ?, ?, ?, ?)');
      for (const h of rows) ins.run(id, h.month, h.total, h.invested, h.detail ? JSON.stringify(h.detail) : null, h.note);
    },
    targets(id, items) {
      const rows = list(items, 'Targets').map(cleanTarget);
      db.prepare('DELETE FROM targets WHERE person = ?').run(id);
      const ins = db.prepare('INSERT OR REPLACE INTO targets (person, kind, name, pct, comment, sort, min_pct, max_pct, index_key, leverage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      rows.forEach((t, i) => ins.run(id, t.kind, t.name, t.pct, t.comment, i, t.min, t.max, t.indexKey, t.leverage));
    },
    targetPlan(id, items) {
      const rows = list(items, 'Planned target changes', 100).map(cleanTargetChange);
      db.prepare('DELETE FROM target_plan WHERE person = ?').run(id);
      const ins = db.prepare('INSERT INTO target_plan (person, sort, date, age, note, changes, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      rows.forEach((e, i) => ins.run(id, i, e.date, e.age, e.note, JSON.stringify(e.changes), e.appliedAt));
    },
    points(id, items) {
      const rows = list(items, 'Points', 20000).map(cleanPoint);
      db.prepare('DELETE FROM points WHERE person = ?').run(id);
      const ins = db.prepare('INSERT OR REPLACE INTO points (person, date, total, invested, source) VALUES (?, ?, ?, ?, ?)');
      for (const p of rows) ins.run(id, p.date, p.total, p.invested, p.source);
    },
    todos(id, items) {
      const rows = list(items, 'Tasks').map(cleanTodo);
      db.prepare('DELETE FROM todos WHERE person = ?').run(id);
      const ins = db.prepare('INSERT INTO todos (person, sort, text, amount, due, repeat, kind, done, done_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      rows.forEach((t, i) => ins.run(id, i, t.text, t.amount, t.due, t.repeat, t.kind, t.done, t.doneAt, t.createdAt));
    },
    notes(id, items) {
      const rows = list(items, 'Notes').map(cleanNote);
      db.prepare('DELETE FROM notes WHERE person = ?').run(id);
      const ins = db.prepare('INSERT INTO notes (person, sort, title, body) VALUES (?, ?, ?, ?)');
      rows.forEach((n, i) => ins.run(id, i, n.title, n.body));
    },
    movements(id, items) {
      const rows = list(items, 'Transactions', 20000).map(cleanMovement);
      db.prepare('DELETE FROM movements WHERE person = ?').run(id);
      const ins = db.prepare('INSERT INTO movements (person, date, type, envelope, label, isin, quantity, price, amount, fees, note, swap) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const m of rows) ins.run(id, m.date, m.type, m.envelope, m.label, m.isin, m.quantity, m.price, m.amount, m.fees, m.note, m.swap ? 1 : null);
    },
    accounts(id, items) {
      const rows = list(items, 'Accounts').map(cleanAccount);
      db.prepare('DELETE FROM accounts WHERE person = ?').run(id);
      const ins = db.prepare('INSERT OR REPLACE INTO accounts (person, name, kind, opened, contributions, fee, fee_period, perf_held_only, broker, logo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const a of rows) ins.run(id, a.name, a.kind, a.opened, a.contributions, a.fee, a.feePeriod, a.perfHeldOnly ? 1 : 0, a.broker, a.logo);
    },
    staking(id, items) {
      const rows = list(items, 'Staking', 100).map(cleanStakingState);
      db.prepare('DELETE FROM staking_state WHERE person = ?').run(id);
      const ins = db.prepare('INSERT OR REPLACE INTO staking_state (person, source, cursor, pending, checked_at, error) VALUES (?, ?, ?, ?, ?, ?)');
      for (const s of rows) ins.run(id, s.source, s.cursor, s.pending, s.checkedAt, s.error);
      forgetUnusedStaking(id);
    },
    prices(id, items) {
      const rows = list(items, 'Prices', 200000).map(cleanPrice);
      db.prepare('DELETE FROM prices WHERE person = ?').run(id);
      const ins = db.prepare('INSERT OR REPLACE INTO prices (person, key, date, price, source, buy) VALUES (?, ?, ?, ?, ?, ?)');
      for (const p of rows) ins.run(id, p.key, p.date, p.price, p.source, p.buy ?? null);
    },
    settings(id, value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Settings: object expected.');
      const json = JSON.stringify(mergeSettings(DEFAULT_SETTINGS, value));
      if (json.length > 50000) throw new Error('Settings payload too large.');
      db.prepare('UPDATE persons SET settings = ? WHERE id = ?').run(json, id);
    },
  };
  const patchSettings = (id, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Settings: object expected.');
    const row = db.prepare('SELECT settings FROM persons WHERE id = ?').get(id);
    writers.settings(id, mergeSettings(JSON.parse(row?.settings || '{}'), patch));
  };

  const AUX_PERSON_TABLES = [
    'alerts', 'bank_links', 'bank_accounts', 'bank_mails', 'bank_pending',
    'budget_accounts', 'budget_categories', 'budget_recurring', 'budget_rules',
    'budget_envelopes', 'bank_transactions', 'report_sends', 'mcp_keys',
    'mcp_audit_log', 'widget_keys', 'today_notified',
  ];

  const listPeople = () => {
    const rows = db.prepare('SELECT id, name, is_default FROM persons ORDER BY is_default DESC, rowid ASC').all();
    const defId = rows[0]?.id ?? null;
    return rows.map((r) => ({ id: r.id, name: r.name, isDefault: r.id === defId }));
  };

  return {
    db,
    people: listPeople,
    defaultPerson: () => db.prepare('SELECT id FROM persons ORDER BY is_default DESC, rowid ASC LIMIT 1').get()?.id ?? null,
    /** Interface language saved for the whole instance ('en' | 'fr'), or null before any choice. */
    language() {
      const v = db.prepare('SELECT value FROM meta WHERE key = ?').get('pref:lang')?.value;
      return SUPPORTED_LANGS.includes(v) ? v : null;
    },
    setLanguage(lang) {
      if (!SUPPORTED_LANGS.includes(lang)) throw new Error('Unsupported language.');
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('pref:lang', lang);
      return lang;
    },
    createPerson({ name, id = null } = {}) {
      const cleanName = str(name, 80);
      if (!cleanName) throw new Error('Profile name is required.');
      return tx(() => {
        const pid = slugifyPersonId(cleanName, id);
        const isFirst = !db.prepare('SELECT 1 FROM persons LIMIT 1').get();
        db.prepare('INSERT INTO persons (id, name, settings, is_default) VALUES (?, ?, ?, ?)').run(pid, cleanName, '{}', isFirst ? 1 : 0);
        return { id: pid, name: cleanName, isDefault: isFirst };
      });
    },
    renamePerson(id, name) {
      const cleanName = str(name, 80);
      if (!cleanName) throw new Error('Profile name is required.');
      person(id);
      db.prepare('UPDATE persons SET name = ? WHERE id = ?').run(cleanName, id);
      return listPeople().find((p) => p.id === id);
    },
    setDefaultPerson(id) {
      person(id);
      tx(() => {
        db.prepare('UPDATE persons SET is_default = 0').run();
        db.prepare('UPDATE persons SET is_default = 1 WHERE id = ?').run(id);
      });
      return listPeople();
    },
    deletePerson(id) {
      const existing = person(id);
      tx(() => {
        for (const tbl of ['positions', 'history', 'targets', 'target_plan', 'points', 'point_late_prices', 'todos', 'notes', 'movements', 'accounts', 'prices', 'day_quotes', 'goals', 'staking_state']) {
          db.prepare(`DELETE FROM ${tbl} WHERE person = ?`).run(id);
        }
        const existingTables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
        if (existingTables.has('bank_balances') && existingTables.has('bank_accounts')) {
          db.prepare('DELETE FROM bank_balances WHERE account_id IN (SELECT id FROM bank_accounts WHERE person = ?)').run(id);
        }
        for (const tbl of AUX_PERSON_TABLES) {
          if (existingTables.has(tbl)) db.prepare(`DELETE FROM ${tbl} WHERE person = ?`).run(id);
        }
        if (existingTables.has('push_subscriptions')) {
          for (const row of db.prepare('SELECT endpoint, people FROM push_subscriptions').all()) {
            const arr = JSON.parse(row.people || '[]').filter((p) => p !== id);
            if (!arr.length) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(row.endpoint);
            else db.prepare('UPDATE push_subscriptions SET people = ? WHERE endpoint = ?').run(JSON.stringify(arr), row.endpoint);
          }
        }
        db.prepare('DELETE FROM persons WHERE id = ?').run(id);
        if (existing.is_default) {
          const next = db.prepare('SELECT id FROM persons ORDER BY rowid ASC LIMIT 1').get();
          if (next) db.prepare('UPDATE persons SET is_default = 1 WHERE id = ?').run(next.id);
        }
      });
      return listPeople();
    },
    assertPerson,
    readSettings,
    readPositions,
    read,
    /**
     * Remplace une collection (positions, history, targets, targetPlan, todos, notes, points, goals, movements, accounts) ou les réglages d'une personne.
     * Positions : les cours synchronisés plus récents que ceux de la page sont gardés (keepQuotes),
     * sauf pour la mise à jour des cours elle-même (quotes: true).
     */
    write(id, collection, value, rev = null, { quotes = false } = {}) {
      person(id);
      if (collection === 'settings-patch') {
        tx(() => patchSettings(id, value));
        return read(id);
      }
      if (!Object.hasOwn(writers, collection) || collection === 'prices' || collection === 'staking') throw new Error(`Collection inconnue : ${collection}`);
      tx(() => {
        // rev : révision des données sur lesquelles la page a travaillé (facultative).
        if (rev && REVISED.includes(collection) && revisions(readRaw(id))[collection] !== rev) {
          const e = new Error(`${REVISED_LABELS[collection]} : modification faite ailleurs entre-temps (synchro, frais de gestion ou autre appareil). Données rechargées : refaites votre dernière modification.`);
          e.status = 409;
          throw e;
        }
        writers[collection](id, collection === 'positions' && !quotes ? keepQuotes(readRaw(id).positions, value) : value);
      });
      return read(id);
    },
    /**
     * Mouvement saisi et positions qui en découlent, enregistrés ensemble : les deux révisions
     * sont vérifiées avant toute écriture et les deux collections changent dans une même
     * transaction (soit les deux, soit aucune). Une requête répétée après succès est refusée
     * (révisions périmées) au lieu de s'appliquer deux fois. revs : { movements, positions }.
     */
    writeJournal(id, { movements, positions }, revs = {}) {
      person(id);
      if (!Array.isArray(movements) || !Array.isArray(positions)) throw new Error('Mouvements et positions attendus.');
      tx(() => {
        const current = readRaw(id);
        const r = revisions(current);
        for (const c of ['movements', 'positions']) {
          // Révisions obligatoires : sans elles, un client écraserait des changements faits ailleurs.
          if (typeof revs?.[c] !== 'string' || !revs[c]) throw new Error(`${REVISED_LABELS[c]} : révision manquante, rechargez la page.`);
          if (r[c] !== revs[c]) {
            const e = new Error(`${REVISED_LABELS[c]} : modification faite ailleurs entre-temps (synchro, frais de gestion ou autre appareil). Données rechargées : refaites votre dernière modification.`);
            e.status = 409;
            throw e;
          }
        }
        writers.movements(id, movements);
        writers.positions(id, keepQuotes(current.positions, positions));
      });
      return read(id);
    },
    /**
     * Changements de cible programmés arrivés à échéance (date ≤ today, AAAA-MM-JJ) : reportés dans
     * la cible (part visée et fourchette des lignes visées) et marqués appliqués, dans une même
     * transaction. Rien à faire : rien n'est écrit. Renvoie les changements appliqués [{ when, age, note, changes }].
     */
    applyTargetPlan(id, today = parisDate()) {
      person(id);
      const data = readRaw(id);
      const due = pendingPlan(data.targetPlan, data.settings).filter((e) => e.when && e.when <= today);
      if (!due.length) return [];
      let targets = data.targets;
      for (const e of due) targets = applyTargetChanges(targets, e.changes);
      const done = new Set(due.map((e) => e.index));
      const plan = data.targetPlan.map((e, i) => (done.has(i) ? { ...e, appliedAt: today } : e));
      tx(() => {
        writers.targets(id, targets);
        writers.targetPlan(id, plan);
      });
      return due.map((e) => ({ when: e.when, age: e.age ?? null, note: e.note || null, changes: e.changes }));
    },
    /**
     * Frais de gestion du mois (« AAAA-MM ») des enveloppes qui ont un taux : un mouvement
     * « frais » par ligne suivie, daté du dernier jour du mois, et la quantité de la position
     * baisse d'autant. Rien si c'est déjà fait. Renvoie les mouvements ajoutés.
     */
    applyManagementFees(id, month) {
      if (!isMonth(month)) throw new Error(`Mois invalide : ${month}`);
      const data = read(id);
      const fees = managementFees({ positions: data.positions, movements: data.movements, accounts: data.accounts, month, prices: this.prices(id) });
      if (!fees.length) return [];
      const byKey = new Map(fees.map((f) => [f.key, f.quantity]));
      const positions = data.positions.map((p) => {
        const q = byKey.get(positionKey(p));
        return q ? { ...p, quantity: Math.max(0, Math.round((Number(p.quantity) - q) * 1e6) / 1e6) } : p;
      });
      const movements = [...data.movements, ...fees.map((f) => f.movement)].sort((a, b) => a.date.localeCompare(b.date) || (a.id ?? Infinity) - (b.id ?? Infinity));
      tx(() => {
        writers.movements(id, movements);
        writers.positions(id, positions);
      });
      return fees.map((f) => f.movement);
    },
    /**
     * Récompenses de staking d'une ligne (clé enveloppe + nom), écrites ensemble : journal, quantité,
     * adresse suivie et heure de la dernière récompense importée. choose(data, line) est appelé dans la
     * transaction et renvoie { rewards, cursor, pending (mois en cours), replaceFrom } (null : ne rien faire).
     */
    importStaking(id, { source, key, checkedAt }, choose) {
      person(id);
      const { network } = parseStaking(source);
      tx(() => {
        const data = readRaw(id);
        const line = data.positions.find((p) => positionKey(p) === key);
        if (!line) throw new Error('Ligne introuvable : rechargez la page.');
        const choice = choose(data, line);
        if (!choice) return;
        if (choice.rewards.length || choice.replaceFrom) {
          const r = applyRewards({ position: line, movements: data.movements, rewards: choice.rewards, replaceFrom: choice.replaceFrom, unit: STAKING_NETWORKS[network].unit, lang: this.language() || 'fr' });
          writers.movements(id, r.movements);
          line.quantity = r.quantity;
        }
        if (choice.rewards.length || choice.replaceFrom || line.staking !== source) {
          line.staking = source;
          writers.positions(id, data.positions);
        }
        db.prepare('INSERT OR REPLACE INTO staking_state (person, source, cursor, pending, checked_at, error) VALUES (?, ?, ?, ?, ?, NULL)').run(id, source, choice.cursor, choice.pending, checkedAt);
      });
      return read(id);
    },
    /** Arrête l'import d'une ligne : l'adresse est effacée, les mouvements restent. */
    stopStaking(id, key) {
      person(id);
      tx(() => {
        const { positions } = readRaw(id);
        const line = positions.find((p) => positionKey(p) === key && p.staking);
        if (!line) return;
        line.staking = null;
        writers.positions(id, positions);
      });
      return read(id);
    },
    stakingError(id, source, error, checkedAt) {
      db.prepare('UPDATE staking_state SET error = ?, checked_at = ? WHERE person = ? AND source = ?').run(str(error, 300), checkedAt, id, source);
    },
    /** Relevé du mois : total des positions enregistré dans l'historique (remplace le relevé du même mois). */
    snapshot(id, month = currentMonth(), date = null) {
      if (!isMonth(month)) throw new Error(`Mois invalide : ${month}`);
      if (month === currentMonth()) this.recordPoint(id, date || parisDate(), 'manuel');
      const data = read(id);
      const t = totals(data.positions);
      const byClass = {};
      for (const p of data.positions) byClass[p.assetClass] = (byClass[p.assetClass] || 0) + positionValue(p);
      const history = data.history.filter((h) => h.month !== month);
      history.push({ month, total: Math.round(t.total * 100) / 100, invested: Math.round(t.invested * 100) / 100, detail: byClass, note: null });
      history.sort((a, b) => a.month.localeCompare(b.month));
      return this.write(id, 'history', history);
    },
    /** Cours historiques des lignes (performance) : [{ key, date, price, source }]. */
    prices(id) {
      person(id);
      return db.prepare('SELECT key, date, price, source, buy FROM prices WHERE person = ? ORDER BY key, date').all(id).map(({ buy, ...r }) => (buy ? { ...r, buy } : { ...r }));
    },
    /** Ajoute ou remplace des cours historiques ; renvoie le nombre de cours enregistrés. */
    addPrices(id, items, invalid = null) {
      person(id);
      const rows = list(items, 'Cours', 200000).map(cleanPrice);
      // Un changement de prix saisi (date d'effet) n'est jamais écrasé par un cours enregistré.
      const ins = db.prepare(`INSERT INTO prices (person, key, date, price, source) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(person, key, date) DO UPDATE SET price = excluded.price, source = excluded.source WHERE prices.source IS NOT '${PRICE_CHANGE_SOURCE}'`);
      tx(() => {
        if (invalid?.dates.length && ['historique', 'indice'].includes(invalid.source)) {
          const remove = db.prepare('DELETE FROM prices WHERE person = ? AND key = ? AND date = ? AND source = ?');
          for (const date of invalid.dates) remove.run(id, invalid.key, date, invalid.source);
        }
        for (const p of rows) ins.run(id, p.key, p.date, p.price, p.source);
      });
      return rows.length;
    },
    /** Changements de prix de part saisis, par ligne : { clé: [{ date, price }] } (dates croissantes). */
    priceChangesAll(id) {
      person(id);
      const out = {};
      for (const r of db.prepare('SELECT key, date, price, buy FROM prices WHERE person = ? AND source = ? ORDER BY key, date').all(id, PRICE_CHANGE_SOURCE)) (out[r.key] ||= []).push({ date: r.date, price: r.price, buy: r.buy ?? null });
      return out;
    },
    /**
     * Changements de prix de part d'une ligne (SCPI…) : remplace la liste [{ date, price }].
     * Renvoie la liste enregistrée, triée.
     */
    setPriceChanges(id, key, changes) {
      person(id);
      const k = str(key, 400);
      if (!k) throw new Error('Ligne manquante.');
      // price : prix de retrait (valeur des parts détenues) ; buy : prix de souscription (facultatif).
      const rows = list(changes, 'Changements de prix', 500).map((c) => cleanPrice({ key: k, date: c.date, price: c.price, buy: c.buy, source: PRICE_CHANGE_SOURCE }));
      if (new Set(rows.map((r) => r.date)).size !== rows.length) throw new Error('Deux changements de prix à la même date.');
      tx(() => {
        db.prepare('DELETE FROM prices WHERE person = ? AND key = ? AND source = ?').run(id, k, PRICE_CHANGE_SOURCE);
        const ins = db.prepare('INSERT OR REPLACE INTO prices (person, key, date, price, source, buy) VALUES (?, ?, ?, ?, ?, ?)');
        for (const r of rows) ins.run(id, r.key, r.date, r.price, r.source, r.buy ?? null);
        // Prix actuel de la ligne : prix de retrait du dernier changement déjà en vigueur.
        const today = parisDate();
        const current = rows.filter((r) => r.date <= today).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
        const pos = read(id).positions.find((x) => positionKey(x) === k);
        if (current && pos) db.prepare('UPDATE positions SET price = ? WHERE person = ? AND id = ?').run(current.price, id, pos.id);
      });
      return rows.map(({ date, price, buy }) => ({ date, price, buy: buy ?? null })).sort((a, b) => a.date.localeCompare(b.date));
    },
    /** Cours du jour de chaque position cotée, pour la performance des lignes. */
    recordPrices(id, date, source = 'cours') {
      const rows = read(id).positions.filter((p) => Number(p.quantity) > 0 && Number(p.price) > 0).map((p) => ({ key: positionKey(p), date: p.priceDate || date, price: p.price, source }));
      return rows.length ? this.addPrices(id, rows) : 0;
    },
    /** Heure (ISO) de la dernière mise à jour des cours. */
    /** Cours du jour avec leur référence de variation : [{ key, date, price, prev }]. */
    setDayQuotes(id, rows, at = new Date().toISOString()) {
      person(id);
      const ins = db.prepare('INSERT OR REPLACE INTO day_quotes (person, key, date, price, prev, at) VALUES (?, ?, ?, ?, ?, ?)');
      tx(() => {
        for (const r of rows) if (r.key && r.price > 0 && r.prev > 0 && DATE_RE.test(r.date || '')) ins.run(id, r.key, r.date, r.price, r.prev, at);
      });
    },
    dayQuotes(id) {
      person(id);
      return db.prepare('SELECT key, date, price, prev, at FROM day_quotes WHERE person = ?').all(id).map((r) => ({ ...r }));
    },
    setPricesAt(id, iso) {
      person(id);
      db.prepare('UPDATE persons SET prices_at = ? WHERE id = ?').run(iso, id);
    },
    /**
     * Point daté (valeur du jour) : alimente la courbe entre deux relevés mensuels. Un point
     * automatique garde à part les lignes dont le cours est plus ancien que lui (fonds publiés avec
     * un ou plusieurs jours de retard), pour correctLatePoints.
     */
    recordPoint(id, date, source = 'auto') {
      const { positions } = read(id);
      const t = totals(positions);
      const p = cleanPoint({ date, total: Math.round(t.total * 100) / 100, invested: Math.round(t.invested * 100) / 100, source });
      db.prepare('INSERT OR REPLACE INTO points (person, date, total, invested, source) VALUES (?, ?, ?, ?, ?)').run(id, p.date, p.total, p.invested, p.source);
      const late = source !== 'auto' ? [] : positions
        .filter((x) => x.assetClass !== 'Crypto' && Number(x.quantity) > 0 && Number(x.price) > 0 && x.priceDate && x.priceDate < date)
        .map((x) => ({ key: positionKey(x), quantity: x.quantity, price: x.price, date: x.priceDate, longTerm: isLongTerm(x) }));
      if (late.length) db.prepare('INSERT OR REPLACE INTO point_late_prices (person, date, total, lines) VALUES (?, ?, ?, ?)').run(id, p.date, p.total, JSON.stringify(late));
      else db.prepare('DELETE FROM point_late_prices WHERE person = ? AND date = ?').run(id, p.date);
      return p;
    },
    /**
     * Corrige les points automatiques récents quand le cours d'un jour déjà enregistré arrive après
     * coup : seule la différence de cours des lignes en retard est ajoutée, les quantités restent
     * celles du jour. Le relevé mensuel tiré de ce point suit. Un point modifié ou remplacé entre-temps
     * (saisie, import) n'est plus touché. Renvoie les dates corrigées.
     */
    correctLatePoints(id, today = parisDate()) {
      person(id);
      const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - LATE_PRICE_DAYS * 86_400_000).toISOString().slice(0, 10);
      const forget = db.prepare('DELETE FROM point_late_prices WHERE person = ? AND date = ?');
      const priceAt = db.prepare('SELECT date, price FROM prices WHERE person = ? AND key = ? AND date > ? AND date <= ? ORDER BY date DESC LIMIT 1');
      const cents = (v) => Math.round(v * 100) / 100;
      const corrected = [];
      tx(() => {
        db.prepare('DELETE FROM point_late_prices WHERE person = ? AND date < ?').run(id, oldest);
        for (const row of db.prepare('SELECT date, total, lines FROM point_late_prices WHERE person = ? ORDER BY date').all(id)) {
          const point = db.prepare('SELECT total, invested, source FROM points WHERE person = ? AND date = ?').get(id, row.date);
          if (!point || point.source !== 'auto' || Math.abs(point.total - row.total) > 0.005) {
            forget.run(id, row.date);
            continue;
          }
          let { total, invested } = point;
          let changed = false;
          const lines = JSON.parse(row.lines).map((l) => {
            const found = priceAt.get(id, l.key, l.date, row.date);
            // Écart énorme : division du titre ou erreur de la source, pas une variation de cours.
            if (!found || !(Math.max(found.price / l.price, l.price / found.price) <= LATE_PRICE_MAX_RATIO)) return l;
            const diff = l.quantity * (found.price - l.price);
            total += diff;
            if (l.longTerm && invested !== null) invested += diff;
            changed = true;
            return { ...l, price: found.price, date: found.date };
          });
          if (!changed) continue;
          total = cents(total);
          invested = invested === null ? null : cents(invested);
          db.prepare('UPDATE points SET total = ?, invested = ? WHERE person = ? AND date = ?').run(total, invested, id, row.date);
          db.prepare('UPDATE history SET total = ?, invested = ? WHERE person = ? AND month = ? AND note = ? AND abs(total - ?) < 0.005')
            .run(total, invested, id, row.date.slice(0, 7), autoNote(row.date), point.total);
          const waiting = lines.filter((l) => l.date < row.date);
          if (waiting.length) db.prepare('UPDATE point_late_prices SET total = ?, lines = ? WHERE person = ? AND date = ?').run(total, JSON.stringify(waiting), id, row.date);
          else forget.run(id, row.date);
          if (cents(total - point.total)) corrected.push(row.date);
        }
      });
      return corrected;
    },
    /**
     * Relevé mensuel tiré du dernier point du mois. Sans « replace », seulement
     * s'il manque (rattrapage si le serveur était arrêté le dernier jour du mois).
     */
    closeMonth(id, month, { replace = false } = {}) {
      const data = read(id);
      if (!replace && data.history.some((h) => h.month === month)) return false;
      const last = data.points.filter((p) => p.date.startsWith(`${month}-`)).at(-1);
      if (!last) return false;
      const history = [...data.history.filter((h) => h.month !== month), { month, total: last.total, invested: last.invested, detail: null, note: autoNote(last.date) }];
      history.sort((a, b) => a.month.localeCompare(b.month));
      this.write(id, 'history', history);
      return true;
    },
    exportAll() {
      return { version: 1, exportedAt: new Date().toISOString(), people: Object.fromEntries(this.people().map((p) => [p.id, { ...readRaw(p.id), prices: this.prices(p.id) }])) };
    },
    /** Import a backup export: auto-creates any missing profiles in the file, then replaces supplied collections per profile. */
    importAll(data) {
      if (!data || typeof data.people !== 'object') throw new Error('Invalid import file: expected "people" object.');
      tx(() => {
        for (const [rawId, p] of Object.entries(data.people)) {
          const id = String(rawId || '').trim().toLowerCase();
          if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new Error(`Invalid profile ID in import: "${rawId}".`);
          if (!stmtHasPerson.get(id)) {
            const isFirst = !db.prepare('SELECT 1 FROM persons LIMIT 1').get();
            const name = str(p?.person?.name, 80) || id.charAt(0).toUpperCase() + id.slice(1);
            db.prepare('INSERT INTO persons (id, name, settings, is_default) VALUES (?, ?, ?, ?)').run(id, name, '{}', isFirst ? 1 : 0);
          }
          for (const c of ['positions', 'history', 'targets', 'targetPlan', 'todos', 'notes', 'points', 'goals', 'movements', 'accounts', 'prices', 'staking', 'settings']) if (p[c] !== undefined) writers[c](id, p[c]);
        }
      });
      return this.exportAll();
    },
    /**
     * Import dated net-worth points (e.g. from Finary / CSV / JSON) into `points` and optionally
     * derive missing end-of-month snapshots in `history`.
     */
    mergeHistoryCurve(id, { points = [], history = [], mode = 'merge', deriveMonthly = true } = {}) {
      person(id);
      const cleanedPoints = list(points, 'Points', 20000).map((p) => cleanPoint({ ...p, source: p.source || 'import' }));
      const cleanedHistory = list(history, 'History', 2000).map(cleanHistory);
      let pointsImported = 0;
      let monthsImported = 0;
      tx(() => {
        if (mode === 'replace') {
          db.prepare('DELETE FROM points WHERE person = ?').run(id);
        }
        const insPt = db.prepare('INSERT OR REPLACE INTO points (person, date, total, invested, source) VALUES (?, ?, ?, ?, ?)');
        for (const p of cleanedPoints) {
          insPt.run(id, p.date, p.total, p.invested, p.source);
          pointsImported++;
        }
        const existingMonths = new Set(db.prepare('SELECT month FROM history WHERE person = ?').all(id).map((r) => r.month));
        const insHist = db.prepare('INSERT OR REPLACE INTO history (person, month, total, invested, detail, note) VALUES (?, ?, ?, ?, ?, ?)');
        for (const h of cleanedHistory) {
          insHist.run(id, h.month, h.total, h.invested, h.detail ? JSON.stringify(h.detail) : null, h.note);
          existingMonths.add(h.month);
          monthsImported++;
        }
        if (deriveMonthly && cleanedPoints.length) {
          const byMonth = new Map();
          for (const p of cleanedPoints) {
            const m = p.date.slice(0, 7);
            const cur = byMonth.get(m);
            if (!cur || p.date > cur.date) byMonth.set(m, p);
          }
          for (const [m, p] of [...byMonth].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (mode === 'merge' && existingMonths.has(m)) continue;
            insHist.run(id, m, p.total, p.invested, null, `Imported (${p.date})`);
            existingMonths.add(m);
            monthsImported++;
          }
        }
      });
      return { pointsImported, monthsImported, data: read(id) };
    },
    backup({ date, keep = 14, dir = file === ':memory:' ? null : path.join(path.dirname(file), 'backups') } = {}) {
      if (!dir || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
      const target = path.join(dir, `wealth-lens-${date}.db`);
      if (fs.existsSync(target)) return null;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      try {
        fs.chmodSync(target, 0o600);
      } catch {
        // Ignore on filesystems without Unix permissions.
      }
      const old = fs.readdirSync(dir).filter((f) => /^(?:wealth-lens|patrimoine)-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(keep);
      for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
      return target;
    },
    backupFile(date) {
      if (file === ':memory:' || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
      const wl = path.join(path.dirname(file), 'backups', `wealth-lens-${date}.db`);
      if (fs.existsSync(wl)) return wl;
      const legacy = path.join(path.dirname(file), 'backups', `patrimoine-${date}.db`);
      return fs.existsSync(legacy) ? legacy : null;
    },
    close: () => db.close(),
  };
}
