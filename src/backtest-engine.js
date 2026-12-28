// Moteur du backtest (/backtest) : simulation jour par jour de stratégies de plusieurs lignes
// (ETF classiques ou à levier quotidien) avec versements mensuels, fourchettes, rééquilibrages
// et frais de transaction, puis tous les indicateurs de performance et de risque.
// Module sans dépendance : servi tel quel à la page (/backtest-engine.js) et testé sous Node.
//
// Modèle d'une ligne à levier L (ETF à levier quotidien, réplication par swap) :
//   rendement du jour = L × rendement de l'indice en euros
//                     − (L − 1) × taux au jour le jour (EONIA puis €STR) × jours / 360
//                     − écart de suivi annuel (« tracking difference ») × jours / 365
// Indice à levier en dollars (LEVERAGE_BASE : MSCI World ×2, Nasdaq-100 ×2) : même calcul sur l'indice en
// dollars, financé au taux en dollars (Fed funds puis SOFR), puis une seule conversion en euros. C'est la
// référence face à laquelle la fiche « ETF qui répliquent » mesure l'écart de suivi.
// L'écart de suivi est le retard réel du fonds sur son indice (ou, pour un levier, sur L × indice
// moins le financement), tel que publié dans les reportings : il regroupe déjà les frais courants,
// le spread du swap, le prêt de titres, la fiscalité des dividendes... Une seule valeur par ligne,
// donc aucun double comptage. Le calcul est déterministe : le même réglage donne le même résultat.

export const DAY = 86400000;
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
const tOf = (iso) => Date.parse(`${iso}T00:00:00Z`);

// Devise dans laquelle l'indice à levier est calculé, selon l'indice de base (`leverage_base` de
// catalog.yaml, test à l'appui). Les autres : en euros.
export const LEVERAGE_BASE = { msci_world: 'USD', nasdaq100: 'USD' };
// Indices à levier « Select » de MSCI (`leverage_rule` de catalog.yaml).
export const LEVERAGE_RULE = { msci_acwi: 'select' };

/**
 * Indice à levier « Select » de MSCI : le levier du jour est corrigé de ce que l'indice à levier a fait de plus que
 * son indice la veille (variations de la veille, 1,01 pour +1 %) : [LI(t−2) / EI(t−2)] ÷ [LI(t−1) / EI(t−1)].
 */
export const selectFactor = (indexMove, leveragedMove) => (indexMove > 0 && leveragedMove > 0 ? indexMove / leveragedMove : 1);

/**
 * Calendrier commun : toutes les dates de bourse des séries demandées entre from et to,
 * chaque niveau reporté au dernier connu (jour férié sur une place). Les dates avant que
 * toutes les séries aient un premier point sont écartées.
 * series : { id: { dates, levels, usd? } }, rate et usdRate : { dates, levels } (taux en %, en euros et en
 * dollars). usd[id] : l'indice en dollars, null si la série ne l'a pas.
 */
export function alignSeries(series, ids, rate, from = '0000', to = '9999', usdRate = null) {
  const used = [...new Set(ids)];
  const missing = used.filter((id) => !series[id]?.dates?.length);
  if (missing.length) throw new Error(`Série absente : ${missing.join(', ')}`);
  const firstCommon = used.map((id) => series[id].dates[0]).sort().at(-1);
  const start = [from, firstCommon].sort().at(-1);
  const set = new Set();
  for (const id of used) for (const d of series[id].dates) if (d >= start && d <= to) set.add(d);
  const dates = [...set].sort();
  const carry = (sDates, values, first) => {
    const out = new Float64Array(dates.length);
    let j = 0;
    let last = first;
    for (let i = 0; i < dates.length; i++) {
      for (; j < sDates.length && sDates[j] <= dates[i]; j++) if (values[j] !== null) last = values[j];
      out[i] = last;
    }
    return out;
  };
  const levels = {};
  const usd = {};
  for (const id of used) {
    const s = series[id];
    levels[id] = carry(s.dates, s.levels, NaN);
    const dollars = s.usd?.length === s.dates.length ? carry(s.dates, s.usd, NaN) : null;
    usd[id] = dollars && dollars[0] > 0 ? dollars : null;
  }
  const ratesOf = (r) => (r?.dates?.length ? carry(r.dates, r.levels, r.levels[0]) : null);
  return { dates, times: dates.map(tOf), levels, usd, rates: ratesOf(rate) || new Float64Array(dates.length), usdRates: ratesOf(usdRate) };
}

/** Frais d'un ordre : commission (en % avec un minimum en euros) + demi-écart achat-vente estimé. */
export function tradeCost(amount, fees) {
  const a = Math.abs(amount);
  if (a < 0.005) return 0;
  // Jamais plus que le montant de l'ordre : des frais plus gros feraient passer la ligne sous zéro.
  return Math.min(a, Math.max((a * (fees.commissionPct || 0)) / 100, fees.commissionMin || 0) + (a * (fees.spreadPct || 0)) / 100);
}

/** Bornes des frais de transaction (une valeur tapée dans la mauvaise case ne casse pas le calcul). */
export const FEE_LIMITS = { commissionPct: 5, commissionMin: 100, spreadPct: 5 };
export function cleanFees(fees = {}) {
  const out = {};
  for (const [k, max] of Object.entries(FEE_LIMITS)) out[k] = Math.min(max, Math.max(0, Number(fees[k]) || 0));
  return out;
}

const normWeights = (lines) => {
  const tot = lines.reduce((s, l) => s + Math.max(0, Number(l.weight) || 0), 0) || 1;
  return lines.map((l) => Math.max(0, Number(l.weight) || 0) / tot);
};

const monthKey = (iso) => iso.slice(0, 7);
const monthsBetween = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

/**
 * Simule une stratégie sur le calendrier `market` (sortie d'alignSeries).
 * strategy : { name, lines: [{ index, leverage, td, weight, band }],
 *              dca: 'laggard' | 'prorata', rebalance: { band: bool, minGapMonths, calendar: 'none'|'monthly'|'quarterly'|'yearly' } }
 * opts : { initial, monthly, fees: { commissionPct, commissionMin, spreadPct } }
 * Montants en euros, pourcentages en % (td 0,5 = 0,5 %/an).
 */
export function simulate(strategy, market, opts) {
  const { dates, levels, rates } = market;
  const n = dates.length;
  const lines = strategy.lines;
  const k = lines.length;
  const w = normWeights(lines);
  const fees = opts.fees || {};
  const rebal = strategy.rebalance || {};
  const drag = lines.map(lineDrag);
  // Lignes à levier dont l'indice est en dollars (repli en euros si les données en dollars manquent).
  const dollars = lines.map((l) => (Number(l.leverage) > 1 && LEVERAGE_BASE[l.index] === 'USD' && market.usdRates ? market.usd?.[l.index] || null : null));

  const select = lines.map((l) => Number(l.leverage) > 1 && LEVERAGE_RULE[l.index] === 'select');
  const factor = new Array(k).fill(1); // correction du levier du jour (indices « Select »)

  const value = new Float64Array(n);
  const invested = new Float64Array(n);
  const flows = new Float64Array(n); // argent apporté ce jour-là (avant frais)
  const weights = lines.map(() => new Float32Array(n));
  const unit = lines.map(() => new Float64Array(n)); // valeur liquidative simulée de chaque ligne (base 100)
  const events = [];
  let feesPaid = 0;
  let financing = 0; // coût de financement du levier payé (estimation, en euros)
  let lastRebalance = null;
  let holdings = new Array(k).fill(0);

  const buyAt = (i, j, amount, why) => {
    const cost = tradeCost(amount, fees);
    holdings[j] += amount - cost;
    feesPaid += cost;
    return cost;
  };

  const rebalanceTo = (i, why) => {
    const total = holdings.reduce((s, h) => s + h, 0);
    // Les frais sortent du portefeuille : on vise la cible sur la valeur nette des frais (deux passes suffisent).
    let net = total;
    let trades = [];
    for (let pass = 0; pass < 3; pass++) {
      trades = holdings.map((h, j) => w[j] * net - h);
      const cost = trades.reduce((s, t) => s + tradeCost(t, fees), 0);
      net = total - cost;
    }
    const cost = trades.reduce((s, t) => s + tradeCost(t, fees), 0);
    holdings = holdings.map((_, j) => w[j] * (total - cost));
    feesPaid += cost;
    lastRebalance = dates[i];
    events.push({ i, date: dates[i], type: 'rebalance', why, cost, turnover: trades.reduce((s, t) => s + Math.abs(t), 0) / 2 });
  };

  let lastMonth = null;
  for (let i = 0; i < n; i++) {
    // 1. Évolution du jour.
    if (i > 0) {
      const days = (market.times[i] - market.times[i - 1]) / DAY;
      const rf = (rates[i - 1] / 100) * (days / 360);
      for (let j = 0; j < k; j++) {
        const L = (Number(lines[j].leverage) || 1) * factor[j];
        const eur = levels[lines[j].index][i] / levels[lines[j].index][i - 1];
        const fee = (drag[j] / 100) * (days / 365);
        const usd = dollars[j];
        const fin = (L - 1) * (usd ? (market.usdRates[i - 1] / 100) * (days / 360) : rf);
        let rl;
        if (usd) {
          const own = usd[i] / usd[i - 1]; // variation de l'indice en dollars ; eur / own : celle du change
          rl = (1 + L * (own - 1) - fin) * (eur / own) - 1 - fee;
        } else rl = L * (eur - 1) - fin - fee;
        if (rl < -0.95) rl = -0.95; // un ETF à levier ne perd jamais plus que sa valeur (coupe-circuit)
        if (select[j]) factor[j] = selectFactor(eur, 1 + rl + fee);
        financing += holdings[j] * fin;
        holdings[j] *= 1 + rl;
        unit[j][i] = unit[j][i - 1] * (1 + rl);
      }
    } else for (let j = 0; j < k; j++) unit[j][0] = 100;

    // 2. Apports : capital de départ le premier jour, puis versement le premier jour de bourse de chaque mois.
    const m = monthKey(dates[i]);
    let flow = 0;
    if (i === 0) {
      flow = Number(opts.initial) || 0;
      for (let j = 0; j < k; j++) if (flow * w[j] > 0) buyAt(i, j, flow * w[j], 'initial');
      lastRebalance = dates[0];
    } else if (m !== lastMonth && (Number(opts.monthly) || 0) > 0) {
      flow = Number(opts.monthly);
      const total = holdings.reduce((s, h) => s + h, 0) + flow;
      if (strategy.dca === 'prorata') {
        for (let j = 0; j < k; j++) if (w[j] > 0) buyAt(i, j, flow * w[j], 'dca');
      } else {
        // Toute la somme sur la ligne la plus en retard sur sa cible (en euros).
        let best = 0;
        let gap = -Infinity;
        for (let j = 0; j < k; j++) {
          const g = w[j] * total - holdings[j];
          if (g > gap) {
            gap = g;
            best = j;
          }
        }
        buyAt(i, best, flow, 'dca');
        events.push({ i, date: dates[i], type: 'dca', line: best, amount: flow });
      }
    }
    lastMonth = m;
    flows[i] = flow;
    invested[i] = (i ? invested[i - 1] : 0) + flow;

    // 3. Rééquilibrages : calendaire, puis hors fourchette (avec un délai minimum entre deux).
    const total = holdings.reduce((s, h) => s + h, 0);
    if (i > 0 && total > 0 && k > 1) {
      const cal = rebal.calendar || 'none';
      const newMonth = i > 0 && monthKey(dates[i - 1]) !== m;
      const mm = Number(m.slice(5, 7));
      const calDue = newMonth && ((cal === 'monthly') || (cal === 'quarterly' && mm % 3 === 1) || (cal === 'yearly' && mm === 1));
      if (calDue) rebalanceTo(i, 'calendar');
      else if (rebal.band) {
        const out = lines.findIndex((l, j) => {
          const b = Number(l.band) || 0;
          if (b <= 0) return false;
          const cur = (holdings[j] / total) * 100;
          return cur < w[j] * 100 - b - 1e-9 || cur > w[j] * 100 + b + 1e-9;
        });
        const gapOk = !rebal.minGapMonths || !lastRebalance || monthsBetween(lastRebalance, dates[i]) >= Number(rebal.minGapMonths);
        if (out >= 0 && gapOk) rebalanceTo(i, 'band');
      }
    }

    const v = holdings.reduce((s, h) => s + h, 0);
    value[i] = v;
    for (let j = 0; j < k; j++) weights[j][i] = v > 0 ? holdings[j] / v : 0;
  }
  return { name: strategy.name, value, invested, flows, weights, unit, events, feesPaid, financing, targetWeights: w };
}

// ---------------------------------------------------------------- indicateurs

/** Indice de performance « temps pondéré » (TWR, base 100) : neutralise l'effet des versements. */
export function twrIndex(value, flows) {
  const n = value.length;
  const idx = new Float64Array(n);
  const ret = new Float64Array(n);
  idx[0] = 100;
  for (let i = 1; i < n; i++) {
    const prev = value[i - 1];
    const r = prev > 0 ? (value[i] - flows[i]) / prev - 1 : 0;
    ret[i] = r;
    idx[i] = idx[i - 1] * (1 + r);
  }
  return { idx, ret };
}

/** Pertes depuis le plus haut (en %, ≤ 0). */
export function drawdowns(idx) {
  const dd = new Float64Array(idx.length);
  let peak = -Infinity;
  for (let i = 0; i < idx.length; i++) {
    if (idx[i] > peak) peak = idx[i];
    dd[i] = (idx[i] / peak - 1) * 100;
  }
  return dd;
}

/** Plus grosse baisse : pic, creux, retour au pic (null si pas encore), durées. */
export function maxDrawdown(idx, dates) {
  let peak = 0;
  let best = { depth: 0, peak: 0, trough: 0, recovery: null };
  for (let i = 1; i < idx.length; i++) {
    if (idx[i] >= idx[peak]) peak = i;
    const d = idx[i] / idx[peak] - 1;
    if (d < best.depth) best = { depth: d, peak, trough: i, recovery: null };
  }
  if (best.depth < 0) {
    for (let i = best.trough; i < idx.length; i++) if (idx[i] >= idx[best.peak]) {
      best.recovery = i;
      break;
    }
  }
  const days = (a, b) => Math.round((tOf(dates[b]) - tOf(dates[a])) / DAY);
  // Plus longue période sous un plus haut (du pic au retour, ou jusqu'à aujourd'hui).
  let longest = { days: 0, from: 0, to: 0, recovered: true };
  let p = 0;
  for (let i = 1; i <= idx.length; i++) {
    if (i === idx.length || idx[i] >= idx[p]) {
      const end = i === idx.length ? idx.length - 1 : i;
      const d = days(p, end);
      if (d > longest.days && end > p) longest = { days: d, from: p, to: end, recovered: i < idx.length };
      if (i < idx.length) p = i;
    }
  }
  return {
    depth: best.depth * 100,
    peakDate: dates[best.peak],
    troughDate: dates[best.trough],
    recoveryDate: best.recovery === null ? null : dates[best.recovery],
    fallDays: days(best.peak, best.trough),
    recoveryDays: best.recovery === null ? null : days(best.trough, best.recovery),
    underwaterDays: best.recovery === null ? days(best.peak, idx.length - 1) : days(best.peak, best.recovery),
    longest: { days: longest.days, from: dates[longest.from], to: dates[longest.to], recovered: longest.recovered },
  };
}

/** Taux de rendement interne annuel (TRI) des apports : flux datés, valeur finale. */
export function xirr(cash, finalValue, finalDate) {
  const flows = [...cash.map((c) => ({ t: tOf(c.date), v: -c.amount })), { t: tOf(finalDate), v: finalValue }];
  const t0 = flows[0].t;
  const npv = (r) => flows.reduce((s, f) => s + f.v / (1 + r) ** ((f.t - t0) / (365.25 * DAY)), 0);
  let lo = -0.99;
  let hi = 10;
  if (npv(lo) * npv(hi) > 0) return null;
  for (let it = 0; it < 200; it++) {
    const mid = (lo + hi) / 2;
    if (npv(lo) * npv(mid) <= 0) hi = mid;
    else lo = mid;
  }
  return ((lo + hi) / 2) * 100;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const stdev = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};

/** Index du dernier point à la date d ou avant. */
function indexAtOrBefore(dates, d) {
  let lo = 0;
  let hi = dates.length - 1;
  if (d < dates[0]) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (dates[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const yearsBetween = (a, b) => (tOf(b) - tOf(a)) / (365.25 * DAY);
const shiftYears = (iso, y) => `${Number(iso.slice(0, 4)) - y}${iso.slice(4)}`;

/** Rendement annualisé du TWR sur les `years` dernières années (null si l'historique est trop court). */
export function trailing(idx, dates, years) {
  const end = dates.length - 1;
  const startDate = shiftYears(dates[end], years);
  if (startDate < dates[0]) return null;
  const s = indexAtOrBefore(dates, startDate);
  const total = idx[end] / idx[s];
  return years <= 1 ? (total - 1) * 100 : (total ** (1 / years) - 1) * 100;
}

/** Rendements par année civile (TWR) : [{ year, ret, partial }]. */
export function annualReturns(idx, dates) {
  const out = [];
  let startI = 0;
  for (let i = 1; i <= dates.length; i++) {
    if (i === dates.length || dates[i].slice(0, 4) !== dates[i - 1].slice(0, 4)) {
      const endI = i - 1;
      const year = Number(dates[endI].slice(0, 4));
      const base = startI === 0 ? idx[0] : idx[startI - 1]; // clôture de l'année précédente
      out.push({ year, ret: (idx[endI] / base - 1) * 100, partial: startI === 0 && dates[0].slice(5) > '01-07' || (i === dates.length && dates[endI].slice(5) < '12-24') });
      startI = i;
    }
  }
  return out;
}

/** Rendements mensuels (TWR) : [{ month, ret }]. */
export function monthlyReturns(idx, dates) {
  const out = [];
  let prevEnd = 0;
  for (let i = 1; i <= dates.length; i++) {
    if (i === dates.length || monthKey(dates[i]) !== monthKey(dates[i - 1])) {
      const endI = i - 1;
      if (endI > 0) out.push({ month: monthKey(dates[endI]), ret: (idx[endI] / idx[prevEnd] - 1) * 100, endI });
      prevEnd = endI;
    }
  }
  return out;
}

/** Rendement annualisé glissant sur `years` ans, calculé à chaque fin de mois. */
export function rolling(idx, dates, years) {
  const out = [];
  const months = monthlyReturns(idx, dates);
  for (const m of months) {
    const d = dates[m.endI];
    const s = shiftYears(d, years);
    if (s < dates[0]) continue;
    const si = indexAtOrBefore(dates, s);
    out.push({ date: d, ret: ((idx[m.endI] / idx[si]) ** (1 / years) - 1) * 100 });
  }
  return out;
}

// Grandes baisses des marchés actions depuis 2000 (du plus haut au plus bas du MSCI World).
export const CRISES = [
  { name: 'Bulle internet', from: '2000-03-27', to: '2003-03-12' },
  { name: 'Crise financière', from: '2007-10-31', to: '2009-03-09' },
  { name: 'Crise de l\'euro', from: '2011-04-29', to: '2011-10-04' },
  { name: 'Chine et pétrole', from: '2015-04-10', to: '2016-02-11' },
  { name: 'Fin 2018', from: '2018-09-21', to: '2018-12-24' },
  { name: 'Covid', from: '2020-02-19', to: '2020-03-23' },
  { name: 'Inflation 2022', from: '2022-01-03', to: '2022-10-12' },
  { name: 'Droits de douane 2025', from: '2025-02-18', to: '2025-04-08' },
];

/** Comportement dans chaque crise : variation du plus haut au plus bas, et délai pour revenir au niveau d'avant. */
export function crisisStats(idx, dates) {
  const out = [];
  for (const c of CRISES) {
    if (c.from < dates[0] || c.to > dates.at(-1)) continue;
    const a = indexAtOrBefore(dates, c.from);
    const b = indexAtOrBefore(dates, c.to);
    if (a < 0 || b <= a) continue;
    let trough = a;
    for (let i = a; i <= b; i++) if (idx[i] < idx[trough]) trough = i;
    let back = null;
    for (let i = b; i < idx.length; i++) if (idx[i] >= idx[a]) {
      back = i;
      break;
    }
    out.push({
      ...c,
      ret: (idx[b] / idx[a] - 1) * 100,
      worst: (idx[trough] / idx[a] - 1) * 100,
      recoveryDate: back === null ? null : dates[back],
      recoveryMonths: back === null ? null : Math.round(monthsBetween(dates[a], dates[back]) + (Number(dates[back].slice(8)) - Number(dates[a].slice(8))) / 30),
    });
  }
  return out;
}

/** Tous les indicateurs d'une simulation. */
export function computeMetrics(sim, market, opts = {}) {
  const { dates, rates } = market;
  const n = dates.length;
  const { idx, ret } = twrIndex(sim.value, sim.flows);
  const dd = drawdowns(idx);
  const years = yearsBetween(dates[0], dates[n - 1]);
  const total = (idx[n - 1] / idx[0] - 1) * 100;
  const cagr = years > 0 ? ((idx[n - 1] / idx[0]) ** (1 / years) - 1) * 100 : null;

  // Rendements quotidiens et taux sans risque du même jour.
  const daily = [];
  const excess = [];
  for (let i = 1; i < n; i++) {
    const days = (market.times[i] - market.times[i - 1]) / DAY;
    daily.push(ret[i]);
    excess.push(ret[i] - (rates[i - 1] / 100) * (days / 360));
  }
  const perYear = (n - 1) / Math.max(years, 1e-9); // nombre de jours de bourse par an dans ce calendrier
  const vol = stdev(daily) * Math.sqrt(perYear) * 100;
  const sharpe = stdev(excess) > 0 ? (mean(excess) * perYear) / (stdev(excess) * Math.sqrt(perYear)) : null;
  const downside = Math.sqrt(excess.reduce((s, x) => s + Math.min(0, x) ** 2, 0) / Math.max(excess.length, 1)) * Math.sqrt(perYear);
  const sortino = downside > 0 ? (mean(excess) * perYear) / downside : null;
  const mdd = maxDrawdown(idx, dates);
  const calmar = mdd.depth < 0 && cagr !== null ? cagr / Math.abs(mdd.depth) : null;
  const ulcer = Math.sqrt(dd.reduce((s, x) => s + x * x, 0) / n);
  const rfAvg = mean(Array.from(rates)) || 0;

  const months = monthlyReturns(idx, dates);
  const annual = annualReturns(idx, dates);
  const full = annual.filter((a) => !a.partial);
  const worstWindow = (m) => {
    let worst = null;
    for (let i = m; i < months.length; i++) {
      const r = (idx[months[i].endI] / idx[months[i - m].endI] - 1) * 100;
      if (worst === null || r < worst.ret) worst = { ret: r, to: months[i].month };
    }
    return worst;
  };

  const cash = [];
  for (let i = 0; i < n; i++) if (sim.flows[i] > 0) cash.push({ date: dates[i], amount: sim.flows[i] });
  const finalValue = sim.value[n - 1];
  const investedTotal = sim.invested[n - 1];
  const levAvg = mean(Array.from({ length: n }, (_, i) => sim.weights.reduce((s, wj, j) => s + wj[i] * (Number(opts.lines?.[j]?.leverage) || 1), 0)));

  return {
    idx,
    dd,
    annual,
    months,
    start: dates[0],
    end: dates[n - 1],
    years,
    finalValue,
    invested: investedTotal,
    gain: finalValue - investedTotal,
    multiple: investedTotal > 0 ? finalValue / investedTotal : null,
    irr: cash.length ? xirr(cash, finalValue, dates[n - 1]) : null,
    total,
    cagr,
    trailing: { 1: trailing(idx, dates, 1), 3: trailing(idx, dates, 3), 5: trailing(idx, dates, 5), 10: trailing(idx, dates, 10), 15: trailing(idx, dates, 15), 20: trailing(idx, dates, 20) },
    vol,
    sharpe,
    sortino,
    calmar,
    ulcer,
    rfAvg,
    mdd,
    currentDd: dd[n - 1],
    bestYear: full.length ? full.reduce((a, b) => (b.ret > a.ret ? b : a)) : null,
    worstYear: full.length ? full.reduce((a, b) => (b.ret < a.ret ? b : a)) : null,
    bestMonth: months.length ? months.reduce((a, b) => (b.ret > a.ret ? b : a)) : null,
    worstMonth: months.length ? months.reduce((a, b) => (b.ret < a.ret ? b : a)) : null,
    positiveMonths: months.length ? (months.filter((m) => m.ret > 0).length / months.length) * 100 : null,
    positiveYears: full.length ? (full.filter((a) => a.ret > 0).length / full.length) * 100 : null,
    worst12m: worstWindow(12),
    worst36m: worstWindow(36),
    crises: crisisStats(idx, dates),
    rebalances: sim.events.filter((e) => e.type === 'rebalance').length,
    feesPaid: sim.feesPaid,
    financing: sim.financing,
    levAvg,
  };
}

/** Corrélation des rendements mensuels de deux résultats. */
export function correlation(ma, mb) {
  const b = new Map(mb.months.map((m) => [m.month, m.ret]));
  const pairs = ma.months.filter((m) => b.has(m.month)).map((m) => [m.ret, b.get(m.month)]);
  if (pairs.length < 3) return null;
  const xa = pairs.map((p) => p[0]);
  const xb = pairs.map((p) => p[1]);
  const mA = mean(xa);
  const mB = mean(xb);
  let c = 0;
  for (let i = 0; i < pairs.length; i++) c += (xa[i] - mA) * (xb[i] - mB);
  c /= pairs.length - 1;
  const sa = stdev(xa);
  const sb = stdev(xb);
  return sa && sb ? c / (sa * sb) : null;
}

/**
 * Backtest complet de plusieurs stratégies sur un même calendrier.
 * config : { start, end, initial, monthly, fees, strategies: [...] } ; data : { series: { id: {dates, levels, usd} }, rate, usdRate }.
 */
export function runBacktest(config, data) {
  const ids = config.strategies.flatMap((s) => s.lines.map((l) => l.index));
  const market = alignSeries(data.series, ids, data.rate, config.start || '0000', config.end || '9999', data.usdRate);
  if (market.dates.length < 30) throw new Error('Période trop courte : choisissez au moins quelques mois.');
  const opts = { ...config, fees: cleanFees(config.fees), initial: Math.max(0, Number(config.initial) || 0), monthly: Math.max(0, Number(config.monthly) || 0) };
  const results = config.strategies.map((s) => {
    const sim = simulate(s, market, opts);
    return { strategy: s, sim, metrics: computeMetrics(sim, market, s) };
  });
  return { market, results, correlation: results.length > 1 ? correlation(results[0].metrics, results[1].metrics) : null };
}

export { isoDay, tOf };

// ---------------------------------------------------------------- stratégie depuis la cible

// Écart de suivi par défaut selon le levier (%/an), d'après les reportings des fonds :
// ETF indiciel classique ~0,2 % ; Amundi MSCI USA Daily 2x ~0,4-0,6 % par an sur 2016-2025
// face à MSCI USA Leveraged 2x Daily ; levier x3 : frais ~0,75 % + spread, estimé à 1 %.
export const LEVERAGE_DEFAULTS = { 1: { td: 0.2 }, 2: { td: 0.5 }, 3: { td: 1 } };

/**
 * Retard annuel d'une ligne en %/an : `td` (écart de suivi), ou pour un réglage enregistré avant
 * son introduction, frais courants + surcoût du levier (l'ancien bruit de suivi est ignoré).
 */
export function lineDrag(l) {
  if (l?.td !== undefined && l.td !== null && l.td !== '' && Number.isFinite(Number(l.td))) return Number(l.td);
  return (Number(l?.ter) || 0) + (Number(l?.extraCost) || 0);
}

/** Ramène une ligne enregistrée à l'ancien format (ter, extraCost, te) au format td. */
export function migrateLine(l) {
  if (!l || typeof l !== 'object') return l;
  const { ter, extraCost, te, ...rest } = l;
  return ter === undefined && extraCost === undefined && te === undefined ? l : { ...rest, td: lineDrag(l) };
}
// Indices du catalogue sans série quotidienne : indice le plus proche.
const INDEX_ALIASES = { msci_usa_quality_ats: 'msci_usa', msci_world_small_cap: 'msci_world' };

/**
 * Stratégie « Ma cible » : une ligne par poche actions de la cible (pourcentage > 0), sur l'indice
 * et le levier définis sur la poche (ou, à défaut, ceux de sa plus grosse position), fourchette =
 * écart le plus large entre la cible et ses seuils d'alerte. Une poche sans indice disponible
 * (fonds actif…) prend l'indice le plus proche (MSCI Europe pour un fonds européen, MSCI ACWI
 * sinon) et le signale dans `substitutes`.
 * targets, positions : données du patrimoine ; available : ids des séries du backtest ;
 * measuredTd : { 'indice|levier': écart de suivi mesuré en %/an } (réglage backtestTd du profil).
 */
export function strategyFromTargets(targets, positions, available, { name = 'Ma cible', measuredTd = {} } = {}) {
  const ids = new Set(available);
  const value = (p) => Math.max(0, Number(p.quantity) * Number(p.price) || Number(p.value) || 0);
  const lines = [];
  const substitutes = [];
  for (const t of targets || []) {
    if (t.kind !== 'pocket' || !(Number(t.pct) > 0)) continue;
    const members = (positions || []).filter((p) => (p.pocket || 'Autre') === t.name).sort((a, b) => value(b) - value(a));
    const main = members.find((p) => p.indexKey) || members[0] || {};
    const rawKey = t.indexKey || main.indexKey;
    const key = INDEX_ALIASES[rawKey] || rawKey;
    let index = ids.has(key) ? key : null;
    if (!index) {
      const text = `${t.name} ${main.label || ''} ${rawKey || ''}`.toLowerCase();
      index = /europe|euro|indépendance|independance/.test(text) && ids.has('msci_europe') ? 'msci_europe' : ids.has('msci_acwi') ? 'msci_acwi' : [...ids][0];
      substitutes.push({ pocket: t.name, index });
    }
    const rawLev = Number(t.leverage) > 0 ? Number(t.leverage) : Number(main.leverage);
    const leverage = [1, 2, 3].includes(rawLev) ? rawLev : 1;
    const pct = Number(t.pct);
    const lo = Number.isFinite(Number(t.min)) && t.min !== null && t.min !== '' ? pct - Number(t.min) : 0;
    const hi = Number.isFinite(Number(t.max)) && t.max !== null && t.max !== '' ? Number(t.max) - pct : 0;
    // Écart de suivi mesuré sur la fiche de l'indice (« Utiliser dans le backtest »), sinon valeur par défaut du levier.
    const raw = index === key ? measuredTd?.[`${index}|${leverage}`] : null;
    const measured = raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
    lines.push({ index, leverage, weight: pct, band: Math.max(0, lo, hi), pocket: t.name, ...LEVERAGE_DEFAULTS[leverage], ...(measured !== null && { td: measured, measured: true }) });
  }
  return { strategy: { name, lines, dca: 'laggard', rebalance: { band: lines.some((l) => l.band > 0), minGapMonths: 3, calendar: 'none' } }, substitutes };
}
