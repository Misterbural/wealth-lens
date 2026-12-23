// Indicateurs patrimoniaux : profil personnel & fiscal, taux d'épargne réel,
// pyramide du patrimoine en 5 étages, matelas de sécurité, score /100 et
// observations objectives.
//
// Module pur (aucune dépendance externe) : utilisé par le serveur, le MCP, le
// bilan mensuel, les tests et les pages /patrimoine et /app (servi sur
// /patrimoine-indicators.js).

import {
  contributionFor,
  currentMonth,
  equityExposure,
  isClosedLine,
  isCurrentAccount,
  isLongTerm,
  isPrecaution,
  normalizeScope,
  parisDate,
  positionValue,
} from './patrimoine-model.js';

export const INSEE_SAVINGS_RATE_PCT = 17.5;
export const TMI_VALUES = [0, 11, 30, 41, 45];
export const HOUSEHOLD_LABELS = { single: 'Célibataire', couple: 'Couple' };
export const RISK_PROFILE_LABELS = {
  prudent: 'Prudent',
  equilibre: 'Équilibré',
  dynamique: 'Dynamique',
  offensif: 'Offensif',
};

export const PYRAMID_TIERS = [
  { key: 'realEstate', label: 'Immobilier', hint: 'Immobilier physique et SCPI' },
  { key: 'markets', label: 'Marchés financiers', hint: 'Actions, obligations, fonds euros et liquidités à investir' },
  { key: 'crypto', label: 'Crypto', hint: 'Actifs numériques' },
  { key: 'alternative', label: 'Alternatifs', hint: 'Autres placements hors catégories principales' },
];

const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const optNum = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

/** Âge révolu (en années entières) à partir d'une date AAAA-MM-JJ ou d'un mois AAAA-MM. */
export function ageFromDate(birthDate, birthMonth = null, today = parisDate()) {
  const mToday = DATE_RE.exec(String(today || ''));
  if (!mToday) return null;
  const ty = Number(mToday[1]);
  const tm = Number(mToday[2]);
  const td = Number(mToday[3]);
  const full = DATE_RE.exec(String(birthDate || ''));
  if (full) {
    const by = Number(full[1]);
    const bm = Number(full[2]);
    const bd = Number(full[3]);
    let age = ty - by;
    if (tm < bm || (tm === bm && td < bd)) age--;
    return age >= 0 && age <= 130 ? age : null;
  }
  const ym = MONTH_RE.exec(String(birthMonth || ''));
  if (ym) {
    const by = Number(ym[1]);
    const bm = Number(ym[2]);
    let age = ty - by;
    if (tm < bm) age--;
    return age >= 0 && age <= 130 ? age : null;
  }
  return null;
}

/**
 * Dépense mensuelle à laquelle le matelas de sécurité est comparé : toutes les dépenses du budget
 * (hors épargne et investissement), les seules catégories essentielles, ou un montant saisi.
 * Sans choix : le montant saisi s'il y en a un, sinon toutes les dépenses.
 */
export const SAFETY_BASES = ['all', 'essential', 'manual'];
export const SAFETY_AVERAGES = [3, 6, 12];
export function safetyNetBasis(profile = {}) {
  if (SAFETY_BASES.includes(profile?.safetyNetBasis)) return profile.safetyNetBasis;
  return optNum(profile?.monthlyEssentialOverride) > 0 ? 'manual' : 'all';
}
/** Nombre de mois complets de la moyenne (6 par défaut). */
export const safetyNetAverage = (profile = {}) => (SAFETY_AVERAGES.includes(optNum(profile?.safetyNetAverage)) ? optNum(profile.safetyNetAverage) : 6);

/**
 * Dérive les grandeurs calculées du profil personnel et fiscal.
 * Un champ non renseigné reste null : on n'invente jamais de taux ni de revenu.
 * monthlyNetIncome est calculé uniquement si net avant impôt ET taux de PAS sont fournis (0 % accepté).
 */
export function deriveProfile(profile = {}, rente = {}, today = parisDate()) {
  const p = profile || {};
  const birthDate = DATE_RE.test(String(p.birthDate || '')) ? p.birthDate : null;
  const age = ageFromDate(birthDate, rente?.birthMonth, today);
  const monthlyNetBeforeTax = optNum(p.monthlyNetBeforeTax);
  const withholdingRatePct = optNum(p.withholdingRatePct);
  const validPas = withholdingRatePct !== null && withholdingRatePct >= 0 && withholdingRatePct <= 100;
  const monthlyNetIncome = monthlyNetBeforeTax !== null && monthlyNetBeforeTax > 0 && validPas
    ? r2(monthlyNetBeforeTax * (1 - withholdingRatePct / 100))
    : null;
  const safetyNetMonthsRaw = optNum(p.safetyNetMonths);
  const safetyNetMonths = safetyNetMonthsRaw !== null && safetyNetMonthsRaw > 0 && safetyNetMonthsRaw <= 36
    ? r1(safetyNetMonthsRaw)
    : 6;
  const monthlyEssentialOverride = optNum(p.monthlyEssentialOverride);
  return {
    birthDate,
    age,
    household: HOUSEHOLD_LABELS[p.household] ? p.household : null,
    taxParts: optNum(p.taxParts),
    dependents: optNum(p.dependents),
    tmi: TMI_VALUES.includes(optNum(p.tmi)) ? optNum(p.tmi) : null,
    annualGrossIncome: optNum(p.annualGrossIncome),
    monthlyNetBeforeTax,
    withholdingRatePct: validPas ? withholdingRatePct : null,
    monthlyNetIncome,
    retirementAge: optNum(p.retirementAge),
    riskProfile: RISK_PROFILE_LABELS[p.riskProfile] ? p.riskProfile : null,
    safetyNetMonths,
    monthlyEssentialOverride: monthlyEssentialOverride !== null && monthlyEssentialOverride > 0 ? r2(monthlyEssentialOverride) : null,
  };
}

/**
 * Classe chaque position ouverte dans l'un des étages de la pyramide + trésorerie courante + épargne projet.
 * Invariant garanti : dailyCash + projectCash + otherSavings + safetyNet + realEstate + markets + crypto + alternative === total.
 */
export function classifyPyramid(positions = []) {
  const out = {
    total: 0,
    dailyCash: 0,
    projectCash: 0,
    otherSavings: 0,
    safetyNet: 0,
    realEstate: 0,
    markets: 0,
    crypto: 0,
    alternative: 0,
    breakdown: {
      realEstate: { immobilier: 0, scpi: 0 },
      markets: { actions: 0, obligations: 0, fondsEuros: 0, cashInvest: 0 },
    },
  };
  for (const p of positions || []) {
    if (isClosedLine(p)) continue;
    const v = positionValue(p);
    if (!Number.isFinite(v) || v <= 0) continue;
    out.total += v;
    switch (p.assetClass) {
      case 'Liquidités':
        if (isPrecaution(p)) out.safetyNet += v;
        else if (isCurrentAccount(p)) out.dailyCash += v;
        else if (isLongTerm(p)) {
          out.markets += v;
          out.breakdown.markets.cashInvest += v;
        } else if (normalizeScope(p) === 'projet') {
          out.projectCash += v;
        } else {
          out.otherSavings += v; // épargne non cochée « épargne de précaution »
        }
        break;
      case 'Immobilier':
        out.realEstate += v;
        out.breakdown.realEstate.immobilier += v;
        break;
      case 'SCPI':
        out.realEstate += v;
        out.breakdown.realEstate.scpi += v;
        break;
      case 'Actions':
        out.markets += v;
        out.breakdown.markets.actions += v;
        break;
      case 'Obligations':
        out.markets += v;
        out.breakdown.markets.obligations += v;
        break;
      case 'Fonds euros':
        if (isPrecaution(p)) {
          out.safetyNet += v;
          break;
        }
        out.markets += v;
        out.breakdown.markets.fondsEuros += v;
        break;
      case 'Crypto':
        out.crypto += v;
        break;
      default:
        out.alternative += v;
        break;
    }
  }
  out.allocatable = Math.max(0, out.total - out.safetyNet - out.dailyCash - out.projectCash - out.otherSavings);
  return out;
}

/**
 * Cibles des 4 étages d'investissement (sommant à 100 % de l'investissable).
 * Priorité : cibles explicites settings.pyramid.targets, sinon dérivation depuis targets (kind='class').
 */
export function resolvePyramidTargets(settings = {}, targets = []) {
  const explicit = settings?.pyramid?.targets;
  if (explicit && typeof explicit === 'object') {
    const raw = {};
    let sum = 0;
    for (const { key } of PYRAMID_TIERS) {
      const n = optNum(explicit[key]);
      const val = n !== null && n >= 0 ? n : 0;
      raw[key] = val;
      sum += val;
    }
    if (sum > 0) {
      const normalized = {};
      for (const { key } of PYRAMID_TIERS) normalized[key] = r2((raw[key] / sum) * 100);
      return { source: 'custom', targets: normalized };
    }
  }
  const classTargets = (targets || []).filter((t) => t.kind === 'class' && Number(t.pct) > 0);
  if (!classTargets.length) return { source: 'none', targets: null };
  const raw = { realEstate: 0, markets: 0, crypto: 0, alternative: 0 };
  for (const t of classTargets) {
    const pct = Number(t.pct);
    if (t.name === 'Immobilier' || t.name === 'SCPI') raw.realEstate += pct;
    else if (t.name === 'Actions' || t.name === 'Obligations' || t.name === 'Fonds euros') raw.markets += pct;
    else if (t.name === 'Crypto') raw.crypto += pct;
    else if (t.name === 'Autre') raw.alternative += pct;
    // Liquidités exclues de l'allocation investissable : mesurées en mois dans le matelas.
  }
  const sum = Object.values(raw).reduce((s, v) => s + v, 0);
  if (!(sum > 0)) return { source: 'none', targets: null };
  const normalized = {};
  for (const { key } of PYRAMID_TIERS) normalized[key] = r2((raw[key] / sum) * 100);
  return { source: 'allocation', targets: normalized };
}

/** Effort d'épargne mensuel programmé (Projection + Objectifs non échus). */
export function plannedMonthlySavings(settings = {}, goals = [], month = currentMonth()) {
  const proj = contributionFor(settings, month) || 0;
  const goalsMonthly = (goals || [])
    .filter((g) => Number(g.monthly) > 0 && (!g.due || g.due >= month))
    .reduce((s, g) => s + Number(g.monthly), 0);
  return r2(proj + goalsMonthly);
}

/** Observations objectives indépendantes des cibles déclarées. */
export function wealthObservations({ positions = [], classified, safetyNet, pyramidTiers }) {
  const obs = [];
  const total = classified.total;
  if (!(total > 0)) return obs;

  // 1. Concentration sur une seule ligne (hors liquidités, fonds euros et ETF larges avec indexKey).
  for (const p of positions) {
    if (isClosedLine(p) || p.assetClass === 'Liquidités' || p.assetClass === 'Fonds euros') continue;
    const v = positionValue(p);
    if (!(v > 0)) continue;
    const share = (v / total) * 100;
    if (share > 40 && !p.indexKey) {
      obs.push({
        code: 'SINGLE_LINE_CONCENTRATION',
        level: 'warn',
        title: `Forte concentration sur ${p.label}`,
        detail: `Cette ligne représente ${r1(share)} % de votre patrimoine total.`,
      });
    }
  }

  // 2. Concentration sur un même établissement / enveloppe (> 60 % si plusieurs enveloppes ou > 10 k€).
  const byEnv = new Map();
  const cashByEnv = new Map();
  for (const p of positions) {
    if (isClosedLine(p)) continue;
    const v = positionValue(p);
    if (!(v > 0)) continue;
    const env = String(p.envelope || '').trim() || 'Sans enveloppe';
    byEnv.set(env, (byEnv.get(env) || 0) + v);
    if (p.assetClass === 'Liquidités') cashByEnv.set(env, (cashByEnv.get(env) || 0) + v);
  }
  if (total > 10_000 && byEnv.size >= 2) {
    for (const [env, v] of byEnv) {
      const share = (v / total) * 100;
      if (share > 60) {
        obs.push({
          code: 'ENVELOPE_CONCENTRATION',
          level: 'info',
          title: `Plus de 60 % dans ${env}`,
          detail: `${env} regroupe ${r1(share)} % de votre patrimoine total.`,
        });
      }
    }
  }
  for (const [env, v] of cashByEnv) {
    if (v > 100_000) {
      obs.push({
        code: 'BANK_DEPOSIT_FGDR',
        level: 'warn',
        title: `Dépôts élevés chez ${env}`,
        detail: `Les liquidités chez ${env} dépassent le repère de garantie des dépôts (100 000 € par établissement).`,
      });
    }
  }

  // 3. Matelas de sécurité : insuffisant (< 3 mois) ou surdimensionné (> 120 % cible et excédent > 1 % du patrimoine).
  if (safetyNet.coverageMonths !== null && safetyNet.coverageMonths < 3) {
    obs.push({
      code: 'CUSHION_INSUFFICIENT',
      level: 'warn',
      title: 'Matelas de sécurité inférieur à 3 mois',
      detail: `Votre épargne disponible couvre actuellement ${safetyNet.coverageMonths} mois de dépenses (cible : ${safetyNet.targetMonths} mois).`,
    });
  } else if (safetyNet.coverageRatio !== null && safetyNet.coverageRatio > 1.2 && (safetyNet.value - safetyNet.targetEur) > 0.01 * total) {
    obs.push({
      code: 'CUSHION_OVERFUNDED',
      level: 'info',
      title: 'Matelas de sécurité au-dessus de la cible',
      detail: `Votre matelas couvre ${safetyNet.coverageMonths} mois pour une cible de ${safetyNet.targetMonths} mois (excédent de ${Math.round(safetyNet.value - safetyNet.targetEur).toLocaleString('fr-FR')} €).`,
    });
  }

  // 4. Exposition actions effective > 100 % du patrimoine total (effet de levier).
  const exp = equityExposure(positions);
  if (exp.exposure > total && exp.leverageExtra > 0) {
    obs.push({
      code: 'HIGH_LEVERAGE',
      level: 'warn',
      title: 'Exposition actions supérieure à 100 % du patrimoine',
      detail: `Avec le levier, votre exposition actions atteint ${r1((exp.exposure / total) * 100)} % du patrimoine total.`,
    });
  }

  // 5. Étage vide alors qu'une cible > 0 % existe.
  for (const tier of pyramidTiers) {
    if (tier.targetPct !== null && tier.targetPct > 0 && tier.value === 0) {
      obs.push({
        code: 'EMPTY_TARGET_TIER',
        level: 'info',
        title: `Étage « ${tier.label} » à 0 €`,
        detail: `Cet étage a une cible de ${r1(tier.targetPct)} % mais ne contient actuellement aucune position.`,
      });
    }
  }

  return obs;
}

/**
 * Calcule l'ensemble des indicateurs patrimoniaux pour un patrimoine.
 * budgetSummary (facultatif) : { cyclePct, avg3mPct, avg12mPct, cycleIncome, cycleExpense, cycleSaved, cycleLabel }
 * essentialEstimate, spendingEstimate (facultatifs) : { monthly, source, monthsCount }
 */
export function computeIndicators({
  positions = [],
  targets = [],
  settings = {},
  goals = [],
  budgetSummary = null,
  essentialEstimate = null,
  spendingEstimate = null,
  today = parisDate(),
} = {}) {
  const month = String(today || parisDate()).slice(0, 7);
  const profile = deriveProfile(settings?.profile, settings?.rente, today);
  const classified = classifyPyramid(positions);
  const targetResolution = resolvePyramidTargets(settings, targets);

  // Dépenses essentielles & matelas de sécurité.
  let monthlyEssential = null;
  let essentialSource = 'none';
  let essentialMonthsCount = 0;
  const basis = safetyNetBasis(settings?.profile);
  const estimate = basis === 'essential' ? essentialEstimate : basis === 'all' ? spendingEstimate : null;
  if (basis === 'manual' && profile.monthlyEssentialOverride > 0) {
    monthlyEssential = profile.monthlyEssentialOverride;
    essentialSource = 'manual';
  } else if (Number(estimate?.monthly) > 0) {
    monthlyEssential = r2(Number(estimate.monthly));
    essentialSource = estimate.source || 'budget';
    essentialMonthsCount = Number(estimate.monthsCount) || 0;
  }

  const targetEur = monthlyEssential !== null ? r2(monthlyEssential * profile.safetyNetMonths) : null;
  const coverageMonths = monthlyEssential !== null && monthlyEssential > 0 ? r1(classified.safetyNet / monthlyEssential) : null;
  const coverageRatio = targetEur !== null && targetEur > 0 ? classified.safetyNet / targetEur : null;
  const gapEur = targetEur !== null ? r2(targetEur - classified.safetyNet) : null;

  const safetyNet = {
    value: r2(classified.safetyNet),
    dailyCash: r2(classified.dailyCash),
    projectCash: r2(classified.projectCash),
    targetMonths: profile.safetyNetMonths,
    basis,
    monthlyEssential,
    essentialSource,
    essentialMonthsCount,
    targetEur,
    coverageMonths,
    coverageRatio: coverageRatio !== null ? r2(coverageRatio) : null,
    gapEur,
  };

  // Étages d'investissement de la pyramide.
  const tiers = PYRAMID_TIERS.map(({ key, label, hint }) => {
    const value = r2(classified[key]);
    const pctAllocatable = classified.allocatable > 0 ? r2((classified[key] / classified.allocatable) * 100) : 0;
    const targetPct = targetResolution.targets ? targetResolution.targets[key] : null;
    const tierTargetEur = targetPct !== null ? r2((classified.allocatable * targetPct) / 100) : null;
    const tierGapEur = tierTargetEur !== null ? r2(tierTargetEur - classified[key]) : null;
    const breakdown = classified.breakdown[key]
      ? Object.fromEntries(Object.entries(classified.breakdown[key]).map(([k, v]) => [k, r2(v)]))
      : null;
    return {
      key,
      label,
      hint,
      value,
      pctTotal: classified.total > 0 ? r2((classified[key] / classified.total) * 100) : 0,
      pctAllocatable,
      targetPct,
      targetEur: tierTargetEur,
      gapEur: tierGapEur,
      ...(breakdown && { breakdown }),
    };
  });

  // Scoring /100.
  let safetyScore = null;
  if (coverageRatio !== null) {
    if (coverageRatio <= 1) {
      safetyScore = r1(clamp(100 * coverageRatio, 0, 100));
    } else {
      const excess = Math.max(0, classified.safetyNet - targetEur);
      const idleShare = classified.total > 0 ? excess / classified.total : 0;
      safetyScore = r1(clamp(100 - 40 * Math.min(1, idleShare / 0.5), 60, 100));
    }
  }

  let allocationScore = null;
  if (classified.allocatable > 0 && targetResolution.targets) {
    let l1 = 0;
    for (const tier of tiers) {
      l1 += Math.abs(tier.pctAllocatable / 100 - tier.targetPct / 100);
    }
    allocationScore = r1(clamp(100 * (1 - 0.5 * l1), 0, 100));
  }

  let globalScore = null;
  let partial = false;
  if (safetyScore !== null && allocationScore !== null) {
    globalScore = Math.round(clamp(0.4 * safetyScore + 0.6 * allocationScore, 0, 100));
  } else if (safetyScore !== null) {
    globalScore = Math.round(clamp(safetyScore, 0, 100));
    partial = true;
  } else if (allocationScore !== null) {
    globalScore = Math.round(clamp(allocationScore, 0, 100));
    partial = true;
  }

  // Taux d'épargne (programmé + constaté).
  const monthlyEffort = plannedMonthlySavings(settings, goals, month);
  const plannedPct = profile.monthlyNetIncome !== null && profile.monthlyNetIncome > 0
    ? r1((monthlyEffort / profile.monthlyNetIncome) * 100)
    : null;

  const savingsRate = {
    planned: {
      monthlyEffort,
      monthlyNetIncome: profile.monthlyNetIncome,
      pct: plannedPct,
    },
    actual: budgetSummary
      ? {
          cycleLabel: budgetSummary.cycleLabel || null,
          cycleIncome: budgetSummary.cycleIncome ?? null,
          cycleExpense: budgetSummary.cycleExpense ?? null,
          cycleSaved: budgetSummary.cycleSaved ?? null,
          cyclePct: budgetSummary.cyclePct ?? null,
          avg3mPct: budgetSummary.avg3mPct ?? null,
          avg12mPct: budgetSummary.avg12mPct ?? null,
        }
      : null,
    inseeRefPct: INSEE_SAVINGS_RATE_PCT,
  };

  const observations = wealthObservations({ positions, classified, safetyNet, pyramidTiers: tiers });

  return {
    profile,
    savingsRate,
    safetyNet,
    pyramid: {
      total: r2(classified.total),
      dailyCash: r2(classified.dailyCash),
      projectCash: r2(classified.projectCash),
      otherSavings: r2(classified.otherSavings),
      safetyNet: r2(classified.safetyNet),
      allocatable: r2(classified.allocatable),
      targetSource: targetResolution.source,
      tiers,
    },
    score: {
      global: globalScore,
      safetyScore,
      allocationScore,
      partial,
      weights: { safety: 0.4, allocation: 0.6 },
    },
    observations,
  };
}
