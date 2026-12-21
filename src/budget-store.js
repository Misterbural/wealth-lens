// Persistance SQLite du module Budget & Cashflow (dans la base patrimoine.db).
//
// Tables : budget_accounts (comptes manuels), budget_categories (arbre 2 niveaux),
// budget_recurring (abonnements / récurrents), budget_rules (règles de catégorisation),
// budget_envelopes (plafonds par cycle), bank_transactions (opérations DSP2 et manuelles).
//
// Cloisonnement strict par personne (person TEXT NOT NULL).

import { matchKey, normalizeMerchant } from './budget-normalizer.js';
import { nextCadenceDate, normalizeCategoryName } from './budget-model.js';

export const CATEGORY_KINDS = ['income', 'expense', 'transfer'];
export const RULE_MATCH_TYPES = ['counterparty', 'keyword', 'keywords_all', 'keywords_any'];
export const MANUAL_ACCOUNT_KINDS = ['CACC', 'SVGS', 'CARD', 'CASH'];
export const VALID_CADENCES = ['weekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'annual'];

/**
 * Arbre de catégories par défaut (2 niveaux max), semé une fois par patrimoine.
 * essential: true alimente l'estimation automatique des dépenses essentielles du matelas de sécurité.
 */
export const DEFAULT_CATEGORIES = [
  // Revenus
  { slug: 'salaire', name: 'Salaire', kind: 'income', color: '#16a34a', essential: false },
  { slug: 'revenus-capital', name: 'Revenus du capital', kind: 'income', color: '#0d9488', essential: false },
  { slug: 'remboursements', name: 'Remboursements', kind: 'income', color: '#0284c7', essential: false },
  { slug: 'primes', name: 'Primes & bonus', kind: 'income', color: '#22c55e', essential: false },
  { slug: 'autres-revenus', name: 'Autres revenus', kind: 'income', color: '#10b981', essential: false },

  // Dépenses (parents + sous-catégories feuilles)
  {
    slug: 'logement', name: 'Logement', kind: 'expense', color: '#7c3aed', essential: true,
    children: [
      { slug: 'loyer', name: 'Loyer / Crédit', color: '#7c3aed', essential: true },
      { slug: 'energie', name: 'Énergie & eau', color: '#f97316', essential: true },
      { slug: 'telecom', name: 'Internet & mobile', color: '#0ea5e9', essential: true },
      { slug: 'assurance-habitation', name: 'Assurances', color: '#dc2626', essential: true },
      { slug: 'logement-charges', name: 'Entretien & charges', color: '#8b5cf6', essential: true },
    ],
  },
  {
    slug: 'alimentation', name: 'Alimentation', kind: 'expense', color: '#ea580c', essential: true,
    children: [
      { slug: 'courses', name: 'Courses', color: '#ea580c', essential: true },
      { slug: 'restaurants', name: 'Restaurants & sorties', color: '#f59e0b', essential: false },
    ],
  },
  {
    slug: 'transports', name: 'Transports', kind: 'expense', color: '#2563eb', essential: true,
    children: [
      { slug: 'transports-commun', name: 'Transports en commun', color: '#2563eb', essential: true },
      { slug: 'carburant', name: 'Carburant, péage & parking', color: '#1d4ed8', essential: true },
      { slug: 'auto-entretien', name: 'Entretien & auto', color: '#3b82f6', essential: true },
    ],
  },
  { slug: 'sante', name: 'Santé', kind: 'expense', color: '#10b981', essential: true },
  { slug: 'impots', name: 'Impôts & taxes', kind: 'expense', color: '#1e3a8a', essential: true },
  { slug: 'services-numeriques', name: 'Services numériques', kind: 'expense', color: '#ec4899', essential: false },
  { slug: 'loisirs', name: 'Loisirs & culture', kind: 'expense', color: '#a855f7', essential: false },
  { slug: 'shopping', name: 'Shopping', kind: 'expense', color: '#f43f5e', essential: false },
  { slug: 'vacances', name: 'Vacances & voyages', kind: 'expense', color: '#06b6d4', essential: false },
  { slug: 'autres-depenses', name: 'Autres dépenses', kind: 'expense', color: '#64748b', essential: false },

  // Transferts (exclus des totaux revenus/dépenses)
  { slug: 'virement-interne', name: 'Virement interne', kind: 'transfer', color: '#64748b', essential: false },
  { slug: 'epargne', name: 'Épargne', kind: 'transfer', color: '#0284c7', essential: false },
  { slug: 'investissement', name: 'Investissement', kind: 'transfer', color: '#6885f6', essential: false },
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS budget_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'CACC',
  currency TEXT NOT NULL DEFAULT 'EUR',
  in_budget INTEGER NOT NULL DEFAULT 1,
  position_key TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  parent_id INTEGER REFERENCES budget_categories(id) ON DELETE SET NULL,
  slug TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  essential INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS budget_cat_slug ON budget_categories(person, slug) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS budget_cat_person ON budget_categories(person, kind, archived);

CREATE TABLE IF NOT EXISTS budget_recurring (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  merchant_key TEXT NOT NULL,
  label TEXT NOT NULL,
  direction TEXT NOT NULL,
  cadence TEXT NOT NULL,
  amount_kind TEXT NOT NULL DEFAULT 'fixed',
  amount REAL NOT NULL,
  previous_amount REAL,
  price_changed_at TEXT,
  confidence REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'suggested',
  auto_confirmed_at TEXT,
  category_id INTEGER REFERENCES budget_categories(id) ON DELETE SET NULL,
  last_date TEXT NOT NULL,
  next_due_date TEXT NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(person, merchant_key, direction)
);

CREATE TABLE IF NOT EXISTS budget_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  match_type TEXT NOT NULL,
  pattern TEXT NOT NULL,
  direction TEXT,
  min_amount REAL,
  max_amount REAL,
  category_id INTEGER NOT NULL REFERENCES budget_categories(id) ON DELETE CASCADE,
  rename_to TEXT,
  is_recurring INTEGER NOT NULL DEFAULT 0,
  recurring_cadence TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS budget_rules_person ON budget_rules(person, priority DESC, id ASC);

CREATE TABLE IF NOT EXISTS budget_envelopes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES budget_categories(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(person, category_id)
);

CREATE TABLE IF NOT EXISTS bank_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  bank_account_id INTEGER,
  manual_account_id INTEGER REFERENCES budget_accounts(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  external_id TEXT,
  idempotency_key TEXT,
  date TEXT NOT NULL,
  value_date TEXT,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  status TEXT NOT NULL DEFAULT 'BOOK',
  counterparty TEXT,
  description TEXT,
  bank_code TEXT,
  merchant_label TEXT,
  merchant_key TEXT,
  merchant_manual INTEGER NOT NULL DEFAULT 0,
  brand_slug TEXT,
  category_id INTEGER REFERENCES budget_categories(id) ON DELETE SET NULL,
  category_source TEXT,
  category_manual INTEGER NOT NULL DEFAULT 0,
  transfer_pair_id INTEGER,
  recurring_id INTEGER REFERENCES budget_recurring(id) ON DELETE SET NULL,
  excluded INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_tx_ext ON bank_transactions(person, bank_account_id, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bank_tx_idem ON bank_transactions(person, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS bank_tx_date ON bank_transactions(person, date DESC, id DESC);
CREATE INDEX IF NOT EXISTS bank_tx_cat ON bank_transactions(person, category_id, date);
CREATE INDEX IF NOT EXISTS bank_tx_merchant ON bank_transactions(person, merchant_key, date);
CREATE INDEX IF NOT EXISTS bank_tx_uncat ON bank_transactions(person, date DESC) WHERE category_id IS NULL AND excluded = 0;
`;

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const str = (v, max = 300) => (v === null || v === undefined ? null : String(v).trim().slice(0, max) || null);
const signedDaysDiff = (fromIso, toIso) => Math.round((Date.parse(`${toIso}T12:00:00Z`) - Date.parse(`${fromIso}T12:00:00Z`)) / 86_400_000);

function slugifyCategory(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'categorie';
}

function makeIsoDate(y, m, d) {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Extracts the card purchase date embedded in a bank description
 * (e.g. "CARTE 21/11/26 ACME STORE CB*1234" -> "2026-11-21"),
 * or falls back to valueDate only when earlier than bookingDate.
 */
export function extractCardDate(description = '', valueDate = null, bookingDate = null, counterparty = '') {
  const sources = [description, counterparty].map((s) => String(s ?? '')).filter(Boolean);
  for (const src of sources) {
    const full = /\b(?:carte|cb)\s+(?:x?\d{1,4}\s+)?(\d{2})[\/.\-](\d{2})[\/.\-](\d{2,4})\b/i.exec(src);
    if (full) {
      const rawY = Number(full[3]);
      const y = full[3].length === 2 ? (rawY >= 80 ? 1900 + rawY : 2000 + rawY) : rawY;
      const iso = makeIsoDate(y, full[2], full[1]);
      if (iso) return iso;
    }
    const short = /\b(?:carte|cb)\s+(\d{2})[\/.\-](\d{2})\b/i.exec(src);
    if (short && DATE_RE.test(bookingDate || '')) {
      const bY = Number(bookingDate.slice(0, 4));
      const bM = Number(bookingDate.slice(5, 7));
      const m = Number(short[2]);
      let y = bY;
      if (m === 12 && bM === 1) y = bY - 1;
      else if (m === 1 && bM === 12) y = bY + 1;
      const iso = makeIsoDate(y, m, short[1]);
      if (iso) return iso;
    }
  }
  if (DATE_RE.test(valueDate || '') && (!DATE_RE.test(bookingDate || '') || valueDate < bookingDate)) {
    return valueDate;
  }
  return null;
}

const MERCHANT_STOP_WORDS = new Set(['carte', 'cb', 'paiement', 'achat', 'prlv', 'vir', 'sepa', 'sas', 'sarl', 'fr', 'france', 'www', 'com', 'pay', 'paypal']);
function firstSignificantWord(key) {
  return String(key || '').split(' ').find((w) => w.length >= 3 && !MERCHANT_STOP_WORDS.has(w)) || '';
}
function merchantsMatch(keyA, keyB) {
  if (!keyA || !keyB) return false;
  if (keyA === keyB || keyA.startsWith(keyB) || keyB.startsWith(keyA)) return true;
  const wA = firstSignificantWord(keyA);
  const wB = firstSignificantWord(keyB);
  return !!(wA && wB && (wA === wB || (wA.length >= 4 && wB.startsWith(wA)) || (wB.length >= 4 && wA.startsWith(wB))));
}

/**
 * Fusionne un libellé bancaire existant et un libellé entrant lors d'une resynchro DSP2 :
 * - en promotion PDNG → BOOK, privilégie le libellé définitif BOOK ;
 * - en resynchro BOOK → BOOK, ignore les simples variations d'espaces/casse et préserve
 *   la version la plus riche si la banque renvoie une version tronquée.
 */
export function mergeBankText(existingText, incomingText, { isPromotion = false } = {}) {
  const ex = existingText || null;
  const inc = incomingText || null;
  if (isPromotion) return inc || ex;
  if (!inc) return ex;
  if (!ex) return inc;
  const norm = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
  const normExisting = norm(ex);
  const normIncoming = norm(inc);
  if (!normIncoming) return ex;
  if (!normExisting) return inc;
  if (normExisting === normIncoming) return ex;
  if (normExisting.length > normIncoming.length && (normExisting.startsWith(normIncoming) || normExisting.includes(normIncoming))) {
    return ex;
  }
  return inc;
}


function mapCategory(r) {
  return {
    id: r.id,
    parentId: r.parent_id ?? null,
    slug: r.slug ?? null,
    name: r.name,
    kind: r.kind,
    essential: !!r.essential,
    color: r.color || '#64748b',
    sort: r.sort,
    archived: !!r.archived,
  };
}

function mapTransaction(r) {
  return {
    id: r.id,
    bankAccountId: r.bank_account_id ?? null,
    manualAccountId: r.manual_account_id ?? null,
    accountKey: r.bank_account_id ? `bank:${r.bank_account_id}` : r.manual_account_id ? `manual:${r.manual_account_id}` : null,
    source: r.source,
    externalId: r.external_id ?? null,
    idempotencyKey: r.idempotency_key ?? null,
    date: r.date,
    valueDate: r.value_date ?? null,
    amount: round2(r.amount),
    currency: r.currency || 'EUR',
    status: r.status || 'BOOK',
    counterparty: r.counterparty ?? null,
    description: r.description ?? null,
    bankCode: r.bank_code ?? null,
    merchantLabel: r.merchant_label ?? null,
    merchantKey: r.merchant_key ?? null,
    merchantManual: !!r.merchant_manual,
    brandSlug: r.brand_slug ?? null,
    categoryId: r.category_id ?? null,
    categorySource: r.category_source ?? null,
    categoryManual: !!r.category_manual,
    transferPairId: r.transfer_pair_id ?? null,
    recurringId: r.recurring_id ?? null,
    recurringConfirmed: r.recurring_status === 'confirmed',
    excluded: !!r.excluded,
    note: r.note ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRule(r) {
  return {
    id: r.id,
    matchType: r.match_type,
    pattern: r.pattern,
    direction: r.direction ?? null,
    minAmount: r.min_amount ?? null,
    maxAmount: r.max_amount ?? null,
    categoryId: r.category_id,
    renameTo: r.rename_to ?? null,
    isRecurring: !!r.is_recurring,
    recurringCadence: r.recurring_cadence ?? null,
    priority: r.priority,
    source: r.source,
    createdAt: r.created_at,
  };
}

function mapEnvelope(r) {
  return {
    id: r.id,
    categoryId: r.category_id,
    amount: round2(r.amount),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRecurring(r) {
  return {
    id: r.id,
    merchantKey: r.merchant_key,
    label: r.label,
    direction: r.direction,
    cadence: r.cadence,
    amountKind: r.amount_kind,
    amount: round2(r.amount),
    previousAmount: r.previous_amount === null || r.previous_amount === undefined ? null : round2(r.previous_amount),
    priceChangedAt: r.price_changed_at ?? null,
    confidence: r.confidence,
    status: r.status,
    autoConfirmedAt: r.auto_confirmed_at ?? null,
    categoryId: r.category_id ?? null,
    lastDate: r.last_date,
    nextDueDate: r.next_due_date,
    occurrences: r.occurrences,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapManualAccount(r) {
  return {
    id: r.id,
    accountKey: `manual:${r.id}`,
    name: r.name,
    kind: r.kind,
    currency: r.currency || 'EUR',
    inBudget: !!r.in_budget,
    positionKey: r.position_key ?? null,
    archived: !!r.archived,
    createdAt: r.created_at,
  };
}

/** Ouvre le store Budget sur la base SQLite partagée du store principal. */
export function openBudgetStore(store) {
  const { db } = store;
  db.exec(SCHEMA);

  // Migrations douces sur bases existantes.
  const hasCol = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!hasCol('budget_rules', 'rename_to')) db.exec('ALTER TABLE budget_rules ADD COLUMN rename_to TEXT');
  if (!hasCol('budget_rules', 'is_recurring')) db.exec('ALTER TABLE budget_rules ADD COLUMN is_recurring INTEGER NOT NULL DEFAULT 0');
  if (!hasCol('budget_rules', 'recurring_cadence')) db.exec('ALTER TABLE budget_rules ADD COLUMN recurring_cadence TEXT');
  if (!hasCol('bank_transactions', 'merchant_manual')) db.exec('ALTER TABLE bank_transactions ADD COLUMN merchant_manual INTEGER NOT NULL DEFAULT 0');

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

  const checkPerson = (id) => {
    if (typeof store.assertPerson === 'function') store.assertPerson(id);
    else store.read(id);
    return id;
  };

  const seededPersons = new Set();
  const stmtCountCategories = db.prepare('SELECT COUNT(*) AS n FROM budget_categories WHERE person = ?');
  const stmtListCatsAll = db.prepare('SELECT * FROM budget_categories WHERE person = ? ORDER BY kind, parent_id IS NOT NULL, sort, id');
  const stmtListCatsActive = db.prepare('SELECT * FROM budget_categories WHERE person = ? AND archived = 0 ORDER BY kind, parent_id IS NOT NULL, sort, id');
  const stmtExcludedManualAccs = db.prepare('SELECT id FROM budget_accounts WHERE person = ? AND in_budget = 0');

  /** Sème l'arbre des catégories par défaut une seule fois si la personne n'en a aucune. */
  function ensureCategories(person) {
    checkPerson(person);
    if (seededPersons.has(person)) return;
    const count = stmtCountCategories.get(person).n;
    if (count > 0) {
      seededPersons.add(person);
      return;
    }
    const ins = db.prepare('INSERT INTO budget_categories (person, parent_id, slug, name, kind, essential, color, sort, archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)');
    tx(() => {
      let sort = 0;
      for (const cat of DEFAULT_CATEGORIES) {
        const res = ins.run(person, null, cat.slug, cat.name, cat.kind, cat.essential ? 1 : 0, cat.color || null, sort++);
        const parentId = Number(res.lastInsertRowid);
        if (Array.isArray(cat.children)) {
          let cSort = 0;
          for (const ch of cat.children) {
            ins.run(person, parentId, ch.slug, ch.name, cat.kind, ch.essential ? 1 : 0, ch.color || cat.color || null, cSort++);
          }
        }
      }
    });
    seededPersons.add(person);
  }

  // ------------------------------------------------------------------ catégories

  function listCategories(person, { includeArchived = false } = {}) {
    ensureCategories(person);
    return (includeArchived ? stmtListCatsAll : stmtListCatsActive).all(person).map(mapCategory);
  }

  function categoryBySlug(person, slug) {
    ensureCategories(person);
    const r = db.prepare('SELECT * FROM budget_categories WHERE person = ? AND slug = ? AND archived = 0').get(person, slug);
    return r ? mapCategory(r) : null;
  }

  function categoryById(person, id) {
    ensureCategories(person);
    const r = db.prepare('SELECT * FROM budget_categories WHERE person = ? AND id = ?').get(person, Number(id));
    return r ? mapCategory(r) : null;
  }

  function hasChildren(person, categoryId) {
    return !!db.prepare('SELECT 1 FROM budget_categories WHERE person = ? AND parent_id = ? LIMIT 1').get(person, Number(categoryId));
  }

  function uniqueCategorySlug(person, name, parent, explicitSlug = null, excludeId = null) {
    const slugTaken = (s) => {
      const row = excludeId
        ? db.prepare('SELECT 1 FROM budget_categories WHERE person = ? AND slug = ? AND id != ? LIMIT 1').get(person, s, Number(excludeId))
        : db.prepare('SELECT 1 FROM budget_categories WHERE person = ? AND slug = ? LIMIT 1').get(person, s);
      return !!row;
    };
    const base = explicitSlug ? slugifyCategory(explicitSlug) : slugifyCategory(name);
    let candidate = base;
    const normName = normalizeCategoryName(name);
    const homonymExists = !explicitSlug && parent && normName
      && db.prepare('SELECT id, name FROM budget_categories WHERE person = ?').all(person)
        .some((c) => (!excludeId || c.id !== Number(excludeId)) && normalizeCategoryName(c.name) === normName);

    if ((slugTaken(candidate) || homonymExists) && parent) {
      const parentSlug = parent.slug || slugifyCategory(parent.name);
      candidate = `${base}-${parentSlug}`.slice(0, 80);
    }
    if (!slugTaken(candidate)) return candidate;
    for (let n = 2; n < 200; n++) {
      const next = `${candidate}-${n}`.slice(0, 80);
      if (!slugTaken(next)) return next;
    }
    return `${candidate}-${Date.now()}`.slice(0, 80);
  }

  function saveCategory(person, input) {
    ensureCategories(person);
    const name = str(input.name, 80);
    if (!name) throw new Error('Nom de catégorie manquant.');
    const kind = input.kind;
    if (!CATEGORY_KINDS.includes(kind)) throw new Error(`Type de catégorie invalide : « ${kind} ».`);
    const parentId = input.parentId ? Number(input.parentId) : null;
    const color = str(input.color, 20) || '#64748b';
    const essential = kind === 'expense' && input.essential ? 1 : 0;
    const archived = input.archived ? 1 : 0;

    let parent = null;
    if (parentId !== null) {
      parent = db.prepare('SELECT * FROM budget_categories WHERE person = ? AND id = ?').get(person, parentId);
      if (!parent) throw new Error('Catégorie parente introuvable.');
      if (parent.parent_id !== null) throw new Error('L’arborescence est limitée à 2 niveaux (parent → enfant).');
      if (parent.kind !== kind) throw new Error('Une sous-catégorie doit avoir la même nature que son parent.');
      if (input.id && Number(input.id) === parentId) throw new Error('Une catégorie ne peut pas être son propre parent.');
      if (input.id && hasChildren(person, input.id)) throw new Error('Une catégorie qui possède des sous-catégories ne peut pas devenir sous-catégorie.');
    }

    if (input.id) {
      const existing = db.prepare('SELECT * FROM budget_categories WHERE person = ? AND id = ?').get(person, Number(input.id));
      if (!existing) throw new Error('Catégorie introuvable.');
      if (existing.kind !== kind && hasChildren(person, existing.id)) throw new Error('Impossible de changer la nature d’une catégorie ayant des sous-catégories.');
      let nextSlug = existing.slug;
      if (input.slug !== undefined && input.slug !== null && String(input.slug).trim() && !['virement-interne', 'epargne', 'investissement'].includes(existing.slug)) {
        nextSlug = uniqueCategorySlug(person, name, parent, input.slug, existing.id);
      }
      tx(() => {
        db.prepare('UPDATE budget_categories SET name = ?, slug = ?, kind = ?, parent_id = ?, essential = ?, color = ?, archived = ?, sort = COALESCE(?, sort) WHERE person = ? AND id = ?')
          .run(name, nextSlug, kind, parentId, essential, color, archived, input.sort ?? null, person, existing.id);
        if (existing.archived !== archived) {
          db.prepare('UPDATE budget_categories SET archived = ? WHERE person = ? AND parent_id = ?').run(archived, person, existing.id);
        }
      });
      return categoryById(person, existing.id);
    }

    const slug = uniqueCategorySlug(person, name, parent, input.slug || null);
    const maxSort = db.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM budget_categories WHERE person = ?').get(person).m;
    const res = db.prepare('INSERT INTO budget_categories (person, parent_id, slug, name, kind, essential, color, sort, archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(person, parentId, slug, name, kind, essential, color, input.sort ?? maxSort + 1, archived);
    return categoryById(person, res.lastInsertRowid);
  }

  function deleteCategory(person, id) {
    ensureCategories(person);
    const existing = db.prepare('SELECT * FROM budget_categories WHERE person = ? AND id = ?').get(person, Number(id));
    if (!existing) throw new Error('Catégorie introuvable.');
    if (['virement-interne', 'epargne', 'investissement'].includes(existing.slug)) {
      throw new Error('Cette catégorie système de transfert ne peut pas être supprimée.');
    }
    db.prepare('DELETE FROM budget_categories WHERE person = ? AND id = ?').run(person, existing.id);
    return { deleted: existing.id };
  }

  // ------------------------------------------------------------------ comptes manuels & liste unifiée

  function listManualAccounts(person, { includeArchived = false } = {}) {
    checkPerson(person);
    const sql = includeArchived
      ? 'SELECT * FROM budget_accounts WHERE person = ? ORDER BY id'
      : 'SELECT * FROM budget_accounts WHERE person = ? AND archived = 0 ORDER BY id';
    return db.prepare(sql).all(person).map(mapManualAccount);
  }

  function saveManualAccount(person, input) {
    checkPerson(person);
    const name = str(input.name, 100);
    if (!name) throw new Error('Nom du compte manquant.');
    const kind = MANUAL_ACCOUNT_KINDS.includes(input.kind) ? input.kind : 'CACC';
    const currency = (str(input.currency, 8) || 'EUR').toUpperCase();
    const inBudget = input.inBudget === false ? 0 : 1;
    const positionKey = str(input.positionKey, 200);
    const archived = input.archived ? 1 : 0;
    const now = new Date().toISOString();

    if (input.id) {
      const ex = db.prepare('SELECT * FROM budget_accounts WHERE person = ? AND id = ?').get(person, Number(input.id));
      if (!ex) throw new Error('Compte manuel introuvable.');
      db.prepare('UPDATE budget_accounts SET name = ?, kind = ?, currency = ?, in_budget = ?, position_key = ?, archived = ? WHERE person = ? AND id = ?')
        .run(name, kind, currency, inBudget, positionKey, archived, person, ex.id);
      return mapManualAccount(db.prepare('SELECT * FROM budget_accounts WHERE id = ?').get(ex.id));
    }
    const r = db.prepare('INSERT INTO budget_accounts (person, name, kind, currency, in_budget, position_key, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(person, name, kind, currency, inBudget, positionKey, archived, now);
    return mapManualAccount(db.prepare('SELECT * FROM budget_accounts WHERE id = ?').get(r.lastInsertRowid));
  }

  function deleteManualAccount(person, id) {
    checkPerson(person);
    const ex = db.prepare('SELECT * FROM budget_accounts WHERE person = ? AND id = ?').get(person, Number(id));
    if (!ex) throw new Error('Compte manuel introuvable.');
    const count = db.prepare('SELECT COUNT(*) AS n FROM bank_transactions WHERE person = ? AND manual_account_id = ?').get(person, ex.id).n;
    if (count > 0) {
      db.prepare('UPDATE budget_accounts SET archived = 1 WHERE person = ? AND id = ?').run(person, ex.id);
      return { archived: ex.id };
    }
    db.prepare('DELETE FROM budget_accounts WHERE person = ? AND id = ?').run(person, ex.id);
    return { deleted: ex.id };
  }

  let bankAccMeta = null;
  function getBankAccountMeta() {
    if (bankAccMeta && bankAccMeta.inBudget && bankAccMeta.syncTx) return bankAccMeta;
    const hasBank = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bank_accounts'").get();
    if (!hasBank) return null;
    const cols = new Set(db.prepare('PRAGMA table_info(bank_accounts)').all().map((c) => c.name));
    const inBudget = cols.has('in_budget');
    const syncTx = cols.has('sync_tx');
    const inBudgetSel = inBudget ? 'a.in_budget' : '1 AS in_budget';
    const syncTxSel = syncTx ? 'a.sync_tx' : '1 AS sync_tx';
    bankAccMeta = {
      inBudget,
      syncTx,
      stmtList: db.prepare(`SELECT a.id, a.name, a.product, a.type, a.currency, a.position_key, a.balance, ${inBudgetSel}, ${syncTxSel}, l.aspsp
        FROM bank_accounts a LEFT JOIN bank_links l ON l.id = a.link_id WHERE a.person = ? ORDER BY a.id`),
      stmtExcluded: inBudget ? db.prepare('SELECT id FROM bank_accounts WHERE person = ? AND in_budget = 0') : null,
    };
    return bankAccMeta;
  }

  function excludedAccountIds(person) {
    const meta = getBankAccountMeta();
    const excludedBankIds = meta?.stmtExcluded ? meta.stmtExcluded.all(person).map((r) => r.id) : [];
    const excludedManualIds = stmtExcludedManualAccs.all(person).map((r) => r.id);
    return { excludedBankIds, excludedManualIds };
  }

  /** Liste unifiée des comptes (DSP2 synchronisés + manuels) avec leur inclusion dans le budget. */
  function listAllAccounts(person) {
    checkPerson(person);
    const out = [];
    const meta = getBankAccountMeta();
    if (meta) {
      for (const r of meta.stmtList.all(person)) {
        out.push({
          accountKey: `bank:${r.id}`,
          source: 'dsp2',
          id: r.id,
          bank: r.aspsp || null,
          name: r.product || r.name || 'Compte bancaire',
          kind: r.type || 'CACC',
          currency: r.currency || 'EUR',
          inBudget: r.in_budget !== 0,
          syncTx: r.sync_tx !== 0,
          positionKey: r.position_key ?? null,
          balance: r.balance ?? null,
        });
      }
    }
    for (const m of listManualAccounts(person)) {
      out.push({
        accountKey: m.accountKey,
        source: 'manual',
        id: m.id,
        bank: null,
        name: m.name,
        kind: m.kind,
        currency: m.currency,
        inBudget: m.inBudget,
        syncTx: false,
        positionKey: m.positionKey,
        balance: null,
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ transactions

  /**
   * Ingère un lot d'opérations DSP2 pour un compte donné :
   * - déduplication par (person, bank_account_id, external_id)
   * - réconciliation PDNG → BOOK multi-critères (marchand, date carte, repli FIFO) en préservant
   *   la catégorie manuelle et en nettoyant merchant_label/key si merchant_manual = 0
   * - purge des éventuelles lignes PDNG résiduelles du compte lors d'une synchro complète réussie (complete === true).
   */
  function upsertBankTransactions(person, bankAccountId, items, { now = new Date(), complete = true } = {}) {
    checkPerson(person);
    const iso = now.toISOString();
    let inserted = 0;
    let updated = 0;
    let reconciled = 0;
    let purgedPending = 0;

    const findExt = db.prepare('SELECT * FROM bank_transactions WHERE person = ? AND bank_account_id IS ? AND external_id = ?');
    const findPending = db.prepare(`SELECT * FROM bank_transactions
      WHERE person = ? AND bank_account_id IS ? AND status = 'PDNG' AND currency = ? AND ABS(amount - ?) < 0.005
      ORDER BY date ASC, id ASC`);
    const ins = db.prepare(`INSERT INTO bank_transactions
      (person, bank_account_id, manual_account_id, source, external_id, idempotency_key, date, value_date, amount, currency, status,
       counterparty, description, bank_code, merchant_label, merchant_key, brand_slug, category_id, category_source, category_manual,
       transfer_pair_id, recurring_id, excluded, note, created_at, updated_at)
      VALUES (?, ?, NULL, 'dsp2', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, NULL, 0, NULL, ?, ?)`);
    const updExt = db.prepare(`UPDATE bank_transactions
      SET date = ?, value_date = ?, amount = ?, currency = ?, status = ?, counterparty = ?, description = ?, bank_code = ?,
          merchant_label = CASE WHEN merchant_manual = 1 OR category_manual = 1 OR category_source = 'rule' THEN merchant_label ELSE COALESCE(?, merchant_label) END,
          merchant_key = CASE WHEN merchant_manual = 1 OR category_manual = 1 OR category_source = 'rule' THEN merchant_key ELSE COALESCE(?, merchant_key) END,
          updated_at = ?
      WHERE id = ?`);
    const promotePending = db.prepare(`UPDATE bank_transactions
      SET external_id = ?, date = ?, value_date = ?, amount = ?, status = 'BOOK',
          counterparty = COALESCE(?, counterparty),
          description = COALESCE(?, description),
          bank_code = COALESCE(?, bank_code),
          merchant_label = CASE WHEN merchant_manual = 1 OR category_source = 'rule' THEN merchant_label ELSE COALESCE(?, merchant_label) END,
          merchant_key = CASE WHEN merchant_manual = 1 OR category_source = 'rule' THEN merchant_key ELSE COALESCE(?, merchant_key) END,
          updated_at = ?
      WHERE id = ?`);

    const normalized = [];
    const seenPendingExtIds = new Set();
    for (const item of items || []) {
      if (!DATE_RE.test(item.date || '') || !Number.isFinite(Number(item.amount))) continue;
      const extId = str(item.externalId, 160);
      if (!extId) continue;
      const amount = round2(item.amount);
      const currency = (str(item.currency, 8) || 'EUR').toUpperCase();
      const status = String(item.status || 'BOOK').trim().toUpperCase() === 'PDNG' ? 'PDNG' : 'BOOK';
      if (complete && status === 'PDNG') continue;
      const counterparty = str(item.counterparty, 200);
      const description = str(item.description, 300);
      const bankCode = str(item.bankCode, 60);
      const valueDate = DATE_RE.test(item.valueDate || '') ? item.valueDate : null;
      const merchantLabel = str(item.merchantLabel, 120) || normalizeMerchant(counterparty, description);
      const merchantKey = str(item.merchantKey, 120) || matchKey(merchantLabel);
      if (status === 'PDNG') seenPendingExtIds.add(extId);
      normalized.push({ date: item.date, valueDate, amount, currency, status, counterparty, description, bankCode, merchantLabel, merchantKey, extId });
    }

    // Traite d'abord les PDNG puis les BOOK afin d'éviter toute collision d'ordre dans un même lot.
    const ordered = [
      ...normalized.filter((x) => x.status === 'PDNG'),
      ...normalized.filter((x) => x.status === 'BOOK'),
    ];

    tx(() => {
      for (const item of ordered) {
        const existing = findExt.get(person, bankAccountId, item.extId);
        if (existing) {
          const isPromotion = existing.status === 'PDNG' && item.status === 'BOOK';
          const nextCounterparty = mergeBankText(existing.counterparty, item.counterparty, { isPromotion });
          const nextDescription = mergeBankText(existing.description, item.description, { isPromotion });
          const changed = existing.status !== item.status || existing.date !== item.date || round2(existing.amount) !== item.amount
            || existing.counterparty !== nextCounterparty || existing.description !== nextDescription;
          if (changed) {
            updExt.run(item.date, item.valueDate, item.amount, item.currency, item.status, nextCounterparty, nextDescription, item.bankCode, item.merchantLabel, item.merchantKey, iso, existing.id);
            updated++;
          }
          continue;
        }

        // Réconciliation PDNG → BOOK avant insertion d'une écriture comptabilisée.
        if (item.status === 'BOOK') {
          const rawCandidates = findPending.all(person, bankAccountId, item.currency, item.amount).filter((p) => {
            if (p.external_id && seenPendingExtIds.has(p.external_id)) return false;
            const sd = signedDaysDiff(p.date, item.date);
            return sd >= -1 && sd <= 5;
          });
          let pool = rawCandidates;
          const onOrBefore = pool.filter((p) => p.date <= item.date);
          if (onOrBefore.length) pool = onOrBefore;

          const cardDate = extractCardDate(item.description, item.valueDate, item.date, item.counterparty);
          let match = null;
          if (pool.length === 1) {
            // Garde-fou : si le seul candidat a une date postérieure à la date carte et un autre marchand, ne pas fusionner.
            const only = pool[0];
            const wrongFutureMerchant = cardDate && only.date > cardDate && item.merchantKey && only.merchant_key && !merchantsMatch(only.merchant_key, item.merchantKey);
            if (!wrongFutureMerchant) match = only;
          } else if (pool.length > 1) {
            // Étape 1 : filtrage par marchand (égalité, préfixe ou premier mot significatif commun).
            if (item.merchantKey) {
              const byMerchant = pool.filter((p) => merchantsMatch(p.merchant_key, item.merchantKey));
              pool = byMerchant;
            }
            // Étape 2 : filtrage par date d'achat carte exacte (ex. CARTE 21/11/26 → 2026-11-21).
            if (pool.length > 1 && cardDate) {
              const byCardDate = pool.filter((p) => p.date === cardDate);
              if (byCardDate.length) pool = byCardDate;
            }
            // Étape 3 : repli FIFO (ORDER BY date ASC, id ASC → le PDNG le plus ancien).
            if (pool.length >= 1) match = pool[0];
          }
          if (match) {
            promotePending.run(
              item.extId, item.date, item.valueDate, item.amount,
              item.counterparty, item.description, item.bankCode,
              item.merchantLabel, item.merchantKey, iso, match.id,
            );
            reconciled++;
            continue;
          }
        }

        ins.run(
          person, bankAccountId, item.extId, item.date, item.valueDate, item.amount, item.currency, item.status,
          item.counterparty, item.description, item.bankCode, item.merchantLabel, item.merchantKey, null, iso, iso,
        );
        inserted++;
      }

      if (complete) {
        db.prepare(`UPDATE bank_transactions
          SET transfer_pair_id = NULL,
              category_id = CASE WHEN category_source = 'transfer_pair' AND category_manual = 0 THEN NULL ELSE category_id END,
              category_source = CASE WHEN category_source = 'transfer_pair' AND category_manual = 0 THEN NULL ELSE category_source END
          WHERE person = ? AND transfer_pair_id IN (
            SELECT id FROM bank_transactions WHERE person = ? AND bank_account_id IS ? AND status = 'PDNG'
          )`).run(person, person, bankAccountId);
        const res = db.prepare("DELETE FROM bank_transactions WHERE person = ? AND bank_account_id IS ? AND status = 'PDNG'")
          .run(person, bankAccountId);
        purgedPending = Number(res.changes || 0);
      }
    });

    return { inserted, updated, reconciled, purgedPending, total: (items || []).length };
  }

  /**
   * Supprime toutes les transactions DSP2 d'un compte bancaire (ex. carte à débit immédiat
   * dont on désactive la synchro d'opérations pour éviter les doublons avec le compte courant).
   */
  function purgeBankAccountTransactions(person, bankAccountId) {
    checkPerson(person);
    const accId = Number(bankAccountId);
    let deleted = 0;
    tx(() => {
      db.prepare(`UPDATE bank_transactions
        SET transfer_pair_id = NULL,
            category_id = CASE WHEN category_source = 'transfer_pair' AND category_manual = 0 THEN NULL ELSE category_id END,
            category_source = CASE WHEN category_source = 'transfer_pair' AND category_manual = 0 THEN NULL ELSE category_source END
        WHERE person = ? AND transfer_pair_id IN (
          SELECT id FROM bank_transactions WHERE person = ? AND bank_account_id = ? AND source = 'dsp2'
        )`).run(person, person, accId);
      const res = db.prepare("DELETE FROM bank_transactions WHERE person = ? AND bank_account_id = ? AND source = 'dsp2'").run(person, accId);
      deleted = Number(res.changes || 0);
    });
    return { deleted };
  }

  function listTransactions(person, filters = {}) {
    checkPerson(person);
    const where = ['bt.person = ?'];
    const params = [person];
    if (filters.from && DATE_RE.test(filters.from)) { where.push('bt.date >= ?'); params.push(filters.from); }
    if (filters.to && DATE_RE.test(filters.to)) { where.push('bt.date <= ?'); params.push(filters.to); }
    if (filters.accountKey) {
      const m = /^(bank|manual):(\d+)$/.exec(String(filters.accountKey));
      if (m) {
        where.push(m[1] === 'bank' ? 'bt.bank_account_id = ?' : 'bt.manual_account_id = ?');
        params.push(Number(m[2]));
      }
    }
    if (filters.categoryIds && Array.isArray(filters.categoryIds) && filters.categoryIds.length) {
      where.push(`bt.category_id IN (${filters.categoryIds.map(() => '?').join(',')})`);
      params.push(...filters.categoryIds.map(Number));
    } else if (filters.categoryId !== undefined && filters.categoryId !== null && filters.categoryId !== '') {
      where.push('bt.category_id = ?');
      params.push(Number(filters.categoryId));
    }
    if (filters.uncategorized) {
      where.push('bt.category_id IS NULL AND bt.excluded = 0');
    }
    if (filters.recurringOnly) {
      where.push("bt.recurring_id IS NOT NULL AND br.status = 'confirmed'");
    }
    if (filters.status === 'BOOK' || filters.status === 'PDNG') {
      where.push('bt.status = ?');
      params.push(filters.status);
    }
    if (filters.direction === 'debit') {
      where.push('bt.amount < 0');
    } else if (filters.direction === 'credit') {
      where.push('bt.amount > 0');
    }
    if (!filters.includeExcluded) {
      where.push('bt.excluded = 0');
    }
    if (filters.search) {
      const like = `%${String(filters.search).trim().toLowerCase()}%`;
      where.push('(LOWER(COALESCE(bt.merchant_label, \'\')) LIKE ? OR LOWER(COALESCE(bt.counterparty, \'\')) LIKE ? OR LOWER(COALESCE(bt.description, \'\')) LIKE ? OR LOWER(COALESCE(bt.note, \'\')) LIKE ?)');
      params.push(like, like, like, like);
    }
    if (filters.minAmount !== undefined && filters.minAmount !== null && filters.minAmount !== '') {
      where.push('ABS(bt.amount) >= ?');
      params.push(Number(filters.minAmount));
    }
    if (filters.maxAmount !== undefined && filters.maxAmount !== null && filters.maxAmount !== '') {
      where.push('ABS(bt.amount) <= ?');
      params.push(Number(filters.maxAmount));
    }
    if (filters.onlyBudgetAccounts) {
      const { excludedBankIds, excludedManualIds } = excludedAccountIds(person);
      if (excludedBankIds.length) {
        where.push(`(bt.bank_account_id IS NULL OR bt.bank_account_id NOT IN (${excludedBankIds.map(() => '?').join(',')}))`);
        params.push(...excludedBankIds);
      }
      if (excludedManualIds.length) {
        where.push(`(bt.manual_account_id IS NULL OR bt.manual_account_id NOT IN (${excludedManualIds.map(() => '?').join(',')}))`);
        params.push(...excludedManualIds);
      }
    }
    const joinSql = 'FROM bank_transactions bt LEFT JOIN budget_recurring br ON br.id = bt.recurring_id AND br.person = bt.person';
    // all : toutes les opérations (calculs internes : règles, abonnements, totaux), sinon 2 000 au plus.
    const limit = filters.all === true ? -1 : Math.min(2000, Math.max(1, Number(filters.limit) || 200));
    const offset = Math.max(0, Number(filters.offset) || 0);
    const whereSql = where.join(' AND ');
    const rows = db.prepare(`SELECT bt.*, br.status AS recurring_status ${joinSql} WHERE ${whereSql} ORDER BY bt.date DESC, bt.id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
      .map(mapTransaction);
    const totalCount = filters.withTotal === false
      ? rows.length
      : db.prepare(`SELECT COUNT(*) AS n ${joinSql} WHERE ${whereSql}`).get(...params).n;
    return { total: totalCount, items: rows };
  }

  /** Compte rapide des opérations non catégorisées (index partiel bank_tx_uncat, sans jointure). */
  function countUncategorized(person, { onlyBudgetAccounts = true } = {}) {
    checkPerson(person);
    const where = ['person = ?', 'category_id IS NULL', 'excluded = 0'];
    const params = [person];
    if (onlyBudgetAccounts) {
      const { excludedBankIds, excludedManualIds } = excludedAccountIds(person);
      if (excludedBankIds.length) {
        where.push(`(bank_account_id IS NULL OR bank_account_id NOT IN (${excludedBankIds.map(() => '?').join(',')}))`);
        params.push(...excludedBankIds);
      }
      if (excludedManualIds.length) {
        where.push(`(manual_account_id IS NULL OR manual_account_id NOT IN (${excludedManualIds.map(() => '?').join(',')}))`);
        params.push(...excludedManualIds);
      }
    }
    return db.prepare(`SELECT COUNT(*) AS n FROM bank_transactions WHERE ${where.join(' AND ')}`).get(...params).n;
  }

  function getTransaction(person, id) {
    checkPerson(person);
    const r = db.prepare(`SELECT bt.*, br.status AS recurring_status
      FROM bank_transactions bt
      LEFT JOIN budget_recurring br ON br.id = bt.recurring_id AND br.person = bt.person
      WHERE bt.person = ? AND bt.id = ?`).get(person, Number(id));
    return r ? mapTransaction(r) : null;
  }

  /** Vérifie qu'une catégorie peut recevoir des transactions (pas un parent ayant des enfants). */
  function assertLeafCategory(person, categoryId) {
    if (categoryId === null || categoryId === undefined) return null;
    const cat = categoryById(person, categoryId);
    if (!cat) throw new Error(`Catégorie introuvable : ${categoryId}.`);
    if (hasChildren(person, cat.id)) throw new Error(`La catégorie « ${cat.name} » contient des sous-catégories : choisissez une sous-catégorie.`);
    return cat;
  }

  function createManualTransaction(person, input) {
    ensureCategories(person);
    if (!DATE_RE.test(input.date || '')) throw new Error('Date invalide (format AAAA-MM-JJ attendu).');
    const amount = round2(input.amount);
    if (!Number.isFinite(amount) || amount === 0) throw new Error('Montant non nul attendu.');
    const label = str(input.merchantLabel || input.counterparty || input.description, 200);
    if (!label) throw new Error('Libellé ou marchand manquant.');

    const idemKey = str(input.idempotencyKey, 120);
    if (idemKey) {
      const dup = db.prepare('SELECT * FROM bank_transactions WHERE person = ? AND idempotency_key = ?').get(person, idemKey);
      if (dup) return { transaction: mapTransaction(dup), deduplicated: true };
    }

    let manualAccountId = input.manualAccountId ? Number(input.manualAccountId) : null;
    if (manualAccountId !== null) {
      const acc = db.prepare('SELECT id FROM budget_accounts WHERE person = ? AND id = ?').get(person, manualAccountId);
      if (!acc) throw new Error('Compte manuel introuvable.');
    } else if (input.accountKey && String(input.accountKey).startsWith('manual:')) {
      manualAccountId = Number(String(input.accountKey).slice(7));
      const acc = db.prepare('SELECT id FROM budget_accounts WHERE person = ? AND id = ?').get(person, manualAccountId);
      if (!acc) throw new Error('Compte manuel introuvable.');
    }

    const cat = input.categoryId ? assertLeafCategory(person, input.categoryId) : null;
    const merchantLabel = normalizeMerchant(label, '');
    const merchantKey = matchKey(merchantLabel);
    const now = new Date().toISOString();
    const currency = (str(input.currency, 8) || 'EUR').toUpperCase();
    const res = db.prepare(`INSERT INTO bank_transactions
      (person, bank_account_id, manual_account_id, source, external_id, idempotency_key, date, value_date, amount, currency, status,
       counterparty, description, bank_code, merchant_label, merchant_key, brand_slug, category_id, category_source, category_manual,
       transfer_pair_id, recurring_id, excluded, note, created_at, updated_at)
      VALUES (?, NULL, ?, 'manual', NULL, ?, ?, NULL, ?, ?, 'BOOK', ?, ?, NULL, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`)
      .run(
        person, manualAccountId, idemKey, input.date, amount, currency,
        str(input.counterparty, 200) || label, str(input.description, 300),
        merchantLabel, merchantKey,
        cat ? cat.id : null, cat ? (input.categorySource || 'manual') : null, cat && input.categoryManual !== false ? 1 : 0,
        input.excluded ? 1 : 0, str(input.note, 500), now, now,
      );
    return { transaction: getTransaction(person, res.lastInsertRowid), deduplicated: false };
  }

  function updateTransaction(person, id, patch, { categorySource = 'manual' } = {}) {
    ensureCategories(person);
    const ex = db.prepare('SELECT * FROM bank_transactions WHERE person = ? AND id = ?').get(person, Number(id));
    if (!ex) throw new Error('Opération introuvable.');
    const isManualSource = ex.source === 'manual';

    const sets = [];
    const params = [];
    if (patch.categoryId !== undefined) {
      if (patch.categoryId === null || patch.categoryId === '') {
        sets.push('category_id = NULL', 'category_source = NULL', 'category_manual = 0');
      } else {
        const cat = assertLeafCategory(person, patch.categoryId);
        sets.push('category_id = ?', 'category_source = ?', 'category_manual = ?');
        params.push(cat.id, categorySource, patch.categoryManual === false ? 0 : 1);
      }
    }
    if (patch.merchantLabel !== undefined) {
      const ml = str(patch.merchantLabel, 120);
      if (!ml) throw new Error('Libellé marchand vide.');
      sets.push('merchant_label = ?', 'merchant_key = ?', 'merchant_manual = ?');
      params.push(ml, matchKey(ml), patch.merchantManual === false ? 0 : 1);
    } else if (patch.merchantManual !== undefined) {
      sets.push('merchant_manual = ?');
      params.push(patch.merchantManual ? 1 : 0);
    }
    if (patch.note !== undefined) {
      sets.push('note = ?');
      params.push(str(patch.note, 500));
    }
    if (patch.excluded !== undefined) {
      sets.push('excluded = ?');
      params.push(patch.excluded ? 1 : 0);
    }
    if (isManualSource) {
      if (patch.date !== undefined) {
        if (!DATE_RE.test(patch.date || '')) throw new Error('Date invalide.');
        sets.push('date = ?');
        params.push(patch.date);
      }
      if (patch.amount !== undefined) {
        const amt = round2(patch.amount);
        if (!Number.isFinite(amt) || amt === 0) throw new Error('Montant non nul attendu.');
        sets.push('amount = ?');
        params.push(amt);
      }
      if (patch.manualAccountId !== undefined) {
        const mid = patch.manualAccountId ? Number(patch.manualAccountId) : null;
        if (mid !== null && !db.prepare('SELECT 1 FROM budget_accounts WHERE person = ? AND id = ?').get(person, mid)) throw new Error('Compte manuel introuvable.');
        sets.push('manual_account_id = ?');
        params.push(mid);
      }
    } else if (patch.date !== undefined || patch.amount !== undefined) {
      throw new Error('Une opération synchronisée par la banque ne peut pas changer de date ni de montant.');
    }

    if (!sets.length) return getTransaction(person, ex.id);
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), person, ex.id);
    db.prepare(`UPDATE bank_transactions SET ${sets.join(', ')} WHERE person = ? AND id = ?`).run(...params);
    return getTransaction(person, ex.id);
  }

  function deleteManualTransaction(person, id) {
    checkPerson(person);
    const ex = db.prepare('SELECT * FROM bank_transactions WHERE person = ? AND id = ?').get(person, Number(id));
    if (!ex) throw new Error('Opération introuvable.');
    if (ex.source !== 'manual') throw new Error('Seule une opération saisie manuellement peut être supprimée (vous pouvez exclure une opération bancaire du budget).');
    db.prepare('DELETE FROM bank_transactions WHERE person = ? AND id = ?').run(person, ex.id);
    return { deleted: ex.id };
  }

  // ------------------------------------------------------------------ règles

  function listRules(person) {
    ensureCategories(person);
    return db.prepare('SELECT * FROM budget_rules WHERE person = ? ORDER BY priority DESC, id ASC').all(person).map(mapRule);
  }

  function getRule(person, id) {
    ensureCategories(person);
    const r = db.prepare('SELECT * FROM budget_rules WHERE person = ? AND id = ?').get(person, Number(id));
    return r ? mapRule(r) : null;
  }

  function saveRule(person, input) {
    ensureCategories(person);
    const matchType = input.matchType;
    if (!RULE_MATCH_TYPES.includes(matchType)) throw new Error(`Type de règle invalide : « ${matchType} ».`);
    const pattern = matchKey(input.pattern);
    if (!pattern) throw new Error('Motif de règle vide.');
    const cat = assertLeafCategory(person, input.categoryId);
    const direction = ['debit', 'credit'].includes(input.direction) ? input.direction : null;
    const minAmount = input.minAmount !== undefined && input.minAmount !== null && input.minAmount !== '' ? Number(input.minAmount) : null;
    const maxAmount = input.maxAmount !== undefined && input.maxAmount !== null && input.maxAmount !== '' ? Number(input.maxAmount) : null;
    if (minAmount !== null && !Number.isFinite(minAmount)) throw new Error('Montant minimum invalide.');
    if (maxAmount !== null && !Number.isFinite(maxAmount)) throw new Error('Montant maximum invalide.');
    const renameTo = str(input.renameTo, 120);
    const isRecurring = input.isRecurring ? 1 : 0;
    const recurringCadence = isRecurring
      ? (VALID_CADENCES.includes(input.recurringCadence) ? input.recurringCadence : 'monthly')
      : null;
    const priority = Number.isFinite(Number(input.priority)) ? Math.round(Number(input.priority)) : 0;
    const source = ['user', 'auto', 'mcp'].includes(input.source) ? input.source : 'user';
    const now = new Date().toISOString();

    if (input.id) {
      const ex = db.prepare('SELECT * FROM budget_rules WHERE person = ? AND id = ?').get(person, Number(input.id));
      if (!ex) throw new Error('Règle introuvable.');
      const nextRec = input.isRecurring !== undefined ? isRecurring : ex.is_recurring;
      const nextCad = nextRec
        ? (VALID_CADENCES.includes(input.recurringCadence) ? input.recurringCadence : (ex.recurring_cadence || 'monthly'))
        : null;
      db.prepare('UPDATE budget_rules SET match_type = ?, pattern = ?, direction = ?, min_amount = ?, max_amount = ?, category_id = ?, rename_to = ?, is_recurring = ?, recurring_cadence = ?, priority = ? WHERE person = ? AND id = ?')
        .run(matchType, pattern, direction, minAmount, maxAmount, cat.id, renameTo, nextRec, nextCad, priority, person, ex.id);
      return mapRule(db.prepare('SELECT * FROM budget_rules WHERE id = ?').get(ex.id));
    }

    // Idempotence sur (match_type, pattern, direction, min_amount, max_amount) : met à jour la règle si déjà existante.
    const dup = db.prepare('SELECT * FROM budget_rules WHERE person = ? AND match_type = ? AND pattern = ? AND COALESCE(direction, \'\') = ? AND COALESCE(min_amount, -1) = ? AND COALESCE(max_amount, -1) = ?')
      .get(person, matchType, pattern, direction || '', minAmount ?? -1, maxAmount ?? -1);
    if (dup) {
      const nextRename = input.renameTo !== undefined ? renameTo : dup.rename_to;
      const nextRec = input.isRecurring !== undefined ? isRecurring : dup.is_recurring;
      const nextCad = nextRec
        ? (VALID_CADENCES.includes(input.recurringCadence) ? input.recurringCadence : (dup.recurring_cadence || 'monthly'))
        : null;
      db.prepare('UPDATE budget_rules SET category_id = ?, rename_to = ?, is_recurring = ?, recurring_cadence = ?, priority = ? WHERE id = ?')
        .run(cat.id, nextRename, nextRec, nextCad, priority, dup.id);
      return mapRule(db.prepare('SELECT * FROM budget_rules WHERE id = ?').get(dup.id));
    }

    const res = db.prepare('INSERT INTO budget_rules (person, match_type, pattern, direction, min_amount, max_amount, category_id, rename_to, is_recurring, recurring_cadence, priority, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(person, matchType, pattern, direction, minAmount, maxAmount, cat.id, renameTo, isRecurring, recurringCadence, priority, source, now);
    return mapRule(db.prepare('SELECT * FROM budget_rules WHERE id = ?').get(res.lastInsertRowid));
  }

  function deleteRule(person, id) {
    checkPerson(person);
    const ex = db.prepare('SELECT id FROM budget_rules WHERE person = ? AND id = ?').get(person, Number(id));
    if (!ex) throw new Error('Règle introuvable.');
    db.prepare('DELETE FROM budget_rules WHERE person = ? AND id = ?').run(person, ex.id);
    return { deleted: ex.id };
  }

  // ------------------------------------------------------------------ enveloppes

  function listEnvelopes(person) {
    ensureCategories(person);
    return db.prepare('SELECT * FROM budget_envelopes WHERE person = ? ORDER BY id').all(person).map(mapEnvelope);
  }

  function saveEnvelope(person, { categoryId, amount }) {
    ensureCategories(person);
    const cat = categoryById(person, categoryId);
    if (!cat) throw new Error('Catégorie introuvable.');
    if (cat.kind !== 'expense') throw new Error('Une enveloppe ne peut porter que sur une catégorie de dépenses.');
    const amt = round2(amount);
    if (!(amt > 0)) throw new Error('Montant d’enveloppe positif attendu.');

    // Zéro chevauchement parent / enfant.
    const existing = listEnvelopes(person);
    if (cat.parentId !== null && existing.some((e) => e.categoryId === cat.parentId)) {
      throw new Error('La catégorie parente possède déjà une enveloppe (qui cumule déjà ses sous-catégories).');
    }
    const children = db.prepare('SELECT id FROM budget_categories WHERE person = ? AND parent_id = ?').all(person, cat.id).map((c) => c.id);
    if (children.length && existing.some((e) => children.includes(e.categoryId))) {
      throw new Error('Une sous-catégorie possède déjà une enveloppe : retirez-la avant d’en créer une sur le parent.');
    }

    const now = new Date().toISOString();
    db.prepare(`INSERT INTO budget_envelopes (person, category_id, amount, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(person, category_id) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at`)
      .run(person, cat.id, amt, now, now);
    return mapEnvelope(db.prepare('SELECT * FROM budget_envelopes WHERE person = ? AND category_id = ?').get(person, cat.id));
  }

  function deleteEnvelope(person, categoryId) {
    checkPerson(person);
    const ex = db.prepare('SELECT id FROM budget_envelopes WHERE person = ? AND category_id = ?').get(person, Number(categoryId));
    if (!ex) throw new Error('Enveloppe introuvable.');
    db.prepare('DELETE FROM budget_envelopes WHERE person = ? AND category_id = ?').run(person, Number(categoryId));
    return { deleted: Number(categoryId) };
  }

  // ------------------------------------------------------------------ récurrents

  function listRecurring(person) {
    ensureCategories(person);
    return db.prepare('SELECT * FROM budget_recurring WHERE person = ? ORDER BY status, next_due_date, id').all(person).map(mapRecurring);
  }

  /**
   * Rattache (ou détache) les opérations actives BOOK d'un même (merchant_key, direction) à une série récurrente,
   * même lorsqu'elle n'a qu'une seule occurrence historique, et synchronise category_id si absent.
   */
  function linkRecurringTransactions(person, rec) {
    if (!rec?.id) return 0;
    if (rec.status === 'ignored') {
      db.prepare('UPDATE bank_transactions SET recurring_id = NULL WHERE person = ? AND recurring_id = ?').run(person, rec.id);
      return 0;
    }
    if (rec.status !== 'confirmed' || !rec.merchantKey) return 0;
    const signCond = rec.direction === 'income' ? 'amount > 0' : 'amount < 0';
    const res = db.prepare(`UPDATE bank_transactions
      SET recurring_id = ?
      WHERE person = ? AND merchant_key = ? AND excluded = 0 AND status = 'BOOK' AND ${signCond}`)
      .run(rec.id, person, rec.merchantKey);
    // Synchronise category_id avec les opérations liées si non renseignée explicitement sur la série.
    const latest = db.prepare(`SELECT category_id, date FROM bank_transactions
      WHERE person = ? AND recurring_id = ? AND excluded = 0 AND status = 'BOOK'
      ORDER BY date DESC, id DESC LIMIT 1`).get(person, rec.id);
    const occRow = db.prepare(`SELECT COUNT(DISTINCT date) AS n FROM bank_transactions
      WHERE person = ? AND recurring_id = ? AND excluded = 0 AND status = 'BOOK'`).get(person, rec.id);
    const nextCatId = rec.categoryId ?? (latest?.category_id ?? null);
    const nextOcc = occRow?.n > 0 ? occRow.n : rec.occurrences;
    if (nextCatId !== rec.categoryId || nextOcc !== rec.occurrences) {
      db.prepare('UPDATE budget_recurring SET category_id = COALESCE(?, category_id), occurrences = ? WHERE id = ?')
        .run(nextCatId, nextOcc, rec.id);
    }
    return Number(res.changes || 0);
  }

  function saveRecurring(person, input) {
    ensureCategories(person);
    const label = str(input.label, 120);
    if (!label) throw new Error('Libellé d’abonnement manquant.');
    const mKey = matchKey(input.merchantKey || label);
    const direction = input.direction === 'income' ? 'income' : 'expense';
    const cadence = VALID_CADENCES.includes(input.cadence) ? input.cadence : 'monthly';
    const amountKind = input.amountKind === 'variable' ? 'variable' : 'fixed';
    const amount = round2(Math.abs(Number(input.amount)));
    if (!(amount > 0)) throw new Error('Montant positif attendu.');
    const cat = input.categoryId ? assertLeafCategory(person, input.categoryId) : null;
    const status = ['suggested', 'confirmed', 'ignored'].includes(input.status) ? input.status : 'confirmed';
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    const signCond = direction === 'income' ? 'amount > 0' : 'amount < 0';
    const latestMatch = mKey
      ? db.prepare(`SELECT date, category_id FROM bank_transactions
          WHERE person = ? AND merchant_key = ? AND excluded = 0 AND status = 'BOOK' AND ${signCond}
          ORDER BY date DESC, id DESC LIMIT 1`).get(person, mKey)
      : null;
    const lastDate = DATE_RE.test(input.lastDate || '') ? input.lastDate : (latestMatch?.date || today);
    const nextDueDate = DATE_RE.test(input.nextDueDate || '') ? input.nextDueDate : nextCadenceDate(lastDate, cadence);
    const effectiveCatId = cat ? cat.id : (latestMatch?.category_id ?? null);

    db.prepare(`INSERT INTO budget_recurring
      (person, merchant_key, label, direction, cadence, amount_kind, amount, previous_amount, price_changed_at, confidence, status, auto_confirmed_at, category_id, last_date, next_due_date, occurrences, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?, NULL, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(person, merchant_key, direction) DO UPDATE SET
        label = excluded.label, cadence = excluded.cadence, amount_kind = excluded.amount_kind, amount = excluded.amount,
        status = excluded.status,
        auto_confirmed_at = CASE WHEN excluded.status = 'confirmed' THEN NULL ELSE budget_recurring.auto_confirmed_at END,
        category_id = COALESCE(excluded.category_id, budget_recurring.category_id),
        last_date = CASE WHEN excluded.last_date > budget_recurring.last_date THEN excluded.last_date ELSE budget_recurring.last_date END,
        next_due_date = excluded.next_due_date,
        updated_at = excluded.updated_at`)
      .run(person, mKey, label, direction, cadence, amountKind, amount, status, effectiveCatId, lastDate, nextDueDate, now, now);

    const saved = mapRecurring(db.prepare('SELECT * FROM budget_recurring WHERE person = ? AND merchant_key = ? AND direction = ?').get(person, mKey, direction));
    linkRecurringTransactions(person, saved);
    return mapRecurring(db.prepare('SELECT * FROM budget_recurring WHERE id = ?').get(saved.id));
  }

  function updateRecurringStatus(person, id, op) {
    checkPerson(person);
    const ex = db.prepare('SELECT * FROM budget_recurring WHERE person = ? AND id = ?').get(person, Number(id));
    if (!ex) throw new Error('Récurrent introuvable.');
    const now = new Date().toISOString();
    if (op === 'confirm') {
      db.prepare("UPDATE budget_recurring SET status = 'confirmed', auto_confirmed_at = NULL, updated_at = ? WHERE id = ?").run(now, ex.id);
      const confirmed = mapRecurring(db.prepare('SELECT * FROM budget_recurring WHERE id = ?').get(ex.id));
      linkRecurringTransactions(person, confirmed);
    } else if (op === 'ignore') {
      db.prepare("UPDATE budget_recurring SET status = 'ignored', auto_confirmed_at = NULL, previous_amount = NULL, price_changed_at = NULL, updated_at = ? WHERE id = ?").run(now, ex.id);
      db.prepare('UPDATE bank_transactions SET recurring_id = NULL WHERE person = ? AND recurring_id = ?').run(person, ex.id);
    } else if (op === 'ack-price') {
      db.prepare('UPDATE budget_recurring SET previous_amount = NULL, price_changed_at = NULL, updated_at = ? WHERE id = ?').run(now, ex.id);
    } else if (op === 'undo') {
      if (ex.price_changed_at) {
        db.prepare('UPDATE budget_recurring SET previous_amount = NULL, price_changed_at = NULL, updated_at = ? WHERE id = ?').run(now, ex.id);
      } else if (ex.auto_confirmed_at) {
        db.prepare("UPDATE budget_recurring SET status = 'ignored', auto_confirmed_at = NULL, updated_at = ? WHERE id = ?").run(now, ex.id);
        db.prepare('UPDATE bank_transactions SET recurring_id = NULL WHERE person = ? AND recurring_id = ?').run(person, ex.id);
      }
    } else if (op === 'delete') {
      db.prepare('UPDATE bank_transactions SET recurring_id = NULL WHERE person = ? AND recurring_id = ?').run(person, ex.id);
      db.prepare('DELETE FROM budget_recurring WHERE id = ?').run(ex.id);
      return { deleted: ex.id };
    } else {
      throw new Error(`Action inconnue : ${op}`);
    }
    return mapRecurring(db.prepare('SELECT * FROM budget_recurring WHERE id = ?').get(ex.id));
  }

  // ------------------------------------------------------------------ export / import

  function exportPerson(person) {
    checkPerson(person);
    const hasData = db.prepare('SELECT 1 FROM budget_categories WHERE person = ? LIMIT 1').get(person)
      || db.prepare('SELECT 1 FROM bank_transactions WHERE person = ? LIMIT 1').get(person);
    if (!hasData) return null;
    return {
      accounts: listManualAccounts(person, { includeArchived: true }),
      categories: listCategories(person, { includeArchived: true }),
      rules: listRules(person),
      envelopes: listEnvelopes(person),
      recurring: listRecurring(person),
      transactions: db.prepare(`SELECT bt.*, br.status AS recurring_status
        FROM bank_transactions bt
        LEFT JOIN budget_recurring br ON br.id = bt.recurring_id AND br.person = bt.person
        WHERE bt.person = ? ORDER BY bt.date, bt.id`).all(person).map(mapTransaction),
    };
  }

  function importPerson(person, dump) {
    checkPerson(person);
    if (!dump || typeof dump !== 'object') return;
    seededPersons.delete(person);
    const now = new Date().toISOString();
    tx(() => {
      db.prepare('DELETE FROM bank_transactions WHERE person = ?').run(person);
      db.prepare('DELETE FROM budget_envelopes WHERE person = ?').run(person);
      db.prepare('DELETE FROM budget_rules WHERE person = ?').run(person);
      db.prepare('DELETE FROM budget_recurring WHERE person = ?').run(person);
      db.prepare('DELETE FROM budget_categories WHERE person = ?').run(person);
      db.prepare('DELETE FROM budget_accounts WHERE person = ?').run(person);

      const catIdMap = new Map();
      const cats = Array.isArray(dump.categories) ? dump.categories : [];
      // Parents d'abord, puis enfants.
      const insCat = db.prepare('INSERT INTO budget_categories (person, parent_id, slug, name, kind, essential, color, sort, archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const c of cats.filter((x) => !x.parentId)) {
        const r = insCat.run(person, null, c.slug || null, c.name, c.kind, c.essential ? 1 : 0, c.color || null, c.sort ?? 0, c.archived ? 1 : 0);
        catIdMap.set(c.id, Number(r.lastInsertRowid));
      }
      for (const c of cats.filter((x) => x.parentId)) {
        const r = insCat.run(person, catIdMap.get(c.parentId) ?? null, c.slug || null, c.name, c.kind, c.essential ? 1 : 0, c.color || null, c.sort ?? 0, c.archived ? 1 : 0);
        catIdMap.set(c.id, Number(r.lastInsertRowid));
      }

      const accIdMap = new Map();
      const insAcc = db.prepare('INSERT INTO budget_accounts (person, name, kind, currency, in_budget, position_key, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const a of dump.accounts || []) {
        const r = insAcc.run(person, a.name, a.kind || 'CACC', a.currency || 'EUR', a.inBudget === false ? 0 : 1, a.positionKey || null, a.archived ? 1 : 0, a.createdAt || now);
        accIdMap.set(a.id, Number(r.lastInsertRowid));
      }

      const recIdMap = new Map();
      const insRec = db.prepare(`INSERT INTO budget_recurring
        (person, merchant_key, label, direction, cadence, amount_kind, amount, previous_amount, price_changed_at, confidence, status, auto_confirmed_at, category_id, last_date, next_due_date, occurrences, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const rec of dump.recurring || []) {
        const r = insRec.run(person, rec.merchantKey, rec.label, rec.direction, rec.cadence, rec.amountKind || 'fixed', rec.amount, rec.previousAmount ?? null, rec.priceChangedAt || null, rec.confidence ?? 0, rec.status || 'suggested', rec.autoConfirmedAt || null, catIdMap.get(rec.categoryId) ?? null, rec.lastDate, rec.nextDueDate, rec.occurrences ?? 0, rec.createdAt || now, rec.updatedAt || now);
        recIdMap.set(rec.id, Number(r.lastInsertRowid));
      }

      const insRule = db.prepare('INSERT INTO budget_rules (person, match_type, pattern, direction, min_amount, max_amount, category_id, rename_to, is_recurring, recurring_cadence, priority, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const ru of dump.rules || []) {
        const cid = catIdMap.get(ru.categoryId);
        if (!cid) continue;
        insRule.run(person, ru.matchType, ru.pattern, ru.direction || null, ru.minAmount ?? null, ru.maxAmount ?? null, cid, ru.renameTo || null, ru.isRecurring ? 1 : 0, ru.isRecurring ? (ru.recurringCadence || 'monthly') : null, ru.priority ?? 0, ru.source || 'user', ru.createdAt || now);
      }

      const insEnv = db.prepare('INSERT INTO budget_envelopes (person, category_id, amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
      for (const e of dump.envelopes || []) {
        const cid = catIdMap.get(e.categoryId);
        if (!cid) continue;
        insEnv.run(person, cid, e.amount, e.createdAt || now, e.updatedAt || now);
      }

      const insTx = db.prepare(`INSERT INTO bank_transactions
        (person, bank_account_id, manual_account_id, source, external_id, idempotency_key, date, value_date, amount, currency, status,
         counterparty, description, bank_code, merchant_label, merchant_key, merchant_manual, brand_slug, category_id, category_source, category_manual,
         transfer_pair_id, recurring_id, excluded, note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`);
      for (const t of dump.transactions || []) {
        insTx.run(
          person, t.bankAccountId ?? null, accIdMap.get(t.manualAccountId) ?? null, t.source || 'manual', t.externalId || null, t.idempotencyKey || null,
          t.date, t.valueDate || null, t.amount, t.currency || 'EUR', t.status || 'BOOK',
          t.counterparty || null, t.description || null, t.bankCode || null, t.merchantLabel || null, t.merchantKey || null, t.merchantManual ? 1 : 0, t.brandSlug || null,
          catIdMap.get(t.categoryId) ?? null, t.categorySource || null, t.categoryManual ? 1 : 0,
          recIdMap.get(t.recurringId) ?? null, t.excluded ? 1 : 0, t.note || null, t.createdAt || now, t.updatedAt || now,
        );
      }
    });
  }

  return {
    db,
    tx,
    ensureCategories,
    listCategories,
    categoryBySlug,
    categoryById,
    hasChildren,
    assertLeafCategory,
    saveCategory,
    deleteCategory,
    listManualAccounts,
    saveManualAccount,
    deleteManualAccount,
    listAllAccounts,
    upsertBankTransactions,
    purgeBankAccountTransactions,
    listTransactions,
    countUncategorized,
    getTransaction,
    createManualTransaction,
    updateTransaction,
    deleteManualTransaction,
    listRules,
    getRule,
    saveRule,
    deleteRule,
    listEnvelopes,
    saveEnvelope,
    deleteEnvelope,
    listRecurring,
    linkRecurringTransactions,
    saveRecurring,
    updateRecurringStatus,
    exportPerson,
    importPerson,
  };
}
