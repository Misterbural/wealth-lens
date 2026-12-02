// Comparaison de deux portefeuilles (ou indices) à partir d'une matrice
// société × ligne.
//
// Module sans dépendance, partagé par le serveur, la page web (servi en
// /compare-model.js) et les tests. Le serveur télécharge une seule fois la
// composition de chaque ligne (indice / ETF) et donne, pour chaque société
// regroupée, son poids dans chaque ligne. Le poids d'une société dans un
// portefeuille se calcule alors sans rien retélécharger :
//   poids(société) = Σ_lignes allocation(ligne) × poids(société dans la ligne).
// C'est ce qui permet aux curseurs de la page de recalculer les écarts en direct.

export const UNKNOWN = 'Non renseigné';
const EPS = 1e-9;

/** Allocations brutes (une par ligne) ramenées à des fractions qui totalisent 1. */
export function normalizeAllocation(weights) {
  const clean = weights.map((w) => (Number(w) > 0 ? Number(w) : 0));
  const total = clean.reduce((s, w) => s + w, 0);
  return total > 0 ? clean.map((w) => w / total) : clean;
}

/**
 * Écarts entre A et B pour une allocation donnée.
 *
 * model : { funds: [{ key, label }], companies: [{ company, …, w: [% par ligne] }] }
 * alloc : { a: [poids par ligne], b: [poids par ligne] } (bruts, ramenés à 100 %)
 * labels : { a, b } noms affichés
 *
 * Tous les pourcentages sont exprimés en % de chaque portefeuille ;
 * diffPct = A − B en points de pourcentage.
 */
export function compare(model, alloc, labels = { a: 'A', b: 'B' }) {
  const fa = normalizeAllocation(alloc.a);
  const fb = normalizeAllocation(alloc.b);
  const companies = [];
  for (const c of model.companies) {
    let aPct = 0;
    let bPct = 0;
    for (let i = 0; i < c.w.length; i++) {
      const w = c.w[i];
      if (!w) continue;
      aPct += fa[i] * w;
      bPct += fb[i] * w;
    }
    if (aPct < EPS) aPct = 0;
    if (bPct < EPS) bPct = 0;
    if (!aPct && !bPct) continue;
    const { w, ...meta } = c;
    companies.push({ ...meta, aPct, bPct, diffPct: aPct - bPct });
  }
  companies.sort((x, y) => y.aPct + y.bPct - (x.aPct + x.bPct));
  const sum = (rows, field) => rows.reduce((s, x) => s + x[field], 0);
  const common = companies.filter((x) => x.aPct > 0 && x.bPct > 0);
  const onlyA = companies.filter((x) => x.aPct > 0 && !x.bPct);
  const onlyB = companies.filter((x) => x.bPct > 0 && !x.aPct);
  return {
    a: { label: labels.a, count: common.length + onlyA.length },
    b: { label: labels.b, count: common.length + onlyB.length },
    // Σ min(poids A, poids B) : 100 % = mêmes sociétés avec les mêmes poids.
    overlapPct: common.reduce((s, x) => s + Math.min(x.aPct, x.bPct), 0),
    common: common.length,
    aInB: sum(common, 'aPct'),
    bInA: sum(common, 'bPct'),
    onlyA: { count: onlyA.length, pct: sum(onlyA, 'aPct') },
    onlyB: { count: onlyB.length, pct: sum(onlyB, 'bPct') },
    companies,
    byCountry: groupDiff(companies, 'country'),
    bySector: groupDiff(companies, 'sector'),
    byCurrency: groupDiff(companies, 'currency'),
  };
}

/** Poids de A et de B par pays, secteur ou devise ; trié par écart décroissant. */
export function groupDiff(companies, field) {
  const map = new Map();
  for (const r of companies) {
    const k = r[field] || UNKNOWN;
    const g = map.get(k) || { label: k, aPct: 0, bPct: 0 };
    g.aPct += r.aPct;
    g.bPct += r.bPct;
    map.set(k, g);
  }
  return [...map.values()].map((g) => ({ ...g, diffPct: g.aPct - g.bPct })).sort((x, y) => y.diffPct - x.diffPct);
}

export const DIFF_KINDS = { country: 'Pays', sector: 'Secteur', company: 'Société', currency: 'Devise' };

/**
 * Principales différences, toutes dimensions confondues (pays, secteur,
 * société…), de la plus forte à la plus faible en valeur absolue. Les écarts
 * plus petits que minPct et les pays / secteurs inconnus sont écartés.
 */
export function topDifferences(result, { kinds = ['country', 'sector', 'company'], minPct = 0.01 } = {}) {
  const lists = {
    country: result.byCountry,
    sector: result.bySector,
    currency: result.byCurrency,
    company: result.companies.map((c) => ({ label: c.company, aPct: c.aPct, bPct: c.bPct, diffPct: c.diffPct })),
  };
  return kinds
    .flatMap((kind) => lists[kind].filter((g) => g.label !== UNKNOWN).map((g) => ({ kind, label: g.label, aPct: g.aPct, bPct: g.bPct, diffPct: g.diffPct })))
    .filter((d) => Math.abs(d.diffPct) >= minPct)
    .sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct));
}

/**
 * Déplace le curseur d'une ligne à `value` % et répartit le reste entre les
 * autres lignes au prorata de leurs poids actuels (à parts égales s'ils sont
 * tous nuls), pour que le total reste à 100 %.
 */
export function setShare(weights, index, value) {
  const fractions = normalizeAllocation(weights).map((f) => f * 100);
  const v = Math.min(100, Math.max(0, Number(value) || 0));
  const others = fractions.map((_, i) => i).filter((i) => i !== index);
  if (!others.length) return fractions.map(() => 100);
  const rest = others.reduce((s, i) => s + fractions[i], 0);
  const out = fractions.slice();
  out[index] = v;
  for (const i of others) out[i] = rest > EPS ? (fractions[i] / rest) * (100 - v) : (100 - v) / others.length;
  return out;
}
