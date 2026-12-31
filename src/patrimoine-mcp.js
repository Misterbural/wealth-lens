// Serveur MCP (Model Context Protocol) du suivi de patrimoine, en lecture seule.
//
// Une IA (Claude, ChatGPT, Claude Code…) branchée sur https://<site>/mcp peut lire les
// positions, la répartition contre la cible, l'évolution, le journal des mouvements, les
// objectifs, la variation du jour et les alertes. Aucun outil n'écrit dans la base : pas de
// saisie, pas de suppression, pas d'envoi d'email ni de synchro bancaire.
//
// Transport « Streamable HTTP » sans session (chaque POST /mcp porte un message JSON-RPC et
// reçoit sa réponse en JSON) : pas de dépendance, pas d'état à garder entre deux requêtes.
//
// Authentification : celle du site. Derrière Cloudflare Access (application dédiée au chemin
// /mcp, OAuth géré par Access), la requête arrive avec le jeton Access de l'utilisateur, vérifié
// par le serveur comme pour le reste du site (voir src/cf-access.js et server.js : un jeton émis
// pour l'application MCP n'ouvre que /mcp).
//
// Outils d'état (ce fichier) et outils de calcul (patrimoine-mcp-calc.js : performance, versement,
// projection, rente, look-through, fiscalité).
//
// Un patrimoine à la fois : chaque outil prend la personne en paramètre, jamais de vue combinée
// (chaque personne est un foyer distinct).

import { ALLOC_KINDS, allocation, buildCurve, currentMonth, equityExposure, isLongTerm, isPrecaution, kindBase, normalizeScope, pendingCash, planEntryDate, positionValue, realSeries, repartitionLabel, ruleAlerts, SCOPES, status, totals } from './patrimoine-model.js';
import { goalsOverview } from './patrimoine-goals.js';
import { SWAP_LABEL } from './i18n.js';
import { isSwap, ledger, MOVEMENT_TYPES, positionKey } from './patrimoine-ledger.js';
import { computeIndicators } from './patrimoine-indicators.js';
import { recurringSummary, resolveCategoryFilter } from './budget-model.js';
import { ruleMatches } from './budget-engine.js';
import { CALC_TOOLS, calcToolDefinitions, contributionTool, exposureTool, performanceTool, projectionTool, renteTool, taxTool, ToolError } from './patrimoine-mcp-calc.js';
import { executeWriteTool, WRITE_TOOL_BY_NAME, writeToolDefinitions } from './patrimoine-mcp-write.js';
import { canonicalToolName } from './mcp-tool-names.js';

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'wealth-lens', title: 'Wealth Lens', version: '1.0.0' };

const INSTRUCTIONS = [
  'Wealth Lens personal wealth and budget tracker (read-only by default; write tools are exposed only when explicitly enabled on server AND in Settings). Amounts are in EUR; quotes refresh automatically (timestamp in pricesAt).',
  'Each profile is an independent household/net worth workspace: never sum or compare two profiles unless explicitly requested; defaults to the first/default profile.',
  'The long-term portfolio (scope="invest") is compared against allocation targets; "securite" (Safety) and "projet" (Project) are outside target allocation.',
  'Leveraged positions (e.g. leverage=2 for a 2x daily ETF) count with their effective exposure in equity exposure calculations.',
  'Always call the dedicated calculation tools (get_performance, get_projection, simulate_withdrawal, plan_contribution, estimate_account_taxes, get_effective_exposure) instead of recomputing from raw positions so figures match the UI. Simulations accept what-if parameters without modifying stored data.',
  'For budget triage, renaming, or categorization: call get_budget_categories then get_budget_merchants or get_budget_transactions; prefer create_budget_rule (with renommer_en for noisy bank labels) for persistent rules and update_transactions (batches up to 200) for one-offs. Preview with dry_run=true first.',
  'Respect the owner’s declared strategy (target allocation and rebalancing bands).',
].join(' ');

const r0 = (v) => (Number.isFinite(v) ? Math.round(v) : null);
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const pct = (part, base) => (base > 0 ? r2((part / base) * 100) : null);
const text = (s) => String(s ?? '').trim().toLowerCase();

const personProp = (people) => ({
  type: 'string',
  ...(people.length ? { enum: people.map((p) => p.id), default: people[0].id } : {}),
  description: people.length
    ? `Profile ID to read (${people.map((p) => `${p.id} = ${p.name}`).join(', ')}). One profile at a time.`
    : 'Profile ID (create a profile in Wealth Lens first).',
});

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** Read-only MCP tool definitions for the active profiles list. */
export function toolDefinitions(people) {
  const person = personProp(people);
  const obj = (properties = {}, required = []) => ({ type: 'object', properties: { personne: person, ...properties }, required, additionalProperties: false });
  return [
    {
      name: 'list_profiles',
      title: 'Patrimoines suivis',
      description: 'Liste les patrimoines suivis (une personne = un foyer indépendant) avec leur total et la date des cours.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'get_summary',
      title: 'Synthèse',
      description: 'Vue d’ensemble d’un patrimoine : total, portefeuille long terme / épargne, répartition par classe d’actifs, par enveloppe et des liquidités, exposition actions effective (levier compris), écart à la courbe attendue et projection à l’objectif.',
      inputSchema: obj(),
    },
    {
      name: 'get_positions',
      title: 'Positions',
      description: 'Lignes détenues : enveloppe, support, ISIN, classe, poche, quantité, cours, valeur, poids, et d’après le journal des mouvements PRU, montant investi et plus-value latente. plusValueRealisee comprend les gains d’échange crypto devenus imposables lors d’une vente en euros. Filtres facultatifs.',
      inputSchema: obj({
        enveloppe: { type: 'string', description: 'Ne garder qu’une enveloppe (ex. PEA, CTO, Assurance-vie…), recherche partielle sans casse.' },
        classe: { type: 'string', description: 'Ne garder qu’une classe d’actifs (Actions, Obligations, SCPI, Crypto, Fonds euros, Liquidités…).' },
        recherche: { type: 'string', description: 'Texte cherché dans le nom du support ou l’ISIN.' },
      }),
    },
    {
      name: 'get_target_allocation',
      title: 'Répartition contre la cible',
      description: 'Répartition actuelle du portefeuille long terme contre la cible, à trois niveaux : classes d’actifs, poches de la partie actions, poche obligations (par durée : fonds euros, court, moyen, long terme). Pour chaque ligne : %, cible, fourchette min–max, écart en points et en euros, règles de fourchette non respectées, et changements de cible programmés (date ou âge, nouvelles parts visées).',
      inputSchema: obj(),
    },
    {
      name: 'get_history',
      title: 'Évolution du patrimoine',
      description: 'Historique du patrimoine total (relevés mensuels et points quotidiens à la clôture), avec la variation sur la période. Par défaut un point par mois depuis le début.',
      inputSchema: obj({
        depuis: { type: 'string', description: 'Date de début AAAA-MM-JJ ou AAAA-MM (facultatif).' },
        jusqua: { type: 'string', description: 'Date de fin AAAA-MM-JJ ou AAAA-MM (facultatif).' },
        pas: { type: 'string', enum: ['jour', 'semaine', 'mois'], default: 'mois', description: 'Un point par jour, par semaine ou par mois (le dernier de chaque période).' },
      }),
    },
    {
      name: 'get_movements',
      title: 'Journal des mouvements',
      description: `Journal des opérations (achats, ventes, versements, dividendes, frais…), du plus récent au plus ancien. Types : ${Object.entries(MOVEMENT_TYPES).map(([k, v]) => `${k} (${v.label})`).join(', ')}. echangeCrypto = vente crypto sans retour en euros (stablecoin, autre crypto), non imposable.`,
      inputSchema: obj({
        depuis: { type: 'string', description: 'Date de début AAAA-MM-JJ (facultatif).' },
        jusqua: { type: 'string', description: 'Date de fin AAAA-MM-JJ (facultatif).' },
        type: { type: 'string', enum: Object.keys(MOVEMENT_TYPES), description: 'Ne garder qu’un type d’opération.' },
        enveloppe: { type: 'string', description: 'Ne garder qu’une enveloppe (recherche partielle).' },
        recherche: { type: 'string', description: 'Texte cherché dans le support, l’ISIN ou la note.' },
        limite: { type: 'integer', minimum: 1, maximum: 1000, default: 200, description: 'Nombre maximum d’opérations renvoyées.' },
      }),
    },
    {
      name: 'get_daily_change',
      title: 'Variation du jour',
      description: 'Variation de la séance en cours (ou de la dernière séance) des lignes cotées, en % et en euros, ligne par ligne et au total, d’après le cours de référence de la source (clôture de la veille).',
      inputSchema: obj(),
    },
    {
      name: 'get_goals',
      title: 'Objectifs',
      description: 'Objectifs d’épargne (montant cible, échéance, apports) avec les positions rattachées, l’avancement, le rendement nécessaire, la projection et le verdict.',
      inputSchema: obj(),
    },
    {
      name: 'get_alerts_and_tasks',
      title: 'Alertes, tâches et notes',
      description: 'Alertes des 30 derniers jours (fourchettes de la cible, baisses, synchro bancaire, changements de prix d’abonnement, nouveaux prélèvements récurrents, tâches à échéance sous 7 jours…), tâches à faire (ponctuelles ou annuelles) et notes de conseils enregistrées.',
      inputSchema: obj(),
    },
    {
      name: 'get_budget_summary',
      title: 'Synthèse budget du cycle',
      description: 'Synthèse budgétaire d’un cycle de paie ou d’une année : revenus, dépenses (y compris opérations en attente), épargne nette, taux d’épargne, versements nets vers l’épargne (savedCash, livrets) et vers l’investissement (invested, PEA, AV, CTO…, ventes rapatriées déduites ; négatif = désinvesti), enveloppes, principales catégories et nombre d’opérations à trier.',
      inputSchema: obj({
        mode: { type: 'string', enum: ['cycle', 'year'], default: 'cycle' },
        ancre: { type: 'string', description: 'Date d’ancre AAAA-MM-JJ (facultatif, aujourd’hui par défaut).' },
        mode_calcul: { type: 'string', enum: ['net', 'brut'], default: 'net', description: 'Mode de calcul des catégories mixtes : net (compense débits et crédits) ou brut (sépare débits en Dépenses et crédits en Entrées).' },
      }),
    },
    {
      name: 'get_budget_cashflow',
      title: 'Flux cashflow (Sankey)',
      description: 'Graphe de flux cashflow conservatif (sources = sorties) : revenus, retraits livrets, dépenses par catégorie, épargne (savedCash) et investissement (invested) en net par catégorie (négatif = retrait / désinvestissement), et reste sur comptes courants.',
      inputSchema: obj({
        mode: { type: 'string', enum: ['cycle', 'year'], default: 'cycle' },
        ancre: { type: 'string', description: 'Date d’ancre AAAA-MM-JJ (facultatif).' },
        mode_calcul: { type: 'string', enum: ['net', 'brut'], default: 'net', description: 'Mode de calcul des catégories mixtes : net (compense débits et crédits) ou brut (sépare débits et crédits).' },
      }),
    },
    {
      name: 'get_budget_transactions',
      title: 'Opérations bancaires et manuelles',
      description: 'Liste filtrable et paginable des opérations budgétaires (DSP2 et manuelles) avec catégorie, source de catégorisation (rule/brand/mcp/manual/transfer_pair), verrous manuels, statut d’abonnement (estAbonnement), compte, note et statut BOOK/PDNG.',
      inputSchema: obj({
        depuis: { type: 'string', description: 'Date AAAA-MM-JJ.' },
        jusqua: { type: 'string', description: 'Date AAAA-MM-JJ.' },
        recherche: { type: 'string', description: 'Texte cherché dans marchand, contrepartie, libellé ou note.' },
        categorie: { type: 'string', description: 'Slug, id, chemin « Parent > Enfant », ou nom (inclut les sous-catégories d’un parent et l’union des sous-catégories homonymes ex. « Assurance »).' },
        non_categorisees: { type: 'boolean', default: false, description: 'Uniquement les opérations encore à trier.' },
        abonnements_uniquement: { type: 'boolean', default: false, description: 'Uniquement les opérations rattachées à un abonnement confirmé.' },
        direction: { type: 'string', enum: ['debit', 'credit'], description: 'Filtre dépenses (debit) ou revenus (credit).' },
        montant_min: { type: 'number', minimum: 0, description: 'Montant absolu minimum en euros.' },
        montant_max: { type: 'number', minimum: 0, description: 'Montant absolu maximum en euros.' },
        statut: { type: 'string', enum: ['BOOK', 'PDNG'] },
        inclure_exclues: { type: 'boolean', default: false, description: 'Inclut aussi les opérations marquées comme exclues du budget.' },
        limite: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
        decalage: { type: 'integer', minimum: 0, default: 0, description: 'Décalage pour paginer au-delà de limite.' },
      }),
    },
    {
      name: 'get_budget_merchants',
      title: 'Synthèse par marchand (audit & règles)',
      description: 'Regroupe les opérations par marchand normalisé (nombre d’occurrences, total, catégories actuelles et sources, présence d’une règle et 3 exemples de libellés bancaires bruts). Idéal pour auditer rapidement tout l’historique, repérer les libellés à renommer ou mal catégorisés et préparer des règles.',
      inputSchema: obj({
        depuis: { type: 'string', description: 'Date AAAA-MM-JJ (facultatif).' },
        jusqua: { type: 'string', description: 'Date AAAA-MM-JJ (facultatif).' },
        recherche: { type: 'string', description: 'Filtre texte sur marchand, contrepartie ou libellé.' },
        categorie: { type: 'string', description: 'Slug, id, chemin « Parent > Enfant », ou nom (inclut les sous-catégories d’un parent et l’union des sous-catégories homonymes ex. « Assurance »).' },
        non_categorisees: { type: 'boolean', default: false, description: 'Uniquement les opérations non catégorisées.' },
        direction: { type: 'string', enum: ['debit', 'credit'] },
        limite: { type: 'integer', minimum: 1, maximum: 300, default: 100 },
      }),
    },
    {
      name: 'get_budget_categories',
      title: 'Catégories et règles du budget',
      description: 'Liste les catégories budgétaires (id, slug, nom, type, parent, couleur, feuille utilisable pour la catégorisation) ainsi que les règles automatiques existantes (motif, mode, sens, bornes de montant, renommage, priorité). Utile avant update_transactions, categorize_transactions, create_budget_rule ou manage_budget_rule.',
      inputSchema: obj({
        inclure_archivees: { type: 'boolean', default: false, description: 'Inclut aussi les catégories archivées.' },
      }),
    },
    {
      name: 'get_budget_subscriptions',
      title: 'Abonnements et récurrents',
      description: 'Liste des abonnements détectés ou confirmés, coût mensuel normalisé, agenda des 30 prochains jours, date estimée du prochain salaire avec ce qui reste à payer d’ici là, et changements de prix détectés (hausses et baisses).',
      inputSchema: obj(),
    },
    {
      name: 'get_budget_envelopes',
      title: 'Enveloppes budgétaires',
      description: 'Avancement de chaque enveloppe budgétaire sur le cycle ou l’année (dépensé, plafond, reste, % consommé et avancement du cycle).',
      inputSchema: obj({
        mode: { type: 'string', enum: ['cycle', 'year'], default: 'cycle' },
        ancre: { type: 'string', description: 'Date d’ancre AAAA-MM-JJ (facultatif).' },
      }),
    },
    {
      name: 'get_wealth_indicators',
      title: 'Indicateurs patrimoniaux',
      description: 'Pyramide du patrimoine (5 étages + trésorerie courante + épargne projet), matelas de sécurité (mois couverts et source des dépenses essentielles), profil fiscal, taux d’épargne (programmé + constaté), score /100 et observations objectives.',
      inputSchema: obj(),
    },
    {
      name: 'get_bank_status',
      title: 'Statut des connexions bancaires DSP2',
      description: 'État des connexions Enable Banking (banques liées, date d’expiration du consentement, comptes synchronisés, dernières lectures de soldes et d’opérations).',
      inputSchema: obj(),
    },
    ...calcToolDefinitions(person),
  ].map((t) => ({ ...t, annotations: { title: t.title, ...RO } }));
}

// ------------------------------------------------------------------ calculs des outils

function personOf(store, args) {
  const people = store.people();
  const id = args?.personne ?? people[0]?.id;
  if (!people.some((p) => p.id === id)) throw new ToolError(`Patrimoine inconnu : ${id}. Choisir parmi ${people.map((p) => p.id).join(', ')}.`);
  return id;
}


function sumBy(items, keyOf) {
  const map = new Map();
  for (const p of items) {
    const k = keyOf(p) || 'Autre';
    map.set(k, (map.get(k) || 0) + positionValue(p));
  }
  return [...map].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
}

const withPct = (rows, base) => rows.map((r) => ({ name: r.name, valeur: r0(r.value), pct: pct(r.value, base) }));

function lastPoint(data) {
  const series = realSeries(data.history, data.points);
  return series.at(-1) || null;
}

function synthese(data) {
  const pos = data.positions.filter((p) => Number.isFinite(positionValue(p)));
  const t = totals(pos);
  const exp = equityExposure(pos);
  const curve = buildCurve(data.settings, data.targets, data.history, data.settings?.projection?.goalMonth || undefined, data.targetPlan);
  const st = status(curve, data.settings?.projection?.goalMonth);
  const cash = pos.filter((p) => p.assetClass === 'Liquidités');
  const pending = pendingCash(pos);
  const proj = data.settings?.projection || {};
  return {
    personne: data.person,
    pricesAt: data.pricesAt,
    total: r0(t.total),
    portefeuilleLongTerme: r0(t.invested),
    epargneHorsCible: r0(t.savings),
    parPortefeuille: withPct(sumBy(pos, (p) => SCOPES[normalizeScope(p)]), t.total),
    parClasse: withPct(sumBy(pos, (p) => p.assetClass), t.total),
    parClasseLongTerme: withPct(sumBy(pos.filter(isLongTerm), (p) => p.assetClass), t.invested),
    parEnveloppe: withPct(sumBy(pos, (p) => p.envelope || 'Sans enveloppe'), t.total),
    liquidites: withPct(sumBy(cash, repartitionLabel), cash.reduce((s, p) => s + positionValue(p), 0)),
    liquiditesEnAttenteDeReglement: pending.total ? r0(pending.total) : 0,
    expositionActions: {
      capitalActions: r0(exp.capital),
      expositionEffective: r0(exp.exposure),
      pctDuPatrimoine: pct(exp.exposure, exp.total),
      dontLevier: r0(exp.leverageExtra),
      crypto: r0(exp.crypto),
      lignes: exp.lines.map((l) => ({ support: l.label, enveloppes: l.envelopes, valeur: r0(l.value), levier: l.leverage, exposition: r0(l.exposure) })),
    },
    dernierPoint: lastPoint(data),
    courbeAttendue: st && {
      rendementAnnuelAttenduPct: r2(curve.annualReturn),
      mois: st.lastMonth,
      reel: r0(st.lastReal),
      attendu: r0(st.theoretical),
      ecart: r0(st.gap),
      ecartPct: r2(st.gapPct),
      objectif: proj.goalLabel || null,
      moisObjectif: st.goalMonth,
      attenduALObjectif: r0(st.goalTheoretical),
      projectionALObjectif: r0(st.goalProjection),
    },
    apports: { mensuels: proj.contributions || [], annuelsEnPlus: proj.extraYearly || 0 },
  };
}

function positionsTool(data, args) {
  const book = ledger(data.movements, { positions: data.positions, accounts: data.accounts });
  const all = data.positions.filter((p) => Number.isFinite(positionValue(p)));
  const total = all.reduce((s, p) => s + positionValue(p), 0);
  const env = text(args.enveloppe);
  const cls = text(args.classe);
  const q = text(args.recherche);
  const lines = all
    .filter((p) => (!env || text(p.envelope).includes(env)) && (!cls || text(p.assetClass) === cls) && (!q || text(p.label).includes(q) || text(p.isin).includes(q)))
    .map((p) => {
      const value = positionValue(p);
      const l = book.get(positionKey(p));
      const held = l && l.quantity > 0;
      const cost = held ? l.cost : null;
      return {
        enveloppe: p.envelope || null,
        support: p.label,
        isin: p.isin || null,
        classe: p.assetClass,
        poche: p.pocket || null,
        portefeuille: SCOPES[normalizeScope(p)],
        quantite: p.quantity ?? null,
        cours: p.price ?? null,
        dateCours: p.priceDate || null,
        valeur: r2(value),
        pctDuPatrimoine: pct(value, total),
        ...(Number(p.leverage) > 1 && { levier: Number(p.leverage) }),
        ...(p.goal && { objectif: p.goal }),
        ...(p.pending && { enAttenteDeReglement: true }),
        ...(isPrecaution(p) && { epargneDePrecaution: true }),
        ...(p.comment && { commentaire: p.comment }),
        ...(held && {
          pru: r2(l.pru),
          investi: r0(cost),
          plusValueLatente: r0(value - cost),
          plusValueLatentePct: cost > 0 ? r2(((value - cost) / cost) * 100) : null,
          plusValueRealisee: r0(l.realized + l.recaptured),
          ...(Math.abs(l.recaptured) >= 0.5 && { dontGainsDEchangeDevenusImposables: r0(l.recaptured) }),
          ...(Math.abs(l.deferred) >= 0.5 && { plusValueEchangesNonImposee: r0(l.deferred) }),
          dividendes: r0(l.dividends),
          premierMouvement: l.first,
        }),
      };
    })
    .sort((a, b) => b.valeur - a.valeur);
  return { personne: data.person, pricesAt: data.pricesAt, total: r0(total), nombre: lines.length, totalFiltre: r0(lines.reduce((s, l) => s + l.valeur, 0)), positions: lines };
}

function allocationTool(data) {
  const levels = {};
  for (const kind of ALLOC_KINDS) {
    const a = allocation(data.positions, data.targets, kind);
    if (!(a.base > 0) && !a.rows.some((r) => r.targetPct !== null)) continue;
    levels[kind] = {
      base: `% ${kindBase(kind)}`,
      montantDeBase: r0(a.base),
      sommeDesCibles: r2(a.targetSum),
      lignes: a.rows.map((r) => ({
        nom: r.name,
        valeur: r0(r.current),
        pct: r2(r.pct),
        ciblePct: r.targetPct,
        min: r.min,
        max: r.max,
        // Même sens que les pages Répartition : actuel − cible.
        ecartPoints: r.gapPts === null ? null : r2(-r.gapPts),
        ecartEuros: r.gap === null ? null : r0(-r.gap),
        horsFourchette: (r.max !== null && r.pct > r.max) || (r.min !== null && r.pct < r.min),
        ...(r.indexKey && { indiceCible: r.indexKey }),
        ...(r.leverage && { levierCible: r.leverage }),
        ...(r.comment && { commentaire: r.comment }),
      })),
    };
  }
  const rules = ruleAlerts(data.positions, data.targets).map((a) => ({ niveau: a.kind, nom: a.name, pct: r2(a.pct), min: a.min, max: a.max, ciblePct: a.targetPct, sens: a.side === 'max' ? 'au-dessus du max' : 'sous le min', ecartEuros: r0(-a.gap), enveloppes: a.envelopes }));
  return {
    personne: data.person,
    note: 'Niveaux : class = classes d’actifs du portefeuille long terme ; pocket = poches de la partie actions ; bond = poche obligations. Écart = actuel moins cible, comme dans l’appli : négatif = à renforcer, positif = en trop.',
    seuilDeDeriveEnPoints: data.settings?.driftThreshold ?? null,
    niveaux: levels,
    reglesNonRespectees: rules,
    // Changements de cible programmés (dans l'ordre de saisie : index pour plan_target_change).
    changementsProgrammes: (data.targetPlan || []).map((e, i) => ({
      index: i,
      dateEffet: planEntryDate(e, data.settings),
      ...(e.age ? { age: e.age } : {}),
      ...(e.note ? { note: e.note } : {}),
      appliqueLe: e.appliedAt || null,
      lignes: e.changes.map((c) => ({ niveau: c.kind, nom: c.name, cible: c.pct, min: c.min, max: c.max })),
    })),
  };
}

const toDate = (s, end) => {
  const v = String(s || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (/^\d{4}-\d{2}$/.test(v)) return end ? `${v}-31` : `${v}-01`;
  if (v) throw new ToolError(`Date illisible : ${v} (attendu AAAA-MM-JJ ou AAAA-MM).`);
  return null;
};

function evolution(data, args) {
  const from = toDate(args.depuis, false);
  const to = toDate(args.jusqua, true);
  const step = args.pas || 'mois';
  const series = realSeries(data.history, data.points).filter((p) => Number.isFinite(p.total) && (!from || p.date >= from) && (!to || p.date <= to));
  const keyOf = { jour: (d) => d, semaine: (d) => weekKey(d), mois: (d) => d.slice(0, 7) }[step] || ((d) => d.slice(0, 7));
  const kept = series.filter((p, i) => i === series.length - 1 || keyOf(series[i + 1].date) !== keyOf(p.date));
  if (series.length && kept[0] !== series[0]) kept.unshift(series[0]);
  const first = series[0];
  const last = series.at(-1);
  const invested = new Map((data.history || []).map((h) => [h.month, h.invested]));
  return {
    personne: data.person,
    note: 'Total du patrimoine (toutes enveloppes). Les variations incluent les apports : ce n’est pas une performance.',
    debut: first || null,
    fin: last || null,
    variation: first && last ? { euros: r0(last.total - first.total), pct: pct(last.total - first.total, first.total) } : null,
    points: kept.map((p) => ({ date: p.date, total: r0(p.total), ...(step === 'mois' && invested.get(p.date.slice(0, 7)) != null && { portefeuilleLongTerme: r0(invested.get(p.date.slice(0, 7))) }) })),
  };
}

function weekKey(date) {
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
  return String(Math.floor((day + 3) / 7));
}

function mouvements(data, args) {
  const from = toDate(args.depuis, false);
  const to = toDate(args.jusqua, true);
  const env = text(args.enveloppe);
  const q = text(args.recherche);
  const limit = Math.min(1000, Math.max(1, Number(args.limite) || 200));
  if (args.type && !MOVEMENT_TYPES[args.type]) throw new ToolError(`Type inconnu : ${args.type}.`);
  const list = data.movements
    .filter((m) => (!from || m.date >= from) && (!to || m.date <= to) && (!args.type || m.type === args.type) && (!env || text(m.envelope).includes(env)) && (!q || text(m.label).includes(q) || text(m.isin).includes(q) || text(m.note).includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  return {
    personne: data.person,
    nombre: list.length,
    tronque: list.length > limit,
    mouvements: list.slice(0, limit).map((m) => ({
      date: m.date,
      type: m.type,
      libelleType: isSwap(m) ? SWAP_LABEL.fr : MOVEMENT_TYPES[m.type]?.label || m.type,
      ...(isSwap(m) && { echangeCrypto: true }),
      enveloppe: m.envelope || null,
      support: m.label || null,
      isin: m.isin || null,
      quantite: m.quantity ?? null,
      prix: m.price ?? null,
      montant: m.amount ?? null,
      frais: m.fees ?? null,
      ...(m.note && { note: m.note }),
    })),
  };
}

function objectifs(data) {
  const list = goalsOverview(data.goals, data.positions, data.settings?.projection?.returns || {}, currentMonth());
  return {
    personne: data.person,
    objectifs: list.map((g) => ({
      nom: g.name,
      cible: g.target,
      echeance: g.due,
      debut: g.start,
      capitalDeDepart: g.initial,
      apportMensuel: g.monthly,
      valeurActuelle: r0(g.current),
      avancementPct: r2(g.progress),
      moisRestants: g.monthsLeft,
      rendementAttenduPct: r2(g.expected),
      rendementNecessairePct: r2(g.requiredNow),
      projectionALEcheance: r0(g.projection),
      apportMensuelNecessaire: g.monthlyNeeded === null ? null : r0(g.monthlyNeeded),
      verdict: g.verdict,
      notes: g.notes,
      positions: g.linked.map((p) => ({ enveloppe: p.envelope, support: p.label, valeur: r0(positionValue(p)) })),
    })),
  };
}

function today(data, moves) {
  return { personne: data.person, ...moves };
}

function suivi(data, alerts) {
  return {
    personne: data.person,
    alertes: alerts,
    taches: data.todos.map((t) => ({ texte: t.text, montant: t.amount ?? null, echeance: t.due || null, repetition: t.repeat === 'yearly' ? 'annuelle' : null, faite: t.done, faiteLe: t.doneAt || null })),
    notes: data.notes.map((n) => ({ titre: n.title, texte: n.body })),
  };
}

// ------------------------------------------------------------------ protocole

const READ_TOOL_NAMES = new Set(toolDefinitions([]).map((t) => t.name));

/**
 * Gestionnaire MCP : handle(message, { keyAuth }?) renvoie la réponse JSON-RPC (ou null pour une notification).
 * deps : getStore(), getToday(), getAlerts(), getBudget(), getBank(), getMcpStore(),
 * refresh(id, opts?) (cours rafraîchis), compute(body) (analyse look-through du serveur).
 */
export function createMcpHandler({
  getStore,
  getToday,
  getAlerts,
  getBudget = null,
  getBank = null,
  getMcpStore = null,
  refresh = null,
  compute = null,
}) {
  function resolvePerson(store, args, keyAuth) {
    if (keyAuth) {
      if (args?.personne && args.personne !== keyAuth.person) {
        throw new ToolError(`Accès refusé : cette clé MCP est limitée au patrimoine « ${keyAuth.person} ».`);
      }
      return keyAuth.person;
    }
    return personOf(store, args);
  }

  async function callTool(name, args = {}, keyAuth = null) {
    const store = await getStore();
    if (name === 'list_profiles') {
      const list = keyAuth ? store.people().filter((p) => p.id === keyAuth.person) : store.people();
      return {
        patrimoines: list.map((p) => {
          const d = store.read(p.id);
          return { id: p.id, nom: p.name, total: r0(totals(d.positions).total), pricesAt: d.pricesAt };
        }),
        note: 'Patrimoines indépendants : ne pas les additionner.',
      };
    }
    const id = resolvePerson(store, args, keyAuth);

    if (WRITE_TOOL_BY_NAME.has(name)) {
      if (!getMcpStore) throw new ToolError('Écriture MCP non configurée sur ce serveur.');
      const mcpStore = await getMcpStore();
      return executeWriteTool(name, id, args, {
        store,
        mcpStore,
        getBudget,
        getBank,
        refreshQuotes: refresh,
        keyAuth,
      });
    }

    if (refresh && ['get_summary', 'get_positions', 'get_target_allocation', 'get_daily_change', 'get_goals', 'get_wealth_indicators', ...CALC_TOOLS].includes(name)) {
      try {
        await refresh(id, { ifStale: true });
      } catch {
        // Source de cours indisponible : derniers cours connus (pricesAt l'indique).
      }
    }
    const data = store.read(id);
    if (name === 'get_summary') return synthese(data);
    if (name === 'get_positions') return positionsTool(data, args);
    if (name === 'get_target_allocation') return allocationTool(data);
    if (name === 'get_history') return evolution(data, args);
    if (name === 'get_movements') return mouvements(data, args);
    if (name === 'get_goals') return objectifs(data);
    if (name === 'get_daily_change') return today(data, (await getToday()).moves(id));
    if (name === 'get_alerts_and_tasks') return suivi(data, (await getAlerts()).list(id));
    if (name === 'get_performance') return performanceTool(data, store.prices(id), args);
    if (name === 'plan_contribution') return contributionTool(data, args);
    if (name === 'get_projection') return projectionTool(data, args, store.prices(id));
    if (name === 'simulate_withdrawal') return renteTool(data, args, store.prices(id));
    if (name === 'get_effective_exposure') return exposureTool(data, args, compute);
    if (name === 'estimate_account_taxes') return taxTool(data, store.prices(id));

    // Nouveaux outils en lecture seule : Budget, Indicateurs patrimoniaux, Banques DSP2.
    if (name === 'get_budget_summary') {
      if (!getBudget) throw new ToolError('Module Budget indisponible.');
      const b = await getBudget();
      const flowMode = args.mode_calcul === 'brut' || args.mode_calcul === 'gross' ? 'gross' : 'net';
      return { personne: data.person, ...b.engine.overview(id, { mode: args.mode || 'cycle', anchor: args.ancre || null, flowMode }) };
    }
    if (name === 'get_budget_cashflow') {
      if (!getBudget) throw new ToolError('Module Budget indisponible.');
      const b = await getBudget();
      const flowMode = args.mode_calcul === 'brut' || args.mode_calcul === 'gross' ? 'gross' : 'net';
      const ov = b.engine.overview(id, { mode: args.mode || 'cycle', anchor: args.ancre || null, flowMode });
      return { personne: data.person, range: ov.range, flowMode: ov.flowMode, flow: ov.flow };
    }
    if (name === 'get_budget_transactions' || name === 'get_budget_merchants') {
      if (!getBudget) throw new ToolError('Module Budget indisponible.');
      const b = await getBudget();
      const allCats = b.store.listCategories(id, { includeArchived: true });
      const catById = new Map(allCats.map((c) => [c.id, c]));
      let categoryIds = null;
      if (args.categorie) {
        const s = String(args.categorie).trim();
        categoryIds = resolveCategoryFilter(allCats, s);
        if (!categoryIds || !categoryIds.length) throw new ToolError(`Catégorie introuvable : « ${s} ».`);
      }
      if (name === 'get_budget_transactions') {
        const limit = Math.min(500, Math.max(1, Number(args.limite) || 100));
        const offset = Math.max(0, Number(args.decalage) || 0);
        const res = b.engine.listTransactions(id, {
          from: args.depuis || undefined,
          to: args.jusqua || undefined,
          search: args.recherche || undefined,
          ...(categoryIds && { categoryIds }),
          uncategorized: !!args.non_categorisees,
          recurringOnly: !!args.abonnements_uniquement,
          direction: args.direction || undefined,
          minAmount: args.montant_min !== undefined ? args.montant_min : undefined,
          maxAmount: args.montant_max !== undefined ? args.montant_max : undefined,
          status: args.statut || undefined,
          includeExcluded: !!args.inclure_exclues,
          onlyBudgetAccounts: true,
          limit,
          offset,
        });
        const accByKey = new Map(b.store.listAllAccounts(id).map((a) => [a.accountKey, a]));
        return {
          personne: data.person,
          total: res.total,
          decalage: offset,
          aPlus: offset + res.items.length < res.total,
          transactions: res.items.map((t) => {
            const acc = t.accountKey ? accByKey.get(t.accountKey) : null;
            const cat = t.categoryId ? catById.get(t.categoryId) : null;
            const parentCat = cat?.parentId ? catById.get(cat.parentId) : null;
            return {
              id: t.id,
              date: t.date,
              ...(t.budgetDate && t.budgetDate !== t.date ? { dateBudgetaire: t.budgetDate } : {}),
              montant: t.amount,
              devise: t.currency,
              statut: t.status,
              marchand: t.merchantLabel,
              libelleManuel: t.merchantManual,
              contrepartie: t.counterparty,
              libelle: t.description,
              compte: acc ? acc.name : null,
              categorie: cat ? { id: t.categoryId, slug: cat.slug || null, nom: cat.name || null, ...(parentCat && { parent: parentCat.name }) } : null,
              sourceCategorie: t.categorySource,
              categorieManuelle: t.categoryManual,
              estAbonnement: !!t.recurringConfirmed,
              exclu: t.excluded,
              source: t.source,
              note: t.note,
            };
          }),
        };
      }

      // get_budget_merchants : vue agrégée par marchand pour auditer tout l'historique en 1 appel.
      const res = b.engine.listTransactions(id, {
        from: args.depuis || undefined,
        to: args.jusqua || undefined,
        search: args.recherche || undefined,
        ...(categoryIds && { categoryIds }),
        uncategorized: !!args.non_categorisees,
        direction: args.direction || undefined,
        onlyBudgetAccounts: true,
        limit: 2000,
      });
      const rules = b.store.listRules(id);
      const groups = new Map();
      for (const t of res.items) {
        const key = t.merchantKey || String(t.merchantLabel || t.counterparty || t.description || '(sans libellé)').toLowerCase();
        let g = groups.get(key);
        if (!g) {
          g = {
            cle: key,
            marchand: t.merchantLabel || t.counterparty || t.description || '(sans libellé)',
            nb: 0,
            total: 0,
            debits: 0,
            credits: 0,
            nonCategorisees: 0,
            manuelles: 0,
            aRegle: false,
            catCounts: new Map(),
            exemples: [],
          };
          groups.set(key, g);
        }
        g.nb++;
        g.total += t.amount;
        if (t.amount < 0) g.debits++;
        else g.credits++;
        if (!t.categoryId) g.nonCategorisees++;
        if (t.categoryManual) g.manuelles++;
        if (!g.aRegle && rules.some((r) => ruleMatches(r, t))) g.aRegle = true;
        const cKey = t.categoryId ? String(t.categoryId) : '__uncat__';
        let cs = g.catCounts.get(cKey);
        if (!cs) {
          const cat = t.categoryId ? catById.get(t.categoryId) : null;
          cs = { slug: cat?.slug || null, nom: cat?.name || 'À trier', nb: 0, sources: new Set() };
          g.catCounts.set(cKey, cs);
        }
        cs.nb++;
        if (t.categorySource) cs.sources.add(t.categorySource);
        if (g.exemples.length < 3) {
          g.exemples.push({
            id: t.id,
            date: t.date,
            montant: t.amount,
            contrepartie: t.counterparty,
            libelle: t.description,
            categorie: t.categoryId ? (catById.get(t.categoryId)?.slug || catById.get(t.categoryId)?.name || null) : null,
          });
        }
      }
      const limit = Math.min(300, Math.max(1, Number(args.limite) || 100));
      const sorted = [...groups.values()]
        .sort((a, b2) => b2.nb - a.nb || Math.abs(b2.total) - Math.abs(a.total))
        .slice(0, limit)
        .map((g) => ({
          marchand: g.marchand,
          cle: g.cle,
          nb: g.nb,
          total: Math.round(g.total * 100) / 100,
          montantMoyen: Math.round((g.total / g.nb) * 100) / 100,
          direction: g.debits > 0 && g.credits > 0 ? 'mixte' : g.debits > 0 ? 'debit' : 'credit',
          nonCategorisees: g.nonCategorisees,
          manuelles: g.manuelles,
          aRegle: g.aRegle,
          categories: [...g.catCounts.values()].map((c) => ({ slug: c.slug, nom: c.nom, nb: c.nb, sources: [...c.sources] })),
          exemples: g.exemples,
        }));
      return {
        personne: data.person,
        totalOperations: res.total,
        totalMarchands: groups.size,
        marchands: sorted,
      };
    }
    if (name === 'get_budget_categories') {
      if (!getBudget) throw new ToolError('Module Budget indisponible.');
      const b = await getBudget();
      const cats = b.store.listCategories(id, { includeArchived: !!args.inclure_archivees });
      const allCats = args.inclure_archivees ? cats : b.store.listCategories(id, { includeArchived: true });
      const byId = new Map(allCats.map((c) => [c.id, c]));
      const parentIds = new Set(cats.filter((c) => c.parentId && !c.archived).map((c) => c.parentId));
      const rules = b.store.listRules(id);
      return {
        personne: data.person,
        categories: cats.map((c) => {
          const parentName = c.parentId ? byId.get(c.parentId)?.name || null : null;
          return {
            id: c.id,
            slug: c.slug || null,
            nom: c.name,
            chemin: parentName ? `${parentName} > ${c.name}` : c.name,
            type: c.kind,
            parent: parentName,
            couleur: c.color,
            essentielle: !!c.essential,
            feuille: !parentIds.has(c.id),
            ...(args.inclure_archivees && { archivee: !!c.archived }),
          };
        }),
        regles: rules.map((r) => ({
          id: r.id,
          motif: r.pattern,
          mode: r.matchType,
          direction: r.direction || null,
          montantMin: r.minAmount,
          montantMax: r.maxAmount,
          categorieId: r.categoryId,
          categorie: byId.get(r.categoryId)?.slug || byId.get(r.categoryId)?.name || r.categoryId,
          renommerEn: r.renameTo,
          abonnement: !!r.isRecurring,
          ...(r.isRecurring && { cadence: r.recurringCadence || 'monthly' }),
          priorite: r.priority,
          source: r.source,
        })),
      };
    }
    if (name === 'get_budget_subscriptions') {
      if (!getBudget) throw new ToolError('Module Budget indisponible.');
      const b = await getBudget();
      return { personne: data.person, ...(b.engine?.recurring ? b.engine.recurring(id) : recurringSummary(b.store.listRecurring(id))) };
    }
    if (name === 'get_budget_envelopes') {
      if (!getBudget) throw new ToolError('Module Budget indisponible.');
      const b = await getBudget();
      const ov = b.engine.overview(id, { mode: args.mode || 'cycle', anchor: args.ancre || null });
      return { personne: data.person, range: ov.range, envelopes: ov.envelopes };
    }
    if (name === 'get_wealth_indicators') {
      const ctx = getBudget ? (await getBudget()).engine.indicatorsContext(id) : { budgetSummary: null, essentialEstimate: null, spendingEstimate: null };
      return {
        personne: data.person,
        ...computeIndicators({
          positions: data.positions,
          targets: data.targets,
          settings: data.settings,
          goals: data.goals,
          budgetSummary: ctx.budgetSummary,
          essentialEstimate: ctx.essentialEstimate,
          spendingEstimate: ctx.spendingEstimate,
        }),
      };
    }
    if (name === 'get_bank_status') {
      if (!getBank) throw new ToolError('Module open banking indisponible.');
      const status = (await getBank()).status(id);
      return { personne: data.person, ...status };
    }
    return undefined;
  }

  async function resolveVisible(keyAuth) {
    const store = await getStore();
    const all = store.people();
    const visible = keyAuth ? all.filter((p) => p.id === keyAuth.person) : all;
    const mcpStore = getMcpStore ? await getMcpStore() : null;
    const scopes = mcpStore ? mcpStore.unionEffectiveScopes(visible.map((p) => p.id), keyAuth) : new Set();
    return { visible, scopes };
  }

  async function dispatch(msg, keyAuth) {
    const { method, params = {} } = msg;
    if (method === 'initialize') {
      const asked = params.protocolVersion;
      const { scopes } = await resolveVisible(keyAuth);
      const writeEnabled = scopes.size > 0;
      return {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: writeEnabled ? { ...SERVER_INFO, title: 'Patrimoine (lecture + écriture scopée)' } : SERVER_INFO,
        instructions: writeEnabled
          ? `${INSTRUCTIONS} Scopes d’écriture actifs : ${[...scopes].join(', ')}. Privilégier dry_run=true avant toute catégorisation en masse ou ajout de mouvement ; toute écriture est journalisée.`
          : INSTRUCTIONS,
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') {
      const { visible, scopes } = await resolveVisible(keyAuth);
      return { tools: [...toolDefinitions(visible), ...writeToolDefinitions(visible, scopes)] };
    }
    if (method === 'resources/list') return { resources: [] };
    if (method === 'resources/templates/list') return { resourceTemplates: [] };
    if (method === 'prompts/list') return { prompts: [] };
    if (method === 'tools/call') {
      // Legacy French tool names (before the English rename) stay callable as unlisted aliases.
      const name = canonicalToolName(params.name);
      if (!READ_TOOL_NAMES.has(name) && !WRITE_TOOL_BY_NAME.has(name)) {
        throw rpcError(-32602, `Outil inconnu : ${name}`);
      }
      try {
        const result = await callTool(name, params.arguments || {}, keyAuth);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: false };
      } catch (e) {
        return { content: [{ type: 'text', text: e.message }], isError: true };
      }
    }
    throw rpcError(-32601, `Méthode non prise en charge : ${method}`);
  }

  async function one(msg, keyAuth) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      // Réponse d'un client (aucune requête n'est envoyée par ce serveur) ou message illisible.
      if (msg && (msg.result !== undefined || msg.error !== undefined)) return null;
      return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Requête JSON-RPC invalide.' } };
    }
    const isNotification = msg.id === undefined || msg.id === null;
    try {
      const result = await dispatch(msg, keyAuth);
      return isNotification ? null : { jsonrpc: '2.0', id: msg.id, result };
    } catch (e) {
      if (isNotification) return null;
      return { jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.message } };
    }
  }

  return {
    /** Message ou lot de messages ; renvoie la réponse (objet ou tableau) ou null (rien à répondre). */
    async handle(body, { keyAuth = null } = {}) {
      if (Array.isArray(body)) {
        const out = (await Promise.all(body.map((m) => one(m, keyAuth)))).filter(Boolean);
        return out.length ? out : null;
      }
      return one(body, keyAuth);
    },
  };
}

function rpcError(code, message) {
  return Object.assign(new Error(message), { code });
}
