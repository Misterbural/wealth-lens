// Enchaînement complet : téléchargement des compositions, complément pays /
// secteur, calcul de l'exposition, chevauchement et comparaison avec un indice
// de référence. Partagé par la CLI et le serveur web.

import { compare } from './compare-model.js';
import { companyName } from './company-name.js';
import { normalizeCountry } from './countries.js';
import { activeShare, buildReference, compareBy, computeBreakdown, groupBy, needsEnrichment, normalizeSector, overlap } from './portfolio.js';
import { loadSnapshot } from './reference.js';
import { fetchHoldingsCached } from './sources.js';

const sourceSummary = (label, fund) => ({
  label,
  sourceLabel: fund.sourceLabel,
  exact: fund.exact,
  estimated: Boolean(fund.estimated),
  fetchedAt: fund.fetchedAt,
  rows: fund.stats.rowsKept,
  rowsDropped: fund.stats.rowsDropped,
  droppedWeightShare: fund.stats.droppedWeightShare,
  droppedExamples: fund.stats.droppedExamples,
  errors: fund.errors,
});

// Composition telle que récupérée (après retrait des lignes hors actions, poids
// ramenés à 100 %), ligne par ligne, sans regroupement ni complément de pays.
const composition = (label, fund, benchmark = false) => ({
  label,
  benchmark,
  sourceLabel: fund.sourceLabel,
  exact: fund.exact,
  estimated: Boolean(fund.estimated),
  fetchedAt: fund.fetchedAt,
  holdings: fund.holdings
    .map((h) => ({
      name: companyName(h.name),
      ticker: h.ticker || null,
      isin: h.isin || null,
      country: normalizeCountry(h.country) || null,
      sector: normalizeSector(h.sector),
      weightPct: h.weight * 100,
      ...(h.estimated ? { estimated: true } : {}),
    }))
    .sort((a, b) => b.weightPct - a.weightPct),
});

/**
 * entries    : [{ key, label, sources }]
 * amounts    : { [key]: montant en € }
 * references : sources de référence pour compléter pays / secteur (catalog.yaml)
 * benchmark  : indice de comparaison optionnel { key, label, sources }
 * snapshot   : copie intégrée des références (src/reference.js) ; null pour s'en passer
 */
export async function analyze(
  entries,
  amounts,
  references = [],
  { onProgress = () => {}, benchmark = null, snapshot = loadSnapshot(), candidates = [], dataDir, stored = null } = {},
) {
  const fetchOpts = dataDir ? { dataDir } : {};
  // stored : positions enregistrées par le téléchargement quotidien des indices (get / save par
  // clé d'indice). Un indice jamais téléchargé l'est maintenant, puis enregistré.
  const holdingsOf = async (entry) => {
    const kept = stored?.get(entry.key);
    if (kept?.holdings?.length) return kept;
    const fund = await fetchHoldingsCached(entry.sources, fetchOpts);
    try {
      stored?.save?.(entry.key, fund);
    } catch {}
    return fund;
  };
  const held = entries.filter((e) => amounts[e.key] > 0);
  if (!held.length) throw new Error('Renseignez un montant pour au moins un indice.');
  // Lignes envisagées (allocation cible) : composition téléchargée, montant nul.
  const extra = candidates.filter((c, i) => !held.some((e) => e.key === c.key) && candidates.findIndex((x) => x.key === c.key) === i);
  const active = [...held, ...extra];

  const funds = await Promise.all(
    active.map(async (entry) => {
      onProgress(`Téléchargement : ${entry.label}`);
      try {
        return { entry, fund: await holdingsOf(entry) };
      } catch (e) {
        e.message = `${entry.label} — ${e.message}`;
        throw e;
      }
    }),
  );

  let benchmarkFund = null;
  if (benchmark) {
    onProgress(`Téléchargement de l'indice de comparaison : ${benchmark.label}`);
    try {
      benchmarkFund = await holdingsOf(benchmark);
    } catch (e) {
      e.message = `Indice de comparaison ${benchmark.label} — ${e.message}`;
      throw e;
    }
  }

  let reference = null;
  let referenceInfo = null;
  const allHoldings = [...funds.map((f) => f.fund.holdings), ...(benchmarkFund ? [benchmarkFund.holdings] : [])];
  // La référence sert aussi quand toutes les sources donnent pays et secteur : c'est
  // elle qui garantit une seule classification par société (MSCI d'abord, voir
  // buildReference). Les références en ligne ne sont téléchargées que s'il manque
  // des pays ou des secteurs ; la copie locale suffit sinon.
  const missing = needsEnrichment(allHoldings);
  if ((references.length && missing) || snapshot?.rows?.length) {
    if (missing) onProgress('Téléchargement des références pays / secteurs');
    // Toutes les références sont combinées (MSCI d'abord, puis la première citée) :
    // l'une couvre le monde entier, une autre les petites valeurs américaines, etc.
    // La copie locale complète ce que les références téléchargées n'ont pas (ou
    // tout, quand une source refuse la connexion).
    const results = missing
      ? await Promise.all(references.map((spec) => fetchHoldingsCached([spec]).then((r) => ({ r }), (e) => ({ e }))))
      : [];
    const ok = results.filter((x) => x.r).map((x) => x.r);
    const rows = ok.flatMap((r) => r.holdings);
    const used = ok.map((r) => `${r.sourceLabel} (${r.holdings.length} lignes)`);
    if (snapshot?.rows.length) {
      rows.push(...snapshot.rows);
      used.push(`copie intégrée du ${snapshot.generatedAt.slice(0, 10)} (${snapshot.rows.length} lignes)`);
    }
    reference = rows.length ? buildReference(rows) : null;
    referenceInfo = {
      used,
      errors: results.filter((x) => x.e).map((x) => x.e.message.replace(/^Aucune source disponible :\n- /, '')),
    };
  }

  const positions = active.map((e) => ({ key: e.key, label: e.label, amount: amounts[e.key] > 0 ? amounts[e.key] : 0 }));
  const holdings = Object.fromEntries(funds.map(({ entry, fund }) => [entry.key, fund.holdings]));
  const breakdown = computeBreakdown(
    positions,
    holdings,
    reference,
    benchmarkFund ? { label: benchmark.label, holdings: benchmarkFund.holdings } : null,
  );

  let comparison = null;
  if (breakdown.comparison) {
    comparison = {
      label: benchmark.label,
      key: benchmark.key,
      source: sourceSummary(benchmark.label, benchmarkFund),
      activeShare: activeShare(breakdown.comparison),
      notHeld: breakdown.comparison.companies.filter((r) => r.amount === 0 && r.benchmarkPct > 0),
      companies: breakdown.comparison.companies,
      byCountry: compareBy(breakdown.comparison, 'country'),
      bySector: compareBy(breakdown.comparison, 'sector'),
      byCurrency: compareBy(breakdown.comparison, 'currency'),
    };
    comparison.notHeldPct = comparison.notHeld.reduce((s, r) => s + r.benchmarkPct, 0);
    comparison.notHeld = comparison.notHeld.length;
    const outside = breakdown.rows.filter((r) => !r.benchmarkPct);
    comparison.outsideIndex = outside.length;
    comparison.outsideIndexPct = outside.reduce((s, r) => s + r.weightPct, 0);
  }

  return {
    rows: breakdown.rows,
    total: breakdown.total,
    positions: breakdown.positions.filter((p) => p.amount > 0),
    // Lignes envisagées pour l'allocation cible et sociétés qu'elles seules détiennent.
    candidates: breakdown.positions.filter((p) => !(p.amount > 0)),
    candidateRows: breakdown.candidateRows || [],
    byCountry: groupBy(breakdown, 'country'),
    byMarket: groupBy(breakdown, 'market'),
    byRegion: groupBy(breakdown, 'region'),
    bySector: groupBy(breakdown, 'sector'),
    byCurrency: groupBy(breakdown, 'currency'),
    overlap: overlap(breakdown),
    comparison,
    reference: referenceInfo,
    sources: funds.filter(({ entry }) => amounts[entry.key] > 0).map(({ entry, fund }) => sourceSummary(entry.label, fund)),
    compositions: [
      ...funds.filter(({ entry }) => amounts[entry.key] > 0).map(({ entry, fund }) => composition(entry.label, fund)),
      ...(benchmarkFund && !active.some((e) => e.key === benchmark.key) ? [composition(benchmark.label, benchmarkFund, true)] : []),
    ],
  };
}

/**
 * Compare deux portefeuilles (une ou plusieurs lignes chacun : indices, ETF,
 * fichiers). Chaque ligne n'est téléchargée qu'une fois, même présente des deux
 * côtés, et toutes passent par le même regroupement des sociétés.
 *
 * a, b : { label, lines: [{ entry, weight }] } (poids bruts, ramenés à 100 %)
 *
 * Renvoie la matrice société × ligne (w : poids de la société dans chaque
 * ligne, en %) et l'allocation de chaque côté ; compare() de compare-model.js
 * en tire les écarts, ici comme dans la page (curseurs).
 */
export async function comparePortfolios(a, b, references = [], options = {}) {
  const funds = [];
  for (const side of [a, b]) for (const l of side.lines) if (!funds.some((f) => f.key === l.entry.key)) funds.push(l.entry);
  // Libellé = clé : deux lignes de même nom restent distinctes dans le calcul.
  const r = await analyze(
    funds.map((f) => ({ ...f, label: f.key })),
    Object.fromEntries(funds.map((f) => [f.key, 1])),
    references,
    options,
  );
  const round = (x) => (x > 0 ? Number((x * 100).toPrecision(12)) : 0);
  const allocation = (side) => funds.map((f) => side.lines.filter((l) => l.entry.key === f.key).reduce((s, l) => s + l.weight, 0));
  const lines = (side) => side.lines.map((l) => ({ fund: funds.findIndex((f) => f.key === l.entry.key), weight: l.weight }));
  return {
    funds: funds.map((f, i) => ({ key: f.key, label: f.label, source: { ...r.sources[i], label: f.label } })),
    a: { label: a.label, lines: lines(a), alloc: allocation(a) },
    b: { label: b.label, lines: lines(b), alloc: allocation(b) },
    companies: r.rows.map((row) => ({
      company: row.company,
      tickers: row.tickers,
      isin: row.isin,
      country: row.country,
      sector: row.sector,
      currency: row.currency,
      enriched: row.enriched,
      w: funds.map((f) => round(row.weights[f.key] || 0)),
    })),
    reference: r.reference,
  };
}

/**
 * Compare deux indices (ou ETF) entre eux : sociétés communes, chevauchement,
 * écarts par société, pays, secteur et devise. Cas particulier de
 * comparePortfolios (une ligne de chaque côté).
 */
export async function compareIndices(a, b, references = [], options = {}) {
  const model = await comparePortfolios(
    { label: a.label, lines: [{ entry: a, weight: 100 }] },
    { label: b.label, lines: [{ entry: b, weight: 100 }] },
    references,
    options,
  );
  const r = compare(model, { a: model.a.alloc, b: model.b.alloc }, { a: a.label, b: b.label });
  r.a.source = model.funds[0].source;
  r.b.source = model.funds[model.funds.length - 1].source;
  return { ...r, reference: model.reference };
}
