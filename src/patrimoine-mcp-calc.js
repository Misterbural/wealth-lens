// Outils MCP « calculs » du suivi de patrimoine (voir patrimoine-mcp.js) : performance contre
// indice, répartition d'un versement, projection et Monte-Carlo, rente, exposition réelle à
// travers les ETF, fiscalité des enveloppes. Mêmes fonctions que la page et l'appli, donc mêmes
// chiffres. Toujours en lecture seule : une simulation calcule avec les paramètres donnés sans
// rien enregistrer.

import fs from 'node:fs';
import path from 'node:path';

import {
  addMonths, buildCurve, contributionBySupport, currentMonth, defaultMonteCarlo, equityLines, isMonth, monteCarlo,
  monthIndex, monthlyLogReturns, nextContribution, pocketLeverages, positionValue, RENTE_DEFAULTS, renteVerdict, simulateRente, status, targetEquityLines, TAX_RULES,
  toTodayEuros, totals, weightedReturn, withdrawalTax, yearlyReview,
} from './patrimoine-model.js';
import {
  ACCOUNT_KINDS, accountList, BENCHMARKS, benchmarkKey, BOND_BENCHMARKS, bondSleeveOfKey, contributionCeilings, contributionsByEnvelope, CRYPTO_BENCHMARK, groupKeys,
  isBondKey, isCryptoKey, isEquityKey, keyAssetClass, ledger, orderGroups, performance, perfMovements, PERIODS, positionKey, priceIndex, renteProfile, saleTaxes,
} from './patrimoine-ledger.js';
import { readMsciMonthly } from './backtest-data.js';
import { PROJECT_ROOT } from './sources.js';

const r0 = (v) => (Number.isFinite(v) ? Math.round(v) : null);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const numOr = (v, d) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));

export class ToolError extends Error {}

/** Schémas des outils de calcul (personProp : propriété « personne » commune). */
export function calcToolDefinitions(person) {
  const obj = (properties = {}, required = []) => ({ type: 'object', properties: { personne: person, ...properties }, required, additionalProperties: false });
  return [
    {
      name: 'get_performance',
      title: 'Performance',
      description: `Performance nette (frais déduits) des lignes suivies dans le journal, par fonds, enveloppe ou poche : sommes investies, valeur, plus-value, TWR (rendement des supports), TRI (rendement de l’argent), et écart contre l’indice avec les mêmes montants aux mêmes dates, compté seulement pendant les périodes investies. Un fonds suivi dans plusieurs enveloppes (transfert, changement de contrat) fait une seule ligne, détaillée par enveloppe. Indice des fonds actions au choix (${Object.entries(BENCHMARKS).map(([k, b]) => `${k} = ${b.label}`).join(', ')}) ; cryptos comparées au Bitcoin, obligations à leur indice court ou long terme, SCPI sans indice.`,
      inputSchema: obj({
        periode: { type: 'string', enum: Object.keys(PERIODS), default: 'all', description: Object.entries(PERIODS).map(([k, v]) => `${k} = ${v}`).join(', ') },
        indice: { type: 'string', enum: Object.keys(BENCHMARKS), default: 'msci-world', description: 'Indice de comparaison des fonds actions.' },
        regrouper: { type: 'string', enum: ['fund', 'envelope', 'pocket'], default: 'fund', description: 'Une ligne par fonds, toutes enveloppes confondues (défaut), par enveloppe ou par poche.' },
        vendues: { type: 'boolean', default: false, description: 'Lister aussi les lignes entièrement vendues (les totaux les comptent toujours, comme dans l’application).' },
      }),
    },
    {
      name: 'plan_contribution',
      title: 'Répartir un versement',
      description: 'Simule où placer un versement pour revenir vers la cible (classes d’actifs puis poches actions), avec les supports à acheter. Par défaut : montant mensuel prévu, enveloppe et mode des réglages. Rien n’est enregistré ni exécuté.',
      inputSchema: obj({
        montant: { type: 'number', exclusiveMinimum: 0, description: 'Montant à verser en euros (défaut : apport mensuel prévu).' },
        enveloppe: { type: 'string', description: 'N’alimenter que les supports de cette enveloppe (nom exact, ex. PEA).' },
        mode: { type: 'string', enum: ['split', 'single'], description: 'split = au prorata des retards ; single = tout sur la ligne la plus en retard.' },
      }),
    },
    {
      name: 'get_projection',
      title: 'Projection et Monte-Carlo',
      description: 'Trajectoire attendue jusqu’à l’objectif (rendement pondéré par la cible, apports prévus), bilan année par année contre la courbe, et simulation de Monte-Carlo : P10 à P90 à l’objectif, probabilité d’atteindre le capital nécessaire à la rente, part des tirages sous le total versé. Paramètres facultatifs pour un scénario « et si » (non enregistré).',
      inputSchema: obj({
        moisObjectif: { type: 'string', description: 'Mois visé AAAA-MM (défaut : objectif des réglages).' },
        apportMensuel: { type: 'number', minimum: 0, description: 'Apport mensuel à simuler (défaut : apports prévus des réglages).' },
        rendementActions: { type: 'number', description: 'Rendement annuel attendu des actions en % (défaut : réglages).' },
        euros: { type: 'string', enum: ['courants', 'aujourdhui'], default: 'courants', description: 'Montants en euros courants (de l’époque) ou en euros d’aujourd’hui (inflation déduite).' },
        methode: { type: 'string', enum: ['historique', 'normale'], default: 'historique', description: 'historique = blocs de 12 mois tirés dans l’historique réel des actions depuis 1971 ; normale = loi log-normale.' },
      }),
    },
    {
      name: 'simulate_withdrawal',
      title: 'Simulation de rente',
      description: 'Indépendance financière : capital nécessaire pour le revenu net visé (fiscalité par enveloppe), date où il est atteint, évolution du capital pendant la rente (réserve de sécurité comprise) et verdict (rente durable, capital entamé, échec). Paramètres facultatifs pour un scénario « et si » (non enregistré).',
      inputSchema: obj({
        revenuNetMensuel: { type: 'number', exclusiveMinimum: 0, description: 'Revenu net mensuel visé, en euros d’aujourd’hui.' },
        tauxDeRetrait: { type: 'number', exclusiveMinimum: 0, description: 'Taux de retrait annuel en %.' },
        inflation: { type: 'number', description: 'Inflation annuelle en %.' },
        rendement: { type: 'number', description: 'Rendement nominal annuel pendant la rente en %.' },
        moisDeDepart: { type: 'string', description: 'Début de la rente AAAA-MM (défaut : objectif des réglages).' },
        scenario: { type: 'string', enum: ['projection', 'theoretical'], default: 'projection', description: 'Capital au départ : projection depuis le dernier relevé réel, ou courbe attendue.' },
      }),
    },
    {
      name: 'get_effective_exposure',
      title: 'Exposition réelle (look-through)',
      description: 'Partie actions vue à travers les ETF et fonds : exposition par pays, région, secteur, devise, premières sociétés détenues et chevauchement entre fonds (levier compris). Avec cible = true, la même analyse si le portefeuille actions était exactement à sa cible. Télécharge les compositions si elles ne sont pas en cache (quelques secondes).',
      inputSchema: obj({
        cible: { type: 'boolean', default: false, description: 'Analyser le portefeuille à la cible plutôt que l’actuel.' },
        societes: { type: 'integer', minimum: 1, maximum: 200, default: 30, description: 'Nombre de sociétés renvoyées (les plus lourdes).' },
      }),
    },
    {
      name: 'estimate_account_taxes',
      title: 'Enveloppes et fiscalité',
      description: 'Enveloppes (PEA, CTO, assurance-vie, PEE, SCPI…) : type, date d’ouverture, ancienneté, versements nets, valeur, plus-value et impôt estimé si tout était vendu aujourd’hui, avec les dates qui réduisent l’impôt et, pour les PEA et PEA-PME, le remplissage du plafond de versements (150 000 €, 225 000 € à eux deux). Estimation selon les règles françaises, pas un conseil fiscal.',
      inputSchema: obj(),
    },
  ];
}

export const CALC_TOOLS = ['get_performance', 'plan_contribution', 'get_projection', 'simulate_withdrawal', 'get_effective_exposure', 'estimate_account_taxes'];

// ------------------------------------------------------------------ performance

function perfRow(r) {
  if (!r) return null;
  return {
    debut: r.start,
    fin: r.exited || r.end,
    ...(r.gaps.length > 0 && { periodesNonInvesties: r.gaps.map((g) => ({ du: g.from, au: g.to, jours: g.days })) }),
    ...(r.startValue > 0 && { valeurAuDebut: r0(r.startValue) }),
    investi: r0(r.invested),
    recupere: r0(r.withdrawn),
    valeur: r0(r.endValue),
    plusValue: r0(r.gain),
    mise: r0(r.capital),
    plusValuePctDeLaMise: r2(r.moneyPct),
    twrPct: r2(r.twr),
    twrAnnualisePct: r2(r.twrYearly),
    triAnnuelPct: r2(r.irr),
    ...(r.bench && {
      indice: {
        // Ligne vendue : plus de valeur à comparer, seul l'écart de plus-value a un sens.
        ...(!r.exited && { valeurDuMemeArgent: r0(r.bench.endValue) }),
        plusValue: r0(r.bench.gain),
        twrPct: r2(r.bench.twr),
        triAnnuelPct: r2(r.bench.irr),
        ecartEuros: r0(r.bench.diff),
        ...(r.bench.asOf && { arreteAu: r.bench.asOf, pourquoi: 'Indice arrêté à la date du dernier cours de chaque ligne (date de la plus ancienne), pour comparer les mêmes jours.' }),
      },
    }),
    ...(r.warnings?.length && { avertissements: r.warnings }),
  };
}

export function performanceTool(data, prices, args) {
  const period = args.periode || 'all';
  if (!PERIODS[period]) throw new ToolError(`Période inconnue : ${period}.`);
  const benchId = args.indice || 'msci-world';
  if (!BENCHMARKS[benchId]) throw new ToolError(`Indice inconnu : ${benchId}.`);
  const by = ['fund', 'envelope', 'pocket'].includes(args.regrouper) ? args.regrouper : 'fund';
  const { positions } = data;
  const ms = perfMovements(data.movements, data.accounts);
  const book = ledger(ms);
  const labels = new Map(ms.filter((m) => m.label).map((m) => [positionKey(m), m.label]));
  const held = (k) => (book.get(k)?.quantity ?? 0) > 1e-9 || positions.some((p) => positionKey(p) === k && positionValue(p) > 0);
  const index = priceIndex(prices);
  const cache = new Map();
  const pointsOf = (key) => {
    const pts = index.get(key);
    return pts?.length ? pts : null;
  };
  const benchOf = (keys) => {
    const kinds = new Set(keys.map((k) => (isEquityKey(positions, k, labels.get(k)) ? 'actions' : isCryptoKey(positions, k, labels.get(k)) ? 'crypto' : isBondKey(positions, k, labels.get(k)) ? `oblig:${bondSleeveOfKey(positions, k, labels.get(k))}` : 'autre')));
    if (kinds.size !== 1) return null;
    const kind = [...kinds][0];
    if (kind === 'actions') return { label: BENCHMARKS[benchId].label, points: pointsOf(benchmarkKey(benchId)) };
    if (kind === 'crypto') return { label: CRYPTO_BENCHMARK.label, points: pointsOf(benchmarkKey(CRYPTO_BENCHMARK.id)) };
    const bond = kind.startsWith('oblig:') ? BOND_BENCHMARKS[kind.slice(6)] : null;
    return bond ? { label: bond.label, points: pointsOf(benchmarkKey(bond.id)) } : null;
  };
  const run = (keys) => {
    if (!keys.length) return null;
    const bench = benchOf(keys);
    const r = performance({ keys, positions, movements: ms, prices: index, cache, period, benchmark: bench?.points || null });
    const row = perfRow(r);
    return row && { ...row, ...(bench && { indiceCompare: bench.label, ...(!bench.points && { indiceIndisponible: true }) }) };
  };

  const groups = orderGroups(groupKeys({ positions, movements: ms, by: by === 'fund' ? 'support' : by }), positions, labels);
  const rows = [];
  const sold = [];
  for (const g of groups) {
    const live = g.keys.some(held);
    if (!live && !args.vendues) {
      sold.push(g.name);
      continue;
    }
    const row = run(g.keys);
    if (!row) continue;
    const parts = (g.parts || []).map((x) => ({ enveloppe: x.name, ...(held(x.key) ? {} : { entierementVendu: true }), ...run([x.key]) }));
    rows.push({ nom: g.name, classe: g.assetClass || keyAssetClass(positions, g.keys[0], labels.get(g.keys[0])), ...(live ? {} : { entierementVendu: true }), ...row, ...(parts.length && { parEnveloppe: parts }) });
  }
  // Totaux et enveloppes : lignes vendues comprises, comme dans l'application. Sans elles, les plus-values et les pertes déjà prises disparaîtraient.
  const all = [...book.keys()];
  const equity = all.filter((k) => isEquityKey(positions, k, labels.get(k)));
  const crypto = all.filter((k) => isCryptoKey(positions, k, labels.get(k)));
  return {
    personne: data.person,
    periode: PERIODS[period],
    note: 'Performance nette de frais. TWR = rendement des supports (indépendant des versements) ; TRI = rendement annuel de l’argent investi. Mise = le plus d’argent engagé en même temps (une vente replacée ne compte qu’une fois). Écart indice = plus-value réelle moins celle du même argent placé dans l’indice aux mêmes dates (positif = mieux que l’indice) ; l’indice est arrêté quand plus rien n’est investi. Seules les lignes présentes dans le journal des mouvements sont mesurées.',
    fondsActions: run(equity),
    cryptos: run(crypto),
    regroupement: { fund: 'par fonds', envelope: 'par enveloppe', pocket: 'par poche' }[by],
    lignes: rows,
    ...(sold.length && !args.vendues && { lignesVenduesNonIncluses: sold }),
  };
}

// ------------------------------------------------------------------ versement

export function contributionTool(data, args) {
  const amount = numOr(args.montant, nextContribution(data.settings));
  if (!(amount > 0)) throw new ToolError('Montant à préciser : aucun apport mensuel n’est prévu dans les réglages.');
  const saved = data.settings?.contribution || {};
  const envelope = args.enveloppe ?? saved.envelope ?? '';
  const mode = args.mode || saved.mode || 'split';
  if (envelope && !data.positions.some((p) => (p.envelope || '') === envelope)) {
    throw new ToolError(`Enveloppe inconnue : ${envelope}. Enveloppes : ${[...new Set(data.positions.map((p) => p.envelope).filter(Boolean))].join(', ')}.`);
  }
  const plan = contributionBySupport(data.positions, data.targets, { amount, envelope, mode });
  return {
    personne: data.person,
    montant: amount,
    enveloppe: envelope || 'toutes',
    mode: mode === 'single' ? 'tout sur la ligne la plus en retard' : 'au prorata des retards',
    note: 'Simulation : rien n’est enregistré ni exécuté. Retards mesurés sur le portefeuille long terme contre la cible.',
    repartition: plan.map((x) => ({ poche: x.name, classe: x.assetClass, montant: r0(x.amount), supports: x.lines })),
    ...(!plan.length && { avertissement: 'Aucune cible renseignée pour ces supports : répartition impossible.' }),
  };
}

// ------------------------------------------------------------------ projection

let historyCache = null;
/** Rendements mensuels des actions depuis 1971 (S&P 500 en euros jusqu'en 2000, MSCI World ensuite), comme la page. */
function equityHistory() {
  if (historyCache) return historyCache;
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'data', f), 'utf8'));
    } catch {
      return null;
    }
  };
  const msci = readMsciMonthly();
  const sp = read('sp500-eur-tr-monthly-1971-2000.json');
  if (!msci) return null;
  const tail = monthlyLogReturns(msci.levels);
  const long = sp && sp.end === '2000-12' && msci.start === '2000-12';
  historyCache = { returns: long ? [...monthlyLogReturns(sp.levels), ...tail] : tail, start: long ? sp.start : msci.start, end: msci.end };
  return historyCache;
}

const goalMonthOf = (settings, asked) => {
  if (asked !== undefined && asked !== null && asked !== '') {
    if (!isMonth(asked)) throw new ToolError(`Mois illisible : ${asked} (attendu AAAA-MM).`);
    return asked;
  }
  const g = settings?.projection?.goalMonth;
  return isMonth(g) ? g : addMonths(currentMonth(), 15 * 12);
};

/** Réglages avec les paramètres « et si » de l'appel (jamais enregistrés). */
function whatIfSettings(settings, args) {
  const projection = { ...settings.projection, returns: { ...settings.projection?.returns } };
  if (args.apportMensuel !== undefined && args.apportMensuel !== null) {
    // Apports passés conservés (la courbe attendue ne change pas avant aujourd'hui), nouveau montant ensuite.
    const today = currentMonth();
    const past = (projection.contributions || []).filter((c) => isMonth(c.until) && monthIndex(c.until) < monthIndex(today));
    const current = (projection.contributions || []).find((c) => !isMonth(c.until) || monthIndex(c.until) >= monthIndex(today));
    projection.contributions = [...past, { until: addMonths(today, -1), monthly: numOr(current?.monthly, 0) }, { until: null, monthly: Number(args.apportMensuel) }];
  }
  if (args.rendementActions !== undefined && args.rendementActions !== null) projection.returns.Actions = Number(args.rendementActions);
  return { ...settings, projection };
}

function renteTax(data, settings, curve, goal, prices) {
  const r = settings.rente || {};
  if (r.taxMode === 'manuel') return { mode: 'manuel', rate: numOr(r.tax, 0), lines: [] };
  const profile = renteProfile({ positions: data.positions, movements: data.movements, accounts: data.accounts, prices, settings, curve, goal });
  const { mix, peaFull } = profile;
  const gainShare = r.gainShare === null || r.gainShare === undefined || r.gainShare === '' ? profile.gainShare : Number(r.gainShare) / 100;
  return { mode: 'auto', ...withdrawalTax({ mix, gainShare, netYearly: numOr(r.incomeMonthly, 0) * 12, scpiTax: r.scpiTax ?? 20, avAllowance: r.avAllowance ?? 4600 }), gainShare, peaFull };
}

export function projectionTool(data, args, prices = []) {
  const today = currentMonth();
  const settings = whatIfSettings(data.settings, args);
  const goal = goalMonthOf(settings, args.moisObjectif);
  const curve = buildCurve(settings, data.targets, data.history, goal, data.targetPlan);
  const st = status(curve, goal);
  const review = yearlyReview(curve);
  const out = {
    personne: data.person,
    note: 'Montants en euros courants sauf mention contraire. Scénario calculé, rien n’est enregistré.',
    objectif: { libelle: settings.projection.goalLabel || null, mois: goal },
    hypotheses: {
      rendementAnnuelAttenduPct: r2(weightedReturn(settings, data.targets)),
      rendementsParClassePct: settings.projection.returns,
      apportsMensuels: settings.projection.contributions,
      apportAnnuelEnPlus: settings.projection.extraYearly || 0,
    },
    courbe: st && {
      dernierReleve: st.lastMonth,
      reel: r0(st.lastReal),
      attendu: r0(st.theoretical),
      ecart: r0(st.gap),
      ecartPct: r2(st.gapPct),
      attenduALObjectif: r0(st.goalTheoretical),
      projectionALObjectifDepuisLeReel: r0(st.goalProjection),
    },
    bilanAnnuel: review.map((y) => ({ annee: y.label, debut: r0(y.start), fin: r0(y.end), progression: r0(y.progress), attendue: r0(y.expected), ecart: r0(y.gap), ecartPct: r2(y.gapPct), verdict: y.verdict })),
  };
  if (monthIndex(goal) <= monthIndex(today)) return { ...out, monteCarlo: null, avertissement: 'Objectif dans le passé : pas de simulation.' };

  const tax = renteTax(data, settings, curve, goal, prices);
  const needs = simulateRente(settings.rente, { fiMonth: goal, today, scenarios: [], projectionRows: [], taxRate: tax.rate });
  const mc = { ...defaultMonteCarlo(data.targets), ...(args.methode === 'normale' && { method: 'normale' }) };
  const hist = equityHistory();
  const inflation = numOr(settings.rente?.inflation, 0);
  let res = monteCarlo({
    settings: { ...settings, monteCarlo: mc }, targets: data.targets, plan: data.targetPlan, startMonth: today, startCapital: totals(data.positions).total, endMonth: goal,
    threshold: needs.needed, thresholdGrowth: inflation, equityHistory: hist?.returns || null, leverages: pocketLeverages(data.positions, data.targets),
  });
  const unit = args.euros === 'aujourdhui' ? 'aujourdhui' : 'courants';
  if (unit === 'aujourdhui') res = toTodayEuros(res, today);
  const yearly = res.rows.filter((r, i) => r.month.endsWith('-12') || i === res.rows.length - 1);
  out.monteCarlo = {
    methode: res.method === 'historique' && hist ? `historique (blocs de 12 mois, actions ${hist.start} à ${hist.end})` : 'normale (log-normale)',
    tirages: res.paths,
    volatilitePct: r2(res.volatility),
    ...(res.equityLeverage > 1.005 && { levierDesActions: r2(res.equityLeverage) }),
    euros: unit === 'aujourdhui' ? 'd’aujourd’hui (inflation déduite)' : 'courants',
    capitalDeDepart: r0(totals(data.positions).total),
    aLObjectif: { p10: r0(res.final.p10), p25: r0(res.final.p25), mediane: r0(res.final.p50), p75: r0(res.final.p75), p90: r0(res.final.p90), departPlusApports: r0(res.final.contributed) },
    capitalNecessairePourLaRente: r0(res.goal),
    probabiliteDAtteindreCeCapitalPct: res.probability === null ? null : r2(res.probability * 100),
    partDesTiragesSousDepartPlusApportsPct: r2(res.belowContributed * 100),
    parAnnee: yearly.map((r) => ({ mois: r.month, p10: r0(r.p10), p25: r0(r.p25), mediane: r0(r.p50), p75: r0(r.p75), p90: r0(r.p90), departPlusApports: r0(r.contributed) })),
  };
  return out;
}

// ------------------------------------------------------------------ rente

export function renteTool(data, args, prices = []) {
  const today = currentMonth();
  const rente = { ...RENTE_DEFAULTS, ...data.settings.rente };
  if (args.revenuNetMensuel !== undefined) rente.incomeMonthly = Number(args.revenuNetMensuel);
  if (args.tauxDeRetrait !== undefined) rente.withdrawalRate = Number(args.tauxDeRetrait);
  if (args.inflation !== undefined) rente.inflation = Number(args.inflation);
  if (args.rendement !== undefined) rente.returnNominal = Number(args.rendement);
  const settings = { ...data.settings, rente };
  const fi = goalMonthOf(settings, args.moisDeDepart);
  const curve = buildCurve(settings, data.targets, data.history, fi, data.targetPlan);
  const atFi = curve.rows.find((r) => r.month === fi);
  const scenarios = [
    { key: 'theoretical', label: 'Courbe attendue', capital: atFi?.theoretical },
    { key: 'projection', label: 'Projection depuis le dernier relevé', capital: atFi?.projection },
  ].filter((s) => Number.isFinite(s.capital));
  const tax = renteTax(data, settings, curve, fi, prices);
  const mainKey = scenarios.some((s) => s.key === args.scenario) ? args.scenario : scenarios.some((s) => s.key === 'projection') ? 'projection' : scenarios[0]?.key;
  const sim = simulateRente(rente, { fiMonth: fi, today, scenarios, mainKey, projectionRows: curve.rows, taxRate: tax.rate });
  const verdict = sim.status ? renteVerdict(sim) : null;
  const table = sim.table || [];
  const step = Math.max(1, Math.ceil(table.length / 15));
  return {
    personne: data.person,
    note: 'Montants en euros d’aujourd’hui sauf mention contraire. Scénario calculé, rien n’est enregistré.',
    hypotheses: {
      revenuNetMensuel: rente.incomeMonthly, tauxDeRetraitPct: rente.withdrawalRate, inflationPct: rente.inflation, rendementNominalPct: rente.returnNominal,
      rendementReelPct: r2(sim.realReturn), ageDeFin: rente.endAge, reserveEnAnnees: rente.reserveYears, rendementDeLaReservePct: rente.reserveReturn,
      debutDeLaRente: fi, ageAuDebut: sim.ageAtFi === null || sim.ageAtFi === undefined ? null : r2(sim.ageAtFi),
    },
    fiscalite: {
      mode: tax.mode,
      tauxMoyenPct: r2(tax.rate),
      ...(tax.mode === 'auto' && {
        partDeGainsDansLesRetraitsPct: r0(tax.gainShare * 100),
        ...(tax.peaFull && { peaPleinVers: tax.peaFull }),
        parEnveloppe: tax.lines.map((l) => ({ enveloppe: TAX_RULES[l.group]?.label || l.group, regle: TAX_RULES[l.group]?.rule || null, partPct: r0(l.weight * 100), retraitBrutAnnuel: r0(l.gross), impotAnnuel: r0(l.tax), tauxPct: r2(l.rate) })),
      }),
    },
    besoinBrutAnnuel: r0(sim.grossYearly),
    capitalNecessaire: r0(sim.needed),
    capitalSelonLeTauxDeRetrait: Number.isFinite(sim.neededByRate) ? r0(sim.neededByRate) : null,
    capitalQuiTientJusquALAgeDeFin: r0(sim.lastingCapital),
    capitalNecessaireEnEurosDeLEpoque: r0(sim.neededNominal),
    reserveDeSecurite: r0(sim.reserve),
    objectifAtteint: sim.reached ? { mois: sim.reached.month, age: sim.reached.age === null || sim.reached.age === undefined ? null : r2(sim.reached.age) } : null,
    scenarios: (sim.scenarios || []).map((s) => ({ scenario: s.label, capitalAuDepartEnEurosDeLEpoque: r0(s.capital), capitalEnEurosDAujourdhui: r0(s.capitalToday), revenuNetMensuelPossible: r0(s.income), couvertureDuRevenuVisePct: r0(s.coverage * 100) })),
    scenarioSimule: sim.main,
    capitalAuDepart: r0(sim.startCapital),
    capitalEnFinDeSimulation: sim.depletedAge !== null && sim.depletedAge !== undefined ? 0 : r0(sim.endCapital),
    partDuCapitalDeDepartEnFinPct: sim.endRatio === null || sim.endRatio === undefined ? null : r0(sim.endRatio * 100),
    capitalEpuiseA: sim.depletedAge ?? null,
    verdict,
    capitalParAge: table.filter((t, i) => i % step === 0 || i === table.length - 1).map((t) => ({ age: t.age, capitalEnDebutDAnnee: r0(t.begin) })),
  };
}

// ------------------------------------------------------------------ look-through

export async function exposureTool(data, args, compute) {
  if (!compute) throw new ToolError('Analyse look-through indisponible sur ce serveur.');
  const current = equityLines(data.positions);
  const target = args.cible ? targetEquityLines(data.positions, data.targets) : null;
  const lines = (target || current).lines.filter((l) => l.value > 0);
  if (!lines.length) throw new ToolError('Aucune ligne actions reliée à un indice du catalogue : rien à analyser.');
  let res;
  try {
    res = await compute({ mode: 'amount', positions: lines.map((l) => ({ kind: 'catalog', key: l.key, value: l.value })) });
  } catch (e) {
    throw new ToolError(`Compositions indisponibles : ${e.message}`);
  }
  const top = (rows, n = 15) => (rows || []).slice().sort((a, b) => b.weightPct - a.weightPct).slice(0, n).map((g) => ({ nom: g.label, pct: r2(g.weightPct), montant: r0(g.amount) }));
  const n = Math.min(200, Math.max(1, Number(args.societes) || 30));
  const unmapped = target ? target.unmapped : current.unmapped;
  return {
    personne: data.person,
    portefeuille: target ? 'à la cible (même capital qu’aujourd’hui)' : 'actuel',
    note: 'Partie actions seulement, en exposition : une ligne à levier x2 compte pour deux fois sa valeur. Pourcentages de l’exposition actions analysée.',
    expositionAnalysee: r0(res.total),
    ...(target ? { pochesNonRelieesAUnIndice: unmapped } : { montantNonRelieAUnIndice: r0(unmapped) }),
    lignes: (res.positions || []).map((p) => ({ fonds: p.label, montant: r0(p.amount), pct: r2((p.amount / res.total) * 100) })),
    parRegion: top(res.byRegion),
    parPays: top(res.byCountry),
    parSecteur: top(res.bySector),
    parDevise: top(res.byCurrency, 10),
    nombreDeSocietes: res.rows.length,
    premieresSocietes: res.rows.slice().sort((a, b) => b.weightPct - a.weightPct).slice(0, n).map((r) => ({ societe: r.company, pays: r.country || null, secteur: r.sector || null, pct: r2(r.weightPct), montant: r0(r.amount) })),
    sources: (res.sources || []).map((s) => ({ fonds: s.label, source: s.sourceLabel || null, releveLe: s.fetchedAt || null, ...(s.estimated && { estime: true }) })),
    ...(res.warning && { avertissement: res.warning }),
  };
}

// ------------------------------------------------------------------ fiscalité

export function taxTool(data, prices = []) {
  const { positions, movements } = data;
  const list = accountList({ positions, movements, accounts: data.accounts });
  const allowance = numOr(data.settings?.rente?.avAllowance, 4600);
  const contrib = contributionsByEnvelope(movements);
  const ceilings = contributionCeilings({ positions, movements, accounts: data.accounts });
  const taxes = saleTaxes({ accounts: list, positions, movements, prices, avAllowance: allowance });
  const rows = list.map((a, i) => {
    const t = taxes[i];
    const c = contrib[a.name];
    const cap = ceilings[a.name];
    return {
      enveloppe: a.name,
      type: ACCOUNT_KINDS[t.kind] || t.kind,
      ouverture: t.opened,
      ancienneteEnAnnees: t.years === null ? null : r2(t.years),
      versementsDuJournal: c ? { verses: r0(c.paid), retires: r0(c.withdrawn), premier: c.first } : null,
      valeur: r0(t.value),
      baseFiscale: r0(t.basis),
      origineDeLaBase: t.basisSource,
      plusValue: r0(t.gain),
      ...(Math.abs(t.deferred) >= 0.5 && { gainsDEchangeReportes: r0(t.deferred) }),
      impotSiVenduAujourdhui: r0(t.tax),
      netApresImpot: r0(t.net),
      tauxSurLaValeurPct: r2(t.rate),
      ...(t.unlockDate && { dateQuiReduitLImpot: t.unlockDate, economieEnAttendant: r0(t.waitSaving) }),
      ...(t.warning && { aSavoir: t.warning }),
      ...(t.notes?.length && { notes: t.notes }),
      ...(t.missing?.length && { donneesManquantes: t.missing }),
      ...(a.fee !== null && { fraisDeGestionPct: a.fee }),
      ...(cap && { plafondDeVersements: { plafond: r0(cap.ceiling), verse: r0(cap.paid), reste: r0(cap.remaining), rempliPct: r2(cap.pct), ...(cap.incomplete && { aCompleter: 'Versements avant le journal non saisis : le total versé est sans doute sous-estimé.' }) } }),
    };
  }).sort((a, b) => (b.valeur ?? 0) - (a.valeur ?? 0));
  const known = rows.filter((r) => r.impotSiVenduAujourdhui !== null);
  return {
    personne: data.person,
    note: 'Estimation de l’impôt si chaque enveloppe était vendue en entier aujourd’hui, selon les règles françaises en vigueur dans l’appli. Indicatif, pas un conseil fiscal.',
    total: { valeur: r0(rows.reduce((s, r) => s + (r.valeur ?? 0), 0)), impotEstime: r0(known.reduce((s, r) => s + r.impotSiVenduAujourdhui, 0)), enveloppesSansEstimation: rows.filter((r) => r.impotSiVenduAujourdhui === null).map((r) => r.enveloppe) },
    enveloppes: rows,
  };
}
