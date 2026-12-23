// Financial goals: a target amount by a target date (e.g. Home down payment, €30,000 in 2029),
// funded by an initial contribution, monthly contributions, and linked positions.
//
// Computes required return, expected return of linked positions by asset class,
// projected balance at target date, and on-track verdict.
// Pure module shared with the frontend (/patrimoine-goals.js).

import { currentMonth, isMonth, monthLabel, monthlyRate, monthsBetween, positionValue, ui } from './patrimoine-model.js';

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0 : Number(v));

/** Valeur après n mois : capital v capitalisé au taux annuel r (en %), plus c versé à la fin de chaque mois. */
export function futureValue(v, c, annualPct, n) {
  if (!(n > 0)) return v;
  const m = monthlyRate(annualPct);
  if (Math.abs(m) < 1e-12) return v + c * n;
  const g = (1 + m) ** n;
  return v * g + (c * (g - 1)) / m;
}

const MIN_RATE = -50;
const MAX_RATE = 100;

/**
 * Rendement annuel (en %) nécessaire pour passer de v à target en n mois avec
 * c versé chaque mois. null si la durée est nulle ; -Infinity si les apports
 * suffisent même en perdant 50 % par an ; Infinity si 100 % par an ne suffit pas.
 */
export function requiredReturn(v, c, target, n) {
  if (!(n > 0) || !(target > 0)) return null;
  if (v <= 0 && c <= 0) return Infinity;
  if (futureValue(v, c, MIN_RATE, n) >= target) return -Infinity;
  if (futureValue(v, c, MAX_RATE, n) < target) return Infinity;
  let lo = MIN_RATE;
  let hi = MAX_RATE;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (futureValue(v, c, mid, n) >= target) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Apport mensuel nécessaire pour atteindre target en n mois depuis v au taux r (en %). */
export function requiredMonthly(v, target, annualPct, n) {
  if (!(n > 0)) return null;
  const m = monthlyRate(annualPct);
  const g = (1 + m) ** n;
  const missing = target - v * g;
  if (missing <= 0) return 0;
  return Math.abs(m) < 1e-12 ? missing / n : (missing * m) / (g - 1);
}

/**
 * Rendement attendu d'un ensemble de positions : moyenne des rendements par
 * classe (réglages de la projection), pondérée par la valeur de chaque ligne.
 * Renvoie { pct, byClass: [{ name, value, share, ret }] } ; pct null sans valeur.
 */
export function expectedReturn(positions, returns = {}) {
  const byClass = new Map();
  for (const p of positions) byClass.set(p.assetClass || 'Autre', (byClass.get(p.assetClass || 'Autre') || 0) + positionValue(p));
  const total = [...byClass.values()].reduce((s, v) => s + v, 0);
  const rows = [...byClass].map(([name, value]) => ({ name, value, share: total ? (value / total) * 100 : 0, ret: num(returns[name]) }));
  rows.sort((a, b) => b.value - a.value);
  return { pct: total > 0 ? rows.reduce((s, r) => s + (r.value * r.ret) / total, 0) : null, byClass: rows };
}

// Supports liquides du moins au plus risqué : sert à dire quel type de support
// suffit (SCPI et immobilier, peu liquides et chargés en frais d'entrée, ne
// conviennent pas à un objectif daté ; la crypto non plus).
const LADDER = ['Liquidités', 'Fonds euros', 'Obligations', 'Actions'];
const LADDER_LABEL = { Liquidités: 'du monétaire', 'Fonds euros': 'un fonds euros', Obligations: 'des obligations', Actions: 'des actions' };
const LADDER_LABEL_EN = { Liquidités: 'money market', 'Fonds euros': 'a euro fund', Obligations: 'bonds', Actions: 'equities' };

/**
 * Lecture d'un rendement nécessaire : quel support le moins risqué suffit,
 * d'après les rendements attendus par classe, sur un horizon de n mois.
 * { level: ok|warn|bad, text }.
 */
export function describeRequired(req, returns = {}, n = null) {
  if (req === null) return { level: 'warn', text: ui('Renseignez une échéance future et un montant cible.', 'Enter a future due date and a target amount.') };
  if (req === Infinity) return { level: 'bad', text: ui('Inatteignable avec ces apports : augmentez les apports, baissez la cible ou reculez l’échéance.', 'Out of reach with these contributions: raise them, lower the target or push the due date back.') };
  if (req <= 0) return { level: 'ok', text: ui('Les apports suffisent, sans aucun rendement : un livret ou du monétaire convient.', 'Contributions are enough with no return at all: a savings account or money market fund will do.') };
  const fits = LADDER.find((c) => num(returns[c]) >= req);
  if (!fits) return { level: 'bad', text: ui(`Plus que ce qu’on attend des actions (${fmt(returns.Actions)}) : objectif très ambitieux, augmentez les apports ou reculez l’échéance.`, `More than equities are expected to return (${fmt(returns.Actions)}): a very ambitious goal, raise contributions or push the due date back.`) };
  if (fits === 'Actions' && n !== null && n < SHORT_HORIZON_MONTHS) {
    return { level: 'warn', text: ui(`Il faut des actions (rendement attendu ${fmt(returns.Actions)}), risquées sur moins de 5 ans : plus sûr d’augmenter les apports ou de reculer l’échéance.`, `This needs equities (expected return ${fmt(returns.Actions)}), risky over less than 5 years: safer to raise contributions or push the due date back.`) };
  }
  return { level: fits === 'Actions' ? 'warn' : 'ok', text: ui(`Atteignable avec ${LADDER_LABEL[fits]} (rendement attendu ${fmt(returns[fits])}).`, `Reachable with ${LADDER_LABEL_EN[fits]} (expected return ${fmt(returns[fits])}).`) };
}
const fmt = (v) => ui(`${num(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`, `${num(v).toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`);

// Horizon sous lequel une part d'actions ou de crypto fait courir un vrai risque de baisse à l'échéance.
export const SHORT_HORIZON_MONTHS = 60;

/**
 * Bilan d'un objectif.
 * goal : { key, name, target, due (AAAA-MM), initial, monthly, start (AAAA-MM) }
 * positions : toutes les positions de la personne (celles dont goal === goal.key sont rattachées).
 * returns : rendements attendus par classe (settings.projection.returns).
 */
export function goalStatus(goal, positions, returns = {}, today = currentMonth()) {
  const linked = (positions || []).filter((p) => p.goal && p.goal === goal.key);
  const current = linked.reduce((s, p) => s + positionValue(p), 0);
  const target = num(goal.target);
  const monthly = num(goal.monthly);
  const initial = num(goal.initial);
  const due = isMonth(goal.due) ? goal.due : null;
  const start = isMonth(goal.start) ? goal.start : today;
  const exp = expectedReturn(linked, returns);
  const totalMonths = due ? monthsBetween(start, due) : null;
  const monthsLeft = due ? Math.max(0, monthsBetween(today, due)) : null;
  // Au départ : apport initial + apports mensuels jusqu'à l'échéance.
  const requiredAtStart = due ? requiredReturn(initial, monthly, target, totalMonths) : null;
  // Aujourd'hui : valeur des positions rattachées (à défaut, l'apport initial prévu).
  const base = linked.length ? current : initial;
  const requiredNow = due ? requiredReturn(base, monthly, target, monthsLeft) : null;
  const expected = exp.pct;
  const projection = due && expected !== null ? futureValue(base, monthly, expected, monthsLeft) : null;
  const monthlyNeeded = due && expected !== null && monthsLeft > 0 ? requiredMonthly(base, target, expected, monthsLeft) : null;
  const progress = target > 0 ? Math.min(100, (current / target) * 100) : 0;
  const riskyShare = exp.byClass.filter((r) => r.name === 'Actions' || r.name === 'Crypto').reduce((s, r) => s + r.share, 0);

  let level;
  let verdict;
  if (target && !due) [level, verdict] = current >= target ? ['ok', ui('Atteint', 'Reached')] : ['ok', ui('Sans échéance', 'No due date')];
  else if (!target || !due) [level, verdict] = ['warn', ui('À compléter', 'Incomplete')];
  else if (current >= target) [level, verdict] = ['ok', ui('Atteint', 'Reached')];
  else if (monthsLeft === 0) [level, verdict] = ['bad', ui('Échéance passée', 'Past due')];
  else if (!linked.length) [level, verdict] = ['warn', ui('Aucune position rattachée', 'No linked position')];
  else if (projection >= target) [level, verdict] = ['ok', ui('En bonne voie', 'On track')];
  else if (projection >= target * 0.95) [level, verdict] = ['warn', ui('Un peu juste', 'A bit tight')];
  else [level, verdict] = ['bad', ui('En retard', 'Behind')];

  const notes = [];
  if (linked.length && monthsLeft !== null && monthsLeft > 0 && monthsLeft < SHORT_HORIZON_MONTHS && riskyShare >= 20 && current < target) {
    notes.push(ui(
      `${Math.round(riskyShare)} % en actions ou crypto pour une échéance dans ${monthsLeft} mois : une baisse des marchés juste avant ${monthLabel(due)} peut faire manquer l’objectif. Sécuriser progressivement vers du monétaire en approchant de l’échéance.`,
      `${Math.round(riskyShare)}% in equities or crypto for a goal due in ${monthsLeft} months: a market drop just before ${monthLabel(due)} could miss the goal. Move gradually to money market as the date approaches.`));
  }
  if (level === 'bad' && monthlyNeeded !== null && monthlyNeeded > monthly) {
    notes.push(ui(
      `Pour rattraper avec le rendement attendu, il faudrait verser environ ${Math.ceil(monthlyNeeded)} € par mois au lieu de ${monthly} €.`,
      `To catch up at the expected return, you would need to invest about €${Math.ceil(monthlyNeeded)} per month instead of €${monthly}.`));
  }

  return {
    key: goal.key, name: goal.name, alloc: goal.alloc || null, target, due, start, initial, monthly, linked, current, progress, totalMonths, monthsLeft,
    requiredAtStart, requiredNow, expected, byClass: exp.byClass, projection, monthlyNeeded, riskyShare, level, verdict, notes,
  };
}

/** Bilans de tous les objectifs, triés par échéance. */
export function goalsOverview(goals, positions, returns, today = currentMonth()) {
  return (goals || [])
    .map((g) => goalStatus(g, positions, returns, today))
    .sort((a, b) => (a.due || '9999-12').localeCompare(b.due || '9999-12'));
}

// ------------------------------------------------------------------ allocation d'un objectif

/**
 * Part maximale d'actions conseillée selon le temps restant (mois) : rien sous
 * 2 ans, 30 % sous 5 ans, 60 % sous 8 ans, sans limite au-delà. Sans échéance
 * (objectif « en cas d'opportunité »), l'argent doit rester disponible : 0 %.
 */
export function equityCap(monthsLeft) {
  if (monthsLeft === null || monthsLeft === undefined) return 0;
  if (monthsLeft < 24) return 0;
  if (monthsLeft < SHORT_HORIZON_MONTHS) return 30;
  if (monthsLeft < 96) return 60;
  return 100;
}

// Supports d'un objectif, du plus sûr au plus risqué (le fonds euros s'il a son propre rendement).
function goalLadder(returns) {
  const names = ['Liquidités', ...(returns['Fonds euros'] !== undefined ? ['Fonds euros'] : []), 'Obligations', 'Actions'];
  return names.map((name) => ({ name, ret: num(returns[name]) }));
}

const roundUp5 = (v) => Math.min(100, Math.ceil(v / 5 - 1e-9) * 5);

/**
 * Allocation conseillée pour un objectif : le mélange le moins risqué qui donne
 * le rendement nécessaire, en ne dépassant pas la part d'actions permise par
 * l'horizon. st : bilan de goalStatus. Renvoie
 * { mix: [{ name, pct }], expected, cap, level: ok|warn|bad, text, monthlyNeeded }.
 */
export function goalAllocationAdvice(st, returns = {}) {
  const ladder = goalLadder(returns);
  const cap = equityCap(st.due ? st.monthsLeft : null);
  const mixReturn = (mix) => mix.reduce((s, m) => s + (m.pct * num(returns[m.name])) / 100, 0);
  const done = (mix, level, text) => {
    const clean = mix.filter((m) => m.pct > 0);
    const expected = mixReturn(clean);
    const base = st.linked?.length ? st.current : st.initial;
    const monthlyNeeded = st.due && st.monthsLeft > 0 && st.target > 0 ? requiredMonthly(base, st.target, expected, st.monthsLeft) : null;
    return { mix: clean, expected, cap, level, text, monthlyNeeded };
  };
  const safe = ladder[0];
  if (!st.due) {
    return done([{ name: safe.name, pct: 100 }], 'ok', ui('Sans échéance, l’argent doit rester disponible à tout moment : monétaire ou fonds euros, sans actions.', 'With no due date, the money must stay available at all times: money market or euro fund, no equities.'));
  }
  if (st.target > 0 && st.current >= st.target) {
    return done([{ name: safe.name, pct: 100 }], 'ok', ui('Objectif atteint : sécuriser le montant sur du monétaire ou un fonds euros jusqu’à l’échéance.', 'Goal reached: secure the amount in money market or a euro fund until the due date.'));
  }
  if (st.monthsLeft < 12) {
    return done([{ name: safe.name, pct: 100 }], 'ok', ui('Moins d’un an avant l’échéance : tout sur du monétaire ou un fonds euros, pour ne rien risquer.', 'Less than a year before the due date: everything in money market or a euro fund, to risk nothing.'));
  }
  const req = st.requiredNow;
  if (req === null) return done([{ name: safe.name, pct: 100 }], 'warn', ui('Renseignez le montant cible pour obtenir un conseil.', 'Enter the target amount to get advice.'));
  if (req <= safe.ret) return done([{ name: safe.name, pct: 100 }], 'ok', ui(`Le rendement nécessaire (${fmt(Math.max(0, req))}) est couvert par le placement le plus sûr.`, `The required return (${fmt(Math.max(0, req))}) is covered by the safest investment.`));
  // Deux supports voisins de l'échelle, dosés pour viser le rendement nécessaire.
  const allowed = ladder.filter((c) => c.name !== 'Actions' || cap > 0);
  for (let i = 1; i < allowed.length; i++) {
    const lo = allowed[i - 1];
    const hi = allowed[i];
    if (req > hi.ret || hi.ret <= lo.ret) continue;
    const share = roundUp5(((req - lo.ret) / (hi.ret - lo.ret)) * 100);
    // Part d'actions plafonnée par l'horizon : ce mélange ne donne plus le rendement nécessaire.
    if (hi.name === 'Actions' && share > cap) break;
    const mix = [{ name: hi.name, pct: share }, { name: lo.name, pct: 100 - share }];
    return done(mix, hi.name === 'Actions' ? 'warn' : 'ok', ui(
      `Dosage le plus prudent qui vise ${fmt(req)} par an d’ici ${monthLabel(st.due)}.${hi.name === 'Actions' ? ` Les actions restent sous ${cap} % vu l’horizon : réduire leur part en approchant de l’échéance.` : ''}`,
      `Most prudent mix aiming for ${fmt(req)} a year until ${monthLabel(st.due)}.${hi.name === 'Actions' ? ` Equities stay under ${cap}% given the horizon: reduce their share as the due date approaches.` : ''}`));
  }
  // Au plafond d'actions, le rendement ne suffit pas : on reste au plafond et on dit quoi verser.
  const top = allowed.at(-1);
  const mix = top.name === 'Actions'
    ? [{ name: 'Actions', pct: cap }, { name: allowed.at(-2).name, pct: 100 - cap }]
    : [{ name: top.name, pct: 100 }];
  return done(mix, 'bad', ui(
    `Il faudrait ${fmt(req)} par an, plus que ce que permet l’horizon (${cap} % d’actions au plus) : augmenter les apports ou reculer l’échéance.`,
    `This would need ${fmt(req)} a year, more than the horizon allows (${cap}% equities at most): raise contributions or push the due date back.`));
}

/**
 * Allocation actuelle d'un objectif (positions rattachées, par classe) contre
 * sa cible (goal.alloc : { classe: % }). Mêmes lignes que l'onglet Allocation :
 * { base, rows: [{ name, current, pct, targetPct, gap, gapPts }], targetSum }.
 */
export function goalAllocation(goal, positions) {
  const linked = (positions || []).filter((p) => p.goal && p.goal === goal.key);
  const amounts = new Map();
  for (const p of linked) amounts.set(p.assetClass || 'Autre', (amounts.get(p.assetClass || 'Autre') || 0) + positionValue(p));
  const base = [...amounts.values()].reduce((s, v) => s + v, 0);
  const wanted = goal.alloc && typeof goal.alloc === 'object' ? goal.alloc : {};
  const names = [...new Set([...Object.keys(wanted), ...amounts.keys()])];
  const rows = names.map((name) => {
    const current = amounts.get(name) || 0;
    const targetPct = wanted[name] === undefined || wanted[name] === null ? null : num(wanted[name]);
    const p = base > 0 ? (current / base) * 100 : 0;
    const targetAmount = targetPct === null ? null : (base * targetPct) / 100;
    return { name, current, pct: p, targetPct, gap: targetAmount === null ? null : targetAmount - current, gapPts: targetPct === null ? null : targetPct - p };
  });
  rows.sort((a, b) => (b.targetPct ?? -1) - (a.targetPct ?? -1) || b.current - a.current);
  return { base, rows, targetSum: Object.values(wanted).reduce((s, v) => s + num(v), 0) };
}
