// Moteur métier serveur du module Budget & Cashflow :
// - enrichissement des libellés marchands + base d'enseignes offline
// - appairage automatique double-entrée des virements internes
// - catégorisation par règles (ET/OU) et aperçu / rétro-application protégée
// - détection des abonnements & alertes de hausse de prix > 5 %
// - synthèse complète pour l'API, les indicateurs patrimoniaux et le bilan mensuel.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createMerchantKB, matchKey, normalizeMerchant } from './budget-normalizer.js';
import {
  buildCashflowGraph,
  completedCycleRanges,
  billingDay,
  cycleRange,
  effectiveBudgetDate,
  envelopeProgress,
  estimateEssentialExpenses,
  estimateMonthlySpending,
  filterByBudgetRange,
  nextCadenceDate,
  predictNextSalaryDate,
  recurringSummary,
  spendingByCategory,
} from './budget-model.js';
import { positionKey } from './patrimoine-ledger.js';
import { safetyNetAverage } from './patrimoine-indicators.js';
import { isLongTerm, parisDate } from './patrimoine-model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRANDS_FILE = path.join(ROOT, 'data', 'merchant-brands.json');

let cachedKB = null;
export function loadMerchantKB(file = BRANDS_FILE) {
  if (file === BRANDS_FILE && cachedKB) return cachedKB;
  const brands = JSON.parse(fs.readFileSync(file, 'utf8'));
  const kb = createMerchantKB(brands);
  if (file === BRANDS_FILE) cachedKB = kb;
  return kb;
}

const round2 = (v) => Math.round(Number(v) * 100) / 100;
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (iso, delta) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const carryoverDayOf = (settings) => {
  const v = Math.round(Number(settings?.budget?.salaryCarryoverDay) || 0);
  return v >= 20 && v <= 28 ? v : 0;
};

/** Teste si une règle correspond à une opération bancaire. */
export function ruleMatches(rule, tx) {
  if (rule.direction === 'debit' && !(Number(tx.amount) < 0)) return false;
  if (rule.direction === 'credit' && !(Number(tx.amount) > 0)) return false;
  const absAmt = Math.abs(Number(tx.amount));
  if (rule.minAmount !== null && rule.minAmount !== undefined && absAmt < Number(rule.minAmount)) return false;
  if (rule.maxAmount !== null && rule.maxAmount !== undefined && absAmt > Number(rule.maxAmount)) return false;

  const pattern = matchKey(rule.pattern);
  if (!pattern) return false;
  const sources = [tx.merchantLabel, tx.counterparty, tx.description].map(matchKey).filter(Boolean);
  if (!sources.length) return false;
  const combined = sources.join(' ');

  switch (rule.matchType) {
    case 'counterparty':
      return matchKey(tx.counterparty || tx.merchantLabel) === pattern;
    case 'keyword':
      return sources.some((s) => s.includes(pattern));
    case 'keywords_all': {
      const tokens = pattern.split(' ').filter(Boolean);
      return tokens.length > 0 && tokens.every((tok) => combined.includes(tok));
    }
    case 'keywords_any': {
      const tokens = pattern.split(' ').filter(Boolean);
      return tokens.some((tok) => combined.includes(tok));
    }
    default:
      return false;
  }
}

const CADENCE_BANDS = [
  { cadence: 'weekly', min: 5, max: 9, target: 7 },
  { cadence: 'monthly', min: 25, max: 35, target: 30.4 },
  { cadence: 'bimonthly', min: 55, max: 66, target: 60.9 },
  { cadence: 'quarterly', min: 82, max: 100, target: 91.3 },
  { cadence: 'semiannual', min: 170, max: 195, target: 182.6 },
  { cadence: 'annual', min: 350, max: 380, target: 365.25 },
];

/**
 * Dernier prélèvement d'une série confirmée parmi des opérations du même marchand (triées par date),
 * ou null si rien de nouveau. Un achat fait trop tôt après le précédent prélèvement n'en est pas un
 * (achat isolé) ; pour une série confirmée automatiquement, un montant plus de deux fois plus grand ou
 * plus petit non plus.
 */
function nextOccurrence(series, ordered) {
  const band = CADENCE_BANDS.find((b) => b.cadence === series.cadence);
  let date = series.lastDate;
  let amount = series.amount;
  let found = null;
  for (const t of ordered) {
    if (!(t.date > date) || daysBetween(date, t.date) < (band?.min ?? 1)) continue;
    const a = Math.abs(t.amount);
    if (series.autoConfirmedAt && amount > 0 && (a > amount * 2 || a < amount / 2)) continue;
    found = t;
    date = t.date;
    amount = a;
  }
  return found;
}

/**
 * Une série confirmée automatiquement tient-elle encore ? Au moins deux opérations, et pas devenue un
 * marchand courant (plus de deux fois trop d'opérations sur les trois dernières périodes).
 */
function stillRecurring(series, matches) {
  const dates = [...new Set(matches.map((t) => t.date))].sort();
  if (dates.length < 2) return false;
  const band = CADENCE_BANDS.find((b) => b.cadence === series.cadence);
  const since = addDays(dates.at(-1), -Math.round(3 * (band?.target ?? 30.4)));
  return dates.filter((d) => d > since).length <= 6;
}

function median(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Ouvre le moteur métier Budget au-dessus de store + budgetStore. */
export function openBudgetEngine(store, budgetStore, { kb = loadMerchantKB() } = {}) {
  const { db, tx } = budgetStore;
  // Langue de l'instance pour les libellés de période (« déc. 2026 »), anglais tant qu'aucune n'est choisie.
  const labelLang = () => store.language?.() || undefined;
  const readSettings = (person) => (typeof store.readSettings === 'function' ? store.readSettings(person) : store.read(person).settings);
  const readPositions = (person) => (typeof store.readPositions === 'function' ? store.readPositions(person) : store.read(person).positions || []);

  const LEGACY_LABEL_RE = /^(?:carte\s+)|(?:\bcb\s*\*)|(?:\*\s)/i;

  /** 1. Enrichit merchant_label, merchant_key et brand_slug (et ré-harmonise les anciens libellés CARTE / CB*xxxx). */
  function enrichTransactions(person, { force = false } = {}) {
    budgetStore.ensureCategories(person);
    const rows = force
      ? db.prepare('SELECT id, source, counterparty, description, merchant_label, merchant_key, merchant_manual, brand_slug FROM bank_transactions WHERE person = ?').all(person)
      : db.prepare(`SELECT id, source, counterparty, description, merchant_label, merchant_key, merchant_manual, brand_slug
          FROM bank_transactions
          WHERE person = ?
            AND (merchant_label IS NULL OR merchant_key IS NULL OR brand_slug IS NULL
                 OR (source = 'dsp2' AND merchant_manual = 0 AND (merchant_label LIKE 'Carte %' OR merchant_label LIKE '%Cb*%' OR merchant_label LIKE '%* %')))`).all(person);
    if (!rows.length) return 0;
    const upd = db.prepare('UPDATE bank_transactions SET merchant_label = ?, merchant_key = ?, brand_slug = ? WHERE id = ?');
    let count = 0;
    tx(() => {
      for (const r of rows) {
        const lockedLabel = !!r.merchant_manual;
        const renormalize = !lockedLabel && (force || (r.source === 'dsp2' && r.merchant_label && LEGACY_LABEL_RE.test(r.merchant_label)));
        const label = lockedLabel && r.merchant_label ? r.merchant_label : (renormalize || !r.merchant_label ? normalizeMerchant(r.counterparty, r.description) : r.merchant_label);
        const mKey = lockedLabel && r.merchant_key ? r.merchant_key : (renormalize || !r.merchant_key ? matchKey(label) : r.merchant_key);
        const brand = kb.match(label, r.counterparty || '', r.description || '');
        const slug = brand?.slug || r.brand_slug || null;
        if (label !== r.merchant_label || mKey !== r.merchant_key || slug !== r.brand_slug) {
          upd.run(label, mKey, slug, r.id);
          count++;
        }
      }
    });
    return count;
  }

  /** Détermine le slug transfert (epargne / investissement / virement-interne) selon le compte crédité. */
  function transferSlugForAccount(person, accountKey, accountsByKey, posByKey) {
    const acc = accountKey ? accountsByKey.get(accountKey) : null;
    if (!acc) return 'virement-interne';
    if (acc.positionKey && posByKey.has(acc.positionKey)) {
      const pos = posByKey.get(acc.positionKey);
      if (isLongTerm(pos) || /pea|cto|assurance|per\b/i.test(pos.envelope || '')) return 'investissement';
      if (pos.assetClass === 'Liquidités') return 'epargne';
    }
    if (acc.kind === 'SVGS' || /livret|epargne|épargne|ldds|lep/i.test(acc.name || '')) return 'epargne';
    if (/pea|cto|bourse|titres/i.test(acc.name || '')) return 'investissement';
    return 'virement-interne';
  }

  /**
   * 2. Appairage automatique des virements internes sur les 90 derniers jours (+3 j de marge).
   * Règle stricte : débit/crédit BOOK sur 2 comptes distincts de la même personne, même devise,
   * montants exactement opposés, écart ≤ 3 jours, unicité bidirectionnelle, sans jamais toucher
   * une opération classée manuellement (category_manual = 1).
   */
  function pairInternalTransfers(person, today = parisDate()) {
    budgetStore.ensureCategories(person);
    const from = addDays(today, -93);
    const accounts = budgetStore.listAllAccounts(person);
    const inBudgetKeys = new Set(accounts.filter((a) => a.inBudget).map((a) => a.accountKey));
    const accountsByKey = new Map(accounts.map((a) => [a.accountKey, a]));
    const posByKey = new Map(readPositions(person).map((p) => [positionKey(p), p]));

    const rows = budgetStore.listTransactions(person, { from, status: 'BOOK', all: true, withTotal: false }).items
      .filter((t) => t.accountKey && inBudgetKeys.has(t.accountKey));

    // Regroupe par (devise, montant absolu au centime).
    const byKey = new Map();
    for (const t of rows) {
      const k = `${t.currency}|${Math.abs(t.amount).toFixed(2)}`;
      if (!byKey.has(k)) byKey.set(k, { debits: [], credits: [] });
      if (t.amount < 0) byKey.get(k).debits.push(t);
      else if (t.amount > 0) byKey.get(k).credits.push(t);
    }

    const catsBySlug = new Map(budgetStore.listCategories(person).filter((c) => c.slug).map((c) => [c.slug, c]));
    const now = new Date().toISOString();
    const upd = db.prepare("UPDATE bank_transactions SET category_id = ?, category_source = 'transfer_pair', transfer_pair_id = ?, updated_at = ? WHERE id = ?");
    const pairedIds = new Set();
    let pairs = 0;

    tx(() => {
      for (const { debits, credits } of byKey.values()) {
        if (!debits.length || !credits.length) continue;
        for (const d of debits) {
          if (pairedIds.has(d.id) || d.transferPairId || d.categoryManual) continue;
          // Candidats compatibles côté crédit (y compris manuels : ils bloquent toute devinette).
          const cands = credits.filter((c) => !pairedIds.has(c.id) && c.accountKey !== d.accountKey && Math.abs(daysBetween(d.date, c.date)) <= 3);
          if (cands.length !== 1) continue;
          const c = cands[0];
          if (c.transferPairId || c.categoryManual) continue;
          // Symétrie : vérifier que d est aussi l'unique candidat débit pour c.
          const revCands = debits.filter((otherD) => !pairedIds.has(otherD.id) && otherD.accountKey !== c.accountKey && Math.abs(daysBetween(otherD.date, c.date)) <= 3);
          if (revCands.length !== 1 || revCands[0].id !== d.id) continue;

          // Déterminer la nature du transfert (virement-interne, epargne, investissement).
          const slug = transferSlugForAccount(person, c.accountKey, accountsByKey, posByKey);
          const cat = catsBySlug.get(slug) || catsBySlug.get('virement-interne');
          if (!cat) continue;
          upd.run(cat.id, c.id, now, d.id);
          upd.run(cat.id, d.id, now, c.id);
          pairedIds.add(d.id);
          pairedIds.add(c.id);
          pairs++;
        }
      }
    });
    return pairs;
  }

  /** Résout la catégorie cible d'une enseigne avec repli propre sur 'abonnements' pour les bases existantes non migrées. */
  function resolveBrandCategory(bySlug, slug) {
    if (!slug) return null;
    return bySlug.get(slug) || (slug === 'services-numeriques' ? bySlug.get('abonnements') || null : null);
  }

  /**
   * Lorsqu'une règle marquée isRecurring = true s'applique, crée/confirme automatiquement
   * la série budget_recurring correspondante et rattache les opérations actives matchées.
   */
  function ensureRuleRecurring(person, rule, matchedTxs, { forceManual = false } = {}) {
    if (!rule?.isRecurring || !Array.isArray(matchedTxs) || !matchedTxs.length) return 0;
    const active = matchedTxs.filter((t) => !t.excluded && Number.isFinite(Number(t.amount)) && Number(t.amount) !== 0);
    if (!active.length) return 0;
    const cadence = rule.recurringCadence || 'monthly';
    const byKeyDir = new Map();
    for (const t of active) {
      const useRename = !!(rule.renameTo && (!t.merchantManual || forceManual));
      const label = useRename ? rule.renameTo : (t.merchantLabel || t.counterparty || t.description || '');
      const mKey = matchKey(label);
      if (!mKey) continue;
      const direction = Number(t.amount) < 0 ? 'expense' : 'income';
      const k = `${mKey}|${direction}`;
      if (!byKeyDir.has(k)) byKeyDir.set(k, { mKey, label, direction, txs: [] });
      byKeyDir.get(k).txs.push(t);
    }
    let synced = 0;
    for (const grp of byKeyDir.values()) {
      const book = grp.txs.filter((x) => x.status === 'BOOK');
      const pool = book.length ? book : grp.txs;
      const latest = [...pool].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).at(-1);
      const amount = round2(Math.abs(Number(latest.amount)));
      if (!(amount > 0)) continue;
      budgetStore.saveRecurring(person, {
        merchantKey: grp.mKey,
        label: grp.label,
        direction: grp.direction,
        cadence,
        amount,
        categoryId: rule.categoryId,
        lastDate: latest.date,
        nextDueDate: nextCadenceDate(latest.date, cadence),
        status: 'confirmed',
      });
      synced++;
    }
    return synced;
  }

  /**
   * 3. Catégorise toutes les opérations encore sans catégorie (et non verrouillées),
   * et applique le renommage éventuel des règles correspondantes (rename_to).
   * Hiérarchie stricte : Règle utilisateur/auto > Base d'enseignes offline > À trier.
   */
  function categorizeUncategorized(person) {
    budgetStore.ensureCategories(person);
    const rules = budgetStore.listRules(person);
    const cats = budgetStore.listCategories(person);
    const bySlug = new Map(cats.filter((c) => c.slug).map((c) => [c.slug, c]));
    const uncat = budgetStore.listTransactions(person, { uncategorized: true, onlyBudgetAccounts: true, all: true, withTotal: false }).items
      .filter((t) => !t.categoryManual);
    if (!uncat.length) return { byRule: 0, byBrand: 0, renamed: 0 };

    const now = new Date().toISOString();
    const updCat = db.prepare('UPDATE bank_transactions SET category_id = ?, category_source = ?, brand_slug = COALESCE(brand_slug, ?), updated_at = ? WHERE id = ?');
    const updCatRename = db.prepare('UPDATE bank_transactions SET category_id = ?, category_source = ?, merchant_label = ?, merchant_key = ?, updated_at = ? WHERE id = ?');
    let byRule = 0;
    let byBrand = 0;
    let renamed = 0;
    const recMatchedByRule = new Map();

    tx(() => {
      for (const t of uncat) {
        let matchedRule = null;
        for (const r of rules) {
          if (ruleMatches(r, t)) {
            matchedRule = r;
            break;
          }
        }
        if (matchedRule) {
          // Une règle explicite (budget_rules) peut classer des crédits sur une catégorie expense (ex. Jeux d'argent).
          if (matchedRule.renameTo && !t.merchantManual) {
            updCatRename.run(matchedRule.categoryId, 'rule', matchedRule.renameTo, matchKey(matchedRule.renameTo), now, t.id);
            renamed++;
          } else {
            updCat.run(matchedRule.categoryId, 'rule', null, now, t.id);
          }
          if (matchedRule.isRecurring) {
            if (!recMatchedByRule.has(matchedRule.id)) recMatchedByRule.set(matchedRule.id, { rule: matchedRule, txs: [] });
            recMatchedByRule.get(matchedRule.id).txs.push(t);
          }
          byRule++;
          continue;
        }
        const brand = (t.brandSlug && kb.get(t.brandSlug)) || kb.match(t.merchantLabel, t.counterparty || '', t.description || '');
        if (brand) {
          const cat = resolveBrandCategory(bySlug, brand.category);
          if (cat && !budgetStore.hasChildren(person, cat.id)) {
            // Vérification de cohérence de signe (uniquement pour la base d'enseignes offline).
            const okSign = cat.kind === 'transfer' || (cat.kind === 'expense' && t.amount < 0) || (cat.kind === 'income' && t.amount > 0);
            if (okSign) {
              updCat.run(cat.id, 'brand', brand.slug, now, t.id);
              byBrand++;
            }
          }
        }
      }
    });

    for (const { rule, txs } of recMatchedByRule.values()) {
      ensureRuleRecurring(person, rule, txs);
    }

    return { byRule, byBrand, renamed };
  }

  /** Prévisualise une règle sur toutes les opérations éligibles (catégorisation et renommage éventuel). */
  function previewRule(person, ruleInput, { forceManual = false } = {}) {
    budgetStore.ensureCategories(person);
    const all = budgetStore.listTransactions(person, { onlyBudgetAccounts: true, all: true, withTotal: false }).items;
    const matched = [];
    let wouldCategorize = 0;
    let wouldRename = 0;
    let skippedManual = 0;
    const wantRename = !!(ruleInput.renameTo && String(ruleInput.renameTo).trim());
    for (const t of all) {
      if (!ruleMatches(ruleInput, t)) continue;
      const canCat = !t.categoryManual || forceManual;
      const canRen = wantRename && (!t.merchantManual || forceManual);
      if (!canCat && !canRen) {
        skippedManual++;
        continue;
      }
      if (canCat) wouldCategorize++;
      if (canRen) wouldRename++;
      matched.push(t);
    }
    return {
      count: matched.length,
      wouldCategorize,
      wouldRename,
      skippedManual,
      sample: matched.slice(0, 60).map((t) => ({
        id: t.id,
        date: t.date,
        merchantLabel: t.merchantLabel || t.counterparty || t.description,
        counterparty: t.counterparty,
        description: t.description,
        amount: t.amount,
        categoryId: t.categoryId,
      })),
    };
  }

  /** Applique une règle existante sur les opérations correspondantes (respecte les verrous manuels sauf forceManual). */
  function applyRule(person, rule, { applyIds = null, forceManual = false } = {}) {
    const allow = Array.isArray(applyIds) ? new Set(applyIds.map(Number)) : null;
    const all = budgetStore.listTransactions(person, { onlyBudgetAccounts: true, all: true, withTotal: false }).items;
    const now = new Date().toISOString();
    const updCat = db.prepare("UPDATE bank_transactions SET category_id = ?, category_source = 'rule', category_manual = 0, updated_at = ? WHERE id = ?");
    const updRen = db.prepare('UPDATE bank_transactions SET merchant_label = ?, merchant_key = ?, merchant_manual = 0, updated_at = ? WHERE id = ?');
    const renameTo = rule.renameTo || null;
    const renameKey = renameTo ? matchKey(renameTo) : null;
    let applied = 0;
    let categorized = 0;
    let renamed = 0;
    let skippedManual = 0;
    const recMatched = [];

    tx(() => {
      for (const t of all) {
        if (allow && !allow.has(t.id)) continue;
        if (!ruleMatches(rule, t)) continue;
        const canCat = !t.categoryManual || forceManual;
        const canRen = !!renameTo && (!t.merchantManual || forceManual);
        if (!canCat && !canRen) {
          skippedManual++;
          if (rule.isRecurring && t.categoryId === rule.categoryId) recMatched.push(t);
          continue;
        }
        if (canCat) {
          updCat.run(rule.categoryId, now, t.id);
          categorized++;
        }
        if (canRen) {
          updRen.run(renameTo, renameKey, now, t.id);
          renamed++;
        }
        if (rule.isRecurring) recMatched.push(t);
        applied++;
      }
    });

    if (rule.isRecurring && recMatched.length) {
      ensureRuleRecurring(person, rule, recMatched, { forceManual });
    }

    return { applied, categorized, renamed, skippedManual };
  }

  /** Crée/enregistre une règle et la rétro-applique (toutes les lignes éligibles ou sous-ensemble applyIds), jamais sur verrous manuels sauf forceManual. */
  function createAndApplyRule(person, { matchType, pattern, direction, minAmount, maxAmount, categoryId, renameTo, isRecurring, recurringCadence, priority, source = 'user', applyIds = null, applyAll = true, forceManual = false }) {
    const rule = budgetStore.saveRule(person, { matchType, pattern, direction, minAmount, maxAmount, categoryId, renameTo, isRecurring, recurringCadence, priority, source });
    let stats = { applied: 0, categorized: 0, renamed: 0, skippedManual: 0 };
    if (applyAll || Array.isArray(applyIds)) {
      stats = applyRule(person, rule, { applyIds, forceManual });
    }
    return { rule, ...stats };
  }

  /**
   * Réapplique une règle précise (ruleId) ou l'ensemble des règles (par priorité) + base d'enseignes.
   * - forceAuto=false : classe les opérations encore sans catégorie et applique les renommages manquants.
   * - forceAuto=true  : réévalue toutes les opérations non verrouillées manuellement (corrige les anciennes classifications auto).
   */
  function reapplyRules(person, { ruleId = null, forceAuto = false, forceManual = false, dryRun = false, today = parisDate() } = {}) {
    budgetStore.ensureCategories(person);
    if (ruleId !== null && ruleId !== undefined) {
      const rule = budgetStore.getRule(person, ruleId);
      if (!rule) throw new Error(`Règle introuvable : #${ruleId}.`);
      if (dryRun) {
        const preview = previewRule(person, rule, { forceManual });
        return {
          dryRun: true,
          ruleId: rule.id,
          categorized: preview.wouldCategorize,
          renamed: preview.wouldRename,
          skippedManual: preview.skippedManual,
          sample: preview.sample.slice(0, 30),
        };
      }
      const res = applyRule(person, rule, { forceManual });
      detectRecurring(person, today);
      return { dryRun: false, ruleId: rule.id, ...res };
    }

    const rules = budgetStore.listRules(person);
    const cats = budgetStore.listCategories(person);
    const bySlug = new Map(cats.filter((c) => c.slug).map((c) => [c.slug, c]));
    const all = budgetStore.listTransactions(person, { onlyBudgetAccounts: true, all: true, withTotal: false }).items;

    const actions = [];
    const recMatchedByRule = new Map();
    let byRule = 0;
    let byBrand = 0;
    let renamed = 0;

    for (const t of all) {
      if (t.excluded) continue;
      let matchedRule = null;
      for (const r of rules) {
        if (ruleMatches(r, t)) {
          matchedRule = r;
          break;
        }
      }
      if (matchedRule?.isRecurring) {
        if (!recMatchedByRule.has(matchedRule.id)) recMatchedByRule.set(matchedRule.id, { rule: matchedRule, txs: [] });
        recMatchedByRule.get(matchedRule.id).txs.push(t);
      }

      let nextCatId = t.categoryId;
      let nextCatSource = t.categorySource;
      let nextBrandSlug = t.brandSlug;
      let catChanged = false;
      const canRecat = (!t.categoryManual || forceManual) && (forceAuto || t.categoryId === null);

      if (canRecat) {
        if (matchedRule) {
          if (t.categoryId !== matchedRule.categoryId || t.categorySource !== 'rule') {
            nextCatId = matchedRule.categoryId;
            nextCatSource = 'rule';
            catChanged = true;
            byRule++;
          }
        } else if (t.categoryId === null || (forceAuto && t.categorySource !== 'transfer_pair')) {
          const brand = (t.brandSlug && kb.get(t.brandSlug)) || kb.match(t.merchantLabel, t.counterparty || '', t.description || '');
          if (brand) {
            const cat = resolveBrandCategory(bySlug, brand.category);
            if (cat && !budgetStore.hasChildren(person, cat.id)) {
              const okSign = cat.kind === 'transfer' || (cat.kind === 'expense' && t.amount < 0) || (cat.kind === 'income' && t.amount > 0);
              if (okSign && t.categoryId !== cat.id) {
                nextCatId = cat.id;
                nextCatSource = 'brand';
                nextBrandSlug = brand.slug;
                catChanged = true;
                byBrand++;
              }
            }
          }
        }
      }

      let nextLabel = t.merchantLabel;
      let renChanged = false;
      if (matchedRule?.renameTo && (!t.merchantManual || forceManual) && t.merchantLabel !== matchedRule.renameTo) {
        nextLabel = matchedRule.renameTo;
        renChanged = true;
        renamed++;
      }

      if (catChanged || renChanged) {
        actions.push({
          id: t.id,
          date: t.date,
          amount: t.amount,
          oldLabel: t.merchantLabel,
          newLabel: nextLabel,
          oldCategoryId: t.categoryId,
          newCategoryId: nextCatId,
          newCategorySource: nextCatSource,
          newBrandSlug: nextBrandSlug,
          catChanged,
          renChanged,
        });
      }
    }

    if (!dryRun) {
      if (actions.length) {
        const now = new Date().toISOString();
        const updCat = db.prepare('UPDATE bank_transactions SET category_id = ?, category_source = ?, category_manual = 0, brand_slug = COALESCE(brand_slug, ?), updated_at = ? WHERE id = ?');
        const updRen = db.prepare('UPDATE bank_transactions SET merchant_label = ?, merchant_key = ?, merchant_manual = 0, updated_at = ? WHERE id = ?');
        tx(() => {
          for (const a of actions) {
            if (a.catChanged) updCat.run(a.newCategoryId, a.newCategorySource, a.newBrandSlug, now, a.id);
            if (a.renChanged) updRen.run(a.newLabel, matchKey(a.newLabel), now, a.id);
          }
        });
      }
      for (const { rule, txs } of recMatchedByRule.values()) {
        ensureRuleRecurring(person, rule, txs, { forceManual });
      }
      if (actions.length || recMatchedByRule.size) {
        detectRecurring(person, today);
      }
    }

    return {
      dryRun,
      categorized: byRule + byBrand,
      byRule,
      byBrand,
      renamed,
      totalModifiees: actions.length,
      sample: actions.slice(0, 30).map((a) => ({
        id: a.id,
        date: a.date,
        montant: a.amount,
        avantLibelle: a.oldLabel,
        apresLibelle: a.newLabel,
        avantCategorieId: a.oldCategoryId,
        apresCategorieId: a.newCategoryId,
      })),
    };
  }

  /**
   * 4. Détection automatique des abonnements et opérations récurrentes (13 derniers mois).
   * Ne ressuscite jamais une série 'ignored'. Auto-confirme si ≥ 3 occurrences, montant fixe et confiance ≥ 0,80.
   * Détecte les changements de prix (> 5 % et ≥ 0,01 €) sur les séries confirmées, rattache recurring_id même
   * pour les séries confirmées manuellement à 1 occurrence, ne purge jamais une série confirmée manuellement,
   * et purge les séries auto-détectées devenues orphelines. Une série déjà confirmée survit à une forte
   * hausse de prix, à un mois sauté ou à un achat isolé chez le même marchand.
   */
  function detectRecurring(person, today = parisDate()) {
    budgetStore.ensureCategories(person);
    enrichTransactions(person);
    const from = addDays(today, -400);
    const cats = new Map(budgetStore.listCategories(person).map((c) => [c.id, c]));
    const allBookRows = budgetStore.listTransactions(person, { status: 'BOOK', onlyBudgetAccounts: true, all: true, withTotal: false }).items
      .filter((t) => t.merchantKey && !t.excluded);

    const allGroups = new Map();
    const groups = new Map();
    for (const t of allBookRows) {
      const direction = t.amount < 0 ? 'expense' : 'income';
      const k = `${t.merchantKey}|${direction}`;
      if (!allGroups.has(k)) allGroups.set(k, []);
      allGroups.get(k).push(t);

      if (t.date >= from) {
        const cat = t.categoryId ? cats.get(t.categoryId) : null;
        if (!cat || cat.kind !== 'transfer') {
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(t);
        }
      }
    }

    const existing = new Map(budgetStore.listRecurring(person).map((r) => [`${r.merchantKey}|${r.direction}`, r]));
    const now = new Date().toISOString();
    const ins = db.prepare(`INSERT INTO budget_recurring
      (person, merchant_key, label, direction, cadence, amount_kind, amount, previous_amount, price_changed_at, confidence, status, auto_confirmed_at, category_id, last_date, next_due_date, occurrences, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const upd = db.prepare(`UPDATE budget_recurring
      SET label = ?, cadence = ?, amount_kind = ?, amount = ?, previous_amount = ?, price_changed_at = ?, confidence = ?, status = ?, auto_confirmed_at = ?, category_id = COALESCE(?, category_id), last_date = ?, next_due_date = ?, occurrences = ?, updated_at = ?
      WHERE id = ?`);
    const updManualConfirmed = db.prepare(`UPDATE budget_recurring
      SET amount = ?, previous_amount = ?, price_changed_at = ?, category_id = COALESCE(?, category_id), last_date = ?, next_due_date = ?, occurrences = ?, updated_at = ?
      WHERE id = ?`);
    const linkTx = db.prepare('UPDATE bank_transactions SET recurring_id = ? WHERE id = ?');
    const unlinkRec = db.prepare('UPDATE bank_transactions SET recurring_id = NULL WHERE recurring_id = ?');
    const delRec = db.prepare('DELETE FROM budget_recurring WHERE id = ?');

    let detected = 0;
    let priceChanges = 0;
    let pruned = 0;
    const validKeys = new Set();

    tx(() => {
      for (const [key, list] of groups) {
        if (list.length < 2) continue;
        // Tri chronologique, 1 occurrence par date (évite deux achats le même jour).
        const ordered = [...list].sort((a, b) => a.date.localeCompare(b.date));
        const byDate = [];
        for (const item of ordered) {
          if (!byDate.length || byDate.at(-1).date !== item.date) byDate.push(item);
        }
        if (byDate.length < 2) continue;

        const gaps = [];
        for (let i = 1; i < byDate.length; i++) gaps.push(daysBetween(byDate[i - 1].date, byDate[i].date));
        const band = CADENCE_BANDS.find((b) => gaps.every((g) => g >= b.min && g <= b.max));
        if (!band) continue;
        // Pour l'hebdomadaire, exiger au moins 3 occurrences.
        if (band.cadence === 'weekly' && byDate.length < 3) continue;

        const amounts = byDate.map((x) => Math.abs(x.amount));
        const sortedAmts = [...amounts].sort((a, b) => a - b);
        const med = median(sortedAmts);
        if (!(med > 0)) continue;
        const spread = (sortedAmts.at(-1) - sortedAmts[0]) / med;
        if (spread > 0.4) continue;
        const amountKind = spread <= 0.15 ? 'fixed' : 'variable';

        const avgDev = gaps.reduce((s, g) => s + Math.abs(g - band.target) / band.target, 0) / gaps.length;
        const regularity = Math.max(0, Math.min(1, 1 - avgDev * 2.5));
        const amountStability = Math.max(0, Math.min(1, 1 - spread / 0.4));
        const volumeScore = Math.min(1, byDate.length / 6);
        const confidence = round2(0.45 * regularity + 0.35 * amountStability + 0.2 * volumeScore);
        if (confidence < 0.55) continue;

        validKeys.add(key);
        const latest = byDate.at(-1);
        const latestAmt = round2(Math.abs(latest.amount));
        const direction = latest.amount < 0 ? 'expense' : 'income';
        const label = latest.merchantLabel || latest.counterparty || latest.merchantKey;
        const nextDue = nextCadenceDate(latest.date, band.cadence, billingDay(byDate.map((x) => x.date)));
        const autoConfirmEligible = byDate.length >= 3 && amountKind === 'fixed' && confidence >= 0.8;

        const ex = existing.get(key);
        let recId;
        if (ex) {
          if (ex.status === 'ignored') {
            unlinkRec.run(ex.id);
            continue; // Ne ressuscite jamais une série ignorée.
          }
          let nextStatus = ex.status;
          let autoConfirmedAt = ex.autoConfirmedAt;
          if (ex.status === 'suggested' && autoConfirmEligible) {
            nextStatus = 'confirmed';
            autoConfirmedAt = now;
          }
          let prevAmt = ex.previousAmount;
          let priceChangedAt = ex.priceChangedAt;
          const isNewer = latest.date > ex.lastDate;
          if (nextStatus === 'confirmed' && isNewer) {
            const delta = Math.abs(latestAmt - ex.amount);
            if (delta >= 0.01 && ex.amount > 0 && delta / ex.amount > 0.05) {
              prevAmt = ex.amount;
              priceChangedAt = latest.date;
              priceChanges++;
            }
          }
          upd.run(label, band.cadence, amountKind, latestAmt, prevAmt, priceChangedAt, confidence, nextStatus, autoConfirmedAt, latest.categoryId, latest.date, nextDue, byDate.length, now, ex.id);
          recId = ex.id;
        } else {
          const initialStatus = autoConfirmEligible ? 'confirmed' : 'suggested';
          const autoAt = autoConfirmEligible ? now : null;
          const res = ins.run(person, latest.merchantKey, label, direction, band.cadence, amountKind, latestAmt, confidence, initialStatus, autoAt, latest.categoryId, latest.date, nextDue, byDate.length, now, now);
          recId = Number(res.lastInsertRowid);
          detected++;
        }
        const toLink = allGroups.get(key) || list;
        for (const item of toLink) linkTx.run(recId, item.id);
      }

      // Séries existantes hors validKeys :
      // - ignorées : garantit l'absence de recurring_id
      // - suggérées ou auto-confirmées devenues orphelines : purge
      // - confirmées manuellement (auto_confirmed_at IS NULL) : JAMAIS purgées, et on rattache leurs opérations
      //   actives (même s'il n'y a que 0 ou 1 occurrence sur la fenêtre courante).
      for (const [key, ex] of existing) {
        if (validKeys.has(key)) continue;
        if (ex.status === 'ignored') {
          unlinkRec.run(ex.id);
          continue;
        }
        if (ex.status === 'suggested' || (ex.autoConfirmedAt && !stillRecurring(ex, allGroups.get(key) || []))) {
          unlinkRec.run(ex.id);
          delRec.run(ex.id);
          pruned++;
          continue;
        }
        if (ex.status === 'confirmed') {
          const matches = allGroups.get(key) || [];
          unlinkRec.run(ex.id);
          for (const item of matches) linkTx.run(ex.id, item.id);
          if (matches.length > 0) {
            const ordered = [...matches].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
            const latest = nextOccurrence(ex, ordered) || ordered.at(-1);
            const occCount = new Set(ordered.map((x) => x.date)).size;
            let nextAmt = ex.amount;
            let prevAmt = ex.previousAmount;
            let priceChangedAt = ex.priceChangedAt;
            let nextLastDate = ex.lastDate;
            let nextDue = ex.nextDueDate;
            if (latest.date > ex.lastDate && nextOccurrence(ex, ordered)) {
              const latestAmt = round2(Math.abs(latest.amount));
              const delta = Math.abs(latestAmt - ex.amount);
              if (delta >= 0.01 && ex.amount > 0 && delta / ex.amount > 0.05) {
                prevAmt = ex.amount;
                priceChangedAt = latest.date;
                priceChanges++;
              }
              nextAmt = latestAmt;
              nextLastDate = latest.date;
              nextDue = nextCadenceDate(latest.date, ex.cadence, billingDay([...ordered.filter((x) => x.date < latest.date).map((x) => x.date), latest.date]));
            }
            updManualConfirmed.run(nextAmt, prevAmt, priceChangedAt, latest.categoryId, nextLastDate, nextDue, occCount, now, ex.id);
          }
        }
      }
    });

    return { detected, priceChanges, pruned };
  }

  /**
   * Filet de sécurité idempotent : garantit qu'une opération non verrouillée manuellement
   * (ex. promue PDNG → BOOK ou enrichie avec une description plus riche) qui correspond à une règle
   * avec renameTo porte bien le libellé et la clé renommés avant detectRecurring().
   */
  function syncRuleRenames(person) {
    const rules = budgetStore.listRules(person);
    if (!rules.some((r) => r.renameTo)) return 0;
    const rows = budgetStore.listTransactions(person, { onlyBudgetAccounts: true, all: true, withTotal: false }).items;
    const toRename = [];
    for (const t of rows) {
      if (t.excluded || t.merchantManual || t.categoryManual) continue;
      let matchedRule = null;
      for (const r of rules) {
        if (ruleMatches(r, t)) {
          matchedRule = r;
          break;
        }
      }
      if (!matchedRule?.renameTo) continue;
      const targetKey = matchKey(matchedRule.renameTo);
      if (t.merchantLabel !== matchedRule.renameTo || t.merchantKey !== targetKey) {
        toRename.push({ id: t.id, label: matchedRule.renameTo, key: targetKey });
      }
    }
    if (!toRename.length) return 0;
    const now = new Date().toISOString();
    const upd = db.prepare('UPDATE bank_transactions SET merchant_label = ?, merchant_key = ?, updated_at = ? WHERE id = ?');
    tx(() => {
      for (const item of toRename) {
        upd.run(item.label, item.key, now, item.id);
      }
    });
    return toRename.length;
  }

  /** Pipeline complet exécuté après chaque synchro DSP2 ou changement de périmètre de compte. */
  function processAfterSync(person, today = parisDate()) {
    const enriched = enrichTransactions(person);
    const paired = pairInternalTransfers(person, today);
    const categorized = categorizeUncategorized(person);
    const ruleRenamed = syncRuleRenames(person);
    const recurring = detectRecurring(person, today);
    return { enriched, paired, ...categorized, renamed: (categorized.renamed || 0) + ruleRenamed, recurring };
  }

  /** Prochaine date de salaire estimée (série récurrente Salaire confirmée, sinon jour de paie habituel des mois précédents). */
  function nextSalary(person, today = parisDate()) {
    budgetStore.ensureCategories(person);
    const categories = budgetStore.listCategories(person);
    const root = categories.find((c) => c.slug === 'salaire');
    if (!root) return null;
    const ids = new Set(categories.filter((c) => c.id === root.id || c.parentId === root.id).map((c) => c.id));
    const salarySeries = budgetStore.listRecurring(person).filter((r) => ids.has(r.categoryId));
    const salaryTxs = budgetStore.listTransactions(person, {
      categoryIds: [...ids],
      direction: 'credit',
      from: addDays(today, -200),
      to: today,
      limit: 100,
      withTotal: false,
    }).items.map((t) => ({ date: t.date, amount: t.amount }));
    return predictNextSalaryDate({ salarySeries, salaryTxs, today });
  }

  /** Synthèse des abonnements, avec le reste à payer avant le prochain salaire. */
  function recurring(person, today = parisDate()) {
    return recurringSummary(budgetStore.listRecurring(person), today, { nextSalary: nextSalary(person, today) });
  }

  /** Liste des opérations en appliquant le report virtuel du salaire (budgetDate) si actif. */
  function listTransactions(person, filters = {}) {
    const settings = readSettings(person);
    const salaryCarryoverDay = carryoverDayOf(settings);
    if (!salaryCarryoverDay) return budgetStore.listTransactions(person, filters);

    const catById = new Map(budgetStore.listCategories(person, { includeArchived: true }).map((c) => [c.id, c]));
    const from = filters.from && DATE_ISO_RE.test(filters.from) ? filters.from : null;
    const to = filters.to && DATE_ISO_RE.test(filters.to) ? filters.to : null;

    if (!filters.uncategorized && (from || to)) {
      const sqlFrom = from ? addDays(from, -12) : undefined;
      const raw = budgetStore.listTransactions(person, { ...filters, from: sqlFrom, to: to || undefined, all: true, offset: 0, withTotal: false }).items;
      const filtered = filterByBudgetRange(raw, { from, to, catById, salaryCarryoverDay });
      const limit = Math.min(2000, Math.max(1, Number(filters.limit) || 200));
      const offset = Math.max(0, Number(filters.offset) || 0);
      return { total: filtered.length, items: filtered.slice(offset, offset + limit) };
    }

    const res = budgetStore.listTransactions(person, filters);
    return {
      total: res.total,
      items: res.items.map((t) => {
        const bd = effectiveBudgetDate(t, catById, salaryCarryoverDay);
        return bd && bd !== t.date ? { ...t, budgetDate: bd } : t;
      }),
    };
  }

  /**
   * Synthèse complète d'une période pour l'UI (/budget/overview) et le MCP.
   * bundle : 'period' joint les opérations actives de la période ; 'full' joint aussi
   * catégories, comptes, règles et abonnements complets (déjà chargés en mémoire) en une seule requête.
   */
  function overview(person, { mode = 'cycle', anchor = null, flowMode = 'net', today = parisDate(), bundle = null } = {}) {
    budgetStore.ensureCategories(person);
    const settings = readSettings(person);
    const cycleStartDay = settings?.budget?.cycleStartDay || 1;
    const salaryCarryoverDay = carryoverDayOf(settings);
    const effFlowMode = flowMode === 'gross' ? 'gross' : 'net';
    const range = cycleRange(anchor || today, cycleStartDay, mode === 'year' ? 'year' : 'cycle', today, labelLang());
    const categories = budgetStore.listCategories(person);
    const catById = new Map(categories.map((c) => [c.id, c]));
    const accounts = budgetStore.listAllAccounts(person);
    const rawTx = budgetStore.listTransactions(person, {
      from: salaryCarryoverDay > 0 ? addDays(range.from, -12) : range.from,
      to: range.to,
      onlyBudgetAccounts: true,
      all: true,
      withTotal: false,
    }).items;
    const transactions = salaryCarryoverDay > 0
      ? filterByBudgetRange(rawTx, { from: range.from, to: range.to, catById, salaryCarryoverDay })
      : rawTx;

    const spending = spendingByCategory({ transactions, categories, flowMode: effFlowMode });
    const flow = buildCashflowGraph({ transactions, categories, accounts, flowMode: effFlowMode });
    const envelopes = envelopeProgress({
      envelopes: budgetStore.listEnvelopes(person),
      transactions,
      categories,
      range,
      today,
    });
    const recurringRes = recurring(person, today);
    const uncategorizedTotal = typeof budgetStore.countUncategorized === 'function'
      ? budgetStore.countUncategorized(person, { onlyBudgetAccounts: true })
      : budgetStore.listTransactions(person, { uncategorized: true, onlyBudgetAccounts: true, limit: 1 }).total;

    const res = {
      range,
      cycleStartDay,
      salaryCarryoverDay,
      flowMode: effFlowMode,
      kpis: {
        income: spending.totalIncome,
        expense: spending.totalExpense,
        net: spending.net,
        saved: flow.saved,
        savedCash: flow.savedCash,
        invested: flow.invested,
        unspent: flow.unspent,
        savingsRatePct: flow.savingsRatePct,
        pendingCount: spending.pendingCount,
        pendingExpense: spending.pendingExpense,
        uncategorizedInPeriod: spending.uncategorizedCount,
        uncategorizedTotal,
      },
      flow,
      spending: spending.groups,
      income: spending.incomeGroups,
      envelopes,
      recurring: {
        monthlyExpense: recurringRes.monthlyExpense,
        monthlyIncome: recurringRes.monthlyIncome,
        next30Net: recurringRes.next30Net,
        untilSalary: recurringRes.untilSalary,
        upcoming: recurringRes.upcoming.slice(0, 8),
        activity: recurringRes.activity.slice(0, 8),
        suggestedCount: recurringRes.items.filter((x) => x.status === 'suggested').length,
      },
    };

    if (bundle === 'period' || bundle === 'full') {
      // 2 000 opérations au plus envoyées à la page ; complete = false s'il en manque.
      res.periodTransactions = { items: transactions.slice(0, 2000), complete: transactions.length <= 2000 };
    }
    if (bundle === 'full') {
      res.categories = categories;
      res.accounts = accounts;
      res.recurringFull = recurringRes;
      res.rules = budgetStore.listRules(person);
    }
    return res;
  }

  /** Résumé du taux d'épargne constaté (cycle courant, 3 mois, 12 mois) + estimation dépenses essentielles. */
  function indicatorsContext(person, today = parisDate()) {
    budgetStore.ensureCategories(person);
    const settings = readSettings(person);
    const cycleStartDay = settings?.budget?.cycleStartDay || 1;
    const salaryCarryoverDay = carryoverDayOf(settings);
    const categories = budgetStore.listCategories(person);
    const catById = new Map(categories.map((c) => [c.id, c]));
    const accounts = budgetStore.listAllAccounts(person);
    const curRange = cycleRange(today, cycleStartDay, 'cycle', today, labelLang());
    const last12 = completedCycleRanges(today, cycleStartDay, 12);
    const earliest = last12.at(-1)?.from || curRange.from;

    const allTx = budgetStore.listTransactions(person, {
      from: salaryCarryoverDay > 0 ? addDays(earliest, -12) : earliest,
      to: curRange.to,
      onlyBudgetAccounts: true,
      all: true,
      withTotal: false,
    }).items;

    const months = safetyNetAverage(settings?.profile);
    const essentialEstimate = estimateEssentialExpenses({ transactions: allTx, categories, accounts, cycleStartDay, today, months });
    const spendingEstimate = estimateMonthlySpending({ transactions: allTx, categories, cycleStartDay, today, months });

    const inRange = (from, to) => (salaryCarryoverDay > 0
      ? filterByBudgetRange(allTx, { from, to, catById, salaryCarryoverDay })
      : allTx.filter((t) => t.date >= from && t.date <= to));

    const rateFor = (from, to) => {
      const sub = inRange(from, to);
      if (!sub.length) return null;
      const sp = spendingByCategory({ transactions: sub, categories });
      return sp.totalIncome > 0 ? { income: sp.totalIncome, expense: sp.totalExpense, saved: sp.net, pct: r1((sp.net / sp.totalIncome) * 100) } : null;
    };

    const cur = rateFor(curRange.from, curRange.to);
    const avgOf = (ranges) => {
      let inc = 0;
      let exp = 0;
      let n = 0;
      for (const r of ranges) {
        const sub = inRange(r.from, r.to);
        if (!sub.length) continue;
        const sp = spendingByCategory({ transactions: sub, categories });
        if (sp.totalIncome > 0) {
          inc += sp.totalIncome;
          exp += sp.totalExpense;
          n++;
        }
      }
      return n > 0 && inc > 0 ? r1(((inc - exp) / inc) * 100) : null;
    };

    const budgetSummary = cur || avgOf(last12.slice(0, 3)) !== null || avgOf(last12) !== null
      ? {
          cycleLabel: curRange.label,
          cycleIncome: cur?.income ?? null,
          cycleExpense: cur?.expense ?? null,
          cycleSaved: cur?.saved ?? null,
          cyclePct: cur?.pct ?? null,
          avg3mPct: avgOf(last12.slice(0, 3)),
          avg12mPct: avgOf(last12),
        }
      : null;

    return { budgetSummary, essentialEstimate, spendingEstimate };
  }

  /** Résumé budget d'un mois civil donné (« AAAA-MM ») pour le bilan mensuel par email. */
  function monthSummary(person, month) {
    if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return null;
    const from = `${month}-01`;
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const to = `${month}-${String(lastDay).padStart(2, '0')}`;
    const settings = readSettings(person);
    const salaryCarryoverDay = carryoverDayOf(settings);
    const categories = budgetStore.listCategories(person);
    const rawTx = budgetStore.listTransactions(person, {
      from: salaryCarryoverDay > 0 ? addDays(from, -12) : from,
      to,
      onlyBudgetAccounts: true,
      all: true,
      withTotal: false,
    }).items;
    const transactions = salaryCarryoverDay > 0
      ? filterByBudgetRange(rawTx, { from, to, catById: new Map(categories.map((c) => [c.id, c])), salaryCarryoverDay })
      : rawTx;
    if (!transactions.length) return null;
    const sp = spendingByCategory({ transactions, categories });
    const savingsRatePct = sp.totalIncome > 0 ? r1((sp.net / sp.totalIncome) * 100) : null;
    return {
      month,
      count: transactions.length,
      income: sp.totalIncome,
      expense: sp.totalExpense,
      net: sp.net,
      savingsRatePct,
      topCategories: sp.groups.slice(0, 5).map((g) => ({ name: g.name, total: g.total, pct: g.pct })),
    };
  }

  /**
   * Conditions d'alerte Budget, notifiées en push comme les autres alertes :
   * - changement de prix (> 5 %) d'un abonnement confirmé sur les 30 derniers jours, hausse ou baisse
   *   (réglage budget.alertPriceChange) ;
   * - nouveau prélèvement récurrent détecté sur les 30 derniers jours (réglage budget.alertNewRecurring).
   *   Seulement pour une enseigne apparue récemment, alors que l'historique bancaire remonte bien avant :
   *   la première synchro, qui découvre tous les abonnements d'un coup, n'en signale aucun.
   */
  // lang : langue de l'instance ('en' pour l'anglais, français sinon).
  function alertConditions(person, today = parisDate(), lang = null) {
    const en = lang === 'en';
    const settings = readSettings(person);
    const priceOn = settings?.budget?.alertPriceChange !== false;
    const newOn = settings?.budget?.alertNewRecurring !== false;
    if (!priceOn && !newOn) return [];
    const cutoff = addDays(today, -30);
    const loc = en ? 'en-GB' : 'fr-FR';
    const money = (v) => (en ? `€${v.toLocaleString(loc, { minimumFractionDigits: 2 })}` : `${v.toLocaleString(loc, { minimumFractionDigits: 2 })} €`);
    const dmy = (d) => d.split('-').reverse().join('/');
    const out = [];
    const list = budgetStore.listRecurring(person).filter((r) => r.direction === 'expense' && r.status !== 'ignored');
    if (priceOn) {
      for (const r of list) {
        if (r.status !== 'confirmed') continue;
        if (!r.priceChangedAt || r.priceChangedAt < cutoff || r.previousAmount === null || r.amount === r.previousAmount) continue;
        const up = r.amount > r.previousAmount;
        const diffPct = r.previousAmount > 0 ? r1(((r.amount - r.previousAmount) / r.previousAmount) * 100) : null;
        const pct = diffPct === null ? '?' : `${diffPct > 0 ? '+' : ''}${diffPct}`;
        out.push({
          key: `budget:price:${r.id}:${r.priceChangedAt}`,
          kind: 'event',
          level: 'warn',
          title: en
            ? `Subscription price ${up ? 'rise' : 'drop'}: ${r.label} (${pct}%)`
            : `${up ? 'Hausse' : 'Baisse'} d’abonnement : ${r.label} (${pct} %)`,
          text: en
            ? `${r.label} went from ${money(r.previousAmount)} to ${money(r.amount)} on ${dmy(r.priceChangedAt)}.`
            : `${r.label} est passé de ${money(r.previousAmount)} à ${money(r.amount)} le ${dmy(r.priceChangedAt)}.`,
        });
      }
    }
    if (newOn) {
      const fresh = list.filter((r) => r.createdAt && r.createdAt.slice(0, 10) >= cutoff);
      const historyStart = fresh.length ? db.prepare('SELECT MIN(date) AS d FROM bank_transactions WHERE person = ?').get(person)?.d : null;
      const firstOf = db.prepare('SELECT MIN(date) AS d FROM bank_transactions WHERE person = ? AND recurring_id = ?');
      const every = {
        weekly: ['week', 'semaine'], monthly: ['month', 'mois'], bimonthly: ['2 months', '2 mois'], quarterly: ['quarter', 'trimestre'],
        semiannual: ['6 months', '6 mois'], annual: ['year', 'an'],
      };
      for (const r of fresh) {
        const band = CADENCE_BANDS.find((b) => b.cadence === r.cadence);
        const first = firstOf.get(person, r.id)?.d;
        if (!band || !first || !historyStart) continue;
        // Série née récemment (2 périodes + marge) et enseigne absente des 60 premiers jours d'historique.
        if (first < addDays(today, -Math.round(2 * band.target + 15))) continue;
        if (addDays(historyStart, 60) > first) continue;
        const per = every[r.cadence] || [r.cadence, r.cadence];
        const toConfirm = r.status === 'suggested';
        out.push({
          key: `budget:new:${r.merchantKey}:${first}`,
          kind: 'event',
          level: 'warn',
          title: en
            ? `New recurring payment: ${r.label} (${money(r.amount)}/${per[0]})`
            : `Nouveau prélèvement récurrent : ${r.label} (${money(r.amount)}/${per[1]})`,
          text: en
            ? `${r.occurrences} payments since ${dmy(first)}.${toConfirm ? ' Confirm or ignore it in Budget > Subscriptions.' : ''}`
            : `${r.occurrences} prélèvement${r.occurrences > 1 ? 's' : ''} depuis le ${dmy(first)}.${toConfirm ? ' À confirmer ou ignorer dans Budget > Abos.' : ''}`,
        });
      }
    }
    return out;
  }

  /**
   * Nettoyage idempotent (exécuté au démarrage ou à la demande) :
   * - purge les opérations DSP2 résiduelles des comptes dont Opérations ET Budget sont désactivés ;
   * - ré-harmonise les anciens libellés CARTE / CB*xxxx ;
   * - recatégorise et purge les abonnements auto-détectés orphelins des patrimoines touchés.
   */
  function cleanupStaleData(today = parisDate()) {
    const touched = new Set();
    let purged = 0;
    const hasBank = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bank_accounts'").get();
    if (hasBank) {
      const staleAccounts = db.prepare(`SELECT ba.id, ba.person
        FROM bank_accounts ba
        WHERE ba.sync_tx = 0 AND ba.in_budget = 0
          AND EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.person = ba.person AND bt.bank_account_id = ba.id AND bt.source = 'dsp2')`).all();
      for (const a of staleAccounts) {
        purged += budgetStore.purgeBankAccountTransactions(a.person, a.id).deleted;
        db.prepare('UPDATE bank_accounts SET tx_synced_at = NULL, tx_cursor_date = NULL WHERE id = ?').run(a.id);
        touched.add(a.person);
      }
    }
    let enriched = 0;
    for (const p of store.people()) {
      const n = enrichTransactions(p.id);
      if (n > 0) {
        enriched += n;
        touched.add(p.id);
      }
      const legacyRec = db.prepare(`SELECT 1 FROM budget_recurring
        WHERE person = ? AND (status = 'suggested' OR auto_confirmed_at IS NOT NULL)
          AND (merchant_key LIKE 'carte %' OR merchant_key LIKE '% cb %' OR label LIKE 'Carte %' OR label LIKE '%Cb*%') LIMIT 1`).get(p.id);
      if (legacyRec) touched.add(p.id);
    }
    for (const pid of touched) {
      categorizeUncategorized(pid);
      detectRecurring(pid, today);
    }
    return { purged, enriched, touched: touched.size };
  }

  return {
    kb,
    enrichTransactions,
    pairInternalTransfers,
    categorizeUncategorized,
    previewRule,
    applyRule,
    createAndApplyRule,
    reapplyRules,
    detectRecurring,
    nextSalary,
    recurring,
    processAfterSync,
    cleanupStaleData,
    listTransactions,
    overview,
    indicatorsContext,
    monthSummary,
    alertConditions,
  };
}
