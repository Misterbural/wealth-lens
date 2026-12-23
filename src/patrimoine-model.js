// Calculs du suivi de patrimoine : allocation, courbe attendue, projection,
// bilan annuel, conseils et simulation de rente.
//
// Module pur (seule dépendance : patrimoine-todos.js, pur aussi) : utilisé par le serveur, par les tests et par
// la page /patrimoine (servi tel quel à /patrimoine-model.js).
//
// Les mois sont des chaînes « AAAA-MM ». Les taux sont saisis en pourcentage
// (7.5 pour 7,5 %).

import { activeTodos } from './patrimoine-todos.js';

export const ASSET_CLASSES = ['Actions', 'Obligations', 'SCPI', 'Immobilier', 'Crypto', 'Fonds euros', 'Liquidités', 'Autre'];
/** Classes sans cours ni quantité : seule la valeur se saisit (comptes, livrets, fonds euros). */
export const VALUE_CLASSES = ['Fonds euros', 'Liquidités'];
export const isValueClass = (c) => VALUE_CLASSES.includes(c);
/** Support d'assurance-vie en euros (capital garanti), rangé dans la classe « Fonds euros ». */
export const EURO_FUND_RE = /fonds? (en )?euros?|euro ?funds?|fonds g[ée]n[ée]ral|actif g[ée]n[ée]ral|eurolife|eurossima|euro ?croissance/i;

// ------------------------------------------------------------------ mois

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const isMonth = (m) => typeof m === 'string' && MONTH_RE.test(m);
export function monthIndex(m) {
  const [, y, mo] = MONTH_RE.exec(m);
  return Number(y) * 12 + Number(mo) - 1;
}
export function monthFrom(index) {
  const y = Math.floor(index / 12);
  return `${y}-${String((index % 12) + 1).padStart(2, '0')}`;
}
export const addMonths = (m, n) => monthFrom(monthIndex(m) + n);
export const monthsBetween = (a, b) => monthIndex(b) - monthIndex(a);
/**
 * Date du jour à Paris (« AAAA-MM-JJ »), quel que soit le fuseau de la machine : le VPS est
 * en UTC et toISOString() donne encore la veille entre minuit et 1 h ou 2 h du matin.
 */
const PARIS_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
export const parisDate = (date = new Date()) => PARIS_DATE.format(date);
/** Mois en cours à Paris (« AAAA-MM »). */
export function currentMonth(date = new Date()) {
  return parisDate(date).slice(0, 7);
}
export function monthLabel(m) {
  const [y, mo] = m.split('-');
  return `${mo}/${y}`;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ------------------------------------------------------------------ positions

/** Valeur d'une position : quantité × prix si les deux sont saisis, sinon la valeur saisie. */
export function positionValue(p) {
  const q = Number(p.quantity);
  const price = Number(p.price);
  if (p.quantity !== null && p.quantity !== '' && p.price !== null && p.price !== '' && Number.isFinite(q) && Number.isFinite(price) && price > 0) {
    return q * price;
  }
  return num(p.value);
}

/** Ligne du portefeuille long terme (comparé à la cible) ; sinon épargne, projet ou objectif. */
// Portefeuille d'une ligne : long terme (comparé à la cible), sécurité (épargne de
// précaution, comptes courants) ou projet (argent d'un objectif, budget, opportunité).
export const SCOPES = { invest: 'Long terme', securite: 'Sécurité', projet: 'Projet' };
/** Ancienne valeur « epargne » (hors long terme) : projet si la ligne finance un objectif ou un projet, sinon sécurité. */
const PROJECT_POCKET = /projet|project|budget|loisir|vacance|immo|voyage|travel|opportunit/i;
export function normalizeScope(p) {
  if (Object.hasOwn(SCOPES, p.scope)) return p.scope;
  if (p.scope === 'epargne') return p.goal || PROJECT_POCKET.test(String(p.pocket || '')) ? 'projet' : 'securite';
  return 'invest';
}
export const isLongTerm = (p) => normalizeScope(p) === 'invest';
/** Ligne entièrement vendue (0 part) : gardée pour le journal et la performance, masquée dans les listes. */
export const isClosedLine = (p) => p.assetClass !== 'Liquidités' && p.quantity !== null && p.quantity !== undefined && p.quantity !== '' && Number(p.quantity) === 0;

/**
 * Compte courant (compte chèques, compte pro, compte joint…) : seule trésorerie qui n'est pas de l'épargne.
 * Détecté au libellé ; une ligne cochée « Compté comme épargne » (asSavings) fait exception.
 */
export const CURRENT_ACCOUNT_RE = /compte\s+(courant|ch[eè]que|pro|joint|perso|bancaire)|\bccp\b|checking\s+account/i;
export const looksLikeCurrentAccount = (p) => p.assetClass === 'Liquidités' && CURRENT_ACCOUNT_RE.test(`${p.label || ''} ${p.envelope || ''}`);
export const isCurrentAccount = (p) => looksLikeCurrentAccount(p) && !p.asSavings;

/** Compte qu'on peut compter dans l'épargne de précaution : liquidités ou fonds euros hors long terme. */
export const canBePrecaution = (p) => ['Liquidités', 'Fonds euros'].includes(p.assetClass) && !isLongTerm(p) && !p.pending;
/**
 * Compte dans l'épargne de précaution (matelas de sécurité). La case du compte décide (precaution :
 * true ou false) ; jamais touchée (null), l'épargne du portefeuille Sécurité est comptée.
 */
export function isPrecaution(p) {
  if (!canBePrecaution(p)) return false;
  if (typeof p.precaution === 'boolean') return p.precaution;
  return p.assetClass === 'Liquidités' && normalizeScope(p) === 'securite' && !isCurrentAccount(p);
}

/**
 * Libellé d'une ligne dans la répartition de la Synthèse. Seules les liquidités
 * sont détaillées : comptes courants, épargne (livrets, portefeuille Sécurité ou
 * Projet) et liquidités à investir (dans le portefeuille long terme, sur un PEA,
 * un CTO…). Les autres classes (fonds euros, obligations…) gardent leur nom quel
 * que soit le portefeuille : c'est de l'investissement.
 */
export const CASH_KINDS = ['Comptes courants', 'Épargne', 'Liquidités à investir'];
export function repartitionLabel(p) {
  const cls = p.assetClass || 'Autre';
  if (cls !== 'Liquidités') return cls;
  if (isCurrentAccount(p)) return 'Comptes courants';
  if (p.asSavings) return 'Épargne';
  return isLongTerm(p) ? 'Liquidités à investir' : 'Épargne';
}

/**
 * Links a position to a financial goal (or unlinks when key is empty).
 * Goal money (e.g. home down payment, travel) belongs to the Project scope rather than long-term.
 */
export function linkToGoal(p, key) {
  p.goal = key || null;
  if (key) p.scope = 'projet';
  return p;
}

/**
 * Totaux : patrimoine total, part investie (portefeuille long terme, seule
 * comparée à la cible) et épargne hors portefeuille (précaution, projets…).
 */
export function totals(positions) {
  let total = 0;
  let invested = 0;
  for (const p of positions) {
    const v = positionValue(p);
    total += v;
    if (isLongTerm(p)) invested += v;
  }
  return { total, invested, savings: total - invested };
}

/** Liquidités en attente de règlement (produit d'une vente pas encore versé) : total et lignes. */
export function pendingCash(positions) {
  const lines = (positions || []).filter((p) => p.pending && p.assetClass === 'Liquidités');
  return { total: lines.reduce((s, p) => s + positionValue(p), 0), lines };
}

function sumBy(positions, of) {
  const map = new Map();
  for (const p of positions) {
    const k = of(p) || 'Autre';
    map.set(k, (map.get(k) || 0) + positionValue(p));
  }
  return map;
}

// Poche obligations : répartition par durée (fonds euros, court, moyen, long
// terme). Une ligne obligataire se classe par sa poche (« Court terme »,
// « Obligations moyen terme »…) ; une ligne d'une autre classe dont la poche
// est une durée (ex. « Court terme ») compte aussi dans la poche obligations.
// Les fonds euros du portefeuille long terme y entrent quand la cible de la
// poche obligations a une part « Fonds euros » (et pas de cible « Fonds euros »
// par classe) : ils comptent alors comme des obligations, y compris par classe.
/**
 * Blocs « par poche » rangés par classe d'actifs : d'abord les poches de la plus grosse classe, puis de la suivante…
 * Chaque bloc { key, rows: [[position, …]] } prend la classe qui pèse le plus parmi ses lignes (champ cls) ;
 * les classes sont triées par valeur totale de leurs poches, les poches par valeur dans leur classe,
 * le bloc sans poche (key '') toujours en dernier.
 */
export function sortPocketsByClass(groups) {
  const value = (g) => g.rows.reduce((s, [p]) => s + positionValue(p), 0);
  const items = groups.map((g) => {
    const by = new Map();
    for (const [p] of g.rows) by.set(p.assetClass || 'Autre', (by.get(p.assetClass || 'Autre') || 0) + positionValue(p));
    const cls = [...by].sort((a, b) => b[1] - a[1] || ASSET_CLASSES.indexOf(a[0]) - ASSET_CLASSES.indexOf(b[0]))[0]?.[0] || 'Autre';
    return { g, cls, v: value(g) };
  });
  const classTotal = new Map();
  for (const x of items) if (x.g.key !== '') classTotal.set(x.cls, (classTotal.get(x.cls) || 0) + x.v);
  return items
    .sort((a, b) => (a.g.key === '') - (b.g.key === '')
      || (classTotal.get(b.cls) || 0) - (classTotal.get(a.cls) || 0)
      || (a.cls < b.cls ? -1 : a.cls > b.cls ? 1 : 0)
      || b.v - a.v
      || String(a.g.name || a.g.key).localeCompare(String(b.g.name || b.g.key), 'fr'))
    .map((x) => ({ ...x.g, cls: x.g.key === '' ? null : x.cls }));
}

export const BOND_SLEEVES = ['Fonds euros', 'Court terme', 'Moyen terme', 'Long terme'];
const BOND_UNSET = 'À classer';
export function bondSleeve(p) {
  const s = String(p.pocket || '');
  if (p.assetClass === 'Fonds euros' || /fonds?\s+euros?/i.test(s)) return 'Fonds euros';
  if (/court/i.test(s)) return 'Court terme';
  if (/moyen/i.test(s)) return 'Moyen terme';
  if (/long/i.test(s)) return 'Long terme';
  return BOND_UNSET;
}
const SLEEVE_POCKET = /^(obligations?\s+)?(court|moyen|long)\s+terme$/i;
/** Fonds euros comptés dans la poche obligations (cible « Fonds euros » de la poche, pas de la classe). */
export const euroFundInBonds = (targets) => (targets || []).some((t) => t.kind === 'bond' && t.name === 'Fonds euros')
  && !(targets || []).some((t) => t.kind === 'class' && t.name === 'Fonds euros');

/** Niveaux de la cible : classes d'actifs, poche actions, poche obligations. */
export const ALLOC_KINDS = ['class', 'pocket', 'bond'];
/**
 * Liquidités du portefeuille long terme (produit d'une vente pas encore réinvesti…) : comptées
 * dans la partie actions, ou dans la poche obligations si la poche de la ligne parle d'obligations,
 * sous une ligne « Liquidités », cible 0 % sauf cible saisie, affichée seulement s'il y en a.
 * Sans elles, les poches semblent déséquilibrées le temps du réinvestissement.
 */
export const CASH_POCKET = 'Liquidités';
const isCash = (p) => p.assetClass === 'Liquidités';
/** Ligne rangée dans une durée de la poche obligations par sa poche (« Court terme »…), hors actions. */
const inSleeve = (p) => p.assetClass !== 'Actions' && SLEEVE_POCKET.test(String(p.pocket || '').trim());
/** Liquidités réservées à la poche obligations sans durée (poche de la ligne « Obligations »). */
export const isBondCash = (p) => isCash(p) && !inSleeve(p) && /oblig/i.test(String(p.pocket || ''));
function kindLines(kind, targets) {
  const euro = euroFundInBonds(targets);
  const isEuro = (p) => euro && p.assetClass === 'Fonds euros';
  if (kind === 'pocket') return { keep: (p) => p.assetClass === 'Actions' || (isCash(p) && !isBondCash(p) && !inSleeve(p)), of: (p) => (isCash(p) ? CASH_POCKET : p.pocket) };
  if (kind === 'bond') {
    return {
      keep: (p) => p.assetClass === 'Obligations' || isEuro(p) || isBondCash(p) || inSleeve(p),
      of: (p) => (isBondCash(p) ? CASH_POCKET : bondSleeve(p)),
    };
  }
  return { keep: () => true, of: (p) => (isEuro(p) ? 'Obligations' : p.assetClass) };
}
/** « du portefeuille », « de la partie actions », « de la poche obligations ». */
/**
 * Texte d'interface partagé : anglais dans une page affichée en anglais (<html lang="en">),
 * français ailleurs (serveur, MCP, rapports, tests).
 */
export const ui = (fr, en) => (typeof document !== 'undefined' && document.documentElement?.lang === 'en' ? en : fr);

export const kindBase = (kind) => ui(
  ({ class: 'du portefeuille', pocket: 'de la partie actions', bond: 'de la poche obligations' })[kind] || 'du portefeuille',
  ({ class: 'of the portfolio', pocket: 'of equities', bond: 'of the bond sleeve' })[kind] || 'of the portfolio');

/** Lignes long terme d'une ligne de la cible (classe, poche actions ou part de la poche obligations). */
export function allocLines(positions, kind, name, targets = []) {
  const k = kindLines(kind, targets);
  return positions.filter((p) => isLongTerm(p) && k.keep(p) && (k.of(p) || 'Autre') === name);
}

/**
 * Allocation actuelle contre cible.
 * kind 'class' : classes d'actifs du portefeuille long terme.
 * kind 'pocket' : poches de la partie actions.
 * kind 'bond' : poche obligations, par durée (fonds euros, court, moyen, long terme).
 * Renvoie { base, rows: [{ name, current, pct, targetPct, targetAmount, gap, gapPts }], targetSum }.
 */
export function allocation(positions, targets, kind) {
  const k = kindLines(kind, targets);
  const scoped = positions.filter((p) => isLongTerm(p) && k.keep(p));
  const amounts = sumBy(scoped, k.of);
  const wanted = (targets || []).filter((t) => t.kind === kind);
  const base = [...amounts.values()].reduce((s, v) => s + v, 0);
  const names = [...new Set([...wanted.map((t) => t.name), ...amounts.keys()])];
  const rows = names.map((name) => {
    const current = amounts.get(name) || 0;
    const t = wanted.find((x) => x.name === name);
    const cash = (kind === 'pocket' || kind === 'bond') && name === CASH_POCKET;
    const targetPct = t ? num(t.pct) : cash ? 0 : null;
    const pct = base > 0 ? (current / base) * 100 : 0;
    const targetAmount = targetPct === null ? null : (base * targetPct) / 100;
    return {
      name,
      current,
      pct,
      targetPct,
      targetAmount,
      gap: targetAmount === null ? null : targetAmount - current,
      gapPts: targetPct === null ? null : targetPct - pct,
      comment: t?.comment || (cash && !t ? 'En attente de réinvestissement' : ''),
      cash,
      min: t && t.min !== null && t.min !== undefined && t.min !== '' ? num(t.min) : null,
      max: t && t.max !== null && t.max !== undefined && t.max !== '' ? num(t.max) : null,
      indexKey: t?.indexKey || null,
      leverage: t && t.leverage !== null && t.leverage !== undefined && t.leverage !== '' ? num(t.leverage) : null,
    };
  });
  rows.sort((a, b) => (b.targetPct ?? -1) - (a.targetPct ?? -1) || b.current - a.current);
  // Poche abandonnée (cible 0 % ou aucune) et plus rien d'investi : rien à afficher.
  const shown = rows.filter((r) => r.targetPct > 0 || Math.abs(r.current) > 0.005);
  return { base, rows: shown, targetSum: wanted.reduce((s, t) => s + num(t.pct), 0) };
}

/**
 * Répartit un versement (sans vente) pour se rapprocher de la cible : chaque
 * ligne reçoit de quoi combler son retard sur la cible du portefeuille après
 * versement, au prorata si le versement ne suffit pas à tout combler.
 */
export function splitContribution(rows, amount) {
  const a = num(amount);
  const withTarget = rows.filter((r) => r.targetPct !== null);
  if (!(a > 0) || !withTarget.length) return [];
  const base = rows.reduce((s, r) => s + r.current, 0) + a;
  const sumPct = withTarget.reduce((s, r) => s + r.targetPct, 0) || 100;
  const needs = withTarget.map((r) => ({ name: r.name, need: Math.max(0, (base * r.targetPct) / sumPct - r.current) }));
  const totalNeed = needs.reduce((s, n) => s + n.need, 0);
  if (!(totalNeed > 0)) {
    return withTarget.map((r) => ({ name: r.name, amount: (a * r.targetPct) / sumPct })).filter((x) => x.amount > 0.005);
  }
  const scale = Math.min(1, a / totalNeed);
  const out = needs.map((n) => ({ name: n.name, amount: n.need * scale }));
  // Versement supérieur au retard total : le surplus suit la cible.
  const rest = a - out.reduce((s, x) => s + x.amount, 0);
  if (rest > 0.005) for (const x of out) x.amount += (rest * withTarget.find((r) => r.name === x.name).targetPct) / sumPct;
  return out.filter((x) => x.amount > 0.005).sort((x, y) => y.amount - x.amount);
}

/**
 * Plan d'un versement selon les réglages « contribution » du patrimoine :
 * envelope : n'alimenter que les poches (ou classes) qui ont une ligne dans cette
 * enveloppe (ex. « PEA ») ; le retard reste mesuré sur tout le patrimoine.
 * mode 'single' : tout le versement sur la poche la plus en retard en euros ;
 * mode 'split' : répartition au prorata des retards (splitContribution).
 * Renvoie [{ name, amount, lines: [libellés des lignes à acheter dans l'enveloppe] }].
 */
export function contributionPlan(positions, targets, { amount, level = 'pocket', envelope = '', mode = 'split' } = {}) {
  const a = num(amount);
  const rows = allocation(positions, targets, level).rows;
  const env = String(envelope || '').trim();
  const inEnv = (p) => !env || (p.envelope || '') === env;
  // Lignes à acheter ; sans enveloppe imposée, l'enveloppe est précisée (ex. « MSCI World Momentum · Assurance-vie »).
  const lineFor = (name) => [...new Set(allocLines(positions, level, name, targets)
    .filter((p) => inEnv(p) && p.label)
    .map((p) => (env || !p.envelope ? p.label : `${p.label} · ${p.envelope}`)))];
  const eligible = rows.filter((r) => r.targetPct !== null && r.targetPct > 0 && (!env || lineFor(r.name).length));
  if (!(a > 0) || !eligible.length) return [];
  let out;
  if (mode === 'single') {
    const base = rows.reduce((s, r) => s + r.current, 0) + a;
    const sumPct = rows.filter((r) => r.targetPct !== null).reduce((s, r) => s + r.targetPct, 0) || 100;
    const best = eligible
      .map((r) => ({ name: r.name, need: (base * r.targetPct) / sumPct - r.current }))
      .sort((x, y) => y.need - x.need)[0];
    out = [{ name: best.name, amount: a }];
  } else if (env) {
    // Retard mesuré sur tout le patrimoine, versement limité aux poches de l'enveloppe.
    const base = rows.reduce((s, r) => s + r.current, 0) + a;
    const sumPct = rows.filter((r) => r.targetPct !== null).reduce((s, r) => s + r.targetPct, 0) || 100;
    const needs = eligible.map((r) => ({ name: r.name, pct: r.targetPct, need: Math.max(0, (base * r.targetPct) / sumPct - r.current) }));
    const totalNeed = needs.reduce((s, n) => s + n.need, 0);
    const pctSum = needs.reduce((s, n) => s + n.pct, 0);
    const scale = totalNeed > 0 ? Math.min(1, a / totalNeed) : 0;
    out = needs.map((n) => ({ name: n.name, amount: n.need * scale }));
    const rest = a - out.reduce((s, x) => s + x.amount, 0);
    if (rest > 0.005) out.forEach((x, i) => { x.amount += (rest * needs[i].pct) / pctSum; });
    out = out.filter((x) => x.amount > 0.005).sort((x, y) => y.amount - x.amount);
  } else {
    out = splitContribution(rows, a);
  }
  return out.map((x) => ({ ...x, lines: lineFor(x.name) }));
}

/**
 * Versement détaillé par support : d'abord réparti entre classes d'actifs
 * (actions, obligations, SCPI…), puis la part actions détaillée par poche.
 * Sans cible par classe, tout le versement va aux poches actions.
 * Renvoie [{ name, assetClass, amount, lines }], sans montant nul.
 */
export function contributionBySupport(positions, targets, opts = {}) {
  const a = num(opts.amount);
  const hasClass = (targets || []).some((t) => t.kind === 'class' && num(t.pct) > 0);
  const classes = hasClass ? contributionPlan(positions, targets, { ...opts, level: 'class' }) : [{ name: 'Actions', amount: a, lines: [] }];
  const out = [];
  for (const c of classes) {
    const pockets = c.name === 'Actions' ? contributionPlan(positions, targets, { ...opts, amount: c.amount, level: 'pocket' }) : [];
    if (pockets.length) out.push(...pockets.map((p) => ({ ...p, assetClass: 'Actions' })));
    else if (hasClass) out.push({ ...c, assetClass: c.name });
  }
  return out.filter((x) => x.amount >= 0.5);
}

// ------------------------------------------------------------------ cible dans le temps

/*
 * Changements de cible programmés (collection targetPlan) : à une date, ou à un âge (calculé
 * depuis la date de naissance du profil), certaines lignes de la cible prennent une nouvelle part
 * visée et une nouvelle fourchette. Le jour venu, le serveur les reporte dans la cible
 * (store.applyTargetPlan) ; avant, la projection, le Monte Carlo et le graphique de la cible dans
 * le temps les prennent en compte.
 * Entrée : { date: 'AAAA-MM-JJ' | null, age: nombre | null, note, changes: [{ kind, name, pct, min, max }], appliedAt }.
 */
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Date de naissance du profil (AAAA-MM-JJ), ou le 1er de son mois de naissance, ou null. */
export function birthDateOf(settings) {
  const d = settings?.profile?.birthDate;
  if (DAY_RE.test(String(d || ''))) return d;
  const m = settings?.rente?.birthMonth;
  return isMonth(m) ? `${m}-01` : null;
}

/** Date d'un changement programmé : sa date, ou l'anniversaire de l'âge choisi (null sans date de naissance). */
export function planEntryDate(entry, settings) {
  if (DAY_RE.test(String(entry?.date || ''))) return entry.date;
  const age = Number(entry?.age);
  const birth = birthDateOf(settings);
  if (!birth || !Number.isFinite(age) || age <= 0) return null;
  const y = Number(birth.slice(0, 4)) + Math.floor(age);
  const md = birth.slice(5);
  // Né un 29 février : le 1er mars les années non bissextiles.
  return md === '02-29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? `${y}-03-01` : `${y}-${md}`;
}

/** Changements pas encore appliqués, avec leur date, dans l'ordre chronologique (sans date : à la fin). */
export function pendingPlan(plan, settings) {
  return (plan || [])
    .map((e, i) => ({ ...e, index: i, when: planEntryDate(e, settings) }))
    .filter((e) => !e.appliedAt && Array.isArray(e.changes) && e.changes.length)
    .sort((a, b) => (a.when && b.when ? a.when.localeCompare(b.when) : a.when ? -1 : b.when ? 1 : a.index - b.index));
}

/** Cible après un changement : part et fourchette des lignes visées (une ligne absente est ajoutée, une part à 0 reste : tout est à vendre). */
export function applyTargetChanges(targets, changes) {
  const out = (targets || []).map((t) => ({ ...t }));
  for (const c of changes || []) {
    const i = out.findIndex((t) => t.kind === c.kind && t.name === c.name);
    const next = { pct: num(c.pct), min: c.min ?? null, max: c.max ?? null };
    if (i >= 0) Object.assign(out[i], next);
    else out.push({ kind: c.kind, name: c.name, comment: null, indexKey: null, leverage: null, ...next });
  }
  return out;
}

/** Cible en vigueur à une date (AAAA-MM-JJ ou AAAA-MM) : la cible actuelle plus les changements programmés d'ici là. */
export function targetsAt(targets, plan, settings, date) {
  const day = isMonth(date) ? `${date}-01` : String(date || '');
  let out = targets || [];
  for (const e of pendingPlan(plan, settings)) {
    if (!e.when || e.when > day) continue;
    out = applyTargetChanges(out, e.changes);
  }
  return out;
}

/** Prochain changement programmé d'une ligne de la cible : { when, age, pct, min, max } ou null. */
export function nextTargetChange(plan, settings, kind, name) {
  for (const e of pendingPlan(plan, settings)) {
    const c = e.changes.find((x) => x.kind === kind && x.name === name);
    if (c) return { when: e.when, age: e.age ?? null, pct: num(c.pct), min: c.min ?? null, max: c.max ?? null };
  }
  return null;
}

/**
 * Cible année par année pour un niveau (class, pocket, bond) : un point au départ, un à chaque
 * changement programmé, et un à la fin. Renvoie { names, points: [{ date, values: { nom: % } }] }.
 */
export function targetTimeline(targets, plan, settings, kind, { from, years = 20 } = {}) {
  const start = DAY_RE.test(String(from || '')) ? from : parisDate();
  const end = `${Number(start.slice(0, 4)) + years}${start.slice(4)}`;
  const steps = pendingPlan(plan, settings).filter((e) => e.when && e.when > start && e.when <= end);
  const dates = [start, ...new Set(steps.map((e) => e.when)), end];
  const names = [];
  const points = dates.map((date) => {
    const tg = targetsAt(targets, plan, settings, date).filter((t) => t.kind === kind);
    for (const t of tg) if (!names.includes(t.name)) names.push(t.name);
    return { date, values: Object.fromEntries(tg.map((t) => [t.name, num(t.pct)])) };
  });
  return { names, points };
}

// ------------------------------------------------------------------ courbe et projection

/** Rendement annuel attendu, pondéré par la cible par classe d'actifs (en %). */
export function weightedReturn(settings, targets) {
  const returns = settings?.projection?.returns || {};
  const cls = (targets || []).filter((t) => t.kind === 'class' && num(t.pct) > 0);
  const sum = cls.reduce((s, t) => s + num(t.pct), 0);
  if (!sum) return num(returns.Actions);
  return cls.reduce((s, t) => s + (num(t.pct) * num(returns[t.name])) / sum, 0);
}

export const monthlyRate = (annualPct) => (1 + annualPct / 100) ** (1 / 12) - 1;

/**
 * Apport du mois m : palier d'apport mensuel en cours, plus les apports annuels lissés.
 * Après la date « Jusqu'à » du dernier palier, plus d'apport mensuel (vide = sans fin).
 */
export function contributionFor(settings, m) {
  const p = settings?.projection || {};
  const steps = Array.isArray(p.contributions) ? p.contributions : [];
  const step = steps.find((s) => !s.until || !isMonth(s.until) || monthIndex(m) <= monthIndex(s.until));
  return num(step?.monthly) + num(p.extraYearly) / 12;
}

/**
 * Montant du prochain versement à répartir : celui saisi dans « Répartir un versement », sinon le
 * palier d'apport mensuel du mois. Sans les apports annuels (primes) : lissés dans la courbe, ils
 * ne sont pas versés chaque mois. Même montant partout : conseils, simulateur, bilan, connecteur.
 */
export function nextContribution(settings, m = currentMonth()) {
  const saved = num(settings?.contribution?.amount);
  if (saved > 0) return saved;
  return Math.max(0, Math.round((contributionFor(settings, m) - num(settings?.projection?.extraYearly) / 12) * 100) / 100);
}

/**
 * Courbe attendue mois par mois depuis le point de départ, et projection depuis
 * le dernier relevé réel (mêmes apports, même rendement).
 * history : [{ month, total }] ; renvoie { annualReturn, rows: [{ month, contribution, theoretical, real, projection }] }.
 */
export function buildCurve(settings, targets, history, until, plan = null) {
  const p = settings?.projection || {};
  const annualReturn = weightedReturn(settings, targets);
  const r0 = monthlyRate(annualReturn);
  // Cible programmée (classes d'actifs) : le rendement de chaque mois suit la cible en vigueur.
  const steps = pendingPlan(plan, settings).filter((e) => e.when && e.changes.some((c) => c.kind === 'class'));
  const rateCache = new Map();
  const rateAt = (m) => {
    if (!steps.length) return r0;
    const key = steps.filter((e) => e.when <= `${m}-31`).length;
    if (!rateCache.has(key)) rateCache.set(key, key ? monthlyRate(weightedReturn(settings, targetsAt(targets, plan, settings, steps[key - 1].when))) : r0);
    return rateCache.get(key);
  };
  const hist = [...(history || [])].filter((h) => isMonth(h.month)).sort((a, b) => monthIndex(a.month) - monthIndex(b.month));
  const realBy = new Map(hist.map((h) => [h.month, num(h.total)]));
  const start = isMonth(p.startMonth) ? p.startMonth : hist[0]?.month;
  if (!start) return { annualReturn, rows: [] };
  const startCapital = p.startCapital === undefined || p.startCapital === null || p.startCapital === '' ? realBy.get(start) || 0 : num(p.startCapital);
  const last = hist.filter((h) => monthIndex(h.month) >= monthIndex(start)).at(-1);
  const end = [until, p.goalMonth, last?.month, start].filter(isMonth).sort((a, b) => monthIndex(b) - monthIndex(a))[0];
  const rows = [];
  let theoretical = startCapital;
  let projection = null;
  for (let i = monthIndex(start); i <= monthIndex(end); i++) {
    const m = monthFrom(i);
    const contribution = i === monthIndex(start) ? 0 : contributionFor(settings, m);
    const r = rateAt(m);
    if (i > monthIndex(start)) theoretical = theoretical * (1 + r) + contribution;
    if (last && m === last.month) projection = num(last.total);
    else if (projection !== null) projection = projection * (1 + r) + contribution;
    rows.push({ month: m, contribution, theoretical, real: realBy.has(m) ? realBy.get(m) : null, projection });
  }
  return { annualReturn, rows };
}

/**
 * Courbe attendue recalée sur le réel à une date donnée : elle part de startValue
 * à startTs (millisecondes) puis suit le rendement de la cible et les apports
 * prévus de chaque mois (versés à la date monthTs(mois), comme la courbe
 * attendue). Le premier mois, entamé, est composé au prorata du temps écoulé.
 * Sert à comparer le réel à l'attendu sur une période (1 an, YTD, zoom…) sans
 * l'écart accumulé avant le début de la période.
 * Renvoie [{ x, y }] : le départ puis un point par fin de mois jusqu'à untilTs.
 */
export function rebasedCurve(settings, annualReturn, startTs, startValue, untilTs, monthTs) {
  const r = monthlyRate(annualReturn || 0);
  const MONTH_MS = 30.4375 * 86400000;
  const out = [{ x: startTs, y: startValue }];
  let m = new Date(startTs).toISOString().slice(0, 7);
  let x = startTs;
  let v = startValue;
  for (let guard = 0; guard < 2400; guard++, m = addMonths(m, 1)) {
    const t = monthTs(m);
    if (t <= x) continue;
    if (t > untilTs + 31 * 86400000) break;
    v = v * (1 + r) ** ((t - x) / MONTH_MS) + contributionFor(settings, m);
    x = t;
    out.push({ x, y: v });
  }
  return out;
}

const VERDICTS = [
  [5, 'Nettement plus vite', 'Much faster'],
  [0, 'Un peu plus vite', 'Slightly faster'],
  [-5, 'Un peu moins vite', 'Slightly slower'],
  [-Infinity, 'Nettement moins vite', 'Much slower'],
];
export const verdict = (gapPct) => {
  const v = VERDICTS.find(([min]) => gapPct >= min);
  return ui(v[1], v[2]);
};

/**
 * Bilan par année civile : progression réelle contre progression attendue sur
 * la même période (décembre précédent → dernier relevé de l'année). L'attendu
 * part du patrimoine réel de début de période, avec les apports prévus et le
 * rendement de la cible.
 */
export function yearlyReview(curve) {
  const rows = curve.rows;
  if (!rows.length) return [];
  const real = rows.filter((r) => r.real !== null);
  if (!real.length) return [];
  const first = rows[0];
  const r = monthlyRate(curve.annualReturn || 0);
  const out = [];
  const years = [...new Set(real.map((x) => Number(x.month.slice(0, 4))))].filter((y) => monthIndex(`${y}-12`) > monthIndex(first.month));
  const line = (label, from, to) => {
    const progress = to.real - from.real;
    let value = from.real;
    for (const row of rows) {
      const i = monthIndex(row.month);
      if (i > monthIndex(from.month) && i <= monthIndex(to.month)) value = value * (1 + r) + row.contribution;
    }
    const expected = value - from.real;
    const gap = progress - expected;
    const gapPct = from.real ? (gap / from.real) * 100 : 0;
    return { label, startMonth: from.month, start: from.real, endMonth: to.month, end: to.real, progress, expected, gap, gapPct, verdict: verdict(gapPct) };
  };
  for (const y of years) {
    const prevDec = `${y - 1}-12`;
    const from = rows.find((r) => r.month === prevDec && r.real !== null) || (monthIndex(first.month) >= monthIndex(prevDec) ? first : null);
    const to = real.filter((r) => r.month.startsWith(`${y}-`)).at(-1);
    if (from && to && from.real !== null && to.month !== from.month) out.push(line(String(y), from, to));
  }
  const lastReal = real.at(-1);
  if (first.real !== null && lastReal.month !== first.month && out.length > 1) out.push(line(`Depuis ${monthLabel(first.month)}`, first, lastReal));
  return out;
}

/** « Où j'en suis » : écart entre le dernier relevé et la courbe, projection à l'objectif. */
export function status(curve, goalMonth) {
  const real = curve.rows.filter((r) => r.real !== null);
  const last = real.at(-1);
  if (!last) return null;
  const goal = curve.rows.find((r) => r.month === goalMonth) || curve.rows.at(-1);
  return {
    lastMonth: last.month,
    lastReal: last.real,
    theoretical: last.theoretical,
    gap: last.real - last.theoretical,
    gapPct: last.theoretical ? ((last.real - last.theoretical) / last.theoretical) * 100 : 0,
    goalMonth: goal.month,
    goalTheoretical: goal.theoretical,
    goalProjection: goal.projection,
  };
}

// ------------------------------------------------------------------ réglages

/**
 * Réglages changés entre base (tels que chargés) et current : objet partiel à fusionner
 * côté serveur (les tableaux et valeurs simples sont remplacés en entier). null si rien n'a changé.
 */
export function settingsPatch(base, current) {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const out = {};
  for (const [k, v] of Object.entries(current || {})) {
    const b = base?.[k];
    if (isObj(v) && isObj(b)) {
      const sub = settingsPatch(b, v);
      if (sub) out[k] = sub;
    } else if (JSON.stringify(v) !== JSON.stringify(b)) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

// ------------------------------------------------------------------ rente

/** Hypothèses par défaut de la rente (bouton « Réglages par défaut »). */
export const RENTE_DEFAULTS = { incomeMonthly: 2000, withdrawalRate: 3.5, inflation: 2.5, returnNominal: 5, endAge: 105, reserveYears: 4, reserveReturn: 3, taxMode: 'auto' };

/** Verdict de la phase de rente : niveau (ok, warn, bad), titre et phrase. */
export function renteVerdict(sim) {
  if (!sim?.status) return null;
  const pctTxt = (v) => ui(`${Math.round(v * 100)} %`, `${Math.round(v * 100)}%`);
  const endAge = sim.table.at(-1).age + 1;
  if (sim.status === 'echec') {
    return { level: 'bad', title: ui('Échec', 'Fails'), text: ui(`Capital épuisé à ${sim.depletedAge} ans : la rente ne tient pas jusqu’à ${endAge} ans.`, `Capital runs out at age ${sim.depletedAge}: the income does not last until ${endAge}.`) };
  }
  if (sim.status === 'baisse') {
    return { level: 'warn', title: ui('Capital entamé', 'Capital drawn down'), text: ui(`La rente tient jusqu’à ${endAge} ans, mais le capital baisse : il en reste ${pctTxt(sim.endRatio)} (euros d’aujourd’hui).`, `The income lasts until ${endAge}, but the capital shrinks: ${pctTxt(sim.endRatio)} remains (today's euros).`) };
  }
  return { level: 'ok', title: ui('Rente durable', 'Sustainable income'), text: ui(`Le capital se maintient ou grandit : ${pctTxt(sim.endRatio)} du départ à ${endAge} ans (euros d’aujourd’hui).`, `Capital holds or grows: ${pctTxt(sim.endRatio)} of the start at age ${endAge} (today's euros).`) };
}

/** Capital final ≥ cette part du capital de départ (euros d'aujourd'hui) : rente durable. */
export const RENTE_STABLE_RATIO = 0.9;

/**
 * Simulation de rente (indépendance financière).
 * rente : { incomeMonthly, inflation, withdrawalRate, tax, returnNominal, endAge, reserveYears, reserveReturn, birthMonth }
 * options : { fiMonth, today, scenarios: [{ key, label, capital }] (capital à la date de rente, en euros de l'époque),
 *            mainKey: scénario tracé (sinon le dernier),
 *            projectionRows: [{ month, projection }] pour la date où l'objectif est atteint,
 *            taxRate: taux effectif d'impôt sur les retraits, en % (sinon rente.tax) }
 *
 * Phase de rente, chaque année : retrait du besoin brut en début d'année, puis la réserve
 * de sécurité (reserveYears années de besoin brut, reconstituée chaque année) rapporte
 * reserveReturn (fonds euros, obligataire court terme) et le reste returnNominal, inflation déduite.
 * Résultat : status « echec » (capital épuisé), « baisse » (capital final sous
 * RENTE_STABLE_RATIO du départ) ou « durable » (stable ou en hausse).
 */
export function simulateRente(rente, options) {
  const r = rente || {};
  const inflation = num(r.inflation) / 100;
  const withdrawal = num(r.withdrawalRate) / 100;
  const tax = Math.min(0.95, num(options.taxRate ?? r.tax) / 100);
  const nominal = num(r.returnNominal) / 100;
  const realReturn = (1 + nominal) / (1 + inflation) - 1;
  const reserveNominal = (r.reserveReturn === null || r.reserveReturn === undefined ? 3 : num(r.reserveReturn)) / 100;
  const reserveReal = (1 + reserveNominal) / (1 + inflation) - 1;
  const today = options.today || currentMonth();
  const fiMonth = isMonth(options.fiMonth) ? options.fiMonth : addMonths(today, 12 * 15);
  const years = monthsBetween(today, fiMonth) / 12;
  const ageAt = (m) => (isMonth(r.birthMonth) ? monthsBetween(r.birthMonth, m) / 12 : null);
  const ageAtFi = ageAt(fiMonth);
  const grossYearly = (num(r.incomeMonthly) * 12) / (1 - tax);
  const reserveTarget = grossYearly * num(r.reserveYears);
  const toNominal = (v, y) => v * (1 + inflation) ** y;
  const toToday = (v, y) => v / (1 + inflation) ** y;
  const startAge = ageAtFi === null ? 0 : Math.round(ageAtFi);
  const endAge = num(r.endAge) || startAge + 45;

  // Phase de rente : retrait fixe en début d'année, rendement réel sur le reste.
  const drawdown = (start, gross, from = startAge) => {
    const reserveFor = gross * num(r.reserveYears);
    const rows = [];
    let capital = start;
    let depleted = null;
    for (let age = from; age < endAge; age++) {
      const begin = capital;
      const draw = Math.min(begin, gross);
      const rest = begin - draw;
      const reserve = Math.min(rest, reserveFor);
      const gain = reserve * reserveReal + (rest - reserve) * realReturn;
      capital = rest + gain;
      rows.push({ age, begin, draw, reserve, gain, end: capital });
      if (capital <= 0.5 && depleted === null) {
        depleted = age;
        capital = 0;
      }
    }
    return { rows, depleted };
  };
  const lasts = (start, gross, from) => drawdown(start, gross, from).depleted === null;
  // Plus grand retrait brut annuel qui tient jusqu'à endAge (même calcul que la courbe).
  const sustainableGross = (start) => {
    if (!(start > 0)) return 0;
    let lo = 0;
    let hi = start;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (lasts(start, mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  // Capital qu'il faut au départ pour que le besoin brut tienne jusqu'à endAge.
  const lastingFrom = (age) => {
    if (!(grossYearly > 0 && endAge > age)) return null;
    let lo = 0;
    let hi = grossYearly * (endAge - age + 1);
    // Rendement réel négatif (rendement saisi sous l'inflation) : n années de besoin ne
    // suffisent plus, la borne haute est agrandie jusqu'à un capital qui tient.
    for (let i = 0; i < 20 && !lasts(hi, grossYearly, age); i++) hi *= 2;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (lasts(mid, grossYearly, age)) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const lastingCapital = lastingFrom(startAge);
  // Capital nécessaire : le plus grand des deux seuils, celui du taux de retrait choisi et celui qui
  // tient vraiment jusqu'à endAge avec les rendements saisis. Un seul objectif partout : la date
  // « objectif atteint » et la probabilité ne peuvent pas contredire le verdict de la simulation.
  // Sans mois de naissance, la durée de la rente est inconnue : le taux de retrait décide seul.
  const byRate = withdrawal > 0 ? grossYearly / withdrawal : Infinity;
  const neededAt = (age) => (ageAtFi === null || !Number.isFinite(byRate) ? byRate : Math.max(byRate, lastingFrom(age) ?? 0));
  const needed = neededAt(startAge);

  // Revenu net possible : ce que le capital permet de retirer chaque année jusqu'à endAge,
  // inflation comprise, avec les mêmes hypothèses que la courbe (rendements, réserve, impôt).
  const scenarios = (options.scenarios || []).filter((s) => Number.isFinite(s.capital)).map((s) => {
    const today$ = toToday(s.capital, years);
    const income = (sustainableGross(today$) * (1 - tax)) / 12;
    return { key: s.key, label: s.label, capital: s.capital, capitalToday: today$, income, coverage: r.incomeMonthly ? income / num(r.incomeMonthly) : 0 };
  });

  // Premier mois où la projection dépasse le capital nécessaire, inflation comprise.
  let reached = null;
  const neededByAge = new Map(); // partir plus tôt, c'est tenir plus longtemps
  for (const row of options.projectionRows || []) {
    if (row.projection === null || row.projection === undefined) continue;
    const age = ageAtFi === null ? startAge : Math.round(ageAt(row.month));
    if (!neededByAge.has(age)) neededByAge.set(age, neededAt(age));
    if (row.projection >= toNominal(neededByAge.get(age), monthsBetween(today, row.month) / 12)) {
      reached = { month: row.month, age: ageAt(row.month) };
      break;
    }
  }

  // Courbe : scénario options.mainKey (sinon le dernier).
  const main = scenarios.find((s) => options.mainKey !== undefined && s.key === options.mainKey) || scenarios[scenarios.length - 1];
  const startCapital = main ? main.capitalToday : 0;
  const run = main ? drawdown(startCapital, grossYearly) : { rows: [], depleted: null };
  const table = run.rows;
  const depletedAge = run.depleted;
  const endCapital = table.length ? table.at(-1).end : null;
  const endRatio = startCapital > 0 && endCapital !== null ? endCapital / startCapital : null;
  const status = !table.length ? null : depletedAge !== null ? 'echec' : endRatio < RENTE_STABLE_RATIO ? 'baisse' : 'durable';
  // Taux de retrait qui garde le capital stable (retrait en début d'année, réserve au départ comprise).
  const reserveShare = startCapital > 0 ? Math.min(1, reserveTarget / startCapital) : 0;
  const blended = reserveShare * reserveReal + (1 - reserveShare) * realReturn;
  const stableRate = blended > 0 ? blended / (1 + blended) : 0;
  return {
    fiMonth,
    years,
    ageAtFi,
    startAge: ageAtFi === null ? null : startAge,
    realReturn: realReturn * 100,
    reserveRealReturn: reserveReal * 100,
    blendedRealReturn: blended * 100,
    stableRate: stableRate * 100,
    grossYearly,
    needed,
    neededByRate: byRate,
    neededNominal: toNominal(needed, years),
    reserve: reserveTarget,
    scenarios,
    main: main ? main.key ?? main.label : null,
    lastingCapital,
    lastingRate: lastingCapital ? (grossYearly / lastingCapital) * 100 : null,
    reached,
    table,
    // Courbe : capital en début de chaque année de rente, puis capital final à endAge.
    points: table.length ? [...table.map((t) => ({ age: t.age, capital: t.begin })), { age: table.at(-1).age + 1, capital: depletedAge !== null ? 0 : endCapital }] : [],
    startCapital,
    endCapital,
    endRatio,
    status,
    depletedAge,
  };
}

// ------------------------------------------------------------------ conseils

const fmtIn = (v, lang) => (lang === 'en' ? `€${Math.round(v).toLocaleString('en-GB')}` : `${Math.round(v).toLocaleString('fr-FR')} €`);
const fmt = (v) => fmtIn(v, ui('fr', 'en'));
/** Comment revenir à la cible : dans l'enveloppe si la poche n'est que dans une (sans impôt pour un PEA). */
export function rebalanceHow(a, lang = ui('fr', 'en')) {
  const env = a.envelopes?.length === 1 ? a.envelopes[0] : '';
  if (lang === 'en') {
    const action = a.gap > 0 ? `buy about ${fmtIn(a.gap, 'en')}` : `sell about ${fmtIn(-a.gap, 'en')}`;
    if (!env) return `${action} (switch)`;
    return `${action} in the ${env}${/^PEA/i.test(env) ? ', tax-free' : ''}`;
  }
  const action = a.gap > 0 ? `acheter pour environ ${fmtIn(a.gap, 'fr')}` : `vendre pour environ ${fmtIn(-a.gap, 'fr')}`;
  if (!env) return `${action} (arbitrage)`;
  return `${action} dans le ${env}${/^PEA/i.test(env) ? ', sans impôt' : ''}`;
}
const pctFr = (v) => ui(`${Number(v).toFixed(1).replace('.', ',').replace(/,0$/, '')} %`, `${Number(v).toFixed(1).replace(/\.0$/, '')}%`);

/**
 * Règles d'allocation non respectées : part actuelle hors des seuils bas/haut
 * fixés sur une cible (ex. World x2 entre 4 et 14 % de la partie actions).
 * Hors fourchette, on revient à la cible tout de suite (achat ou vente), sans
 * attendre les apports. envelopes : enveloppes où la poche est détenue.
 * Renvoie [{ kind, name, pct, min, max, targetPct, gap, side: 'min'|'max', envelopes }].
 */
export function ruleAlerts(positions, targets) {
  const out = [];
  for (const kind of ALLOC_KINDS) {
    const alloc = allocation(positions, targets, kind);
    if (!(alloc.base > 0)) continue;
    for (const r of alloc.rows) {
      const side = r.max !== null && r.pct > r.max + 1e-9 ? 'max' : r.min !== null && r.pct < r.min - 1e-9 ? 'min' : null;
      if (!side) continue;
      const envelopes = [...new Set(allocLines(positions, kind, r.name, targets).map((p) => p.envelope || ''))];
      out.push({ kind, name: r.name, pct: r.pct, min: r.min, max: r.max, targetPct: r.targetPct ?? 0, gap: r.gap ?? -r.current, side, envelopes });
    }
  }
  return out;
}

/**
 * Conseils calculés à partir des données : écarts à la cible,
 * tâches en cours, avance ou retard sur la courbe.
 * Renvoie [{ level: 'info'|'warn'|'ok', title, text }].
 */
export function adviceFor({ positions, targets, history, todos, settings, today = currentMonth() }) {
  const out = ruleAlerts(positions, targets).map((a) => ({
    level: 'alert',
    title: ui(`${a.name} : ${a.side === 'max' ? `au-dessus de ${pctFr(a.max)}` : `sous ${pctFr(a.min)}`}`, `${a.name}: ${a.side === 'max' ? `above ${pctFr(a.max)}` : `below ${pctFr(a.min)}`}`),
    text: ui(
      `Règle non respectée : ${pctFr(a.pct)} ${kindBase(a.kind)} (seuils ${a.min === null ? '–' : pctFr(a.min)} / ${a.max === null ? '–' : pctFr(a.max)}). Ramener à ${pctFr(a.targetPct)} maintenant : ${rebalanceHow(a)}.`,
      `Rule broken: ${pctFr(a.pct)} ${kindBase(a.kind)} (bands ${a.min === null ? '–' : pctFr(a.min)} / ${a.max === null ? '–' : pctFr(a.max)}). Bring back to ${pctFr(a.targetPct)} now: ${rebalanceHow(a)}.`),
  }));
  const threshold = num(settings?.driftThreshold) || 5;
  for (const kind of ALLOC_KINDS) {
    const alloc = allocation(positions, targets, kind);
    const what = ui({ class: 'classe d’actifs', pocket: 'poche actions', bond: 'poche obligations' }[kind], { class: 'asset class', pocket: 'equity sleeve', bond: 'bond sleeve' }[kind]);
    for (const r of alloc.rows) {
      if (r.targetPct === null || r.cash || r.min !== null || r.max !== null || Math.abs(r.gapPts) < threshold) continue;
      const over = r.gapPts < 0;
      out.push({
        level: 'warn',
        title: ui(`${r.name} : ${over ? 'au-dessus' : 'en dessous'} de la cible`, `${r.name}: ${over ? 'above' : 'below'} target`),
        text: ui(
          `${r.pct.toFixed(1).replace('.', ',')} % contre ${r.targetPct.toFixed(1).replace('.', ',')} % visés (${what}). ${over ? `Alléger d’environ ${fmt(-r.gap)} ou orienter les prochains apports ailleurs.` : `Renforcer d’environ ${fmt(r.gap)}, en priorité avec les apports.`}`,
          `${r.pct.toFixed(1)}% vs ${r.targetPct.toFixed(1)}% target (${what}). ${over ? `Trim by about ${fmt(-r.gap)} or direct new contributions elsewhere.` : `Top up by about ${fmt(r.gap)}, preferably with new contributions.`}`),
      });
    }
    if (kind === 'pocket') {
      const c = settings?.contribution || {};
      const monthly = nextContribution(settings, today);
      // Même répartition que le simulateur (« Par support ») : d'abord entre classes d'actifs, puis
      // entre poches actions. Si une autre classe est plus en retard, c'est elle qui est citée.
      const plan = contributionBySupport(positions, targets, { amount: monthly || 1000, envelope: c.envelope, mode: c.mode });
      const first = plan[0];
      const other = first && first.assetClass !== 'Actions';
      if (other) {
        const row = allocation(positions, targets, 'class').rows.find((r) => r.name === first.name);
        const lines = first.lines.length ? ` (${first.lines.join(', ')})` : '';
        const all = c.mode === 'single';
        out.push({
          level: 'info',
          title: ui('Prochain apport', 'Next contribution'),
          text: ui(
            `Classe d’actifs la plus en retard${c.envelope ? ` dans ${c.envelope}` : ''} : ${first.name}${lines}${row && row.gap > 0 ? `, ${fmt(row.gap)} sous la cible` : ''}. Le prochain versement${monthly ? ` de ${fmt(monthly)}` : ''} va ${all ? 'entièrement' : 'd’abord'} sur cette classe.`,
            `Most underweight asset class${c.envelope ? ` in ${c.envelope}` : ''}: ${first.name}${lines}${row && row.gap > 0 ? `, ${fmt(row.gap)} below target` : ''}. The next contribution${monthly ? ` of ${fmt(monthly)}` : ''} goes ${all ? 'entirely' : 'first'} to this class.`),
        });
      } else if (c.envelope || c.mode === 'single') {
        const row = first && alloc.rows.find((r) => r.name === first.name);
        if (first) {
          out.push({
            level: 'info',
            title: ui('Prochain apport actions', 'Next equity contribution'),
            text: ui(
              `${c.envelope ? `Ligne du ${c.envelope} la plus en retard` : 'Poche la plus en retard'} : ${first.name}${first.lines.length ? ` (${first.lines.join(', ')})` : ''}${row && row.gap > 0 ? `, ${fmt(row.gap)} sous la cible` : ''}. ${c.mode === 'single' ? `Le prochain versement${monthly ? ` de ${fmt(monthly)}` : ''} va entièrement sur cette ${c.envelope ? 'ligne' : `poche${first.lines.length > 1 ? ', sur l’un de ces supports' : ''}`}.` : 'Le prochain versement va d’abord sur cette ligne.'}`,
              `${c.envelope ? `Most underweight ${c.envelope} line` : 'Most underweight sleeve'}: ${first.name}${first.lines.length ? ` (${first.lines.join(', ')})` : ''}${row && row.gap > 0 ? `, ${fmt(row.gap)} below target` : ''}. ${c.mode === 'single' ? `The next contribution${monthly ? ` of ${fmt(monthly)}` : ''} goes entirely to this ${c.envelope ? 'line' : `sleeve${first.lines.length > 1 ? ', in one of these holdings' : ''}`}.` : 'The next contribution goes to this line first.'}`),
          });
        }
      } else {
        const behind = (first && alloc.rows.find((r) => r.name === first.name && r.gap > 0)) || alloc.rows.filter((r) => r.gap > 0).sort((a, b) => b.gap - a.gap)[0];
        if (behind) {
          out.push({
            level: 'info',
            title: ui('Prochain apport actions', 'Next equity contribution'),
            text: ui(`La poche la plus en retard est ${behind.name} (${fmt(behind.gap)} sous la cible) : le prochain versement y va d’abord.`, `The most underweight sleeve is ${behind.name} (${fmt(behind.gap)} below target): the next contribution goes there first.`),
          });
        }
      }
    }
  }
  const open = activeTodos(todos, parisDate());
  if (open.length) {
    const s = open.length > 1 ? 's' : '';
    out.push({ level: 'info', title: ui(`${open.length} tâche${s} en cours`, `${open.length} open task${s}`), text: ui(`Prochaine : ${open[0].text}`, `Next: ${open[0].text}`) });
  }
  const t = totals(positions);
  const cash = positions.filter((p) => isLongTerm(p) && p.assetClass === 'Liquidités' && !p.pending).reduce((s, p) => s + positionValue(p), 0);
  if (t.invested > 0 && cash / t.invested > 0.03) {
    const share = ((cash / t.invested) * 100).toFixed(1);
    out.push({ level: 'info', title: ui('Liquidités à investir', 'Cash to invest'), text: ui(`${fmt(cash)} de liquidités dans le portefeuille long terme (${share.replace('.', ',')} %).`, `${fmt(cash)} of cash in the long-term portfolio (${share}%).`) });
  }
  return out;
}

// ------------------------------------------------------------------ portefeuille actions

/** Montants par indice du catalogue pour l'analyse look-through de la partie actions. */
export function equityLines(positions) {
  const map = new Map();
  let unmapped = 0;
  for (const p of positions) {
    if (p.assetClass !== 'Actions') continue;
    const v = positionValue(p) * (num(p.leverage) || 1);
    if (!(v > 0)) continue;
    if (!p.indexKey) {
      unmapped += v;
      continue;
    }
    map.set(p.indexKey, (map.get(p.indexKey) || 0) + v);
  }
  return { lines: [...map].map(([key, value]) => ({ key, value })), unmapped };
}

/**
 * Montants par indice du catalogue si le portefeuille actions était exactement
 * à la cible des poches, à capital constant (même montant investi qu'aujourd'hui).
 * - Chaque poche reçoit capital × cible ; si un indice cible est défini sur la
 *   poche, toute sa part va sur cet indice ; sinon, dans une poche à plusieurs
 *   lignes, la cible garde les proportions actuelles entre lignes (parts égales
 *   si la poche est vide aujourd'hui).
 * - Une ligne à levier (ou un levier cible défini sur la poche) compte pour son
 *   exposition (montant × levier), comme dans equityLines : la somme des
 *   expositions peut dépasser le capital.
 * Les poches sans indice cible ni ligne reliée à un indice sont écartées
 * (unmapped) et les autres ramenées à 100 %.
 * Renvoie { lines: [{ key, value }], capital, exposure, unmapped: [poche] }.
 */
export function targetEquityLines(positions, targets) {
  const equities = positions.filter((p) => p.assetClass === 'Actions');
  const capital = equities.filter((p) => p.indexKey).reduce((s, p) => s + Math.max(0, positionValue(p)), 0);
  const pockets = (targets || []).filter((t) => t.kind === 'pocket' && num(t.pct) > 0);
  const membersOf = (t) => equities.filter((p) => (p.pocket || 'Autre') === t.name && p.indexKey);
  const isMapped = (t) => Boolean(t.indexKey || membersOf(t).length);
  const unmapped = pockets.filter((t) => !isMapped(t)).map((t) => t.name);
  // Poches sans indice cible ni ligne reliée à un indice : écartées, le reste est ramené à 100 %.
  const mapped = pockets.filter(isMapped);
  const sumPct = mapped.reduce((s, t) => s + num(t.pct), 0);
  const map = new Map();
  for (const t of mapped) {
    const members = membersOf(t);
    const amount = (capital * num(t.pct)) / sumPct;
    const explicitLev = num(t.leverage) > 0 ? num(t.leverage) : null;
    if (t.indexKey) {
      let lev = explicitLev;
      if (lev === null) {
        const pocketLines = equities.filter((p) => (p.pocket || 'Autre') === t.name);
        const pocketHeld = pocketLines.reduce((s, p) => s + Math.max(0, positionValue(p)), 0);
        lev = pocketLines.length
          ? (pocketHeld > 0
            ? pocketLines.reduce((s, p) => s + Math.max(0, positionValue(p)) * (num(p.leverage) || 1), 0) / pocketHeld
            : pocketLines.reduce((s, p) => s + (num(p.leverage) || 1), 0) / pocketLines.length)
          : 1;
      }
      const v = amount * lev;
      if (v > 0) map.set(t.indexKey, (map.get(t.indexKey) || 0) + v);
      continue;
    }
    const held = members.reduce((s, p) => s + Math.max(0, positionValue(p)), 0);
    for (const p of members) {
      const share = held > 0 ? Math.max(0, positionValue(p)) / held : 1 / members.length;
      const v = amount * share * (explicitLev ?? (num(p.leverage) || 1));
      if (v > 0) map.set(p.indexKey, (map.get(p.indexKey) || 0) + v);
    }
  }
  const lines = [...map].map(([key, value]) => ({ key, value }));
  return { lines, capital, exposure: lines.reduce((s, l) => s + l.value, 0), unmapped };
}

// ------------------------------------------------------------------ Monte-Carlo

/** Générateur pseudo-aléatoire reproductible (mulberry32) et loi normale (Box-Muller). */
function randomSource(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const normal = () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    while (u === 0) u = next();
    const v = next();
    const m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(2 * Math.PI * v);
    return m * Math.cos(2 * Math.PI * v);
  };
  return { normal, uniform: next };
}

/** Rendements mensuels logarithmiques tirés d'une série de niveaux de fin de mois. */
export function monthlyLogReturns(levels) {
  const out = [];
  for (let i = 1; i < (levels || []).length; i++) if (levels[i] > 0 && levels[i - 1] > 0) out.push(Math.log(levels[i] / levels[i - 1]));
  return out;
}

/**
 * Volatilité annuelle du portefeuille cible (en %) : volatilité de chaque classe,
 * corrélation commune entre classes risquées (liquidités non corrélées).
 */
export const DEFAULT_VOLATILITY = { Actions: 16, Obligations: 5, SCPI: 8, Immobilier: 10, Crypto: 65, 'Fonds euros': 0.5, Liquidités: 0.5, Autre: 10 };
export function portfolioVolatility(settings, targets) {
  const mc = settings?.monteCarlo || {};
  const vol = { ...DEFAULT_VOLATILITY, ...(mc.volatility || {}) };
  const rho = Math.max(-0.5, Math.min(1, num(mc.correlation ?? 0.4)));
  const cls = (targets || []).filter((t) => t.kind === 'class' && num(t.pct) > 0);
  const sum = cls.reduce((s, t) => s + num(t.pct), 0);
  if (!sum) return num(vol.Actions) || 16;
  const w = cls.map((t) => ({ w: num(t.pct) / sum, s: num(vol[t.name]) / 100, cash: isValueClass(t.name) }));
  let v = 0;
  for (const a of w) for (const b of w) v += a.w * b.w * a.s * b.s * (a === b ? 1 : a.cash || b.cash ? 0 : rho);
  return Math.sqrt(v) * 100;
}

// Volatilités annuelles indicatives (en %, en euros) par type de poche actions.
const POCKET_VOL = [
  [/(usa?|s&p|nasdaq)\b.*(x\s?2|levier|lever)|(x\s?2|levier|lever).*\b(usa?|s&p|nasdaq)\b/i, 33, 'indice USA à levier x2'],
  [/x\s?2|levier|lever/i, 31, 'indice monde à levier x2'],
  [/nasdaq|tech/i, 22, 'Nasdaq-100'],
  [/small|mid|petite|indépendance|independance/i, 19, 'petites et moyennes valeurs'],
  [/émerg|emerg/i, 20, 'pays émergents'],
  [/momentum/i, 17, 'momentum'],
  [/europe|stoxx|cac/i, 16, 'Europe'],
  [/quality|qualité|min.*vol/i, 15, 'qualité'],
  [/acwi|world|monde|msci/i, 15, 'monde'],
];
const POCKET_CORRELATION = 0.85;

/**
 * Paramètres par défaut de la simulation, calculés à partir de la cible : la
 * volatilité des actions vient des poches (Nasdaq, levier, petites valeurs…),
 * corrélées entre elles à 0,85. Ils ne sont pas enregistrés : la page repart
 * toujours de ces valeurs.
 * Renvoie { method, historyStart, blockMonths, correlation, volatility, pockets: [{ name, pct, vol, kind }] }.
 */
export function defaultMonteCarlo(targets) {
  const pockets = (targets || []).filter((t) => t.kind === 'pocket' && num(t.pct) > 0);
  const sum = pockets.reduce((a, t) => a + num(t.pct), 0);
  const detail = pockets.map((t) => {
    const hit = POCKET_VOL.find(([re]) => re.test(t.name));
    return { name: t.name, pct: (num(t.pct) / (sum || 1)) * 100, vol: hit ? hit[1] : 16, kind: hit ? hit[2] : 'actions' };
  });
  let variance = 0;
  for (const a of detail) for (const b of detail) variance += (a.pct / 100) * (b.pct / 100) * a.vol * b.vol * (a === b ? 1 : POCKET_CORRELATION);
  const actions = detail.length ? Math.round(Math.sqrt(variance) * 2) / 2 : DEFAULT_VOLATILITY.Actions;
  return {
    method: 'historique',
    historyStart: '1971',
    blockMonths: 12,
    correlation: 0.4,
    volatility: { ...DEFAULT_VOLATILITY, Actions: actions, SCPI: 6, Crypto: 70 },
    pockets: detail,
  };
}

const LEVERAGED_NAME = /x\s?2|levier|lever/i;

/**
 * Levier de chaque poche actions, pour le Monte-Carlo : celui réglé sur la cible, sinon celui des
 * lignes de la poche (pondéré par leur valeur), sinon 2 si son nom annonce un levier (« USA x2 »).
 * current : levier moyen des actions détenues, utilisé sans cible par poche.
 * Renvoie { pockets: { [poche]: levier }, current }.
 */
export function pocketLeverages(positions, targets) {
  const equities = (positions || []).filter((p) => p.assetClass === 'Actions' && positionValue(p) > 0);
  const average = (list) => {
    const value = list.reduce((s, p) => s + positionValue(p), 0);
    return value > 0 ? list.reduce((s, p) => s + positionValue(p) * (num(p.leverage) || 1), 0) / value : null;
  };
  const pockets = {};
  for (const t of (targets || []).filter((x) => x.kind === 'pocket')) {
    const explicit = num(t.leverage);
    pockets[t.name] = explicit > 0 ? explicit : average(equities.filter((p) => (p.pocket || 'Autre') === t.name)) ?? (LEVERAGED_NAME.test(t.name) ? 2 : 1);
  }
  return { pockets, current: average(equities) ?? 1 };
}

/** Levier moyen de la part actions d'une cible (1 = sans levier), d'après pocketLeverages(). */
export function targetLeverage(targets, leverages) {
  if (!leverages) return 1;
  const pockets = (targets || []).filter((t) => t.kind === 'pocket' && num(t.pct) > 0);
  const sum = pockets.reduce((s, t) => s + num(t.pct), 0);
  if (!sum) return num(leverages.current) || 1;
  const of = (name) => num(leverages.pockets?.[name]) || (LEVERAGED_NAME.test(name) ? 2 : 1);
  return pockets.reduce((s, t) => s + num(t.pct) * of(t.name), 0) / sum;
}

/**
 * Simulation de Monte-Carlo de l'évolution du patrimoine avec les apports prévus.
 * Portefeuille rééquilibré chaque mois sur la cible par classe d'actifs.
 *
 * - Méthode « historique » (si equityHistory est fourni) : les rendements mensuels
 *   des actions sont tirés par blocs de mois consécutifs (blockMonths, 12 par
 *   défaut) dans l'historique réel du MSCI World : krachs, rebonds, séries de
 *   bonnes ou de mauvaises années et liens d'un mois sur l'autre sont conservés.
 *   Par défaut (recenter), la série est recentrée sur le rendement attendu des
 *   actions (sa forme et sa volatilité restent celles de l'historique).
 *   leverages (pocketLeverages) : une cible avec du levier (« USA x2 ») amplifie chaque mois
 *   rejoué par le levier moyen de la cible en vigueur ce mois-là, à rendement attendu inchangé.
 * Les rendements attendus sont des rendements annuels composés, comme la courbe :
 * la trajectoire médiane suit à peu près la courbe sans aléa.
 * - Méthode « normale » : rendements log-normaux indépendants.
 * Les autres classes (SCPI, crypto…) suivent une loi log-normale, corrélée aux
 * actions (corrélation réglable), avec leur rendement et leur volatilité.
 *
 * Tous les montants sont en euros courants (« de l'époque »), comme la courbe et le
 * total versé. threshold est un capital en euros d'aujourd'hui : il est indexé sur
 * l'inflation (thresholdGrowth, en %/an) pour être comparé aux montants simulés.
 * toTodayEuros() convertit le résultat en euros d'aujourd'hui.
 *
 * Renvoie { method, annualReturn, volatility, rows: [{ month, p10, p25, p50, p75, p90, contributed, needed }],
 *           final: { p10, p25, p50, p75, p90, mean, contributed }, probability (part des tirages ≥ seuil, ou null),
 *           goal (seuil à l'objectif en euros courants, ou null), belowContributed (part des tirages sous le total versé),
 *           inflation (thresholdGrowth, %/an), unit: 'courants' }.
 */
export function monteCarlo({
  settings, targets, startMonth, startCapital, endMonth, paths, seed = 42, threshold = null, thresholdGrowth = 0, equityHistory = null, plan = null, leverages = null,
}) {
  const mc = settings?.monteCarlo || {};
  const returns = settings?.projection?.returns || {};
  const vols = { ...DEFAULT_VOLATILITY, ...(mc.volatility || {}) };
  const rho = Math.max(-0.5, Math.min(1, num(mc.correlation ?? 0.4)));
  const n = Math.max(100, Math.min(10000, Math.round(paths || mc.paths || 10000)));
  const months = Math.max(1, monthsBetween(startMonth, endMonth));
  const hist = Array.isArray(equityHistory) && equityHistory.length >= 24 ? equityHistory : null;
  const method = hist && mc.method !== 'normale' ? 'historique' : 'normale';

  // Série historique des actions : recentrage (espérance mensuelle = rendement attendu) et z-scores.
  let eq = null;
  if (method === 'historique') {
    const block = Math.max(1, Math.min(hist.length, Math.round(num(mc.blockMonths) || 12)));
    const meanLog = hist.reduce((a, b) => a + b, 0) / hist.length;
    const sd = Math.sqrt(hist.reduce((a, b) => a + (b - meanLog) ** 2, 0) / (hist.length - 1)) || 1;
    eq = { block, z: hist.map((h) => (h - meanLog) / sd), histAnnual: (Math.exp(meanLog * 12) - 1) * 100 };
  }
  // Croissance mensuelle des actions pour un levier donné, recentrée sur le rendement attendu.
  const equityGrowth = (leverage) => {
    const logs = leverage === 1 ? hist : hist.map((h) => Math.log(Math.max(0.01, 1 + leverage * (Math.exp(h) - 1))));
    const meanLog = logs.reduce((a, b) => a + b, 0) / logs.length;
    const shift = mc.recenter === false ? 0 : Math.log(1 + num(returns.Actions) / 100) / 12 - meanLog;
    return Float64Array.from(logs, (h) => Math.exp(h + shift));
  };

  // Paramètres d'une cible : poids par classe (sans cible : tout en actions), dérive et volatilité.
  // Pour les autres classes : c.mu + a·z_actions + b·aléa (a = σ·corr, b = σ·√(1 − corr²)).
  const paramsFor = (tg) => {
    const cls = (tg || []).filter((t) => t.kind === 'class' && num(t.pct) > 0);
    const sum = cls.reduce((a, t) => a + num(t.pct), 0);
    const weights = sum ? cls.map((t) => ({ name: t.name, w: num(t.pct) / sum })) : [{ name: 'Actions', w: 1 }];
    const classParams = weights.map(({ name, w }) => {
      const sigma = num(vols[name]) / 100 / Math.sqrt(12);
      return { name, w, sigma, mu: Math.log(1 + num(returns[name]) / 100) / 12, corr: isValueClass(name) ? 0 : rho };
    });
    const act = classParams.find((c) => c.name === 'Actions');
    const portVol = portfolioVolatility(settings, tg);
    const leverage = eq ? targetLeverage(tg, leverages) : 1;
    return {
      leverage,
      growth: eq ? equityGrowth(leverage) : null,
      annualReturn: weightedReturn(settings, tg),
      portVol,
      sigmaP: portVol / 100 / Math.sqrt(12),
      target: Math.log(1 + weightedReturn(settings, tg) / 100) / 12,
      actW: act ? act.w : 0,
      others: eq ? classParams.filter((c) => c !== act).map((c) => ({ w: c.w, mu: c.mu, a: c.sigma * c.corr, b: c.sigma * Math.sqrt(1 - c.corr * c.corr) })) : [],
      adj: 0,
    };
  };
  // Croissance d'un mois historique idx, avec les aléas zs des autres classes (scale = exp(adj)).
  const growthAt = (sp, idx, zs, sign, scale) => {
    let g = sp.actW * sp.growth[idx];
    const z = eq.z[idx];
    for (let j = 0; j < sp.others.length; j++) {
      const o = sp.others[j];
      g += o.w * Math.exp(o.mu + o.a * z + sign * o.b * zs[j]);
    }
    return g * scale;
  };
  // Le rééquilibrage mensuel entre classes très volatiles (crypto) ajoute du rendement :
  // la dérive du portefeuille est recalée pour que la médiane suive le rendement attendu
  // de la cible, comme la courbe sans aléa. Le tirage par blocs (avec retour au début)
  // donne la même chance à chaque mois de l'historique : la dérive moyenne se calcule
  // donc sur tous les mois, avec des aléas antithétiques pour les autres classes, au lieu
  // d'un échantillon de trajectoires (dont l'erreur décalait toutes les trajectoires).
  const calibrate = (sp) => {
    if (!eq || mc.recenter === false) return sp;
    const draws = sp.others.length ? 128 : 1;
    const { normal } = randomSource(0x5eed);
    const zs = new Float64Array(sp.others.length);
    let total = 0;
    for (let idx = 0; idx < hist.length; idx++) {
      for (let m = 0; m < draws; m++) {
        for (let j = 0; j < zs.length; j++) zs[j] = normal();
        total += Math.log(growthAt(sp, idx, zs, 1, 1)) + Math.log(growthAt(sp, idx, zs, -1, 1));
      }
    }
    sp.adj = sp.target - total / (2 * draws * hist.length);
    return sp;
  };
  // Cible programmée (classes d'actifs, et poches à levier) : un jeu de paramètres par période, du mois du changement.
  const segments = [{ from: 1, ...calibrate(paramsFor(targets)) }];
  for (const e of pendingPlan(plan, settings)) {
    if (!e.when || !e.changes.some((c) => c.kind === 'class' || (eq && leverages && c.kind === 'pocket'))) continue;
    const from = Math.max(1, monthsBetween(startMonth, e.when.slice(0, 7)));
    if (from > months) continue;
    const sp = calibrate(paramsFor(targetsAt(targets, plan, settings, e.when)));
    if (segments.at(-1).from === from) segments[segments.length - 1] = { from, ...sp };
    else segments.push({ from, ...sp });
  }
  const segOf = new Int32Array(months + 1);
  for (let i = 1, k = 0; i <= months; i++) {
    while (k + 1 < segments.length && segments[k + 1].from <= i) k++;
    segOf[i] = k;
  }
  const { annualReturn, portVol } = segments[0];
  const maxOthers = Math.max(...segments.map((sp) => sp.others.length));

  const contrib = [];
  for (let i = 1; i <= months; i++) contrib.push(contributionFor(settings, addMonths(startMonth, i)));
  const step = months > 240 ? 3 : 1;
  const sampled = [];
  for (let i = 0; i <= months; i += step) sampled.push(i);
  if (sampled.at(-1) !== months) sampled.push(months);
  const values = sampled.map(() => new Float64Array(n));
  // Une passe de tirages (même graine).
  const run = (count, record) => {
    const { normal, uniform } = randomSource(seed);
    const scales = segments.map((sp) => Math.exp(sp.adj));
    const zs = new Float64Array(maxOthers);
    const len = eq ? hist.length : 0;
    let sumG = 0;
    let sumG2 = 0;
    for (let k = 0; k < count; k++) {
      let v = num(startCapital);
      let s = 0;
      let pos = 0;
      let left = 0;
      if (record) values[0][k] = v;
      for (let i = 1; i <= months; i++) {
        const sp = segments[segOf[i]];
        let growth;
        if (eq) {
          if (left === 0) {
            pos = Math.floor(uniform() * len);
            left = eq.block;
          }
          const idx = pos % len;
          pos++;
          left--;
          for (let j = 0; j < sp.others.length; j++) zs[j] = normal();
          growth = growthAt(sp, idx, zs, 1, scales[segOf[i]]);
        } else {
          growth = Math.exp(sp.target + sp.sigmaP * normal());
        }
        const lg = Math.log(growth);
        sumG += lg;
        sumG2 += lg * lg;
        if (record) {
          v = v * growth + contrib[i - 1];
          if (sampled[s + 1] === i) values[++s][k] = v;
        }
      }
      if (record) finals[k] = v;
    }
    return { sumG, sumG2, count: count * months };
  };
  const finals = new Float64Array(n);
  const { sumG, sumG2 } = run(n, true);
  const count = n * months;
  const volatility = method === 'historique' ? Math.sqrt(Math.max(0, sumG2 / count - (sumG / count) ** 2)) * Math.sqrt(12) * 100 : portVol;
  const q = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(p * (arr.length - 1))))];
  const hasThreshold = Number.isFinite(threshold) && threshold > 0;
  const growth = 1 + num(thresholdGrowth) / 100;
  const neededAt = (i) => (hasThreshold ? threshold * growth ** (i / 12) : null);
  let contributed = num(startCapital);
  let ci = 0;
  const rows = sampled.map((i, j) => {
    while (ci < i) contributed += contrib[ci++];
    const sorted = values[j].sort();
    return { month: addMonths(startMonth, i), p10: q(sorted, 0.1), p25: q(sorted, 0.25), p50: q(sorted, 0.5), p75: q(sorted, 0.75), p90: q(sorted, 0.9), contributed, needed: neededAt(i) };
  });
  const sortedFinal = finals.sort();
  const mean = sortedFinal.reduce((a, b) => a + b, 0) / n;
  const totalContributed = rows.at(-1).contributed;
  const goal = neededAt(months);
  const probability = hasThreshold ? sortedFinal.filter((v) => v >= goal).length / n : null;
  return {
    method,
    blockMonths: eq?.block ?? null,
    historicalReturn: eq?.histAnnual ?? null,
    equityLeverage: segments[0].leverage,
    annualReturn,
    volatility,
    paths: n,
    rows,
    final: { p10: q(sortedFinal, 0.1), p25: q(sortedFinal, 0.25), p50: q(sortedFinal, 0.5), p75: q(sortedFinal, 0.75), p90: q(sortedFinal, 0.9), mean, contributed: totalContributed },
    probability,
    goal,
    belowContributed: sortedFinal.filter((v) => v < totalContributed).length / n,
    inflation: num(thresholdGrowth),
    unit: 'courants',
  };
}

/**
 * Résultat de monteCarlo() converti en euros d'aujourd'hui : chaque montant est
 * divisé par l'inflation cumulée depuis le départ (au taux du seuil, thresholdGrowth).
 * Les probabilités ne changent pas (même comparaison, dans une autre unité) ; le
 * seuil redevient constant. extra : séries { month, y } à convertir aussi (ex. la courbe sans aléa).
 */
export function toTodayEuros(result, startMonth) {
  if (!result || result.unit === 'aujourdhui') return result;
  const g = 1 + num(result.inflation) / 100;
  const factor = (month) => g ** (monthsBetween(startMonth, month) / 12);
  const keys = ['p10', 'p25', 'p50', 'p75', 'p90', 'contributed', 'needed'];
  const rows = result.rows.map((row) => {
    const f = factor(row.month);
    const out = { ...row };
    for (const k of keys) if (Number.isFinite(row[k])) out[k] = row[k] / f;
    return out;
  });
  const fEnd = factor(result.rows.at(-1).month);
  const final = Object.fromEntries(Object.entries(result.final).map(([k, v]) => [k, v / fEnd]));
  return { ...result, rows, final, goal: result.goal === null ? null : result.goal / fEnd, unit: 'aujourdhui', deflate: (month, v) => v / factor(month) };
}

// ------------------------------------------------------------------ fiscalité des retraits

/** Enveloppe fiscale d'une position (règle utilisée pour l'imposition des retraits). */
export function taxGroup(p) {
  const env = String(p.envelope || '');
  if (p.assetClass === 'Liquidités') return 'Liquidités';
  if (/\bPEA\b|PEA-PME/i.test(env)) return 'PEA';
  if (/\bPEE\b|PERCO|PERECO/i.test(env)) return 'PEE';
  if (p.assetClass === 'Fonds euros') return 'AV';
  if (/assurance|\bAV\b|lucya|linxea|spirit|louve|cnp|suravenir|generali|placement direct|ramify|yomoni|nalo/i.test(env)) return 'AV';
  if (p.assetClass === 'SCPI') return 'SCPI';
  return 'CTO';
}

export const TAX_RULES = {
  PEA: { label: ui('PEA (plus de 5 ans)', 'PEA (over 5 years)'), rule: ui('Prélèvements sociaux de 18,6 % sur la part de gains', '18.6% social charges on the gains portion') },
  PEE: { label: ui('Épargne salariale', 'Employee savings'), rule: ui('Prélèvements sociaux de 18,6 % sur la part de gains', '18.6% social charges on the gains portion') },
  AV: { label: ui('Assurance-vie (plus de 8 ans)', 'Life insurance (over 8 years)'), rule: ui('17,2 % de prélèvements sociaux sur les gains, et 7,5 % d’impôt au-delà de l’abattement annuel', '17.2% social charges on gains, plus 7.5% tax above the yearly allowance') },
  CTO: { label: ui('Compte-titres et crypto', 'Brokerage and crypto'), rule: ui('Flat tax de 31,4 % sur la part de gains', '31.4% flat tax on the gains portion') },
  SCPI: { label: ui('SCPI en direct', 'Direct SCPI'), rule: ui('Taux forfaitaire sur le revenu retiré (selon votre tranche)', 'Flat rate on the income withdrawn (depends on your bracket)') },
  Liquidités: { label: ui('Liquidités', 'Cash'), rule: ui('Pas d’impôt (capital déjà fiscalisé)', 'No tax (capital already taxed)') },
};

/**
 * Impôt sur les retraits de la rente, enveloppe par enveloppe.
 * mix : [{ group, value }] (valeur actuelle par enveloppe : sert de répartition des retraits),
 * gainShare : part de gains dans chaque euro retiré (0–1), netYearly : revenu net annuel visé.
 * Renvoie { gross, tax, rate (en %), lines: [{ group, weight, gross, tax, rate }] }.
 */
export function withdrawalTax({ mix, gainShare, netYearly, scpiTax = 20, avAllowance = 4600 }) {
  const byGroup = new Map();
  for (const m of mix || []) if (m.value > 0) byGroup.set(m.group, (byGroup.get(m.group) || 0) + m.value);
  const total = [...byGroup.values()].reduce((a, b) => a + b, 0);
  const g = Math.max(0, Math.min(1, num(gainShare)));
  const groups = total > 0 ? [...byGroup].map(([group, v]) => ({ group, weight: v / total })) : [{ group: 'CTO', weight: 1 }];
  const taxOf = (group, gross) => {
    const gains = gross * g;
    if (group === 'PEA' || group === 'PEE') return gains * 0.186;
    if (group === 'AV') return gains * 0.172 + Math.max(0, gains - num(avAllowance)) * 0.075;
    if (group === 'SCPI') return (gross * num(scpiTax)) / 100;
    if (group === 'Liquidités') return 0;
    return gains * 0.314;
  };
  const compute = (gross) => groups.map((x) => ({ ...x, gross: gross * x.weight, tax: taxOf(x.group, gross * x.weight) }));
  let gross = num(netYearly);
  for (let i = 0; i < 60; i++) {
    const next = num(netYearly) + compute(gross).reduce((s, l) => s + l.tax, 0);
    if (Math.abs(next - gross) < 0.01) break;
    gross = next;
  }
  const lines = compute(gross).map((l) => ({ ...l, rate: l.gross ? (l.tax / l.gross) * 100 : 0 }));
  const tax = lines.reduce((s, l) => s + l.tax, 0);
  return { gross, tax, rate: gross ? (tax / gross) * 100 : 0, lines };
}

/** Part de gains au moment de la rente : 1 − (capital de départ + apports) / capital projeté. */
export function gainShareAt(curve, month) {
  const rows = curve.rows.filter((r) => monthIndex(r.month) <= monthIndex(month));
  const last = rows.at(-1);
  if (!last) return 0;
  const paid = rows[0].theoretical + rows.reduce((s, r) => s + r.contribution, 0);
  const value = last.projection ?? last.theoretical;
  return value > 0 ? Math.max(0, Math.min(0.95, 1 - paid / value)) : 0;
}

// ------------------------------------------------------------------ courbe datée

/** Date (AAAA-MM-JJ) du dernier jour d'un mois. */
export function monthEnd(m) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}

/**
 * Valeurs réelles datées pour la courbe : points datés (relevés automatiques,
 * import Finary) complétés par les relevés mensuels des mois sans point.
 * Renvoie [{ date, total }] trié.
 */
export function realSeries(history, points) {
  const out = new Map();
  for (const h of history || []) if (isMonth(h.month)) out.set(monthEnd(h.month), num(h.total));
  const monthsWithPoints = new Set((points || []).map((p) => p.date.slice(0, 7)));
  for (const [d] of out) if (monthsWithPoints.has(d.slice(0, 7))) out.delete(d);
  for (const p of points || []) out.set(p.date, num(p.total));
  return [...out].map(([date, total]) => ({ date, total })).sort((a, b) => a.date.localeCompare(b.date));
}

const DAY_MS = 86400000;

/**
 * Allège une courbe datée ([{ x: horodatage ms, y }] triée) pour l'affichage sur la période
 * [min, max] : tous les points tant qu'il y en a au plus maxPoints dans la période, sinon le
 * dernier point de chaque semaine (lundi – dimanche), sinon celui de chaque mois. Le premier
 * et le dernier point de la période sont toujours gardés, les points hors période aussi.
 */
export function thinSeries(pts, { min = -Infinity, max = Infinity, maxPoints = 500 } = {}) {
  const inside = pts.filter((p) => p.x >= min && p.x <= max);
  if (inside.length <= maxPoints) return pts;
  const week = (x) => Math.floor((Math.floor(x / DAY_MS) + 3) / 7); // le 1er janvier 1970 était un jeudi
  const month = (x) => new Date(x).toISOString().slice(0, 7);
  const lastOf = (key) => inside.filter((p, i) => i === inside.length - 1 || key(inside[i + 1].x) !== key(p.x));
  let kept = lastOf(week);
  if (kept.length > maxPoints) kept = lastOf(month);
  if (kept[0] !== inside[0]) kept.unshift(inside[0]);
  return [...pts.filter((p) => p.x < min), ...kept, ...pts.filter((p) => p.x > max)];
}

// ------------------------------------------------------------------ exposition effective

/** Scénarios de baisse des marchés actions proposés (en %). */
export const DROP_SCENARIOS = [10, 20, 35, 50];

/**
 * Exposition actions effective : chaque ligne « Actions » compte pour sa valeur × son levier
 * (World x2 : deux fois sa valeur), comme dans l'analyse actuel vs cible. Lignes regroupées par
 * support (même nom et même levier, toutes enveloppes). Renvoie { total, capital, exposure,
 * leverageExtra, crypto, other, lines: [{ label, envelopes, value, leverage, exposure }] }.
 */
export function equityExposure(positions) {
  const byLine = new Map();
  let total = 0;
  let crypto = 0;
  for (const p of positions || []) {
    const v = positionValue(p);
    if (!Number.isFinite(v)) continue;
    total += v;
    if (p.assetClass === 'Crypto') crypto += v;
    if (p.assetClass !== 'Actions' || !(v > 0)) continue;
    const leverage = num(p.leverage) > 0 ? num(p.leverage) : 1;
    const key = `${String(p.label || '').trim().toLowerCase()}|${leverage}`;
    if (!byLine.has(key)) byLine.set(key, { label: p.label || 'Sans nom', envelopes: [], value: 0, leverage, exposure: 0 });
    const line = byLine.get(key);
    line.value += v;
    line.exposure += v * leverage;
    if (p.envelope && !line.envelopes.includes(p.envelope)) line.envelopes.push(p.envelope);
  }
  const lines = [...byLine.values()].sort((a, b) => b.exposure - a.exposure);
  const capital = lines.reduce((s, l) => s + l.value, 0);
  const exposure = lines.reduce((s, l) => s + l.exposure, 0);
  return { total, capital, exposure, leverageExtra: exposure - capital, crypto, other: total - capital - crypto, lines };
}

/**
 * Perte estimée si les marchés actions baissent de drop % : exposition × drop (une ligne x2 perd
 * environ deux fois plus, approximation : le levier quotidien s'écarte un peu de ×2 sur plusieurs
 * semaines). monthly : apport mensuel, pour exprimer la perte en mois d'apports.
 */
export function dropImpact(exp, drop, monthly = 0) {
  const loss = (exp.exposure * drop) / 100;
  return {
    drop,
    loss,
    withoutLeverage: (exp.capital * drop) / 100,
    fromLeverage: (exp.leverageExtra * drop) / 100,
    share: exp.total > 0 ? (loss / exp.total) * 100 : null,
    months: monthly > 0 ? Math.round(loss / monthly) : null,
  };
}

/**
 * Total value of the long-term equity sleeve (invested equities + uninvested equity-side cash,
 * i.e. the exact base of Allocation > Equities), rounded to the nearest euro.
 * Used as the default starting capital in Backtest (falls back to fallback when 0).
 */
export function equityPocketCapital(positions, targets = [], fallback = 10000) {
  const base = allocation(positions || [], targets || [], 'pocket').base;
  return base > 0 ? Math.round(base) : fallback;
}

