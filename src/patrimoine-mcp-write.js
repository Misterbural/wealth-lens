// Serveur MCP — écriture sécurisée (opt-in par double verrou : env × Réglages UI),
// clés Bearer scopées (pdm_<prefix>_<secret>, SHA-256 + timingSafeEqual),
// rate-limiting en mémoire et journal d'audit SQLite (limité aux 1 000 dernières entrées).
//
// Par défaut (MCP_WRITE_ENABLED !== 'true' ou MCP_WRITE_SCOPES vide), aucun scope
// d'écriture n'est actif et aucun outil d'écriture n'est exposé.

import crypto from 'node:crypto';

import { canSwap, ledger, MOVEMENT_TYPES, positionKey } from './patrimoine-ledger.js';
import { ASSET_CLASSES, canBePrecaution, isValueClass, parisDate, planEntryDate, targetsAt } from './patrimoine-model.js';
import { toggleTodo } from './patrimoine-todos.js';
import { normalizeCategoryName } from './budget-model.js';
import { ToolError } from './patrimoine-mcp-calc.js';
import { LEGACY_TOOL_NAMES } from './mcp-tool-names.js';

export const WRITE_SCOPES = ['budget:write', 'suivi:write', 'portefeuille:write', 'sync:trigger'];

export const SCOPE_LABELS = {
  'budget:write': 'Budget (categories, rules, manual transactions, envelopes, subscriptions)',
  'suivi:write': 'Tracking (tasks and notes)',
  'portefeuille:write': 'Portfolio (add transactions, manual positions, profile, monthly snapshot — no deletions)',
  'sync:trigger': 'Sync triggers (Open Banking PSD2 & market quotes)',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mcp_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS mcp_keys_person ON mcp_keys(person, created_at DESC);

CREATE TABLE IF NOT EXISTS mcp_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  person TEXT NOT NULL,
  tool TEXT NOT NULL,
  scope TEXT NOT NULL,
  actor TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL,
  summary TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS mcp_audit_person ON mcp_audit_log(person, ts DESC);

CREATE TABLE IF NOT EXISTS mcp_idempotency (
  person TEXT NOT NULL,
  tool TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (person, tool, idem_key)
);
`;

const TOKEN_RE = /^(?:wlm|pdm)_([a-f0-9]{8})_([a-f0-9]{32})$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;
const sha256Hex = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Lit la configuration d'écriture MCP dans les variables d'environnement (désactivée par défaut). */
export function mcpWriteConfigFromEnv(env = process.env) {
  const rawEnabled = String(env.MCP_WRITE_ENABLED || '').trim().toLowerCase() === 'true';
  const rawScopes = String(env.MCP_WRITE_SCOPES || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => WRITE_SCOPES.includes(s));
  const scopes = rawEnabled ? [...new Set(rawScopes)] : [];
  const rawRate = Number(env.MCP_WRITE_RATE_LIMIT);
  const writeLimit = Number.isFinite(rawRate) && rawRate > 0 ? Math.min(600, Math.max(10, Math.round(rawRate))) : 60;
  return { enabled: rawEnabled && scopes.length > 0, rawEnabled, scopes, writeLimit };
}

/** Ouvre le store MCP (clés Bearer, audit, idempotence, rate-limit) sur la base SQLite partagée. */
export function openMcpStore(store, { config = mcpWriteConfigFromEnv(), now = () => Date.now() } = {}) {
  const { db } = store;
  db.exec(SCHEMA);
  // Tools were renamed from French to English: carry idempotency keys and audit entries over so
  // a retried call is still deduplicated and the audit log reads consistently.
  const renameIdem = db.prepare('UPDATE OR IGNORE mcp_idempotency SET tool = ? WHERE tool = ?');
  const renameAudit = db.prepare('UPDATE mcp_audit_log SET tool = ? WHERE tool = ?');
  for (const [legacy, current] of Object.entries(LEGACY_TOOL_NAMES)) {
    renameIdem.run(current, legacy);
    renameAudit.run(current, legacy);
  }

  const checkPerson = (id) => {
    store.read(id);
    return id;
  };

  // Rate-limiter glissant sur 1 heure, en mémoire par (person, bucket).
  const buckets = new Map();
  const LIMITS = { write: config.writeLimit || 60, bank_sync: 2, quotes: 6 };
  function checkRateLimit(person, bucket) {
    const limit = LIMITS[bucket] || 60;
    const key = `${person}|${bucket}`;
    const cutoff = now() - 3_600_000;
    const hits = (buckets.get(key) || []).filter((t) => t > cutoff);
    if (hits.length >= limit) {
      throw new ToolError(`Limite de fréquence atteinte (${limit} appels/heure pour ${bucket}). Réessayez plus tard.`);
    }
    hits.push(now());
    buckets.set(key, hits);
  }

  // ------------------------------------------------------------------ clés Bearer pdm_…

  function createKey(person, { name, scopes = [], expiresInDays = null } = {}) {
    checkPerson(person);
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Nom de clé MCP manquant.');
    const allowed = [...new Set(['read', ...(Array.isArray(scopes) ? scopes.filter((s) => WRITE_SCOPES.includes(s)) : [])])];
    const prefix = crypto.randomBytes(4).toString('hex');
    const secret = crypto.randomBytes(16).toString('hex');
    const token = `pdm_${prefix}_${secret}`;
    const hash = sha256Hex(token);
    const createdAt = new Date(now()).toISOString();
    let expiresAt = null;
    if (expiresInDays !== null && expiresInDays !== undefined && expiresInDays !== '') {
      const days = Number(expiresInDays);
      if (!Number.isFinite(days) || days < 1 || days > 3650) throw new Error('Durée de validité invalide (1 à 3650 jours).');
      expiresAt = new Date(now() + days * 86_400_000).toISOString();
    }
    const res = db.prepare('INSERT INTO mcp_keys (person, name, prefix, token_hash, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(person, cleanName, prefix, hash, JSON.stringify(allowed), createdAt, expiresAt);
    return {
      id: Number(res.lastInsertRowid),
      person,
      name: cleanName,
      prefix,
      scopes: allowed,
      createdAt,
      expiresAt,
      token, // Renvoyé UNE seule fois à la création.
    };
  }

  function listKeys(person) {
    checkPerson(person);
    return db.prepare('SELECT id, person, name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at FROM mcp_keys WHERE person = ? ORDER BY id DESC')
      .all(person)
      .map((r) => ({
        id: r.id,
        person: r.person,
        name: r.name,
        prefix: r.prefix,
        scopes: JSON.parse(r.scopes || '["read"]'),
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at ?? null,
        expiresAt: r.expires_at ?? null,
        revokedAt: r.revoked_at ?? null,
        active: !r.revoked_at && (!r.expires_at || r.expires_at > new Date(now()).toISOString()),
      }));
  }

  function revokeKey(person, id) {
    checkPerson(person);
    const row = db.prepare('SELECT id FROM mcp_keys WHERE person = ? AND id = ?').get(person, Number(id));
    if (!row) throw new Error('Clé MCP introuvable.');
    const ts = new Date(now()).toISOString();
    db.prepare('UPDATE mcp_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE person = ? AND id = ?').run(ts, person, row.id);
    return { revoked: row.id };
  }

  /** Revoke the keys of every profile (password change). */
  function revokeAll() {
    db.prepare('UPDATE mcp_keys SET revoked_at = ? WHERE revoked_at IS NULL').run(new Date(now()).toISOString());
  }

  const lastTouch = new Map();
  function verifyKey(token) {
    const m = TOKEN_RE.exec(String(token || '').trim());
    if (!m) return null;
    const prefix = m[1];
    const hashBuf = Buffer.from(sha256Hex(m[0]), 'hex');
    const candidates = db.prepare('SELECT * FROM mcp_keys WHERE prefix = ?').all(prefix);
    const nowIso = new Date(now()).toISOString();
    for (const row of candidates) {
      const storedBuf = Buffer.from(String(row.token_hash || ''), 'hex');
      if (storedBuf.length !== hashBuf.length || !crypto.timingSafeEqual(hashBuf, storedBuf)) continue;
      if (row.revoked_at) return null;
      if (row.expires_at && row.expires_at <= nowIso) return null;
      // Mise à jour last_used_at throttled à 1×/minute.
      if (!lastTouch.has(row.id) || now() - lastTouch.get(row.id) > 60_000) {
        lastTouch.set(row.id, now());
        try {
          db.prepare('UPDATE mcp_keys SET last_used_at = ? WHERE id = ?').run(nowIso, row.id);
        } catch {}
      }
      return {
        id: row.id,
        person: row.person,
        name: row.name,
        prefix: row.prefix,
        scopes: JSON.parse(row.scopes || '["read"]'),
      };
    }
    return null;
  }

  // ------------------------------------------------------------------ audit & idempotence

  function logAudit({ person, tool, scope, actor, dryRun = false, ok, summary = null, error = null }) {
    const ts = new Date(now()).toISOString();
    db.prepare('INSERT INTO mcp_audit_log (ts, person, tool, scope, actor, dry_run, ok, summary, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ts, person, tool, scope, String(actor || 'local').slice(0, 80), dryRun ? 1 : 0, ok ? 1 : 0, summary ? String(summary).slice(0, 240) : null, error ? String(error).slice(0, 240) : null);
    // Conservation des 1 000 entrées les plus récentes par patrimoine.
    db.prepare(`DELETE FROM mcp_audit_log WHERE person = ? AND id NOT IN (SELECT id FROM mcp_audit_log WHERE person = ? ORDER BY id DESC LIMIT 1000)`)
      .run(person, person);
  }

  function listAudit(person, { limit = 50 } = {}) {
    checkPerson(person);
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    return db.prepare('SELECT id, ts, tool, scope, actor, dry_run, ok, summary, error FROM mcp_audit_log WHERE person = ? ORDER BY id DESC LIMIT ?')
      .all(person, lim)
      .map((r) => ({
        id: r.id,
        ts: r.ts,
        tool: r.tool,
        scope: r.scope,
        actor: r.actor,
        dryRun: !!r.dry_run,
        ok: !!r.ok,
        summary: r.summary,
        error: r.error,
      }));
  }

  function getIdempotent(person, tool, key) {
    const row = db.prepare('SELECT result_json FROM mcp_idempotency WHERE person = ? AND tool = ? AND idem_key = ?').get(person, tool, key);
    return row ? JSON.parse(row.result_json) : null;
  }

  function saveIdempotent(person, tool, key, result) {
    db.prepare('INSERT OR REPLACE INTO mcp_idempotency (person, tool, idem_key, result_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(person, tool, key, JSON.stringify(result), new Date(now()).toISOString());
  }

  // ------------------------------------------------------------------ résolution des scopes (double verrou)

  function effectiveScopes(person, keyAuth = null) {
    if (!config.enabled) return new Set();
    const uiMap = store.read(person).settings?.mcp?.writeScopes || {};
    const out = new Set();
    for (const s of config.scopes) {
      if (uiMap[s] !== true) continue;
      if (keyAuth && !keyAuth.scopes.includes(s)) continue;
      out.add(s);
    }
    return out;
  }

  function unionEffectiveScopes(peopleIds, keyAuth = null) {
    const union = new Set();
    for (const pid of peopleIds) {
      if (keyAuth && keyAuth.person !== pid) continue;
      for (const s of effectiveScopes(pid, keyAuth)) union.add(s);
    }
    return union;
  }

  function status(person) {
    const d = store.read(person);
    const uiScopes = d.settings?.mcp?.writeScopes || {};
    return {
      serverEnabled: config.enabled,
      serverScopes: config.scopes,
      scopeLabels: SCOPE_LABELS,
      uiScopes,
      effectiveScopes: [...effectiveScopes(person)],
      keys: listKeys(person),
      audit: listAudit(person, { limit: 30 }),
    };
  }

  return {
    config,
    createKey,
    listKeys,
    revokeKey,
    revokeAll,
    verifyKey,
    logAudit,
    listAudit,
    getIdempotent,
    saveIdempotent,
    checkRateLimit,
    effectiveScopes,
    unionEffectiveScopes,
    status,
  };
}

// ------------------------------------------------------------------ définitions des outils d'écriture

const WRITE_TOOL_META = [
  { name: 'categorize_transactions', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'update_transactions', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'create_budget_rule', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'manage_budget_rule', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'manage_budget_category', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'create_manual_transaction', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'manage_budget_envelope', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'manage_subscription', scope: 'budget:write', bucket: 'write', idempotent: true },
  { name: 'manage_task', scope: 'suivi:write', bucket: 'write', idempotent: false },
  { name: 'manage_note', scope: 'suivi:write', bucket: 'write', idempotent: false },
  { name: 'add_movement', scope: 'portefeuille:write', bucket: 'write', idempotent: true },
  { name: 'mark_crypto_swaps', scope: 'portefeuille:write', bucket: 'write', idempotent: true },
  { name: 'update_position', scope: 'portefeuille:write', bucket: 'write', idempotent: true },
  { name: 'update_profile', scope: 'portefeuille:write', bucket: 'write', idempotent: true },
  { name: 'record_monthly_statement', scope: 'portefeuille:write', bucket: 'write', idempotent: true },
  { name: 'plan_target_change', scope: 'portefeuille:write', bucket: 'write', idempotent: false },
  { name: 'sync_banks', scope: 'sync:trigger', bucket: 'bank_sync', idempotent: true },
  { name: 'refresh_quotes', scope: 'sync:trigger', bucket: 'quotes', idempotent: true },
];

export const WRITE_TOOL_BY_NAME = new Map(WRITE_TOOL_META.map((m) => [m.name, m]));

export function writeToolDefinitions(people, allowedScopes) {
  if (!allowedScopes || !allowedScopes.size) return [];
  const person = {
    type: 'string',
    enum: people.map((p) => p.id),
    default: people[0]?.id,
    description: `Patrimoine cible (${people.map((p) => `${p.id} = ${p.name}`).join(', ')}).`,
  };
  const obj = (properties = {}, required = []) => ({ type: 'object', properties: { personne: person, ...properties }, required, additionalProperties: false });

  const defs = [
    {
      name: 'categorize_transactions',
      scope: 'budget:write',
      title: 'Catégoriser un lot d’opérations budget',
      description: 'Assigne une même catégorie feuille (slug, nom ou id — voir get_budget_categories) — et facultativement un même libellé marchand propre ou une note — à une liste d’opérations existantes (jusqu’à 200). Pour des modifications différentes par opération (renommages variés, exclusion, effacement de catégorie), utiliser update_transactions. Pour automatiser aussi les futures transactions similaires, utiliser create_budget_rule. Respecte les verrous manuels sauf forcer_manuel=true. Utiliser dry_run=true pour prévisualiser.',
      inputSchema: obj({
        ids: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 200, description: 'Identifiants des opérations à catégoriser.' },
        categorie: { type: 'string', description: 'Slug (ex. courses, restaurants, loyer — voir get_budget_categories), nom ou identifiant numérique d’une catégorie feuille.' },
        libelle: { type: 'string', description: 'Nouveau libellé marchand propre à appliquer au lot (facultatif ; ne touche pas les libellés bruts bancaires).' },
        note: { type: 'string', description: 'Note facultative à appliquer au lot.' },
        forcer_manuel: { type: 'boolean', default: false, description: 'Autorise à écraser une catégorie ou un libellé déjà posé manuellement.' },
        verrouiller: { type: 'boolean', default: false, description: 'Si true, verrouille la catégorie/le libellé comme manuel (protégé des futures règles auto).' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise sans écrire en base ni consommer le quota.' },
      }, ['ids', 'categorie']),
    },
    {
      name: 'update_transactions',
      scope: 'budget:write',
      title: 'Modifier / renommer / exclure des opérations en lot',
      description: 'Modifie jusqu’à 200 opérations en un seul appel (modifications hétérogènes par identifiant) : renommer le libellé marchand (libelle), changer ou effacer la catégorie (categorie, ou "" pour remettre À trier), ajouter/effacer une note, exclure/ré-inclure du budget (exclu), et (uniquement pour les opérations manuelles) corriger date ou montant. Respecte les verrous manuels sauf forcer_manuel=true. Pour que le renommage ou la catégorie s’applique aussi aux futures transactions similaires, créer une règle avec create_budget_rule.',
      inputSchema: obj({
        modifications: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          description: 'Liste des opérations à mettre à jour (1 à 200 par appel).',
          items: {
            type: 'object',
            properties: {
              id: { type: 'integer', description: 'Identifiant de l’opération.' },
              libelle: { type: 'string', description: 'Nouveau nom marchand affiché (facultatif ; conserve counterparty/description bruts).' },
              categorie: { type: ['string', 'null'], description: 'Slug, nom ou id de catégorie feuille ; "" ou null pour remettre À trier.' },
              note: { type: ['string', 'null'], description: 'Note libre ("" ou null pour effacer).' },
              exclu: { type: 'boolean', description: 'true pour exclure l’opération du budget, false pour la ré-inclure.' },
              date: { type: 'string', description: 'Date AAAA-MM-JJ (uniquement pour les opérations manuelles).' },
              montant: { type: 'number', description: 'Montant en euros (uniquement pour les opérations manuelles).' },
            },
            required: ['id'],
            additionalProperties: false,
          },
        },
        forcer_manuel: { type: 'boolean', default: false, description: 'Autorise à écraser une catégorie ou un libellé verrouillé manuellement.' },
        verrouiller: { type: 'boolean', default: false, description: 'Si true, verrouille les catégories/libellés modifiés comme manuels.' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise avant/après sans écrire ni consommer le quota.' },
      }, ['modifications']),
    },
    {
      name: 'create_budget_rule',
      scope: 'budget:write',
      title: 'Créer une règle persistante (catégorie + renommage + abonnement)',
      description: 'Crée (ou met à jour si identique) une règle automatique persistante sur libellé/marchand : appliquée aux opérations existantes non verrouillées manuellement ET conservée pour classer et renommer automatiquement toutes les futures transactions similaires. Supporte renommer_en (libellé propre), abonnement/cadence (déclaration d’abonnement récurrent), montant_min/montant_max (pour distinguer un abonnement d’un achat) et priorite. Autorise le classement de crédits dans une catégorie de dépenses (ex. Jeux d’argent). Utiliser dry_run=true pour vérifier l’aperçu sans faux positif.',
      inputSchema: obj({
        motif: { type: 'string', description: 'Mot-clé ou mots séparés par des espaces (insensible à la casse/accents).' },
        mode: { type: 'string', enum: ['keyword', 'keywords_all', 'keywords_any', 'counterparty'], default: 'keywords_all' },
        direction: { type: 'string', enum: ['debit', 'credit'], description: 'Restreint aux dépenses (debit) ou revenus (credit). Omis = les deux sens.' },
        categorie: { type: 'string', description: 'Slug, id, chemin « Parent > Enfant », ou nom non ambigu d’une catégorie feuille (voir get_budget_categories).' },
        renommer_en: { type: 'string', description: 'Libellé marchand propre appliqué aux opérations existantes et futures qui matchent (ex. "Free Mobile", "Spotify", "Loyer"). Facultatif.' },
        abonnement: { type: 'boolean', default: false, description: 'Si true, crée/confirme automatiquement l’abonnement récurrent correspondant et rattache les opérations matchées.' },
        cadence: { type: 'string', enum: ['weekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'annual'], default: 'monthly', description: 'Cadence de l’abonnement si abonnement=true (défaut monthly).' },
        montant_min: { type: 'number', minimum: 0, description: 'Montant absolu minimum en euros (facultatif).' },
        montant_max: { type: 'number', minimum: 0, description: 'Montant absolu maximum en euros (facultatif).' },
        priorite: { type: 'integer', default: 0, description: 'Priorité d’évaluation (plus grand = évalué en premier ; défaut 0).' },
        appliquer: { type: 'boolean', default: true, description: 'Rétro-applique immédiatement sur les opérations existantes non verrouillées.' },
        forcer_manuel: { type: 'boolean', default: false, description: 'Si true, rétro-applique aussi sur les opérations verrouillées manuellement.' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise les correspondances sans enregistrer la règle.' },
      }, ['motif', 'categorie']),
    },
    {
      name: 'manage_budget_rule',
      scope: 'budget:write',
      title: 'Modifier, supprimer ou réappliquer des règles budget',
      description: 'Modifie ou supprime une règle existante (par id, voir get_budget_categories), ou réapplique une règle / tout le moteur de règles (et rafraîchit la détection d’abonnements). Utiliser dry_run=true pour prévisualiser.',
      inputSchema: obj({
        action: { type: 'string', enum: ['modifier', 'supprimer', 'reappliquer'] },
        id: { type: 'integer', description: 'Identifiant de la règle (requis pour modifier et supprimer ; facultatif pour reappliquer : omis = réapplique toutes les règles).' },
        motif: { type: 'string', description: 'Nouveau motif (si modifier).' },
        mode: { type: 'string', enum: ['keyword', 'keywords_all', 'keywords_any', 'counterparty'], description: 'Nouveau mode (si modifier).' },
        direction: { type: ['string', 'null'], enum: ['debit', 'credit', null], description: 'Nouveau sens ou null pour tous (si modifier).' },
        categorie: { type: 'string', description: 'Nouvelle catégorie feuille : slug, id, chemin « Parent > Enfant » ou nom non ambigu (si modifier).' },
        renommer_en: { type: ['string', 'null'], description: 'Nouveau libellé de renommage, ou "" / null pour le retirer (si modifier).' },
        abonnement: { type: 'boolean', description: 'Active ou retire le statut d’abonnement récurrent sur la règle (si modifier).' },
        cadence: { type: ['string', 'null'], enum: ['weekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'annual', null], description: 'Nouvelle cadence d’abonnement (si modifier avec abonnement=true).' },
        montant_min: { type: ['number', 'null'], description: 'Nouveau montant min ou null pour retirer (si modifier).' },
        montant_max: { type: ['number', 'null'], description: 'Nouveau montant max ou null pour retirer (si modifier).' },
        priorite: { type: 'integer', description: 'Nouvelle priorité (si modifier).' },
        appliquer: { type: 'boolean', default: true, description: 'Pour modifier : rétro-applique immédiatement la règle modifiée.' },
        forcer_toutes_auto: { type: 'boolean', default: false, description: 'Pour reappliquer (global) : réévalue aussi les opérations déjà classées automatiquement (enseignes / anciennes règles), sans toucher aux verrous manuels.' },
        forcer_manuel: { type: 'boolean', default: false, description: 'Écrase aussi les verrous manuels lors de l’application.' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise sans écrire en base.' },
      }, ['action']),
    },
    {
      name: 'manage_budget_category',
      scope: 'budget:write',
      title: 'Créer, modifier ou archiver une catégorie budget',
      description: 'Crée une nouvelle catégorie ou sous-catégorie (2 niveaux max, sous-catégories homonymes autorisées sous parents distincts avec slug unique généré automatiquement), modifie son nom/couleur/statut essentiel/parent, ou l’archive/restaure (sans suppression destructrice, l’historique reste intact).',
      inputSchema: obj({
        action: { type: 'string', enum: ['creer', 'modifier', 'archiver', 'restaurer'] },
        categorie: { type: 'string', description: 'Catégorie cible (slug, id, chemin « Parent > Enfant » ou nom non ambigu) — requis pour modifier, archiver et restaurer.' },
        nom: { type: 'string', description: 'Nom de la catégorie (requis pour creer ; facultatif pour modifier).' },
        slug: { type: 'string', description: 'Slug personnalisé facultatif (généré automatiquement si omis).' },
        type: { type: 'string', enum: ['expense', 'income', 'transfer'], description: 'Nature de la catégorie (requis pour creer ; hérité du parent si fourni).' },
        parent: { type: ['string', 'null'], description: 'Slug, nom ou id de la catégorie parente (facultatif ; null pour racine).' },
        essentielle: { type: 'boolean', description: 'Dépense essentielle (facultatif, dépenses uniquement).' },
        couleur: { type: 'string', description: 'Couleur hexadécimale ex. #ea580c (facultatif).' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise sans écrire en base.' },
      }, ['action']),
    },
    {
      name: 'create_manual_transaction',
      scope: 'budget:write',
      title: 'Créer une opération budgétaire manuelle',
      description: 'Ajoute une opération manuelle (espèces, compte hors DSP2). cle_idempotence obligatoire pour éviter les doublons.',
      inputSchema: obj({
        date: { type: 'string', description: 'Date AAAA-MM-JJ.' },
        montant: { type: 'number', description: 'Montant en euros (négatif pour dépense, positif pour revenu).' },
        libelle: { type: 'string', description: 'Nom du marchand ou libellé.' },
        compte_id: { type: 'integer', description: 'Identifiant d’un compte manuel (facultatif).' },
        categorie: { type: 'string', description: 'Slug ou id de catégorie feuille (facultatif).' },
        note: { type: 'string', description: 'Note facultative.' },
        cle_idempotence: { type: 'string', description: 'Clé unique pour garantir l’absence de doublon en cas de relance.' },
      }, ['date', 'montant', 'libelle', 'cle_idempotence']),
    },
    {
      name: 'manage_budget_envelope',
      scope: 'budget:write',
      title: 'Gérer une enveloppe budgétaire',
      description: 'Définit ou supprime le plafond mensuel d’une catégorie de dépenses (refuse tout chevauchement parent/enfant).',
      inputSchema: obj({
        action: { type: 'string', enum: ['definir', 'supprimer'] },
        categorie: { type: 'string', description: 'Slug ou id de la catégorie de dépenses.' },
        montant: { type: 'number', description: 'Plafond en euros par cycle (requis si action=definir).' },
      }, ['action', 'categorie']),
    },
    {
      name: 'manage_subscription',
      scope: 'budget:write',
      title: 'Gérer un abonnement récurrent',
      description: 'Confirme, ignore, acquitte une hausse de prix, ou crée manuellement un abonnement récurrent.',
      inputSchema: obj({
        action: { type: 'string', enum: ['confirmer', 'ignorer', 'acquitter_hausse', 'creer'] },
        id: { type: 'integer', description: 'Identifiant de la série (requis hors creer).' },
        libelle: { type: 'string', description: 'Nom de l’abonnement (si creer).' },
        montant: { type: 'number', description: 'Montant positif en euros (si creer).' },
        cadence: { type: 'string', enum: ['weekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'annual'], default: 'monthly' },
        direction: { type: 'string', enum: ['expense', 'income'], default: 'expense' },
        prochaine_echeance: { type: 'string', description: 'Date AAAA-MM-JJ (si creer).' },
        categorie: { type: 'string', description: 'Slug ou id de catégorie feuille (facultatif).' },
      }, ['action']),
    },
    {
      name: 'manage_task',
      scope: 'suivi:write',
      title: 'Gérer les tâches de suivi',
      description: 'Ajoute, termine, rouvre ou modifie une tâche de l’onglet Conseils (sans suppression). Une tâche annuelle (repetition = annuelle, échéance obligatoire) recrée son occurrence de l’année suivante quand on la termine ; rouvrir l’occurrence faite retire celle-ci.',
      inputSchema: obj({
        action: { type: 'string', enum: ['ajouter', 'terminer', 'rouvrir', 'modifier'] },
        texte: { type: 'string', description: 'Intitulé de la tâche.' },
        index: { type: 'integer', minimum: 0, description: 'Index 0-based dans la liste (pour terminer, rouvrir, modifier).' },
        montant: { type: 'number', description: 'Montant associé en euros (facultatif).' },
        echeance: { type: 'string', description: 'Date d’échéance AAAA-MM-JJ (facultatif, obligatoire pour une tâche annuelle).' },
        repetition: { type: 'string', enum: ['aucune', 'annuelle'], description: 'Répéter la tâche chaque année à la même date (facultatif).' },
      }, ['action']),
    },
    {
      name: 'manage_note',
      scope: 'suivi:write',
      title: 'Gérer les notes de conseils',
      description: 'Ajoute ou modifie une note dans l’onglet Conseils (sans suppression).',
      inputSchema: obj({
        action: { type: 'string', enum: ['ajouter', 'modifier'] },
        titre: { type: 'string' },
        texte: { type: 'string' },
        index: { type: 'integer', minimum: 0, description: 'Index 0-based (requis si modifier).' },
      }, ['action', 'titre', 'texte']),
    },
    {
      name: 'add_movement',
      scope: 'portefeuille:write',
      title: 'Ajouter un mouvement au portefeuille',
      description: 'Enregistre un nouveau mouvement (achat, vente, versement, dividende…) et recalcule atomiquement la quantité de la position. Aucune suppression possible. cle_idempotence obligatoire.',
      inputSchema: obj({
        date: { type: 'string', description: 'Date AAAA-MM-JJ.' },
        type: { type: 'string', enum: Object.keys(MOVEMENT_TYPES) },
        enveloppe: { type: 'string', description: 'Enveloppe (ex. PEA, CTO, Assurance-vie).' },
        support: { type: 'string', description: 'Nom du support (pour achat, vente, dividende, depart).' },
        isin: { type: 'string', description: 'ISIN facultatif.' },
        quantite: { type: 'number', description: 'Nombre de parts/unités.' },
        prix: { type: 'number', description: 'Prix unitaire en euros (0 pour une récompense de staking, type reinvesti : le PRU baisse).' },
        montant: { type: 'number', description: 'Montant en euros (versement, retrait, dividende, frais).' },
        frais: { type: 'number', description: 'Frais de courtage en euros.' },
        note: { type: 'string' },
        echange_crypto: { type: 'boolean', default: false, description: 'Vente d’une crypto contre un stablecoin ou une autre crypto, sans retour en euros : gain non imposable, reporté.' },
        classe: { type: 'string', enum: ASSET_CLASSES, description: 'Classe d’actifs si nouveau support.' },
        cle_idempotence: { type: 'string', description: 'Clé unique anti-doublon.' },
        dry_run: { type: 'boolean', default: false },
      }, ['date', 'type', 'enveloppe', 'cle_idempotence']),
    },
    {
      name: 'mark_crypto_swaps',
      scope: 'portefeuille:write',
      title: 'Marquer des ventes crypto comme échanges',
      description: 'Marque des ventes crypto déjà au journal comme échanges (passage en stablecoin ou dans une autre crypto, sans retour en euros) : leur gain n’est plus une plus-value réalisée imposable, il est reporté jusqu’à la conversion en euros. echange=false les remet en ventes en euros. Quantités, montants et notes ne changent pas. Tout ou rien : une vente introuvable ou ambiguë annule le lot.',
      inputSchema: obj({
        enveloppe: { type: 'string', description: 'Enveloppe exacte des ventes.' },
        ventes: {
          type: 'array', minItems: 1, maxItems: 200, description: 'Ventes à marquer (voir get_movements, type=vente).',
          items: {
            type: 'object', additionalProperties: false, required: ['date', 'support'],
            properties: {
              date: { type: 'string', description: 'Date AAAA-MM-JJ.' },
              support: { type: 'string', description: 'Nom exact du support.' },
              quantite: { type: 'number', description: 'Quantité vendue, pour départager deux ventes du même jour.' },
            },
          },
        },
        echange: { type: 'boolean', default: true, description: 'true = échange non imposable, false = vente en euros.' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise sans écrire.' },
      }, ['enveloppe', 'ventes']),
    },
    {
      name: 'update_position',
      scope: 'portefeuille:write',
      title: 'Mettre à jour une position existante',
      description: 'Met à jour valeur (refusé si ligne synchronisée par banque), prix manuel, poche, portefeuille, épargne de précaution ou commentaire d’une ligne existante. Aucune suppression.',
      inputSchema: obj({
        enveloppe: { type: 'string', description: 'Enveloppe exacte de la ligne.' },
        support: { type: 'string', description: 'Nom exact du support.' },
        valeur: { type: 'number', description: 'Nouvelle valeur en euros (uniquement pour liquidités/fonds euros non synchronisés par banque).' },
        prix: { type: 'number', description: 'Nouveau prix manuel (SCPI/immobilier).' },
        poche: { type: 'string' },
        portefeuille: { type: 'string', enum: ['invest', 'securite', 'projet'] },
        epargne_precaution: { type: 'boolean', description: 'Compter ce compte (liquidités ou fonds euros hors long terme) dans l’épargne de précaution, donc dans le matelas de sécurité.' },
        commentaire: { type: 'string' },
      }, ['enveloppe', 'support']),
    },
    {
      name: 'plan_target_change',
      scope: 'portefeuille:write',
      title: 'Programmer un changement de cible',
      description: 'Programme un changement de la cible d’allocation (onglet Allocation, « Cibles dans le temps ») : à une date, ou à un âge (calculé depuis la date de naissance du profil), les lignes données prennent une nouvelle part visée et une nouvelle fourchette. Le jour venu, la cible bascule toute seule et une alerte dit quoi acheter ou vendre ; d’ici là, la projection et le Monte Carlo en tiennent compte. Donner les lignes à changer avec leurs valeurs finales (une part libérée doit être reportée sur une autre ligne pour garder 100 %). Aucune suppression (à faire dans l’app). Utiliser dry_run=true pour voir la date et la cible obtenues.',
      inputSchema: obj({
        action: { type: 'string', enum: ['ajouter', 'modifier'] },
        index: { type: 'integer', minimum: 0, description: 'Index 0-based du changement (requis si modifier), voir get_target_allocation › changementsProgrammes.' },
        date: { type: 'string', description: 'Date d’effet AAAA-MM-JJ (ou bien age).' },
        age: { type: 'number', description: 'Âge d’effet en années (ou bien date) ; demande la date de naissance du profil.' },
        changements: {
          type: 'array',
          description: 'Lignes de la cible à changer, avec leurs nouvelles valeurs.',
          items: {
            type: 'object',
            properties: {
              niveau: { type: 'string', enum: ['class', 'pocket', 'bond'], description: 'class = classe d’actifs, pocket = poche actions, bond = poche obligations.' },
              nom: { type: 'string', description: 'Nom exact de la ligne de la cible (voir get_target_allocation).' },
              cible: { type: 'number', minimum: 0, maximum: 100, description: 'Nouvelle part visée (%).' },
              min: { type: ['number', 'null'], minimum: 0, maximum: 100, description: 'Alerte sous (%), null = aucune.' },
              max: { type: ['number', 'null'], minimum: 0, maximum: 100, description: 'Alerte au-dessus de (%), null = aucune.' },
            },
            required: ['niveau', 'nom', 'cible'],
            additionalProperties: false,
          },
        },
        note: { type: 'string', description: 'Note affichée avec le changement (facultatif).' },
        dry_run: { type: 'boolean', default: false, description: 'Prévisualise sans écrire.' },
      }, ['action']),
    },
    {
      name: 'update_profile',
      scope: 'portefeuille:write',
      title: 'Mettre à jour le profil personnel et fiscal',
      description: 'Met à jour un ou plusieurs champs de settings.profile (TMI, revenus nets, taux PAS, matelas cible, dépenses essentielles manuelles, foyer, profil de risque).',
      inputSchema: obj({
        profil: {
          type: 'object',
          properties: {
            birthDate: { type: ['string', 'null'] },
            household: { type: ['string', 'null'], enum: ['single', 'couple', null] },
            taxParts: { type: ['number', 'null'] },
            dependents: { type: ['integer', 'null'] },
            tmi: { type: ['integer', 'null'], enum: [0, 11, 30, 41, 45, null] },
            annualGrossIncome: { type: ['number', 'null'] },
            monthlyNetBeforeTax: { type: ['number', 'null'] },
            withholdingRatePct: { type: ['number', 'null'] },
            retirementAge: { type: ['integer', 'null'] },
            riskProfile: { type: ['string', 'null'], enum: ['prudent', 'equilibre', 'dynamique', 'offensif', null] },
            safetyNetMonths: { type: ['number', 'null'] },
            safetyNetBasis: { type: ['string', 'null'], enum: ['all', 'essential', 'manual', null], description: 'Dépenses comparées au matelas de sécurité : all = toutes celles du budget (hors épargne et investissement), essential = catégories essentielles, manual = monthlyEssentialOverride.' },
            safetyNetAverage: { type: ['integer', 'null'], enum: [3, 6, 12, null], description: 'Nombre de mois complets de la moyenne.' },
            monthlyEssentialOverride: { type: ['number', 'null'] },
          },
          additionalProperties: false,
        },
      }, ['profil']),
    },
    {
      name: 'record_monthly_statement',
      scope: 'portefeuille:write',
      title: 'Enregistrer un relevé mensuel',
      description: 'Enregistre ou met à jour le relevé mensuel (snapshot) pour un mois AAAA-MM (mois courant par défaut).',
      inputSchema: obj({
        mois: { type: 'string', description: 'Mois AAAA-MM (facultatif, mois en cours par défaut).' },
      }),
    },
    {
      name: 'sync_banks',
      scope: 'sync:trigger',
      title: 'Synchroniser les comptes bancaires DSP2',
      description: 'Déclenche une lecture des soldes et transactions bancaires via Enable Banking (limité à 2 appels/heure).',
      inputSchema: obj({
        lien_id: { type: 'integer', description: 'Identifiant d’une banque spécifique (facultatif, toutes sinon).' },
      }),
    },
    {
      name: 'refresh_quotes',
      scope: 'sync:trigger',
      title: 'Rafraîchir les cours des actifs cotés',
      description: 'Met à jour les cours des positions cotées (Yahoo Finance / CoinGecko), limité à 6 appels/heure.',
      inputSchema: obj({
        forcer: { type: 'boolean', default: false, description: 'Ignore le cache de 10 minutes si true.' },
      }),
    },
  ];

  return defs
    .filter((d) => allowedScopes.has(d.scope))
    .map(({ scope, ...rest }) => {
      const meta = WRITE_TOOL_BY_NAME.get(rest.name);
      return {
        ...rest,
        annotations: {
          title: rest.title,
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: !!meta?.idempotent,
          openWorldHint: scope === 'sync:trigger',
        },
      };
    });
}

// ------------------------------------------------------------------ exécution des outils d'écriture

function resolveCategory(budgetStore, person, ref, { requireLeaf = true, includeArchived = false } = {}) {
  const s = String(ref ?? '').trim();
  if (!s) throw new ToolError('Catégorie manquante.');
  const all = budgetStore.listCategories(person, { includeArchived });
  const allWithArch = includeArchived ? all : budgetStore.listCategories(person, { includeArchived: true });
  const byId = new Map(allWithArch.map((c) => [c.id, c]));
  const active = all.filter((c) => !c.archived);

  const describe = (c) => {
    const p = c.parentId ? byId.get(c.parentId) : null;
    const path = p ? `${p.name} > ${c.name}` : c.name;
    return c.slug ? `${c.slug} (${path})` : `#${c.id} (${path})`;
  };

  let cat = null;
  if (/^\d+$/.test(s)) {
    cat = all.find((c) => c.id === Number(s)) || null;
  }

  // Chemin explicite « Parent > Enfant » ou « Parent › Enfant ».
  if (!cat) {
    const pathMatch = /^(.+?)\s*[>›]\s*(.+)$/.exec(s);
    if (pathMatch) {
      const pRef = pathMatch[1].trim();
      const cRef = pathMatch[2].trim();
      const pLow = pRef.toLowerCase();
      const pNorm = normalizeCategoryName(pRef);
      const cLow = cRef.toLowerCase();
      const cNorm = normalizeCategoryName(cRef);
      const matchParents = (list) => list.filter((c) => !c.parentId && (c.slug === pLow || c.name.toLowerCase() === pLow || (pNorm && normalizeCategoryName(c.name) === pNorm)));
      let parents = matchParents(active);
      if (!parents.length && includeArchived) parents = matchParents(all);
      const parentIds = new Set(parents.map((p) => p.id));
      const matchChildren = (list) => list.filter((c) => parentIds.has(c.parentId) && (c.slug === cLow || c.name.toLowerCase() === cLow || (cNorm && normalizeCategoryName(c.name) === cNorm)));
      let hits = matchChildren(active);
      if (!hits.length && includeArchived) hits = matchChildren(all);
      if (hits.length > 1) {
        throw new ToolError(`Catégorie ambiguë : « ${s} » correspond à plusieurs catégories (${hits.map(describe).join(', ')}). Précisez le slug ou l’id.`);
      }
      if (hits.length === 1) cat = hits[0];
      else throw new ToolError(`Catégorie introuvable : « ${s} ».`);
    }
  }

  // Slug exact unique.
  if (!cat) {
    const low = s.toLowerCase();
    cat = active.find((c) => c.slug === low) || (includeArchived ? all.find((c) => c.slug === low) : null) || null;
  }

  // Nom exact ou normalisé : refuse toute ambiguïté (sous-catégories homonymes) en écriture.
  if (!cat) {
    const low = s.toLowerCase();
    const norm = normalizeCategoryName(s);
    const matchName = (list) => list.filter((c) => c.name.toLowerCase() === low || (norm && normalizeCategoryName(c.name) === norm));
    let hits = matchName(active);
    if (!hits.length && includeArchived) hits = matchName(all);
    if (hits.length > 1) {
      throw new ToolError(`Catégorie ambiguë : « ${s} » correspond à plusieurs catégories (${hits.map(describe).join(', ')}). Précisez le slug exact ou le chemin « Parent > Enfant ».`);
    }
    if (hits.length === 1) cat = hits[0];
  }

  if (!cat) throw new ToolError(`Catégorie introuvable : « ${s} ».`);
  if (requireLeaf && budgetStore.hasChildren(person, cat.id)) {
    throw new ToolError(`La catégorie « ${cat.name} » a des sous-catégories : précisez une sous-catégorie.`);
  }
  return cat;
}

/** Exécute un outil d'écriture avec contrôle du double verrou, rate-limit et audit systématique. */
export async function executeWriteTool(name, id, args, { store, mcpStore, getBudget, getBank, refreshQuotes, keyAuth = null }) {
  const meta = WRITE_TOOL_BY_NAME.get(name);
  if (!meta) throw new ToolError(`Outil inconnu : ${name}`);
  const actor = keyAuth ? `key:${keyAuth.prefix}(${keyAuth.name})` : 'local/access';
  const dryRun = !!args?.dry_run;

  const allowed = mcpStore.effectiveScopes(id, keyAuth);
  if (!allowed.has(meta.scope)) {
    const msg = !mcpStore.config.enabled
      ? 'Écriture MCP désactivée sur le serveur (MCP_WRITE_ENABLED).'
      : `Scope « ${meta.scope} » non autorisé pour le patrimoine « ${id} » (vérifiez MCP_WRITE_SCOPES, Réglages › Accès IA et la clé Bearer).`;
    mcpStore.logAudit({ person: id, tool: name, scope: meta.scope, actor, dryRun, ok: false, error: msg });
    throw new ToolError(msg);
  }

  let ok = false;
  let summary = '';
  let errMsg = null;

  try {
    if (!dryRun) mcpStore.checkRateLimit(id, meta.bucket);

    // -------------------------------------------------------------- budget:write
    if (name === 'categorize_transactions') {
      const budget = await getBudget();
      const cat = resolveCategory(budget.store, id, args.categorie, { requireLeaf: true });
      const ids = Array.isArray(args.ids) ? [...new Set(args.ids.map(Number).filter(Number.isFinite))] : [];
      if (!ids.length) throw new ToolError('Liste ids vide.');
      const force = !!args.forcer_manuel;
      const lock = !!args.verrouiller;
      const cleanLabel = args.libelle !== undefined && args.libelle !== null ? String(args.libelle).trim().slice(0, 120) : '';
      if (args.libelle !== undefined && !cleanLabel) throw new ToolError('Libellé marchand vide.');
      const hasNote = args.note !== undefined;
      const toUpdate = [];
      const skippedManual = [];
      const notFound = [];
      for (const txId of ids) {
        const t = budget.store.getTransaction(id, txId);
        if (!t) { notFound.push(txId); continue; }
        if (t.categoryManual && !force) { skippedManual.push(txId); continue; }
        const patch = { categoryId: cat.id, categoryManual: lock };
        if (cleanLabel && (!t.merchantManual || force)) {
          patch.merchantLabel = cleanLabel;
          patch.merchantManual = lock;
        }
        if (hasNote) patch.note = args.note === null ? '' : String(args.note);
        toUpdate.push({ t, patch });
      }
      if (!dryRun && toUpdate.length) {
        budget.store.tx(() => {
          for (const { t, patch } of toUpdate) {
            budget.store.updateTransaction(id, t.id, patch, { categorySource: 'mcp' });
          }
        });
        if (cleanLabel) budget.engine.detectRecurring(id);
      }
      ok = true;
      summary = `${dryRun ? '[dry_run] ' : ''}${toUpdate.length} op. → ${cat.name}${cleanLabel ? ` ("${cleanLabel}")` : ''} (${skippedManual.length} ignorées manuelles)`;
      return {
        dryRun,
        categorie: { id: cat.id, slug: cat.slug, nom: cat.name },
        ...(cleanLabel && { libelle: cleanLabel }),
        misesAJour: toUpdate.length,
        ignoreesManuelles: skippedManual,
        introuvables: notFound,
      };
    }

    if (name === 'update_transactions') {
      const budget = await getBudget();
      const mods = Array.isArray(args.modifications) ? args.modifications : [];
      if (!mods.length || mods.length > 200) throw new ToolError('modifications doit contenir entre 1 et 200 éléments.');
      const force = !!args.forcer_manuel;
      const lock = !!args.verrouiller;
      const catById = new Map(budget.store.listCategories(id, { includeArchived: true }).map((c) => [c.id, c]));
      const plan = [];
      const skippedManual = [];
      const notFound = [];
      let renamedCount = 0;
      let recatCount = 0;
      let exclChanged = false;

      for (const m of mods) {
        const txId = Number(m?.id);
        if (!Number.isInteger(txId)) throw new ToolError(`Identifiant d’opération invalide : ${m?.id}`);
        const t = budget.store.getTransaction(id, txId);
        if (!t) { notFound.push(txId); continue; }
        const patch = {};
        let blocked = false;

        if (m.categorie !== undefined) {
          if (t.categoryManual && !force) {
            blocked = true;
          } else if (m.categorie === null || String(m.categorie).trim() === '') {
            patch.categoryId = null;
            recatCount++;
          } else {
            const cat = resolveCategory(budget.store, id, m.categorie, { requireLeaf: true });
            patch.categoryId = cat.id;
            patch.categoryManual = lock;
            recatCount++;
          }
        }
        if (m.libelle !== undefined) {
          const cleanLabel = String(m.libelle ?? '').trim().slice(0, 120);
          if (!cleanLabel) throw new ToolError(`Libellé marchand vide pour l’opération #${txId}.`);
          if (t.merchantManual && !force) {
            blocked = true;
          } else {
            patch.merchantLabel = cleanLabel;
            patch.merchantManual = lock;
            renamedCount++;
          }
        }
        if (m.note !== undefined) {
          patch.note = m.note === null ? '' : String(m.note);
        }
        if (m.exclu !== undefined) {
          patch.excluded = !!m.exclu;
          if (patch.excluded !== t.excluded) exclChanged = true;
        }
        if (m.date !== undefined || m.montant !== undefined) {
          if (t.source !== 'manual') {
            throw new ToolError(`L’opération #${txId} est synchronisée par la banque : sa date et son montant ne peuvent pas être modifiés.`);
          }
          if (m.date !== undefined) patch.date = m.date;
          if (m.montant !== undefined) patch.amount = m.montant;
        }

        if (blocked) skippedManual.push(txId);
        if (Object.keys(patch).length) {
          plan.push({
            t,
            patch,
            preview: {
              id: t.id,
              date: patch.date ?? t.date,
              montant: patch.amount ?? t.amount,
              avantLibelle: t.merchantLabel,
              apresLibelle: patch.merchantLabel ?? t.merchantLabel,
              avantCategorie: t.categoryId ? (catById.get(t.categoryId)?.slug || catById.get(t.categoryId)?.name || t.categoryId) : null,
              apresCategorie: patch.categoryId === undefined
                ? (t.categoryId ? (catById.get(t.categoryId)?.slug || catById.get(t.categoryId)?.name || t.categoryId) : null)
                : (patch.categoryId === null ? null : (catById.get(patch.categoryId)?.slug || catById.get(patch.categoryId)?.name || patch.categoryId)),
              ...(patch.excluded !== undefined && { exclu: patch.excluded }),
              ...(patch.note !== undefined && { note: patch.note || null }),
            },
          });
        }
      }

      if (!dryRun && plan.length) {
        budget.store.tx(() => {
          for (const { t, patch } of plan) {
            budget.store.updateTransaction(id, t.id, patch, { categorySource: 'mcp' });
          }
        });
        if (renamedCount > 0 || exclChanged) budget.engine.detectRecurring(id);
      }

      ok = true;
      summary = `${dryRun ? '[dry_run] ' : ''}${plan.length} op. modifiées (${recatCount} cat., ${renamedCount} renom., ${skippedManual.length} verrouillées)`;
      return {
        dryRun,
        misesAJour: plan.length,
        categorisees: recatCount,
        renommees: renamedCount,
        ignoreesManuelles: [...new Set(skippedManual)],
        introuvables: notFound,
        details: plan.slice(0, 50).map((p) => p.preview),
      };
    }

    if (name === 'create_budget_rule') {
      const budget = await getBudget();
      const cat = resolveCategory(budget.store, id, args.categorie, { requireLeaf: true });
      const renameTo = args.renommer_en !== undefined && args.renommer_en !== null ? String(args.renommer_en).trim().slice(0, 120) || null : null;
      const isRecurring = !!args.abonnement;
      const recurringCadence = isRecurring ? (args.cadence || 'monthly') : null;
      const forceManual = !!args.forcer_manuel;
      const ruleInput = {
        matchType: args.mode || 'keywords_all',
        pattern: args.motif,
        direction: args.direction || null,
        minAmount: args.montant_min !== undefined ? args.montant_min : null,
        maxAmount: args.montant_max !== undefined ? args.montant_max : null,
        categoryId: cat.id,
        renameTo,
        isRecurring,
        recurringCadence,
        priority: args.priorite !== undefined ? args.priorite : 0,
        source: 'mcp',
      };
      if (dryRun) {
        const preview = budget.engine.previewRule(id, ruleInput, { forceManual });
        ok = true;
        summary = `[dry_run] règle "${args.motif}" → ${cat.name}${renameTo ? ` ("${renameTo}")` : ''}${isRecurring ? ' [abo]' : ''} (${preview.count} op.)`;
        return {
          dryRun: true,
          categorie: cat.name,
          renommerEn: renameTo,
          abonnement: isRecurring,
          ...(isRecurring && { cadence: recurringCadence }),
          correspondances: preview.count,
          aCategoriser: preview.wouldCategorize,
          aRenommer: preview.wouldRename,
          ignoreesManuelles: preview.skippedManual,
          apercu: preview.sample.slice(0, 25),
        };
      }
      const res = budget.engine.createAndApplyRule(id, { ...ruleInput, applyAll: args.appliquer !== false, forceManual });
      if (res.renamed > 0 || res.rule.isRecurring) budget.engine.detectRecurring(id);
      ok = true;
      summary = `règle #${res.rule.id} "${res.rule.pattern}" → ${cat.name}${renameTo ? ` ("${renameTo}")` : ''}${res.rule.isRecurring ? ' [abo]' : ''} (${res.applied} appliquées)`;
      return {
        dryRun: false,
        regle: res.rule,
        appliquees: res.applied,
        categorisees: res.categorized,
        renommees: res.renamed,
        ignoreesManuelles: res.skippedManual,
      };
    }

    if (name === 'manage_budget_rule') {
      const budget = await getBudget();
      const forceManual = !!args.forcer_manuel;
      if (args.action === 'reappliquer') {
        const res = budget.engine.reapplyRules(id, {
          ruleId: args.id ?? null,
          forceAuto: !!args.forcer_toutes_auto,
          forceManual,
          dryRun,
        });
        ok = true;
        summary = `${dryRun ? '[dry_run] ' : ''}réapplication ${args.id ? `règle #${args.id}` : 'globale'} (${res.categorized} cat., ${res.renamed} renom.)`;
        return res;
      }
      if (!args.id) throw new ToolError('id de la règle obligatoire pour modifier ou supprimer.');
      const existing = budget.store.getRule(id, args.id);
      if (!existing) throw new ToolError(`Règle introuvable : #${args.id}.`);

      if (args.action === 'supprimer') {
        if (dryRun) {
          ok = true;
          summary = `[dry_run] suppression règle #${existing.id} ("${existing.pattern}")`;
          return { dryRun: true, aSupprimer: existing };
        }
        budget.store.deleteRule(id, existing.id);
        ok = true;
        summary = `règle #${existing.id} supprimée ("${existing.pattern}")`;
        return { dryRun: false, supprimee: existing };
      }

      if (args.action === 'modifier') {
        const cat = args.categorie !== undefined
          ? resolveCategory(budget.store, id, args.categorie, { requireLeaf: true })
          : budget.store.categoryById(id, existing.categoryId);
        const nextRename = args.renommer_en === undefined
          ? existing.renameTo
          : (args.renommer_en === null ? null : String(args.renommer_en).trim().slice(0, 120) || null);
        const nextIsRecurring = args.abonnement !== undefined ? !!args.abonnement : existing.isRecurring;
        const nextCadence = nextIsRecurring ? (args.cadence ?? existing.recurringCadence ?? 'monthly') : null;
        const nextInput = {
          id: existing.id,
          matchType: args.mode ?? existing.matchType,
          pattern: args.motif ?? existing.pattern,
          direction: args.direction === undefined ? existing.direction : args.direction,
          minAmount: args.montant_min === undefined ? existing.minAmount : args.montant_min,
          maxAmount: args.montant_max === undefined ? existing.maxAmount : args.montant_max,
          categoryId: cat.id,
          renameTo: nextRename,
          isRecurring: nextIsRecurring,
          recurringCadence: nextCadence,
          priority: args.priorite !== undefined ? args.priorite : existing.priority,
          source: existing.source,
        };
        if (dryRun) {
          const preview = budget.engine.previewRule(id, nextInput, { forceManual });
          ok = true;
          summary = `[dry_run] modif règle #${existing.id} → ${cat.name} (${preview.count} op.)`;
          return {
            dryRun: true,
            avant: existing,
            apres: nextInput,
            correspondances: preview.count,
            aCategoriser: preview.wouldCategorize,
            aRenommer: preview.wouldRename,
            apercu: preview.sample.slice(0, 20),
          };
        }
        const saved = budget.store.saveRule(id, nextInput);
        let stats = { applied: 0, categorized: 0, renamed: 0, skippedManual: 0 };
        if (args.appliquer !== false) {
          stats = budget.engine.applyRule(id, saved, { forceManual });
          if (stats.renamed > 0 || saved.isRecurring) budget.engine.detectRecurring(id);
        }
        ok = true;
        summary = `règle #${saved.id} modifiée → ${cat.name} (${stats.applied} appliquées)`;
        return {
          dryRun: false,
          regle: saved,
          appliquees: stats.applied,
          categorisees: stats.categorized,
          renommees: stats.renamed,
          ignoreesManuelles: stats.skippedManual,
        };
      }
      throw new ToolError(`Action de règle inconnue : ${args.action}`);
    }

    if (name === 'manage_budget_category') {
      const budget = await getBudget();
      if (args.action === 'creer') {
        const nom = String(args.nom || '').trim();
        if (!nom) throw new ToolError('nom obligatoire pour créer une catégorie.');
        const parent = args.parent ? resolveCategory(budget.store, id, args.parent, { requireLeaf: false }) : null;
        const kind = args.type || parent?.kind;
        if (!kind) throw new ToolError('type obligatoire (expense, income ou transfer).');
        const payload = {
          name: nom,
          ...(args.slug && { slug: String(args.slug).trim() }),
          kind,
          parentId: parent ? parent.id : null,
          essential: !!args.essentielle,
          color: args.couleur || parent?.color || '#64748b',
        };
        if (dryRun) {
          ok = true;
          summary = `[dry_run] création catégorie "${nom}" (${kind})`;
          return { dryRun: true, apercu: payload };
        }
        const created = budget.store.saveCategory(id, payload);
        ok = true;
        summary = `catégorie créée : ${created.name} (#${created.id})`;
        return { dryRun: false, categorie: created };
      }

      if (!args.categorie) throw new ToolError('categorie cible obligatoire.');
      const existing = resolveCategory(budget.store, id, args.categorie, { requireLeaf: false, includeArchived: true });

      if (args.action === 'archiver' || args.action === 'restaurer') {
        if (args.action === 'archiver' && ['virement-interne', 'epargne', 'investissement'].includes(existing.slug)) {
          throw new ToolError('Cette catégorie système de transfert ne peut pas être archivée.');
        }
        const archived = args.action === 'archiver';
        if (dryRun) {
          ok = true;
          summary = `[dry_run] ${archived ? 'archivage' : 'restauration'} catégorie "${existing.name}"`;
          return { dryRun: true, categorie: { ...existing, archived } };
        }
        const saved = budget.store.saveCategory(id, { ...existing, archived });
        ok = true;
        summary = `catégorie "${saved.name}" ${archived ? 'archivée' : 'restaurée'}`;
        return { dryRun: false, categorie: saved };
      }

      if (args.action === 'modifier') {
        const nextParent = args.parent === undefined
          ? existing.parentId
          : (args.parent === null || String(args.parent).trim() === ''
            ? null
            : resolveCategory(budget.store, id, args.parent, { requireLeaf: false }).id);
        const payload = {
          id: existing.id,
          name: args.nom !== undefined ? String(args.nom).trim() : existing.name,
          ...(args.slug !== undefined && { slug: args.slug }),
          kind: args.type ?? existing.kind,
          parentId: nextParent,
          essential: args.essentielle !== undefined ? !!args.essentielle : existing.essential,
          color: args.couleur !== undefined ? args.couleur : existing.color,
          archived: existing.archived,
        };
        if (dryRun) {
          ok = true;
          summary = `[dry_run] modification catégorie "${existing.name}"`;
          return { dryRun: true, avant: existing, apres: payload };
        }
        const saved = budget.store.saveCategory(id, payload);
        ok = true;
        summary = `catégorie modifiée : ${saved.name} (#${saved.id})`;
        return { dryRun: false, categorie: saved };
      }
      throw new ToolError(`Action de catégorie inconnue : ${args.action}`);
    }

    if (name === 'create_manual_transaction') {
      const budget = await getBudget();
      const idem = String(args.cle_idempotence || '').trim();
      if (!idem) throw new ToolError('cle_idempotence obligatoire.');
      const cat = args.categorie ? resolveCategory(budget.store, id, args.categorie, { requireLeaf: true }) : null;
      const res = budget.store.createManualTransaction(id, {
        date: args.date,
        amount: args.montant,
        merchantLabel: args.libelle,
        manualAccountId: args.compte_id ?? null,
        categoryId: cat ? cat.id : null,
        categorySource: cat ? 'mcp' : null,
        categoryManual: false,
        note: args.note || null,
        idempotencyKey: idem,
      });
      if (!res.deduplicated && !res.transaction.categoryId) budget.engine.categorizeUncategorized(id);
      const txOut = budget.store.getTransaction(id, res.transaction.id);
      ok = true;
      summary = `${res.deduplicated ? 'dédupliquée' : 'créée'} tx #${txOut.id} (${txOut.date})`;
      return { deduplicated: res.deduplicated, transaction: txOut };
    }

    if (name === 'manage_budget_envelope') {
      const budget = await getBudget();
      const cat = resolveCategory(budget.store, id, args.categorie, { requireLeaf: false });
      if (args.action === 'supprimer') {
        const res = budget.store.deleteEnvelope(id, cat.id);
        ok = true;
        summary = `enveloppe supprimée (${cat.name})`;
        return res;
      }
      const env = budget.store.saveEnvelope(id, { categoryId: cat.id, amount: args.montant });
      ok = true;
      summary = `enveloppe ${cat.name} = ${env.amount} €`;
      return { enveloppe: env };
    }

    if (name === 'manage_subscription') {
      const budget = await getBudget();
      if (args.action === 'creer') {
        const cat = args.categorie ? resolveCategory(budget.store, id, args.categorie, { requireLeaf: true }) : null;
        const rec = budget.store.saveRecurring(id, {
          label: args.libelle,
          amount: args.montant,
          cadence: args.cadence || 'monthly',
          direction: args.direction || 'expense',
          nextDueDate: args.prochaine_echeance || parisDate(),
          categoryId: cat ? cat.id : null,
          status: 'confirmed',
        });
        ok = true;
        summary = `abonnement créé (${rec.label})`;
        return { abonnement: rec };
      }
      const opMap = { confirmer: 'confirm', ignorer: 'ignore', acquitter_hausse: 'ack-price' };
      const op = opMap[args.action];
      if (!op || !args.id) throw new ToolError('action ou id invalide.');
      const rec = budget.store.updateRecurringStatus(id, args.id, op);
      ok = true;
      summary = `abonnement #${args.id} → ${args.action}`;
      return { abonnement: rec };
    }

    // -------------------------------------------------------------- suivi:write
    if (name === 'manage_task') {
      const data = store.read(id);
      const todos = structuredClone(data.todos || []);
      if (args.action === 'ajouter') {
        const txt = String(args.texte || '').trim();
        if (!txt) throw new ToolError('Texte de tâche manquant.');
        const item = { text: txt, amount: args.montant ?? null, due: args.echeance || null, repeat: args.repetition === 'annuelle' ? 'yearly' : null, done: false, doneAt: null, createdAt: new Date().toISOString() };
        todos.push(item);
        store.write(id, 'todos', todos);
        ok = true;
        summary = `tâche ajoutée (#${todos.length - 1})`;
        return { index: todos.length - 1, tache: item };
      }
      const idx = Number(args.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= todos.length) throw new ToolError(`Index de tâche invalide : ${args.index}`);
      let at = idx;
      let next = null;
      if (args.action === 'terminer') ({ index: at, next } = toggleTodo(todos, idx, true, { today: parisDate() }));
      else if (args.action === 'rouvrir') at = toggleTodo(todos, idx, false).index;
      else if (args.action === 'modifier') {
        if (args.texte !== undefined) todos[idx].text = String(args.texte).trim();
        if (args.montant !== undefined) todos[idx].amount = args.montant;
        if (args.echeance !== undefined) todos[idx].due = args.echeance;
        if (args.repetition !== undefined) todos[idx].repeat = args.repetition === 'annuelle' ? 'yearly' : null;
      }
      store.write(id, 'todos', todos);
      ok = true;
      summary = `tâche #${idx} (${args.action})${next ? `, prochaine le ${next.due}` : ''}`;
      return { index: at, tache: todos[at], ...(next ? { prochaine: { index: todos.indexOf(next), tache: next } } : {}) };
    }

    if (name === 'manage_note') {
      const data = store.read(id);
      const notes = structuredClone(data.notes || []);
      if (args.action === 'ajouter') {
        const item = { title: String(args.titre || '').trim(), body: String(args.texte || '').trim() };
        notes.push(item);
        store.write(id, 'notes', notes);
        ok = true;
        summary = `note ajoutée (#${notes.length - 1})`;
        return { index: notes.length - 1, note: item };
      }
      const idx = Number(args.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= notes.length) throw new ToolError(`Index de note invalide : ${args.index}`);
      notes[idx] = { title: String(args.titre || '').trim(), body: String(args.texte || '').trim() };
      store.write(id, 'notes', notes);
      ok = true;
      summary = `note #${idx} modifiée`;
      return { index: idx, note: notes[idx] };
    }

    // -------------------------------------------------------------- portefeuille:write (ZÉRO suppression)
    if (name === 'add_movement') {
      const idem = String(args.cle_idempotence || '').trim();
      if (!idem) throw new ToolError('cle_idempotence obligatoire.');
      if (!dryRun) {
        const prev = mcpStore.getIdempotent(id, name, idem);
        if (prev) {
          ok = true;
          summary = `mouvement dédupliqué (${idem})`;
          return { ...prev, deduplicated: true };
        }
      }
      if (!DATE_RE.test(args.date || '')) throw new ToolError('Date invalide (AAAA-MM-JJ attendu).');
      if (!MOVEMENT_TYPES[args.type]) throw new ToolError(`Type de mouvement inconnu : ${args.type}`);

      const data = store.read(id);
      const movements = structuredClone(data.movements || []);
      const positions = structuredClone(data.positions || []);
      const mv = {
        date: args.date,
        type: args.type,
        envelope: String(args.enveloppe || '').trim(),
        label: args.support ? String(args.support).trim() : null,
        isin: args.isin ? String(args.isin).trim().toUpperCase() : null,
        quantity: args.quantite ?? null,
        price: args.prix ?? null,
        amount: args.montant ?? null,
        fees: args.frais ?? null,
        note: args.note ? String(args.note).trim() : null,
      };
      if (args.echange_crypto) {
        if (!canSwap(mv, { positions: [...positions, ...(args.classe ? [{ ...mv, assetClass: args.classe }] : [])], accounts: data.accounts })) throw new ToolError('echange_crypto : seulement pour la vente d’une crypto.');
        mv.swap = true;
      }
      movements.push(mv);
      movements.sort((a, b) => a.date.localeCompare(b.date));

      let positionUpdated = null;
      if (mv.label && Number(mv.quantity) > 0) {
        const b = ledger(movements);
        const key = positionKey(mv);
        const line = b.get(key);
        const newQty = round6(Math.max(0, line?.quantity ?? 0));
        const existing = positions.find((p) => positionKey(p) === key);
        if (existing) {
          existing.quantity = newQty;
          if (!(Number(existing.price) > 0) && Number(mv.price) > 0) existing.price = Number(mv.price);
          positionUpdated = { action: 'updated', envelope: existing.envelope, label: existing.label, quantity: newQty };
        } else if (newQty > 0) {
          const assetClass = ASSET_CLASSES.includes(args.classe) ? args.classe : 'Actions';
          const created = {
            envelope: mv.envelope,
            label: mv.label,
            isin: mv.isin || null,
            assetClass,
            pocket: '',
            scope: isValueClass(assetClass) ? 'securite' : 'invest',
            quantity: newQty,
            price: Number(mv.price) > 0 ? Number(mv.price) : null,
            value: null,
            goal: null,
          };
          positions.push(created);
          positionUpdated = { action: 'created', envelope: created.envelope, label: created.label, quantity: newQty };
        }
      }

      const result = { dryRun, deduplicated: false, mouvement: mv, position: positionUpdated };
      if (!dryRun) {
        store.writeJournal(id, { movements, positions }, data.revisions || {});
        mcpStore.saveIdempotent(id, name, idem, result);
      }
      ok = true;
      summary = `${dryRun ? '[dry_run] ' : ''}mouvement ${mv.type} ${mv.envelope}${mv.label ? ` · ${mv.label}` : ''}`;
      return result;
    }

    if (name === 'mark_crypto_swaps') {
      const data = store.read(id);
      const movements = structuredClone(data.movements || []);
      const low = (v) => String(v ?? '').trim().toLowerCase();
      const swap = args.echange !== false;
      const asked = Array.isArray(args.ventes) ? args.ventes : [];
      if (!asked.length || asked.length > 200) throw new ToolError('ventes : de 1 à 200 ventes attendues.');
      const picked = new Set();
      for (const v of asked) {
        const what = `${v?.support} du ${v?.date}`;
        const found = movements.filter((m) => m.type === 'vente' && m.date === v?.date && low(m.envelope) === low(args.enveloppe) && low(m.label) === low(v?.support) && (v.quantite === undefined || Math.abs(Number(m.quantity) - Number(v.quantite)) <= 1e-8));
        if (!found.length) throw new ToolError(`Vente introuvable : ${what}.`);
        if (found.length > 1) throw new ToolError(`Plusieurs ventes : ${what}. Préciser la quantité.`);
        if (!canSwap(found[0], { positions: data.positions, accounts: data.accounts })) throw new ToolError(`Pas une crypto : ${what}.`);
        picked.add(found[0]);
      }
      let changed = 0;
      for (const m of picked) {
        if (!!m.swap === swap) continue;
        if (swap) m.swap = true;
        else delete m.swap;
        changed++;
      }
      if (!dryRun && changed) store.write(id, 'movements', movements, data.revisions?.movements);
      ok = true;
      summary = `${dryRun ? '[dry_run] ' : ''}${changed} vente(s) crypto ${swap ? 'marquée(s) échange' : 'remise(s) en vente en euros'} (${args.enveloppe})`;
      return { dryRun, modifiees: changed, dejaAJour: picked.size - changed, ventes: [...picked].map((m) => ({ date: m.date, support: m.label, quantite: m.quantity, echangeCrypto: !!m.swap })) };
    }

    if (name === 'update_position') {
      const data = store.read(id);
      const positions = structuredClone(data.positions || []);
      const envLow = String(args.enveloppe || '').trim().toLowerCase();
      const supLow = String(args.support || '').trim().toLowerCase();
      const pos = positions.find((p) => String(p.envelope || '').trim().toLowerCase() === envLow && String(p.label || '').trim().toLowerCase() === supLow);
      if (!pos) throw new ToolError(`Position introuvable : ${args.enveloppe} · ${args.support}`);
      const synced = getBank ? (await getBank()).synced(id) : {};
      if (args.valeur !== undefined) {
        if (synced[positionKey(pos)]) throw new ToolError('Refusé : cette ligne est synchronisée automatiquement par la banque (valeur en lecture seule).');
        pos.value = Number(args.valeur);
      }
      if (args.prix !== undefined) pos.price = Number(args.prix);
      if (args.poche !== undefined) pos.pocket = String(args.poche).trim();
      if (args.portefeuille !== undefined) pos.scope = args.portefeuille;
      if (args.epargne_precaution !== undefined) {
        if (!canBePrecaution(pos)) throw new ToolError('Épargne de précaution : seulement pour des liquidités ou un fonds euros hors du portefeuille long terme.');
        pos.precaution = !!args.epargne_precaution;
      }
      if (args.commentaire !== undefined) pos.comment = String(args.commentaire).trim();
      store.write(id, 'positions', positions, data.revisions?.positions);
      ok = true;
      summary = `position mise à jour (${pos.envelope} · ${pos.label})`;
      const { staking: _staking, ...shown } = pos; // adresse publique : pas utile à l'assistant
      return { position: shown };
    }

    if (name === 'plan_target_change') {
      const data = store.read(id);
      const plan = structuredClone(data.targetPlan || []).map(({ id: _id, ...e }) => e);
      let idx = plan.length;
      if (args.action === 'modifier') {
        idx = Number(args.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= plan.length) throw new ToolError(`Index de changement invalide : ${args.index}`);
        if (plan[idx].appliedAt) throw new ToolError('Ce changement est déjà appliqué : modifier la cible directement dans l’app.');
      } else if (args.action !== 'ajouter') throw new ToolError(`Action inconnue : ${args.action}`);
      const base = plan[idx] || { date: null, age: null, note: null, changes: [], appliedAt: null };
      const entry = { ...base };
      if (args.date !== undefined || args.age !== undefined) {
        entry.date = args.date ? String(args.date).trim() : null;
        entry.age = entry.date ? null : args.age ?? null;
      }
      if (args.note !== undefined) entry.note = String(args.note).trim() || null;
      if (args.changements !== undefined) {
        if (!Array.isArray(args.changements) || !args.changements.length) throw new ToolError('Au moins une ligne à changer.');
        entry.changes = args.changements.map((c) => {
          const known = data.targets.find((t) => t.kind === c.niveau && t.name.toLowerCase() === String(c.nom || '').trim().toLowerCase());
          if (!known) throw new ToolError(`Ligne de cible introuvable : ${c.niveau} « ${c.nom} » (voir get_target_allocation).`);
          return { kind: known.kind, name: known.name, pct: c.cible, min: c.min ?? null, max: c.max ?? null };
        });
      }
      plan[idx] = entry;
      const when = planEntryDate(entry, data.settings);
      if (!when) throw new ToolError(entry.age ? 'Date de naissance du profil manquante pour un changement à un âge (update_profile › birthDate).' : 'Date ou âge requis.');
      if (when <= parisDate()) throw new ToolError(`Date d’effet passée ou du jour (${when}) : changer la cible directement dans l’app.`);
      const after = targetsAt(data.targets, plan, data.settings, when);
      const sums = Object.fromEntries(['class', 'pocket', 'bond'].map((k) => [k, after.filter((t) => t.kind === k).reduce((a, t) => a + Number(t.pct || 0), 0)]).filter(([, v]) => v > 0));
      const preview = { index: idx, dateEffet: when, changement: entry, cibleApres: after.filter((t) => entry.changes.some((c) => c.kind === t.kind)).map((t) => ({ niveau: t.kind, nom: t.name, cible: t.pct, min: t.min, max: t.max })), sommeDesCibles: sums };
      if (dryRun) {
        ok = true;
        summary = `[dry_run] changement de cible au ${when}`;
        return { dryRun: true, ...preview };
      }
      store.write(id, 'targetPlan', plan, data.revisions?.targetPlan);
      ok = true;
      summary = `changement de cible programmé #${idx} au ${when}`;
      return { dryRun: false, ...preview };
    }

    if (name === 'update_profile') {
      if (!args.profil || typeof args.profil !== 'object') throw new ToolError('Objet profil attendu.');
      const updated = store.write(id, 'settings-patch', { profile: args.profil });
      ok = true;
      summary = `profil mis à jour (${Object.keys(args.profil).join(', ')})`;
      return { profil: updated.settings.profile };
    }

    if (name === 'record_monthly_statement') {
      const mois = args.mois || undefined;
      if (mois && !MONTH_RE.test(mois)) throw new ToolError('Format de mois invalide (AAAA-MM attendu).');
      const snap = store.snapshot(id, mois);
      ok = true;
      summary = `relevé enregistré (${snap.history?.at(-1)?.month || mois || 'courant'})`;
      return { dernierReleve: snap.history?.at(-1) || null };
    }

    // -------------------------------------------------------------- sync:trigger
    if (name === 'sync_banks') {
      if (!getBank) throw new ToolError('Module open banking indisponible.');
      const bank = await getBank();
      const res = await bank.sync(id, { linkId: args.lien_id ?? null });
      ok = true;
      summary = `synchro banques (${res.links?.length ?? 0} lien(s))`;
      return res;
    }

    if (name === 'refresh_quotes') {
      if (!refreshQuotes) throw new ToolError('Rafraîchissement des cours indisponible.');
      const res = await refreshQuotes(id, { ifStale: !args.forcer });
      ok = true;
      summary = res.skipped ? 'cours déjà à jour' : `${res.updated ?? 0} cours mis à jour`;
      return { skipped: !!res.skipped, updated: res.updated ?? 0 };
    }

    throw new ToolError(`Outil d’écriture non implémenté : ${name}`);
  } catch (e) {
    errMsg = e.message;
    throw e;
  } finally {
    mcpStore.logAudit({ person: id, tool: name, scope: meta.scope, actor, dryRun, ok, summary, error: errMsg });
  }
}
