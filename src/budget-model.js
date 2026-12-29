// Calculs purs du module Budget & Cashflow : cycles de paie, agrégations par
// catégorie (arbre 2 niveaux), graphe de flux Sankey à conservation stricte,
// suivi d'enveloppes, statut runtime des abonnements et estimation des dépenses
// essentielles.
//
// Module pur (aucune dépendance) : utilisé par le serveur, le MCP, le bilan
// mensuel, les tests et les pages /patrimoine et /app (servi sur /budget-model.js).

import { parisDate } from './patrimoine-model.js';

const round2 = (v) => Math.round(Number(v) * 100) / 100;
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const MONTHS_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT_FR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MONTHS_FULL_FR = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

function activeLang(lang) {
  if (lang === 'en' || lang === 'fr') return lang;
  if (typeof globalThis !== 'undefined' && globalThis.WL_I18N && typeof globalThis.WL_I18N.getLang === 'function') {
    return globalThis.WL_I18N.getLang() === 'fr' ? 'fr' : 'en';
  }
  return 'en';
}
const monthsShort = (lang) => (activeLang(lang) === 'fr' ? MONTHS_SHORT_FR : MONTHS_SHORT_EN);
const monthsFull = (lang) => (activeLang(lang) === 'fr' ? MONTHS_FULL_FR : MONTHS_FULL_EN);

function daysInMonth(year, month1) {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

function fmtDate(year, month1, day) {
  return `${year}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function addMonthsYM(y, m, delta) {
  const idx = y * 12 + (m - 1) + delta;
  return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
}

function clampDay(y, m, day) {
  return Math.min(day, daysInMonth(y, m));
}

function addDays(iso, delta) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

/**
 * Calcule la fenêtre de dates { from, to, label, anchor, mode } pour une date d'ancre,
 * un jour de début de cycle (1..28) et un mode ('cycle' | 'year').
 */
export function cycleRange(anchorDate, cycleStartDay = 1, mode = 'cycle', today = parisDate(), lang) {
  const ms = monthsShort(lang);
  const startDay = Math.max(1, Math.min(28, Math.round(Number(cycleStartDay) || 1)));
  const effToday = parseDate(today) ? today : parisDate();
  const safeAnchor = parseDate(anchorDate) && anchorDate <= effToday ? anchorDate : effToday;
  const p = parseDate(safeAnchor);
  const t = parseDate(effToday);

  if (mode === 'year') {
    const from = `${p.y}-01-01`;
    const to = p.y >= t.y ? effToday : `${p.y}-12-31`;
    return { from, to, label: String(p.y), anchor: safeAnchor, mode: 'year' };
  }

  if (startDay === 1) {
    const from = fmtDate(p.y, p.m, 1);
    const to = fmtDate(p.y, p.m, daysInMonth(p.y, p.m));
    return { from, to, label: `${ms[p.m - 1]} ${p.y}`, anchor: safeAnchor, mode: 'cycle' };
  }

  let startYM;
  let endYM;
  if (p.d >= startDay) {
    startYM = { y: p.y, m: p.m };
    endYM = addMonthsYM(p.y, p.m, 1);
  } else {
    startYM = addMonthsYM(p.y, p.m, -1);
    endYM = { y: p.y, m: p.m };
  }
  const from = fmtDate(startYM.y, startYM.m, clampDay(startYM.y, startYM.m, startDay));
  const nextStart = fmtDate(endYM.y, endYM.m, clampDay(endYM.y, endYM.m, startDay));
  const to = addDays(nextStart, -1);
  // Libellé basé sur le mois d'arrivée (celui qui contient la majorité des jours du cycle).
  const label = `${ms[endYM.m - 1]} ${endYM.y}`;
  return { from, to, label, anchor: safeAnchor, mode: 'cycle' };
}

/** Décale l'ancre d'une période (+1 / -1), sans jamais dépasser today. */
export function shiftAnchor(anchorDate, delta, cycleStartDay = 1, mode = 'cycle', today = parisDate()) {
  const effToday = parseDate(today) ? today : parisDate();
  const cur = cycleRange(anchorDate, cycleStartDay, mode, effToday);
  if (mode === 'year') {
    const p = parseDate(cur.from);
    const nextY = p.y + delta;
    const t = parseDate(effToday);
    if (nextY >= t.y) return effToday;
    return `${nextY}-06-15`;
  }
  const fromP = parseDate(cur.from);
  const targetYM = addMonthsYM(fromP.y, fromP.m, delta);
  const candidate = fmtDate(targetYM.y, targetYM.m, clampDay(targetYM.y, targetYM.m, Math.max(1, Math.min(28, Number(cycleStartDay) || 1))));
  return candidate > effToday ? effToday : candidate;
}

/** Renvoie les N derniers cycles strictement terminés avant le cycle en cours. */
export function completedCycleRanges(today = parisDate(), cycleStartDay = 1, count = 6) {
  const cur = cycleRange(today, cycleStartDay, 'cycle', today);
  const out = [];
  let cursorEnd = addDays(cur.from, -1);
  for (let i = 0; i < count; i++) {
    const r = cycleRange(cursorEnd, cycleStartDay, 'cycle', today);
    out.push(r);
    cursorEnd = addDays(r.from, -1);
  }
  return out;
}

/**
 * Retourne la date budgétaire effective (AAAA-MM-JJ) d'une transaction :
 * si salaryCarryoverDay (20..28) est actif et que la transaction est un crédit
 * de la catégorie 'salaire' tombé à partir de ce jour du mois, elle est rattachée
 * au 1er du mois suivant. La date bancaire réelle (tx.date) n'est jamais modifiée.
 */
export function effectiveBudgetDate(tx, catById, salaryCarryoverDay = 0) {
  const iso = tx?.date || '';
  const threshold = Math.round(Number(salaryCarryoverDay) || 0);
  if (threshold < 20 || threshold > 28) return iso;
  if (!(Number(tx?.amount) > 0)) return iso;
  if (!catById || tx?.categoryId === null || tx?.categoryId === undefined) return iso;
  if (catById.get(tx.categoryId)?.slug !== 'salaire') return iso;
  const p = parseDate(iso);
  if (!p || p.d < threshold) return iso;
  const next = addMonthsYM(p.y, p.m, 1);
  return fmtDate(next.y, next.m, 1);
}

/**
 * Filtre une liste de transactions sur la fenêtre budgétaire [from, to] (en utilisant
 * effectiveBudgetDate) et attache en mémoire `budgetDate` lorsqu'elle diffère de `tx.date`.
 */
export function filterByBudgetRange(transactions = [], { from = null, to = null, catById = null, salaryCarryoverDay = 0 } = {}) {
  const map = catById instanceof Map ? catById : new Map((catById || []).map((c) => [c.id, c]));
  const out = [];
  for (const t of transactions || []) {
    const bd = effectiveBudgetDate(t, map, salaryCarryoverDay);
    if (from && bd < from) continue;
    if (to && bd > to) continue;
    out.push(bd && bd !== t.date ? { ...t, budgetDate: bd } : t);
  }
  return out;
}

// ------------------------------------------------------------------ catégories homonymes & filtres transversaux

/**
 * Normalise un nom de catégorie (minuscules, sans accents, singulier simple « assurances » → « assurance »)
 * afin d'identifier les sous-catégories homonymes réparties sous plusieurs parents.
 */
export function normalizeCategoryName(name) {
  const base = String(name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return '';
  return base
    .split(' ')
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');
}

/**
 * Détecte les groupes transversaux de sous-catégories actives partageant le même nom normalisé
 * sous au moins 2 parents distincts (ex. Logement › Assurance + Sport › Assurance).
 */
export function transversalCategoryGroups(categories = []) {
  const active = (categories || []).filter((c) => !c.archived);
  const byId = new Map(active.map((c) => [c.id, c]));
  const buckets = new Map();

  for (const c of active) {
    if (c.parentId === null || c.parentId === undefined) continue;
    const parent = byId.get(c.parentId);
    if (!parent) continue;
    const key = normalizeCategoryName(c.name);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ cat: c, parent });
  }

  const out = [];
  for (const [key, entries] of buckets) {
    const distinctParents = new Set(entries.map((e) => e.parent.id));
    if (distinctParents.size < 2) continue;
    // Libellé d'affichage : privilégie la forme la plus courte (ex. « Assurance » plutôt que « Assurances »).
    const label = [...entries].sort((a, b) => a.cat.name.length - b.cat.name.length)[0].cat.name;
    const parentNames = [];
    for (const e of entries) {
      if (!parentNames.includes(e.parent.name)) parentNames.push(e.parent.name);
    }
    out.push({
      key,
      label,
      categoryIds: entries.map((e) => e.cat.id),
      parentNames,
      categories: entries.map((e) => e.cat),
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'fr'));
}

/**
 * Résout une référence de catégorie en lecture (id, slug exact, chemin « Parent > Enfant »,
 * ou nom normalisé pouvant correspondre à plusieurs sous-catégories homonymes).
 * Renvoie un tableau d'IDs (incluant les enfants si parent) ou null si introuvable.
 */
export function resolveCategoryFilter(categories = [], ref = '') {
  const s = String(ref ?? '').trim();
  if (!s) return null;
  const all = categories || [];
  const active = all.filter((c) => !c.archived);
  const expand = (targets) => {
    const ids = new Set();
    for (const t of targets) {
      ids.add(t.id);
      for (const ch of all) {
        if (ch.parentId === t.id) ids.add(ch.id);
      }
    }
    return [...ids];
  };

  if (/^\d+$/.test(s)) {
    const hit = all.find((c) => c.id === Number(s));
    return hit ? expand([hit]) : null;
  }

  // Chemin explicite « Parent > Enfant » ou « Parent › Enfant ».
  const pathMatch = /^(.+?)\s*[>›]\s*(.+)$/.exec(s);
  if (pathMatch) {
    const pRef = pathMatch[1].trim();
    const cRef = pathMatch[2].trim();
    const pLow = pRef.toLowerCase();
    const pNorm = normalizeCategoryName(pRef);
    const cLow = cRef.toLowerCase();
    const cNorm = normalizeCategoryName(cRef);
    const matchParent = (list) => list.filter((c) => !c.parentId && (c.slug === pLow || c.name.toLowerCase() === pLow || normalizeCategoryName(c.name) === pNorm));
    let parents = matchParent(active);
    if (!parents.length) parents = matchParent(all);
    if (!parents.length) return null;
    const parentIds = new Set(parents.map((p) => p.id));
    const matchChild = (list) => list.filter((c) => parentIds.has(c.parentId) && (c.slug === cLow || c.name.toLowerCase() === cLow || normalizeCategoryName(c.name) === cNorm));
    let children = matchChild(active);
    if (!children.length) children = matchChild(all);
    return children.length ? expand(children) : null;
  }

  // Slug exact unique (priorité aux actives, puis archivées).
  const low = s.toLowerCase();
  const bySlug = active.find((c) => c.slug === low) || all.find((c) => c.slug === low);
  if (bySlug) return expand([bySlug]);

  // Nom exact ou normalisé : renvoie l'union de toutes les correspondances (transversal homonyme).
  const norm = normalizeCategoryName(s);
  const matchName = (list) => list.filter((c) => c.name.toLowerCase() === low || (norm && normalizeCategoryName(c.name) === norm));
  let hits = matchName(active);
  if (!hits.length) hits = matchName(all);
  return hits.length ? expand(hits) : null;
}

// ------------------------------------------------------------------ dépenses par catégorie

/**
 * Agrège revenus et dépenses par catégorie (arbre 2 niveaux, zéro double comptage).
 * Inclut les opérations PDNG dans le budget courant (décision D2) et exclut excluded === true.
 * - flowMode === 'net' (défaut) : une catégorie de dépenses bidirectionnelle en gain net
 *   (< -0,005 €) bascule automatiquement dans incomeGroups (avec netFromExpense: true).
 * - flowMode === 'gross' : chaque opération est routée selon son signe réel (débits en Dépenses,
 *   crédits en Entrées) et toute catégorie racine présente des deux côtés reçoit netBalance = I - E.
 */
export function spendingByCategory({ transactions = [], categories = [], flowMode = 'net' }) {
  const mode = flowMode === 'gross' ? 'gross' : 'net';
  const byId = new Map((categories || []).map((c) => [c.id, c]));
  const leafExpense = new Map();
  const leafIncome = new Map();
  let pendingCount = 0;
  let pendingExpense = 0;
  let uncategorizedExpenseCount = 0;
  let uncategorizedIncomeCount = 0;
  let uncategorizedExpense = 0;
  let uncategorizedIncome = 0;

  for (const t of transactions || []) {
    if (t.excluded) continue;
    const amt = Number(t.amount);
    if (!Number.isFinite(amt) || amt === 0) continue;
    if (t.status === 'PDNG') {
      pendingCount++;
      if (amt < 0) pendingExpense += -amt;
    }
    const cat = t.categoryId ? byId.get(t.categoryId) : null;
    if (!cat) {
      if (amt < 0) {
        uncategorizedExpenseCount++;
        uncategorizedExpense += -amt;
      } else {
        uncategorizedIncomeCount++;
        uncategorizedIncome += amt;
      }
      continue;
    }
    if (cat.kind === 'transfer') continue;
    if (mode === 'gross') {
      if (amt < 0) {
        const cur = leafExpense.get(cat.id) || { id: cat.id, total: 0, count: 0 };
        cur.total += -amt;
        cur.count++;
        leafExpense.set(cat.id, cur);
      } else {
        const cur = leafIncome.get(cat.id) || { id: cat.id, total: 0, count: 0 };
        cur.total += amt;
        cur.count++;
        leafIncome.set(cat.id, cur);
      }
    } else if (cat.kind === 'expense') {
      const val = -amt; // un crédit sur catégorie dépense réduit la dépense nette (ou produit un gain net)
      const cur = leafExpense.get(cat.id) || { id: cat.id, total: 0, count: 0 };
      cur.total += val;
      cur.count++;
      leafExpense.set(cat.id, cur);
    } else if (cat.kind === 'income') {
      const cur = leafIncome.get(cat.id) || { id: cat.id, total: 0, count: 0 };
      cur.total += amt;
      cur.count++;
      leafIncome.set(cat.id, cur);
    }
  }

  function buildRootGroups(leafMap) {
    const groups = new Map();
    for (const [catId, stat] of leafMap) {
      const cat = byId.get(catId);
      if (!cat) continue;
      const root = cat.parentId ? byId.get(cat.parentId) || cat : cat;
      if (!groups.has(root.id)) {
        groups.set(root.id, {
          id: root.id,
          slug: root.slug,
          name: root.name,
          color: root.color || '#64748b',
          essential: !!root.essential,
          total: 0,
          count: 0,
          children: [],
        });
      }
      const g = groups.get(root.id);
      g.total += stat.total;
      g.count += stat.count;
      if (cat.id !== root.id) {
        g.children.push({
          id: cat.id,
          slug: cat.slug,
          name: cat.name,
          color: cat.color || root.color || '#64748b',
          essential: !!cat.essential,
          total: round2(stat.total),
          count: stat.count,
        });
      }
    }
    return [...groups.values()];
  }

  const rawExpenseGroups = buildRootGroups(leafExpense);
  const rawIncomeGroups = buildRootGroups(leafIncome);

  const expenseGroupsRaw = [];
  const incomeGroupsRaw = [];
  let totalExpense = uncategorizedExpense;
  let totalIncome = uncategorizedIncome;

  // Agrégation parente faite avant de décider du côté : dépense nette > 0,005 € ou gain net < -0,005 €.
  for (const g of rawExpenseGroups) {
    if (g.total > 0.005) {
      totalExpense += g.total;
      expenseGroupsRaw.push(g);
    } else if (mode === 'net' && g.total < -0.005) {
      const gain = -g.total;
      totalIncome += gain;
      incomeGroupsRaw.push({
        ...g,
        total: gain,
        netFromExpense: true,
        children: g.children.map((ch) => ({ ...ch, total: round2(-ch.total) })),
      });
    }
  }

  for (const g of rawIncomeGroups) {
    if (g.total > 0.005) {
      totalIncome += g.total;
      incomeGroupsRaw.push(g);
    }
  }

  // En mode brut, attache le solde net (I - E) aux catégories racines présentes des deux côtés.
  if (mode === 'gross') {
    const expById = new Map(expenseGroupsRaw.filter((g) => g.id !== null && g.id !== undefined).map((g) => [g.id, g]));
    for (const inc of incomeGroupsRaw) {
      if (inc.id === null || inc.id === undefined) continue;
      const exp = expById.get(inc.id);
      if (exp) {
        const netBalance = round2(inc.total - exp.total);
        inc.netBalance = netBalance;
        exp.netBalance = netBalance;
      }
    }
  }

  function finalizeGroups(rawList, grandTotal, uncatAmt, uncatCount) {
    const list = rawList
      .map((g) => ({
        ...g,
        total: round2(g.total),
        pct: grandTotal > 0 ? r1((g.total / grandTotal) * 100) : 0,
        children: g.children.sort((a, b) => b.total - a.total),
      }))
      .sort((a, b) => b.total - a.total);
    if (uncatAmt > 0.005) {
      list.push({
        id: null,
        slug: '__uncat__',
        name: 'Non catégorisé',
        color: '#94a3b8',
        essential: false,
        total: round2(uncatAmt),
        count: uncatCount,
        pct: grandTotal > 0 ? r1((uncatAmt / grandTotal) * 100) : 0,
        children: [],
      });
    }
    return list;
  }

  const uncategorizedCount = uncategorizedExpenseCount + uncategorizedIncomeCount;
  const expTotal = round2(Math.max(0, totalExpense));
  const incTotal = round2(Math.max(0, totalIncome));
  return {
    totalIncome: incTotal,
    totalExpense: expTotal,
    net: round2(incTotal - expTotal),
    pendingCount,
    pendingExpense: round2(pendingExpense),
    uncategorizedCount,
    groups: finalizeGroups(expenseGroupsRaw, expTotal, uncategorizedExpense, uncategorizedExpenseCount),
    incomeGroups: finalizeGroups(incomeGroupsRaw, incTotal, uncategorizedIncome, uncategorizedIncomeCount),
  };
}

// ------------------------------------------------------------------ Cashflow / Sankey

const isSavingsAccount = (acc) => acc && (acc.kind === 'SVGS' || /livret|epargne|épargne|ldds|lep|pel/i.test(acc.name || ''));

/**
 * Construit le graphe de flux (Sankey desktop / Barres mobile) avec invariant garanti :
 * sum(sources) === sum(sinks) au centime près.
 */
export function buildCashflowGraph({ transactions = [], categories = [], accounts = [], flowMode = 'net' }) {
  const byCat = new Map((categories || []).map((c) => [c.id, c]));
  const byAcc = new Map((accounts || []).map((a) => [a.accountKey, a]));
  const spending = spendingByCategory({ transactions, categories, flowMode });

  // Transferts traités en NET (un aller-retour sur un livret se compense à 0).
  const trackedNet = new Map(); // accountKey -> { acc, net, kindLabel }
  let allTransferSignedSum = 0;
  let extSavingsSigned = 0;
  let extInvestSigned = 0;

  for (const t of transactions || []) {
    if (t.excluded) continue;
    const cat = t.categoryId ? byCat.get(t.categoryId) : null;
    if (!cat || cat.kind !== 'transfer') continue;
    const amt = Number(t.amount);
    if (!Number.isFinite(amt) || amt === 0) continue;
    allTransferSignedSum += amt;
    const acc = t.accountKey ? byAcc.get(t.accountKey) : null;
    if (isSavingsAccount(acc)) {
      const cur = trackedNet.get(acc.accountKey) || { acc, net: 0, investAbs: 0, savingsAbs: 0 };
      cur.net += amt;
      if (cat.slug === 'investissement') cur.investAbs += Math.abs(amt);
      else if (cat.slug === 'epargne') cur.savingsAbs += Math.abs(amt);
      trackedNet.set(acc.accountKey, cur);
    } else if (!t.transferPairId) {
      // Transfert externe non appairé : on conserve sa qualification Épargne / Investissement.
      if (cat.slug === 'epargne') extSavingsSigned += amt;
      else if (cat.slug === 'investissement') extInvestSigned += amt;
    }
  }

  const sources = [];
  const sinks = [];

  // 1. Sources : revenus par catégorie (y compris catégories de dépenses en gain net sur la période).
  for (const g of spending.incomeGroups) {
    if (g.total > 0) {
      sources.push({
        key: g.id ? `inc:${g.id}` : 'inc:uncat',
        categoryId: g.id,
        kind: 'income',
        label: g.name,
        color: g.color,
        value: g.total,
        ...(g.netFromExpense && { netFromExpense: true }),
        ...(g.netBalance !== undefined && { netBalance: g.netBalance }),
      });
    }
  }

  // 2. Transferts nets sur comptes d'épargne suivis. Un compte lié dont les virements sont
  // majoritairement classés « Investissement » (ex. compte espèces d'un PEA) compte en investissement.
  // savedCash / invested sont des montants NETS (versements − retraits) : ils peuvent être négatifs
  // quand on a plus retiré que versé (ex. vente sur CTO rapatriée sur le compte courant).
  let savedCash = 0;
  let invested = 0;
  let withdrawn = 0; // retraits nets d'épargne (livrets)
  let disinvested = 0; // retraits nets d'investissement (PEA, AV, CTO…)
  for (const [key, { acc, net, investAbs, savingsAbs }] of trackedNet) {
    const val = round2(net);
    const isInvest = investAbs > savingsAbs;
    if (val > 0.005) {
      if (isInvest) {
        invested += val;
        sinks.push({ key: `save:${key}`, kind: 'investment', label: `Investissement · ${acc.name}`, color: '#6885f6', value: val });
      } else {
        savedCash += val;
        sinks.push({ key: `save:${key}`, kind: 'savings', label: `Épargne · ${acc.name}`, color: '#0284c7', value: val });
      }
    } else if (val < -0.005) {
      if (isInvest) {
        invested += val;
        disinvested += -val;
        sources.push({ key: `dis:${key}`, kind: 'disinvestment', label: `Désinvestissement · ${acc.name}`, color: '#818cf8', value: round2(-val) });
      } else {
        savedCash += val;
        withdrawn += -val;
        sources.push({ key: `wd:${key}`, kind: 'withdrawal', label: `Retrait · ${acc.name}`, color: '#0ea5e9', value: round2(-val) });
      }
    }
  }

  // 3. Flux externes (hors comptes liés), chacun en NET sur la période : Épargne, Investissement,
  // puis le reste des transferts (virements internes non appairés…). Une vente rapatriée
  // (catégorie Investissement, au crédit) compense les versements : un arbitrage CTO → AV s'annule.
  const extSaveNet = round2(-extSavingsSigned); // > 0 = versé, < 0 = retiré
  const extInvestNet = round2(-extInvestSigned);
  const otherNet = round2(-(allTransferSignedSum - extSavingsSigned - extInvestSigned)); // > 0 = sorti du périmètre
  let transferredOut = 0;
  let transferredIn = 0;

  if (extInvestNet > 0.005) {
    invested += extInvestNet;
    sinks.push({ key: 'save:ext-invest', kind: 'investment', label: 'Investissement', color: '#6885f6', value: extInvestNet });
  } else if (extInvestNet < -0.005) {
    invested += extInvestNet;
    disinvested += -extInvestNet;
    sources.push({ key: 'dis:ext-invest', kind: 'disinvestment', label: 'Désinvestissement', color: '#818cf8', value: round2(-extInvestNet) });
  }
  if (extSaveNet > 0.005) {
    savedCash += extSaveNet;
    sinks.push({ key: 'save:ext-savings', kind: 'savings', label: 'Épargne externe', color: '#0284c7', value: extSaveNet });
  } else if (extSaveNet < -0.005) {
    savedCash += extSaveNet;
    withdrawn += -extSaveNet;
    sources.push({ key: 'wd:ext-savings', kind: 'withdrawal', label: 'Retrait épargne', color: '#0ea5e9', value: round2(-extSaveNet) });
  }
  if (otherNet > 0.005) {
    transferredOut = otherNet;
    sinks.push({ key: 'tr:out', kind: 'transfer_out', label: 'Transferts sortants', color: '#64748b', value: otherNet });
  } else if (otherNet < -0.005) {
    transferredIn = round2(-otherNet);
    sources.push({ key: 'tr:in', kind: 'transfer_in', label: 'Transferts entrants', color: '#64748b', value: transferredIn });
  }

  // 4. Sorties : top 8 catégories de dépenses + rollup Autres.
  const positiveExp = spending.groups.filter((g) => g.total > 0);
  const top = positiveExp.slice(0, 8);
  const rest = positiveExp.slice(8);
  for (const g of top) {
    sinks.push({
      key: g.id ? `exp:${g.id}` : 'exp:uncat',
      categoryId: g.id,
      kind: 'expense',
      label: g.name,
      color: g.color,
      value: g.total,
      ...(g.netBalance !== undefined && { netBalance: g.netBalance }),
    });
  }
  const restSum = round2(rest.reduce((s, g) => s + g.total, 0));
  if (restSum > 0.005) {
    sinks.push({ key: 'exp:other-rollup', kind: 'expense', label: 'Autres catégories', color: '#94a3b8', value: restSum });
  }

  // 5. Équilibrage strict du hub (conservation sum(sources) === sum(sinks)).
  const sumIn = round2(sources.reduce((s, x) => s + x.value, 0));
  const sumOut = round2(sinks.reduce((s, x) => s + x.value, 0));
  let unspent = 0;
  let shortfall = 0;
  if (sumIn > sumOut + 0.005) {
    unspent = round2(sumIn - sumOut);
    sinks.push({ key: 'hub:unspent', kind: 'unspent', label: 'Reste sur comptes courants', color: '#22c55e', value: unspent });
  } else if (sumOut > sumIn + 0.005) {
    shortfall = round2(sumOut - sumIn);
    sources.push({ key: 'hub:shortfall', kind: 'shortfall', label: 'Puisé sur comptes courants', color: '#f97316', value: shortfall });
  }

  const hubTotal = round2(sources.reduce((s, x) => s + x.value, 0));
  const netSaved = round2(spending.totalIncome - spending.totalExpense);
  const savingsRatePct = spending.totalIncome > 0 ? r1((netSaved / spending.totalIncome) * 100) : null;

  return {
    totalIncome: spending.totalIncome,
    totalExpense: spending.totalExpense,
    net: spending.net,
    saved: round2(savedCash + invested),
    savedCash: round2(savedCash),
    invested: round2(invested),
    withdrawn: round2(withdrawn),
    disinvested: round2(disinvested),
    transferredOut: round2(transferredOut),
    transferredIn: round2(transferredIn),
    unspent,
    shortfall,
    hubTotal,
    pendingCount: spending.pendingCount,
    pendingExpense: spending.pendingExpense,
    uncategorizedCount: spending.uncategorizedCount,
    savingsRatePct,
    sources,
    sinks,
  };
}

// ------------------------------------------------------------------ enveloppes

/**
 * Mois couverts par la vue Année : du premier mois avec des opérations (ou du début de la période)
 * au mois en cours. Un historique bancaire qui commence en août ne compte pas les mois d'avant.
 * Les opérations exclues du budget (avant son démarrage, par exemple) ne font pas commencer le compte.
 */
function yearMonths(range, transactions) {
  const dates = (transactions || []).filter((t) => !t.excluded).map((t) => t.budgetDate || t.date).filter((d) => parseDate(d) && d >= range.from && d <= range.to);
  const first = parseDate(dates.length ? dates.reduce((a, d) => (d < a ? d : a)) : range.from);
  const last = parseDate(range.to);
  return {
    count: Math.max(1, (last.y - first.y) * 12 + last.m - first.m + 1),
    from: fmtDate(first.y, first.m, 1),
    to: fmtDate(last.y, last.m, daysInMonth(last.y, last.m)),
  };
}

/**
 * Suivi des enveloppes sur la période (une enveloppe parente cumule ses sous-catégories). Le plafond
 * saisi est mensuel : en vue Année (range.mode 'year'), il est multiplié par le nombre de mois
 * couverts (months), monthlyLimit reste le plafond saisi.
 */
export function envelopeProgress({ envelopes = [], transactions = [], categories = [], range = null, today = parisDate() }) {
  const byId = new Map((categories || []).map((c) => [c.id, c]));
  const childrenOf = new Map();
  for (const c of categories || []) {
    if (c.parentId) {
      if (!childrenOf.has(c.parentId)) childrenOf.set(c.parentId, []);
      childrenOf.get(c.parentId).push(c.id);
    }
  }
  const spentByCat = new Map();
  for (const t of transactions || []) {
    if (t.excluded || !t.categoryId) continue;
    const cat = byId.get(t.categoryId);
    if (!cat || cat.kind !== 'expense') continue;
    spentByCat.set(cat.id, (spentByCat.get(cat.id) || 0) - Number(t.amount));
  }

  let cyclePct = null;
  const span = range?.mode === 'year' && range.from && range.to ? yearMonths(range, transactions) : null;
  const months = span?.count || 1;
  const { from, to } = span || range || {};
  if (from && to) {
    const totalDays = Math.max(1, daysBetween(from, to) + 1);
    const elapsed = Math.max(0, Math.min(totalDays, daysBetween(from, today) + 1));
    cyclePct = r1((elapsed / totalDays) * 100);
  }

  const homonymIds = new Set(transversalCategoryGroups(categories).flatMap((g) => g.categoryIds));

  return (envelopes || [])
    .map((env) => {
      const cat = byId.get(env.categoryId);
      if (!cat) return null;
      const parent = cat.parentId ? byId.get(cat.parentId) : null;
      const displayName = parent && homonymIds.has(cat.id) ? `${parent.name} › ${cat.name}` : cat.name;
      const kids = childrenOf.get(cat.id) || [];
      const ids = kids.length ? [cat.id, ...kids] : [cat.id];
      const spent = round2(Math.max(0, ids.reduce((s, id) => s + (spentByCat.get(id) || 0), 0)));
      const monthlyLimit = round2(env.amount);
      const limit = round2(monthlyLimit * months);
      const remaining = round2(limit - spent);
      const pct = limit > 0 ? r1((spent / limit) * 100) : 0;
      const state = pct > 100 ? 'over' : pct >= 80 ? 'warn' : 'ok';
      return {
        id: env.id,
        categoryId: cat.id,
        name: displayName,
        color: cat.color || '#64748b',
        rollup: kids.length > 0,
        limit,
        monthlyLimit,
        months,
        spent,
        remaining,
        pct,
        cyclePct,
        state,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.pct - a.pct);
}

// ------------------------------------------------------------------ abonnements / récurrents

export const CADENCE_DAYS = {
  weekly: 7,
  monthly: 30.4375,
  bimonthly: 60.875,
  quarterly: 91.3125,
  semiannual: 182.625,
  annual: 365.25,
};

export const CADENCE_LABELS_EN = {
  weekly: 'Weekly',
  monthly: 'Monthly',
  bimonthly: 'Bimonthly',
  quarterly: 'Quarterly',
  semiannual: 'Semiannual',
  annual: 'Annual',
};
export const CADENCE_LABELS_FR = {
  weekly: 'Hebdomadaire',
  monthly: 'Mensuel',
  bimonthly: 'Bimestriel',
  quarterly: 'Trimestriel',
  semiannual: 'Semestriel',
  annual: 'Annuel',
};
export const CADENCE_LABELS = CADENCE_LABELS_EN;
export function cadenceLabels(lang) {
  return activeLang(lang) === 'fr' ? CADENCE_LABELS_FR : CADENCE_LABELS_EN;
}
export function cadenceLabel(cadence, lang) {
  return cadenceLabels(lang)[cadence] || cadence || '';
}

/**
 * Ajoute une échéance selon la cadence. dayOfMonth : jour habituel, pour qu'un prélèvement du 31
 * passe au 28 février puis revienne au 31 mars.
 */
export function nextCadenceDate(isoDate, cadence, dayOfMonth = null) {
  const p = parseDate(isoDate);
  if (!p) return isoDate;
  if (cadence === 'weekly') return addDays(isoDate, 7);
  const monthsMap = { monthly: 1, bimonthly: 2, quarterly: 3, semiannual: 6, annual: 12 };
  const addM = monthsMap[cadence] || 1;
  const target = addMonthsYM(p.y, p.m, addM);
  return fmtDate(target.y, target.m, clampDay(target.y, target.m, dayOfMonth || p.d));
}

/**
 * Jour du mois habituel d'une série, d'après ses dates connues (la dernière en dernier) : celui de la
 * dernière date, sauf si elle tombe un dernier jour de mois (28 février, 30 avril…) : le jour le plus
 * tardif des dates récentes est alors le vrai (29, 30 ou 31).
 */
export function billingDay(dates) {
  const list = (dates || []).map(parseDate).filter(Boolean).slice(-4);
  const last = list.at(-1);
  if (!last) return null;
  return last.d === daysInMonth(last.y, last.m) ? Math.max(...list.map((p) => p.d)) : last.d;
}

/** Statut calculé à la lecture : scheduled, due_soon (≤ 7 j), late, stale (≥ 2 échéances manquées). */
export function recurringRuntimeStatus(series, today = parisDate()) {
  if (series.status !== 'confirmed') return series.status;
  const next = series.nextDueDate;
  if (!next) return 'scheduled';
  const staleLimit = nextCadenceDate(nextCadenceDate(next, series.cadence), series.cadence);
  if (today >= staleLimit) return 'stale';
  // Une échéance un samedi, un dimanche ou un jour férié est débitée le jour ouvré suivant : pas de retard avant.
  if (today > nextBusinessDay(next)) return 'late';
  const diff = daysBetween(today, next);
  if (diff <= 7) return 'due_soon';
  return 'scheduled';
}

// Jours de fermeture TARGET2 (virements SEPA) : 1er janvier, Vendredi saint, lundi de Pâques, 1er mai, 25 et 26 décembre.
function easterSunday(y) {
  const a = y % 19; const b = Math.floor(y / 100); const c = y % 100;
  const d = Math.floor(b / 4); const e = b % 4; const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return fmtDate(y, month, day);
}
function isBankHoliday(iso) {
  const p = parseDate(iso);
  if (!p) return false;
  const md = iso.slice(5);
  if (['01-01', '05-01', '12-25', '12-26'].includes(md)) return true;
  const easter = easterSunday(p.y);
  return iso === addDays(easter, -2) || iso === addDays(easter, 1);
}
/** Dernier jour ouvré (virements SEPA) au plus tard à cette date : un salaire du samedi tombe le vendredi. */
export function previousBusinessDay(iso) {
  let d = iso;
  for (let guard = 0; guard < 10; guard++) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !isBankHoliday(d)) return d;
    d = addDays(d, -1);
  }
  return iso;
}

/** Premier jour ouvré à partir de cette date : un prélèvement du 25 décembre passe le 28 (ou après le week-end). */
export function nextBusinessDay(iso) {
  let d = iso;
  for (let guard = 0; guard < 10; guard++) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !isBankHoliday(d)) return d;
    d = addDays(d, 1);
  }
  return iso;
}

/**
 * Jours ouvrés écoulés après la date a, jusqu'à la date b incluse (0 si b ≤ a ou si une date manque).
 * Les fermetures TARGET2 sont aussi celles des bourses d'Euronext : ce sont les séances écoulées.
 */
export function businessDaysBetween(a, b) {
  if (!parseDate(a) || !parseDate(b)) return 0;
  let n = 0;
  for (let d = nextBusinessDay(addDays(a, 1)); d <= b; d = nextBusinessDay(addDays(d, 1))) n++;
  return n;
}

/** Date de débit attendue d'un abonnement : son échéance, ramenée au jour ouvré suivant tant qu'elle n'est pas dépassée. */
export function debitDate(series) {
  const due = series?.nextDueDate;
  if (!parseDate(due) || series.direction === 'income' || ['late', 'stale', 'ignored'].includes(series.runtimeStatus)) return due;
  return nextBusinessDay(due);
}

/** Date de salaire estimée d'un mois donné (AAAA-MM) pour un jour de paie habituel, ramenée au jour ouvré précédent. */
export function estimateSalaryDate(yearMonth, payDay) {
  const m = /^(\d{4})-(\d{2})/.exec(String(yearMonth || ''));
  const day = Math.round(Number(payDay));
  if (!m || !(day >= 1 && day <= 31)) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return previousBusinessDay(fmtDate(y, mo, clampDay(y, mo, day)));
}

/**
 * Prochaine date de salaire estimée ou null : { date (≥ today), source, day, history }.
 * 1. Échéance d'une série récurrente de revenus confirmée et à jour, rangée en catégorie Salaire.
 * 2. Sinon, d'après les salaires des mois précédents (jusqu'à 6) : jour de paie habituel (médiane des
 *    jours de versement du principal crédit Salaire de chaque mois), ramené au jour ouvré précédent
 *    (week-end, jours fériés bancaires). Il faut un salaire reçu dans les 45 derniers jours.
 * `history` : dates des salaires reçus (principal crédit de chaque mois), pour les afficher au calendrier.
 */
export function predictNextSalaryDate({ salarySeries = [], salaryTxs = [], today = parisDate() } = {}) {
  // Principal crédit de chaque mois (un acompte en milieu de mois ne déplace pas le jour de paie).
  const txs = (salaryTxs || []).filter((t) => t?.date && parseDate(t.date) && t.date <= today && Number(t.amount) > 0);
  const byMonth = new Map();
  for (const t of txs) {
    const k = t.date.slice(0, 7);
    const cur = byMonth.get(k);
    if (!cur || Number(t.amount) > Number(cur.amount) || (Number(t.amount) === Number(cur.amount) && t.date > cur.date)) byMonth.set(k, t);
  }
  // Salaire habituel : médiane de ces crédits. Une prime (mois à deux ou trois fois le salaire) ne
  // fait pas passer les mois normaux pour des acomptes ; un mois sous la moitié en est un.
  const sizes = [...byMonth.values()].map((t) => Number(t.amount)).sort((a, b) => a - b);
  const usual = sizes.length ? (sizes[(sizes.length - 1) >> 1] + sizes[sizes.length >> 1]) / 2 : 0;
  const mains = [...byMonth.values()].filter((t) => Number(t.amount) >= usual * 0.5).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const history = mains.map((t) => t.date).sort();

  const fromSeries = (salarySeries || [])
    .filter((s) => s && s.status === 'confirmed' && s.direction === 'income' && s.nextDueDate)
    .filter((s) => !['stale', 'late'].includes(recurringRuntimeStatus(s, today)))
    .map((s) => s.nextDueDate)
    .filter((d) => d >= today)
    .sort()[0];
  if (fromSeries) return { date: fromSeries, source: 'recurring', day: parseDate(fromSeries).d, history };

  const last = mains[0]?.date;
  if (!last || last < addDays(today, -45)) return null;
  const days = mains.map((t) => parseDate(t.date).d).sort((a, b) => a - b);
  const day = days[Math.floor(days.length / 2)];
  // Premier mois dont la date estimée vient après le dernier salaire reçu (≥ 20 jours d'écart) ;
  // si elle est déjà passée sans salaire reçu, le salaire est attendu aujourd'hui.
  const t = parseDate(today);
  for (let i = 0; i < 3; i++) {
    const ym = addMonthsYM(t.y, t.m, i);
    const est = estimateSalaryDate(fmtDate(ym.y, ym.m, 1), day);
    if (est <= addDays(last, 20)) continue;
    return { date: est < today ? today : est, source: 'transactions', day, history };
  }
  return null;
}

/** Synthèse des abonnements : totaux mensuels normalisés, agenda 30 j, fil d'activité 60 j et reste à payer avant le salaire. */
export function recurringSummary(list = [], today = parisDate(), { nextSalary = null } = {}) {
  const horizon30 = addDays(today, 30);
  const salaryDate = nextSalary?.date && nextSalary.date >= today ? nextSalary.date : null;
  let untilSalaryExpense = 0;
  let untilSalaryCount = 0;
  const cutoff60 = addDays(today, -60);
  let monthlyExpense = 0;
  let monthlyIncome = 0;
  let next30Net = 0;
  const upcoming = [];
  const activity = [];

  const enriched = (list || []).map((s) => {
    const runtimeStatus = recurringRuntimeStatus(s, today);
    const factor = 30.4375 / (CADENCE_DAYS[s.cadence] || 30.4375);
    const monthlyEquivalent = round2(s.amount * factor);

    if (s.status === 'confirmed' && runtimeStatus !== 'stale') {
      if (s.direction === 'expense') monthlyExpense += monthlyEquivalent;
      else monthlyIncome += monthlyEquivalent;

      // Projette les échéances tombant dans [today, today + 30 j] uniquement pour les séries à jour
      // (une série en retard ne doit pas être avancée silencieusement comme si le prélèvement avait repris).
      // Seule l'échéance manquée elle-même reste due : un prélèvement décalé d'un ou deux jours
      // (week-end, jour férié) n'est pas encore payé, comme au calendrier. Un mois au plus : un
      // abonnement annuel résilié ne doit pas rester à payer pendant un an.
      if (runtimeStatus === 'late' && today < nextCadenceDate(s.nextDueDate, s.cadence) && daysBetween(s.nextDueDate, today) <= 31) {
        upcoming.push({ id: s.id, label: s.label, date: nextBusinessDay(s.nextDueDate), amount: s.amount, direction: s.direction, categoryId: s.categoryId, late: true });
        next30Net += s.direction === 'income' ? s.amount : -s.amount;
        if (salaryDate && s.direction === 'expense') {
          untilSalaryExpense += s.amount;
          untilSalaryCount++;
        }
      } else if (runtimeStatus !== 'late') {
        const dom = billingDay([s.lastDate, s.nextDueDate]);
        let due = s.nextDueDate;
        let guard = 0;
        const horizon = salaryDate && salaryDate > horizon30 ? salaryDate : horizon30;
        while (due && due <= horizon && guard < 8) {
          // Date réelle du débit : jour ouvré suivant si l'échéance tombe un week-end ou un jour férié.
          const debit = s.direction === 'income' ? due : nextBusinessDay(due);
          if (debit >= today && debit <= horizon30) {
            upcoming.push({ id: s.id, label: s.label, date: debit, amount: s.amount, direction: s.direction, categoryId: s.categoryId });
            next30Net += s.direction === 'income' ? s.amount : -s.amount;
          }
          // Échéances strictement avant le jour du salaire (le jour même, le salaire est supposé arrivé) ;
          // un débit repoussé par un jour férié reste compté : l'argent doit être disponible à l'échéance.
          if (salaryDate && s.direction === 'expense' && debit >= today && due < salaryDate) {
            untilSalaryExpense += s.amount;
            untilSalaryCount++;
          }
          due = nextCadenceDate(due, s.cadence, dom);
          guard++;
        }
      }
    }

    if (s.priceChangedAt && s.priceChangedAt >= cutoff60 && s.previousAmount !== null) {
      const diff = round2(s.amount - s.previousAmount);
      const diffPct = s.previousAmount > 0 ? r1((diff / s.previousAmount) * 100) : null;
      activity.push({
        type: 'price_change',
        id: s.id,
        label: s.label,
        date: s.priceChangedAt,
        previousAmount: s.previousAmount,
        amount: s.amount,
        diff,
        diffPct,
        direction: s.direction,
      });
    } else if (s.autoConfirmedAt && s.autoConfirmedAt.slice(0, 10) >= cutoff60 && s.status === 'confirmed') {
      activity.push({
        type: 'auto_confirmed',
        id: s.id,
        label: s.label,
        date: s.autoConfirmedAt.slice(0, 10),
        amount: s.amount,
        confidence: s.confidence,
        direction: s.direction,
      });
    }

    return { ...s, runtimeStatus, monthlyEquivalent };
  });

  upcoming.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
  activity.sort((a, b) => b.date.localeCompare(a.date));

  return {
    monthlyExpense: round2(monthlyExpense),
    monthlyIncome: round2(monthlyIncome),
    next30Net: round2(next30Net),
    untilSalary: salaryDate
      ? { date: salaryDate, source: nextSalary.source || null, expense: round2(untilSalaryExpense), count: untilSalaryCount }
      : null,
    salary: salaryDate
      ? { next: salaryDate, source: nextSalary.source || null, day: nextSalary.day ?? null, history: nextSalary.history || [] }
      : null,
    items: enriched,
    upcoming,
    activity,
  };
}

/** Retire une échéance selon la cadence (inverse de nextCadenceDate, jour d'origine conservé si possible). */
export function prevCadenceDate(isoDate, cadence, dayOfMonth = null) {
  const p = parseDate(isoDate);
  if (!p) return isoDate;
  if (cadence === 'weekly') return addDays(isoDate, -7);
  const monthsMap = { monthly: 1, bimonthly: 2, quarterly: 3, semiannual: 6, annual: 12 };
  const target = addMonthsYM(p.y, p.m, -(monthsMap[cadence] || 1));
  return fmtDate(target.y, target.m, clampDay(target.y, target.m, dayOfMonth || p.d));
}

/** Mois AAAA-MM décalé de `delta` mois. */
export function shiftYearMonth(yearMonth, delta) {
  const m = /^(\d{4})-(\d{2})/.exec(String(yearMonth || ''));
  if (!m) return yearMonth;
  const r = addMonthsYM(Number(m[1]), Number(m[2]), delta);
  return `${r.y}-${String(r.m).padStart(2, '0')}`;
}

/**
 * Calendrier mensuel des abonnements (semaines du lundi au dimanche).
 * - Échéances des abonnements confirmés (hors « stale ») : prélèvements passés reconstitués depuis le
 *   dernier (lastDate, au plus `occurrences` en tout), à venir projetés depuis nextDueDate.
 *   state : 'paid' (passé), 'due' (à venir), 'late' (échéance dépassée sans prélèvement).
 * - Salaire : versement reçu ce mois (salary.history), sinon date estimée (salary.next, puis jour de paie
 *   habituel salary.day pour les mois suivants).
 * - offMonth : abonnements confirmés sans échéance dans le mois (trimestriels, annuels…).
 */
export function subscriptionCalendar({ items = [], salary = null, yearMonth = null, today = parisDate() } = {}) {
  const ym = /^\d{4}-\d{2}$/.test(String(yearMonth || '')) ? yearMonth : today.slice(0, 7);
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const first = fmtDate(y, m, 1);
  const last = fmtDate(y, m, daysInMonth(y, m));
  const byDate = new Map();
  const inMonthIds = new Set();
  let expenseTotal = 0;
  let incomeTotal = 0;
  let remainingExpense = 0;

  const active = (items || []).filter((s) => s && s.status === 'confirmed' && s.runtimeStatus !== 'stale' && s.cadence);
  for (const s of active) {
    const occ = new Map();
    const add = (date, state) => { if (date >= first && date <= last && !occ.has(date)) occ.set(date, state); };
    // Passé : dernier prélèvement puis en arrière (pas avant le premier prélèvement connu).
    if (s.lastDate && parseDate(s.lastDate)) {
      const dom = parseDate(s.lastDate).d;
      let d = s.lastDate;
      const maxBack = Math.max(0, (Number(s.occurrences) || 1) - 1);
      for (let i = 0; i <= maxBack && d >= first; i++) {
        add(d, 'paid');
        d = prevCadenceDate(d, s.cadence, dom);
      }
    }
    // À venir : depuis la prochaine échéance.
    if (s.nextDueDate && parseDate(s.nextDueDate)) {
      const dom = billingDay([s.lastDate, s.nextDueDate]);
      let d = s.nextDueDate;
      for (let guard = 0; d <= last && guard < 120; guard++) {
        if (!(s.lastDate && d <= s.lastDate)) {
          const debit = s.direction === 'income' ? d : nextBusinessDay(d);
          add(debit, debit < today ? 'late' : 'due');
        }
        d = nextCadenceDate(d, s.cadence, dom);
      }
    }
    for (const [date, state] of occ) {
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push({
        id: s.id, label: s.label, merchantKey: s.merchantKey || '', amount: Number(s.amount) || 0,
        direction: s.direction, categoryId: s.categoryId ?? null, cadence: s.cadence, state,
      });
      inMonthIds.add(s.id);
      if (s.direction === 'income') incomeTotal += Number(s.amount) || 0;
      else {
        expenseTotal += Number(s.amount) || 0;
        if (state !== 'paid') remainingExpense += Number(s.amount) || 0;
      }
    }
  }

  let salaryDate = null;
  let salaryState = null;
  if (salary) {
    const got = (salary.history || []).filter((d) => d >= first && d <= last).sort().pop();
    if (got) { salaryDate = got; salaryState = 'received'; }
    else if (salary.next && salary.next >= first && salary.next <= last) { salaryDate = salary.next; salaryState = 'estimated'; }
    else if (salary.next && salary.day && first > salary.next) {
      salaryDate = estimateSalaryDate(ym, salary.day);
      salaryState = 'estimated';
    }
  }

  const startWd = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 = lundi
  const cells = [];
  let d = addDays(first, -startWd);
  while (cells.length < 42) {
    const list = (byDate.get(d) || []).sort((a, b) => (a.direction === b.direction ? b.amount - a.amount : a.direction === 'income' ? -1 : 1));
    cells.push({
      date: d,
      day: parseDate(d).d,
      inMonth: d >= first && d <= last,
      isToday: d === today,
      isPast: d < today,
      salary: d === salaryDate ? salaryState : null,
      items: list,
      expense: round2(list.filter((x) => x.direction !== 'income').reduce((a, x) => a + x.amount, 0)),
      income: round2(list.filter((x) => x.direction === 'income').reduce((a, x) => a + x.amount, 0)),
    });
    d = addDays(d, 1);
    if (cells.length % 7 === 0 && d > last) break;
  }
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const offMonth = active
    .filter((s) => !inMonthIds.has(s.id))
    .sort((a, b) => String(a.nextDueDate || '9999').localeCompare(String(b.nextDueDate || '9999')) || b.amount - a.amount);

  return {
    yearMonth: ym,
    isCurrentMonth: ym === today.slice(0, 7),
    weeks,
    salary: salaryDate ? { date: salaryDate, state: salaryState } : null,
    expenseTotal: round2(expenseTotal),
    incomeTotal: round2(incomeTotal),
    remainingExpense: round2(remainingExpense),
    offMonth,
  };
}

/** Formate une date ISO AAAA-MM-JJ sans année superflue (même année ou ≤ 6 mois à venir). */
export function formatShortDate(isoDate, today = parisDate(), lang) {
  const p = parseDate(isoDate);
  if (!p) return '—';
  const effToday = parseDate(today) ? today : parisDate();
  const t = parseDate(effToday);
  const delta = daysBetween(effToday, isoDate);
  const omitYear = p.y === t.y || (delta >= 0 && delta <= 183);
  const ms = monthsShort(lang);
  return omitYear ? `${p.d} ${ms[p.m - 1]}` : `${p.d} ${ms[p.m - 1]} ${p.y}`;
}

function formatFullDate(isoDate, lang) {
  const p = parseDate(isoDate);
  if (!p) return '—';
  const ms = monthsShort(lang);
  return `${p.d} ${ms[p.m - 1]} ${p.y}`;
}

/**
 * Formate l'échéance d'un abonnement (date courte, compte à rebours et ton visuel)
 * pour un rendu homogène mobile & desktop.
 */
export function formatDueBadge(nextDueDate, runtimeStatus, today = parisDate(), lang) {
  const fr = activeLang(lang) === 'fr';
  const p = parseDate(nextDueDate);
  if (!p) {
    return {
      shortDate: '—',
      fullDate: '—',
      delta: null,
      tone: 'muted',
      text: '—',
      relative: '',
      relativeLong: '',
      countdown: '',
      desktopCountdown: '',
    };
  }
  const effToday = parseDate(today) ? today : parisDate();
  const delta = daysBetween(effToday, nextDueDate);
  const shortDate = formatShortDate(nextDueDate, effToday, lang);
  const fullDate = formatFullDate(nextDueDate, lang);

  if (runtimeStatus === 'stale') {
    const lateDays = delta < 0 ? Math.abs(delta) : 0;
    return {
      shortDate,
      fullDate,
      delta,
      tone: 'muted',
      text: fr ? `Inactif · ${shortDate}` : `Inactive · ${shortDate}`,
      relative: fr ? 'Inactif' : 'Inactive',
      relativeLong: fr
        ? (lateDays > 0 ? `inactif (${lateDays} jour${lateDays > 1 ? 's' : ''} de retard)` : 'inactif')
        : (lateDays > 0 ? `inactive (${lateDays} day${lateDays > 1 ? 's' : ''} overdue)` : 'inactive'),
      countdown: '',
      desktopCountdown: '',
    };
  }
  if (runtimeStatus === 'ignored') {
    return {
      shortDate,
      fullDate,
      delta,
      tone: 'muted',
      text: shortDate,
      relative: fr ? 'Ignoré' : 'Ignored',
      relativeLong: fr ? 'ignoré' : 'ignored',
      countdown: '',
      desktopCountdown: '',
    };
  }
  if (runtimeStatus === 'late' || delta < 0) {
    const lateDays = delta < 0 ? Math.abs(delta) : 0;
    const relative = fr
      ? (lateDays > 0 ? `En retard de ${lateDays} j` : 'En retard')
      : (lateDays > 0 ? `${lateDays}d overdue` : 'Overdue');
    return {
      shortDate,
      fullDate,
      delta,
      tone: 'neg',
      text: fr ? `En retard · ${shortDate}` : `Overdue · ${shortDate}`,
      relative,
      relativeLong: fr
        ? (lateDays > 0 ? `en retard de ${lateDays} jour${lateDays > 1 ? 's' : ''}` : 'en retard')
        : (lateDays > 0 ? `${lateDays} day${lateDays > 1 ? 's' : ''} overdue` : 'overdue'),
      countdown: lateDays > 0 ? (fr ? `J+${lateDays}` : `D+${lateDays}`) : (fr ? 'En retard' : 'Overdue'),
      desktopCountdown: relative,
    };
  }
  if (delta === 0) {
    const lbl = fr ? 'Aujourd’hui' : 'Today';
    return {
      shortDate,
      fullDate,
      delta,
      tone: 'warn',
      text: lbl,
      relative: lbl,
      relativeLong: fr ? 'aujourd’hui' : 'today',
      countdown: lbl,
      desktopCountdown: lbl,
    };
  }
  if (delta === 1) {
    const lbl = fr ? 'Demain' : 'Tomorrow';
    return {
      shortDate,
      fullDate,
      delta,
      tone: 'warn',
      text: lbl,
      relative: lbl,
      relativeLong: fr ? 'demain' : 'tomorrow',
      countdown: lbl,
      desktopCountdown: lbl,
    };
  }
  if (delta <= 7) {
    return {
      shortDate,
      fullDate,
      delta,
      tone: 'warn',
      text: fr ? `${shortDate} · J-${delta}` : `${shortDate} · D-${delta}`,
      relative: fr ? `dans ${delta} j` : `in ${delta}d`,
      relativeLong: fr ? `dans ${delta} jours` : `in ${delta} days`,
      countdown: fr ? `J-${delta}` : `D-${delta}`,
      desktopCountdown: fr ? `dans ${delta} j` : `in ${delta}d`,
    };
  }
  return {
    shortDate,
    fullDate,
    delta,
    tone: 'muted',
    text: shortDate,
    relative: fr ? `J-${delta}` : `D-${delta}`,
    relativeLong: fr ? `dans ${delta} jours` : `in ${delta} days`,
    countdown: fr ? `J-${delta}` : `D-${delta}`,
    desktopCountdown: fr ? `J-${delta}` : `D-${delta}`,
  };
}

/**
 * Trie les abonnements confirmés par prochaine échéance croissante et les regroupe
 * par horizon de paiement : En retard, 7 prochains jours, puis mois calendaires
 * (avec sous-totaux par groupe ; groupes vides omis).
 */
export function groupConfirmedRecurring(items = [], today = parisDate(), lang) {
  const fr = activeLang(lang) === 'fr';
  const mf = monthsFull(lang);
  const effToday = parseDate(today) ? today : parisDate();
  const sorted = [...(items || [])].sort((a, b) => {
    const da = parseDate(a?.nextDueDate) ? a.nextDueDate : '9999-99-99';
    const db = parseDate(b?.nextDueDate) ? b.nextDueDate : '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    const diffAmt = (Number(b?.amount) || 0) - (Number(a?.amount) || 0);
    if (diffAmt !== 0) return diffAmt;
    return String(a?.label || '').localeCompare(String(b?.label || ''), fr ? 'fr' : 'en');
  });

  const lateItems = [];
  const soonItems = [];
  const monthBuckets = new Map();
  const staleItems = [];
  const undatedItems = [];

  for (const item of sorted) {
    const due = debitDate(item);
    const p = parseDate(due);
    const delta = p ? daysBetween(effToday, due) : null;
    if (item.runtimeStatus === 'stale') {
      staleItems.push(item);
    } else if (item.runtimeStatus === 'late' || (delta !== null && delta < 0)) {
      lateItems.push(item);
    } else if (delta !== null && delta >= 0 && delta <= 7) {
      soonItems.push(item);
    } else if (p && delta !== null && delta > 7) {
      const ym = `${p.y}-${String(p.m).padStart(2, '0')}`;
      if (!monthBuckets.has(ym)) monthBuckets.set(ym, []);
      monthBuckets.get(ym).push(item);
    } else {
      undatedItems.push(item);
    }
  }

  const buildGroup = (key, label, tone, list) => {
    let expenseTotal = 0;
    let incomeTotal = 0;
    for (const x of list) {
      const amt = Number(x.amount) || 0;
      if (x.direction === 'income') incomeTotal += amt;
      else expenseTotal += amt;
    }
    return {
      key,
      label,
      tone,
      items: list,
      expenseTotal: round2(expenseTotal),
      incomeTotal: round2(incomeTotal),
    };
  };

  const groups = [];
  if (lateItems.length) groups.push(buildGroup('late', fr ? 'En retard' : 'Overdue', 'neg', lateItems));
  if (soonItems.length) groups.push(buildGroup('soon', fr ? '7 prochains jours' : 'Next 7 days', 'warn', soonItems));
  for (const ym of [...monthBuckets.keys()].sort()) {
    const [y, m] = ym.split('-').map(Number);
    groups.push(buildGroup(`month:${ym}`, `${mf[m - 1]} ${y}`, 'muted', monthBuckets.get(ym)));
  }
  if (staleItems.length) groups.push(buildGroup('stale', fr ? 'Inactifs' : 'Inactive', 'muted', staleItems));
  if (undatedItems.length) groups.push(buildGroup('undated', fr ? 'Sans échéance' : 'No due date', 'muted', undatedItems));
  return groups;
}

/**
 * Regroupe les échéances des 30 prochains jours (`recurring.upcoming`) par date
 * avec cumul des montants et badge d'échéance (échéancier desktop).
 */
export function groupUpcomingByDate(upcoming = [], today = parisDate(), lang) {
  const effToday = parseDate(today) ? today : parisDate();
  const byDate = new Map();
  for (const u of upcoming || []) {
    if (!u?.date) continue;
    if (!byDate.has(u.date)) byDate.set(u.date, []);
    byDate.get(u.date).push(u);
  }
  return [...byDate.keys()].sort().map((date) => {
    const items = [...byDate.get(date)].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0));
    let expenseTotal = 0;
    let incomeTotal = 0;
    for (const u of items) {
      const amt = Number(u.amount) || 0;
      if (u.direction === 'income') incomeTotal += amt;
      else expenseTotal += amt;
    }
    const badge = formatDueBadge(date, null, effToday, lang);
    return {
      date,
      shortDate: badge.shortDate,
      badge,
      items,
      expenseTotal: round2(expenseTotal),
      incomeTotal: round2(incomeTotal),
      netTotal: round2(incomeTotal - expenseTotal),
    };
  });
}

// ------------------------------------------------------------------ estimation dépenses essentielles

/**
 * Opérations des derniers cycles complets qui comptent comme un mois de vie (jamais le cycle en cours).
 * Un cycle sans aucune dépense, ou commencé avant le début de l'historique bancaire, n'est pas un mois
 * de vie complet : le compter ferait baisser la moyenne et gonflerait le matelas de sécurité.
 */
function livedCycles({ transactions, byCat, cycleStartDay, today, months }) {
  const isSpending = (t) => Number(t.amount) < 0 && byCat.get(t.categoryId)?.kind !== 'transfer';
  const valid = (transactions || []).filter((t) => !t.excluded && t.status === 'BOOK');
  const first = valid.reduce((d, t) => (!d || t.date < d ? t.date : d), null);
  const spent = completedCycleRanges(today, cycleStartDay, months)
    .map((r) => ({ r, inCycle: valid.filter((t) => t.date >= r.from && t.date <= r.to) }))
    .filter(({ inCycle }) => inCycle.some(isSpending));
  // Premier cycle de l'historique, entamé depuis plus de 5 jours : écarté s'il en reste assez.
  const whole = spent.filter(({ r }) => first <= addDays(r.from, 5));
  return whole.length >= 2 ? whole : spent;
}

/**
 * Dépense mensuelle moyenne, toutes catégories (celle de la page Budget : remboursements d'une
 * catégorie déduits ; virements internes, épargne et investissement exclus) sur les derniers cycles
 * complets. Au moins 2 cycles.
 */
export function estimateMonthlySpending({ transactions = [], categories = [], cycleStartDay = 1, today = parisDate(), months = 6 }) {
  const byCat = new Map((categories || []).map((c) => [c.id, c]));
  const cycles = livedCycles({ transactions, byCat, cycleStartDay, today, months });
  if (cycles.length < 2) return { monthly: null, source: 'none', monthsCount: cycles.length };
  const total = cycles.reduce((s, { inCycle }) => s + spendingByCategory({ transactions: inCycle, categories }).totalExpense, 0);
  return total > 0 ? { monthly: round2(total / cycles.length), source: 'budget', monthsCount: cycles.length } : { monthly: null, source: 'none', monthsCount: cycles.length };
}

/**
 * Estime les dépenses essentielles mensuelles sur les derniers cycles complets (6 par défaut),
 * au moins 2 : voir livedCycles.
 */
export function estimateEssentialExpenses({ transactions = [], categories = [], accounts = [], cycleStartDay = 1, today = parisDate(), months = 6 }) {
  const byCat = new Map((categories || []).map((c) => [c.id, c]));
  const byAcc = new Map((accounts || []).map((a) => [a.accountKey, a]));

  let activeCycles = 0;
  let totalExpAll = 0;
  let totalExpCategorized = 0;
  let totalEssential = 0;
  let totalCheckingDebits = 0;

  for (const { inCycle } of livedCycles({ transactions, byCat, cycleStartDay, today, months })) {
    activeCycles++;
    for (const t of inCycle) {
      const amt = Number(t.amount);
      if (!Number.isFinite(amt) || amt >= 0) continue;
      const cat = t.categoryId ? byCat.get(t.categoryId) : null;
      if (cat?.kind === 'transfer') continue;
      const spend = -amt;
      totalExpAll += spend;
      if (cat && cat.kind === 'expense') {
        totalExpCategorized += spend;
        if (cat.essential) totalEssential += spend;
      }
      const acc = t.accountKey ? byAcc.get(t.accountKey) : null;
      if (!acc || acc.kind === 'CACC' || acc.kind === 'CARD' || acc.kind === 'CASH') {
        totalCheckingDebits += spend;
      }
    }
  }

  if (activeCycles < 2) return { monthly: null, source: 'none', monthsCount: activeCycles };

  if (totalExpAll > 0 && totalExpCategorized / totalExpAll >= 0.5 && totalEssential > 0) {
    return { monthly: round2(totalEssential / activeCycles), source: 'categories_essential', monthsCount: activeCycles };
  }
  if (totalCheckingDebits > 0) {
    return { monthly: round2(totalCheckingDebits / activeCycles), source: 'checking_debits', monthsCount: activeCycles };
  }
  return { monthly: null, source: 'none', monthsCount: activeCycles };
}

// ------------------------------------------------------------------ filtrage local des opérations

/**
 * Filtre localement une liste d'opérations déjà chargées en mémoire (miroir exact de
 * GET /api/patrimoine/:person/budget/transactions pour un filtrage instantané côté client).
 */
export function filterTransactions(transactions = [], filters = {}, categories = []) {
  const f = filters || {};
  let catIds = null;
  if (Array.isArray(f.categoryIds) && f.categoryIds.length) {
    catIds = new Set(f.categoryIds.map(Number).filter(Number.isFinite));
  } else if (f.categoryId !== undefined && f.categoryId !== null && f.categoryId !== '') {
    const raw = String(f.categoryId);
    if (raw.startsWith('ids:')) {
      catIds = new Set(raw.slice(4).split(',').map(Number).filter(Number.isFinite));
    } else {
      const cid = Number(raw);
      if (Number.isFinite(cid)) {
        catIds = new Set([cid]);
        for (const c of categories || []) {
          if (c.parentId === cid) catIds.add(c.id);
        }
      }
    }
  }

  const search = String(f.search || '').trim().toLowerCase();
  const status = f.status === 'BOOK' || f.status === 'PDNG' ? f.status : '';
  const accountKey = f.accountKey ? String(f.accountKey) : '';
  const uncategorized = !!f.uncategorized;
  const recurringOnly = !!f.recurringOnly;
  const includeExcluded = !!f.includeExcluded;

  const matched = [];
  for (const t of transactions || []) {
    if (uncategorized) {
      if (t.categoryId !== null && t.categoryId !== undefined) continue;
      if (t.excluded) continue;
    } else if (!includeExcluded && t.excluded) {
      continue;
    }
    if (accountKey && t.accountKey !== accountKey) continue;
    if (catIds && catIds.size && !catIds.has(t.categoryId)) continue;
    if (recurringOnly && !t.recurringConfirmed) continue;
    if (status && t.status !== status) continue;
    if (search) {
      const hay = `${t.merchantLabel || ''}\0${t.counterparty || ''}\0${t.description || ''}\0${t.note || ''}`.toLowerCase();
      if (!hay.includes(search)) continue;
    }
    matched.push(t);
  }

  const offset = Math.max(0, Number(f.offset) || 0);
  const limit = Number(f.limit) > 0 ? Math.min(2000, Number(f.limit)) : matched.length;
  return { total: matched.length, items: matched.slice(offset, offset + limit) };
}
