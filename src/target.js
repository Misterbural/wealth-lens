// Allocation cible : passer du portefeuille actuel à une répartition visée.
//
// Module sans dépendance, partagé par la page web (servi en /target.js) et les
// tests. Il part du résultat de analyze() : pour chaque société, `weights`
// donne sa part dans chaque ligne (ETF / indice). L'exposition d'un autre
// jeu de montants par ligne se calcule donc sans rien retélécharger :
//   montant(société) = Σ_lignes montant(ligne) × poids(société dans la ligne).
//
// Trois briques :
// - planOrders : ordres d'achat / vente par ligne pour atteindre les cibles,
//   en arbitrant (achats et ventes) ou avec un versement seul (achats seuls) ;
// - exposure / shifts : exposition par société, pays, secteur, région… avant
//   et après, et les plus gros déplacements ;
// - checkRules / suggestFixes : règles d'exposition (ex. « émergents ≥ 15 % »,
//   « 5 % maximum par société ») et le plus petit achat ou la plus petite vente
//   sur une seule ligne qui permettrait de respecter une règle.

export const DIMENSIONS = {
  market: 'Développés / émergents',
  region: 'Région',
  country: 'Pays',
  sector: 'Secteur',
  currency: 'Devise',
  company: 'Société',
};

export const UNKNOWN = 'Non renseigné';
export const EACH_COMPANY = '*';

/** Modèle compact : lignes (montant actuel) et sociétés (poids par ligne). */
export function buildModel(result) {
  const lines = [
    ...result.positions.map((p) => ({ key: p.key, label: p.label, amount: p.amount, held: true })),
    ...(result.candidates || []).map((p) => ({ key: p.key, label: p.label, amount: 0, held: false })),
  ];
  const companies = [...result.rows, ...(result.candidateRows || [])].map((r) => ({
    company: r.company,
    tickers: r.tickers,
    market: r.market || null,
    region: r.region || null,
    country: r.country || null,
    sector: r.sector || null,
    currency: r.currency || null,
    weights: r.weights || Object.fromEntries(result.positions.map((p) => [p.label, (r.byPosition?.[p.label] || 0) / p.amount])),
  }));
  return { lines, companies, total: lines.reduce((s, l) => s + l.amount, 0) };
}

const sum = (values) => values.reduce((s, v) => s + v, 0);

/** Exposition (montants et %) pour des montants par ligne { [label]: € }. */
export function exposure(model, amounts) {
  const total = sum(Object.values(amounts).filter((v) => v > 0));
  const companies = model.companies
    .map((c) => {
      let amount = 0;
      for (const [label, w] of Object.entries(c.weights)) amount += (amounts[label] || 0) * w;
      return { ...c, amount, pct: total > 0 ? (amount / total) * 100 : 0 };
    })
    .filter((c) => c.amount > 1e-9)
    .sort((a, b) => b.amount - a.amount);
  const by = {};
  for (const dim of Object.keys(DIMENSIONS)) {
    if (dim === 'company') continue;
    const map = new Map();
    for (const c of companies) {
      const k = c[dim] || UNKNOWN;
      map.set(k, (map.get(k) || 0) + c.amount);
    }
    by[dim] = [...map]
      .map(([label, amount]) => ({ label, amount, pct: total > 0 ? (amount / total) * 100 : 0 }))
      .sort((a, b) => b.amount - a.amount);
  }
  by.company = companies.map((c) => ({ label: c.company, amount: c.amount, pct: c.pct }));
  return { total, companies, by };
}

/**
 * Ordres par ligne.
 * current     : { [label]: € } montants actuels
 * targets     : { [label]: % } cibles (ramenées à 100 % si besoin)
 * contribution: versement à investir en plus (€, ≥ 0)
 * mode        : 'rebalance' (achats et ventes) ou 'buy' (versement seul, aucune vente)
 *
 * En mode 'buy', le versement est réparti pour rapprocher au mieux chaque ligne
 * de sa cible (moindres carrés sous contrainte « pas de vente ») : on remplit
 * d'abord les lignes les plus en retard, jusqu'à un même niveau d'écart.
 */
export function planOrders(current, targets, { contribution = 0, mode = 'rebalance' } = {}) {
  const labels = [...new Set([...Object.keys(current), ...Object.keys(targets)])];
  const cur = Object.fromEntries(labels.map((l) => [l, Math.max(0, Number(current[l]) || 0)]));
  const entered = sum(labels.map((l) => Math.max(0, Number(targets[l]) || 0)));
  if (!(entered > 0)) throw new Error('Renseignez au moins une cible positive.');
  const tgtPct = Object.fromEntries(labels.map((l) => [l, (Math.max(0, Number(targets[l]) || 0) / entered) * 100]));
  const c = Math.max(0, Number(contribution) || 0);
  const newTotal = sum(Object.values(cur)) + c;
  const goal = Object.fromEntries(labels.map((l) => [l, (newTotal * tgtPct[l]) / 100]));

  let after;
  if (mode === 'buy') {
    // x_l = max(0, gap_l − μ), Σ x_l = C : recherche de μ sur les écarts triés.
    const gaps = labels.map((l) => goal[l] - cur[l]).sort((a, b) => b - a);
    let mu = 0;
    if (c > 0) {
      let acc = 0;
      for (let k = 0; k < gaps.length; k++) {
        acc += gaps[k];
        const m = (acc - c) / (k + 1);
        if (k === gaps.length - 1 || gaps[k + 1] <= m) {
          mu = m;
          break;
        }
      }
    }
    after = Object.fromEntries(labels.map((l) => [l, cur[l] + (c > 0 ? Math.max(0, goal[l] - cur[l] - mu) : 0)]));
  } else {
    after = goal;
  }

  const orders = labels
    .map((l) => ({
      label: l,
      current: cur[l],
      currentPct: newTotal - c > 0 ? (cur[l] / (newTotal - c)) * 100 : 0,
      targetPct: tgtPct[l],
      delta: after[l] - cur[l],
      after: after[l],
      afterPct: newTotal > 0 ? (after[l] / newTotal) * 100 : 0,
    }))
    .map((o) => ({ ...o, gapBefore: o.currentPct - o.targetPct, gapAfter: o.afterPct - o.targetPct }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || Math.abs(b.gapBefore) - Math.abs(a.gapBefore));

  return {
    orders,
    after,
    total: newTotal,
    contribution: c,
    buys: sum(orders.filter((o) => o.delta > 0).map((o) => o.delta)),
    sells: Math.abs(sum(orders.filter((o) => o.delta < 0).map((o) => o.delta))),
    targetsEntered: entered,
    // Écart total aux cibles (½ Σ |écart|, en points) : 0 = cibles atteintes.
    distanceBefore: sum(orders.map((o) => Math.abs(o.gapBefore))) / 2,
    distanceAfter: sum(orders.map((o) => Math.abs(o.gapAfter))) / 2,
  };
}

/** Plus gros déplacements d'exposition (après − avant) pour une dimension. */
export function shifts(before, after, dim, n = 12) {
  const map = new Map();
  for (const g of before.by[dim]) map.set(g.label, { label: g.label, before: g.pct, after: 0, amountBefore: g.amount, amountAfter: 0 });
  for (const g of after.by[dim]) {
    const x = map.get(g.label) || { label: g.label, before: 0, after: 0, amountBefore: 0, amountAfter: 0 };
    x.after = g.pct;
    x.amountAfter = g.amount;
    map.set(g.label, x);
  }
  return [...map.values()]
    .map((x) => ({ ...x, diff: x.after - x.before, amountDiff: x.amountAfter - x.amountBefore }))
    .filter((x) => Math.abs(x.diff) > 1e-6)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
    .slice(0, n);
}

// Noms de sociétés comparés sans tenir compte de la casse : une règle enregistrée
// avec « NVIDIA » ou « Ge Aerospace » vise toujours la même société.
const sameLabel = (dim, a, b) => a === b || (dim === 'company' && typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase());

// Part (%) du groupe visé par une règle ; pour « chaque société », la plus grosse.
function ruleValue(exp, rule) {
  if (rule.dim === 'company' && rule.value === EACH_COMPANY) {
    const top = exp.by.company[0];
    return { pct: top?.pct || 0, label: top?.label || null };
  }
  const g = exp.by[rule.dim]?.find((x) => sameLabel(rule.dim, x.label, rule.value));
  return { pct: g?.pct || 0, label: rule.value };
}

const respects = (rule, pct) => (rule.op === 'min' ? pct >= rule.pct - 1e-9 : pct <= rule.pct + 1e-9);

/** Libellé lisible d'une règle (« Émergents ≥ 15 % »). */
export function ruleLabel(rule) {
  const what = rule.dim === 'company' && rule.value === EACH_COMPANY ? 'Chaque société' : rule.value;
  return `${what} ${rule.op === 'min' ? '≥' : '≤'} ${String(rule.pct).replace('.', ',')} %`;
}

/** Sociétés au-dessus du plafond « chaque société ≤ X % ». */
function overCap(exp, cap) {
  return exp.by.company.filter((c) => c.pct > cap + 1e-9);
}

/** Vérifie chaque règle avant et après. */
export function checkRules(before, after, rules) {
  return rules
    .filter((r) => r && r.dim && r.value && Number.isFinite(Number(r.pct)))
    .map((raw) => {
      const rule = { ...raw, pct: Number(raw.pct) };
      const b = ruleValue(before, rule);
      const a = ruleValue(after, rule);
      const each = rule.dim === 'company' && rule.value === EACH_COMPANY;
      return {
        rule,
        label: ruleLabel(rule),
        before: b.pct,
        after: a.pct,
        beforeLabel: b.label,
        afterLabel: a.label,
        okBefore: respects(rule, b.pct),
        okAfter: respects(rule, a.pct),
        // Écart restant à combler (points, ≥ 0).
        missing: rule.op === 'min' ? Math.max(0, rule.pct - a.pct) : Math.max(0, a.pct - rule.pct),
        ...(each ? { overBefore: overCap(before, rule.pct), overAfter: overCap(after, rule.pct) } : {}),
      };
    });
}

// Part (0..1) du groupe de la règle dans une ligne.
function lineShare(model, label, rule, companyName) {
  let s = 0;
  for (const c of model.companies) {
    const inGroup = rule.dim === 'company' ? sameLabel('company', c.company, companyName) : (c[rule.dim] || UNKNOWN) === rule.value;
    if (inGroup) s += c.weights[label] || 0;
  }
  return s;
}

/**
 * Pour une règle non respectée avec les montants `amounts`, le plus petit
 * mouvement sur une seule ligne qui la respecterait :
 *   achat de x € sur la ligne l : (E + x·w) / (T + x) ;
 *   vente de y € sur la ligne l : (E − y·w) / (T − y), y ≤ montant détenu.
 * E = montant du groupe, T = total, w = part du groupe dans la ligne.
 * Résultat trié du plus petit montant au plus grand.
 */
export function suggestFixes(model, amounts, rule, { limit = 3 } = {}) {
  const exp = exposure(model, amounts);
  const r = { ...rule, pct: Number(rule.pct) };
  const target = r.pct / 100;
  const { pct, label } = ruleValue(exp, r);
  if (respects(r, pct)) return [];
  const T = exp.total;
  const E = (pct / 100) * T;
  const out = [];
  for (const line of model.lines) {
    const w = lineShare(model, line.label, r, label);
    const held = amounts[line.label] || 0;
    if (r.op === 'min') {
      if (w > target) out.push({ label: line.label, action: 'buy', amount: (target * T - E) / (w - target), share: w * 100 });
      if (w < target && held > 0) {
        const y = (target * T - E) / (target - w);
        if (y <= held) out.push({ label: line.label, action: 'sell', amount: y, share: w * 100 });
      }
    } else {
      if (w < target) out.push({ label: line.label, action: 'buy', amount: (E - target * T) / (target - w), share: w * 100 });
      if (w > target && held > 0) {
        const y = (E - target * T) / (w - target);
        if (y <= held) out.push({ label: line.label, action: 'sell', amount: y, share: w * 100 });
      }
    }
  }
  // Vérification sur l'exposition simulée : utile pour « chaque société ≤ X % »,
  // où renforcer une ligne peut faire passer une autre société au-dessus du plafond.
  const works = (s) => {
    const moved = { ...amounts, [s.label]: (amounts[s.label] || 0) + (s.action === 'buy' ? s.amount : -s.amount) * 1.0001 };
    return respects(r, ruleValue(exposure(model, moved), r).pct);
  };
  return out
    .filter((s) => Number.isFinite(s.amount) && s.amount > 0)
    .sort((a, b) => a.amount - b.amount)
    .filter(works)
    .slice(0, limit)
    .map((s) => ({ ...s, company: r.dim === 'company' ? label : null }));
}
