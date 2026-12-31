// Journal des mouvements du suivi de patrimoine : PRU, performance (TWR, TRI) et
// fiscalité estimée en cas de vente. Fonctions pures, utilisées par le serveur
// et par la page (servi tel quel au navigateur).
//
// Un mouvement est rattaché à une position par sa clé « enveloppe | ISIN (ou nom) » :
// les positions sont réenregistrées en bloc (leur identifiant change), la clé reste.

import { bondSleeve, contributionFor, currentMonth, gainShareAt, isLongTerm, monthFrom, monthIndex, parisDate, positionValue, taxGroup, ui } from './patrimoine-model.js';

export const MOVEMENT_TYPES = {
  reprise: { label: 'Position de départ', help: 'Quantité et PRU déjà détenus à une date (reprise de l’existant). Montant = valeur de marché ce jour-là, facultatif.' },
  achat: { label: 'Achat', help: 'Quantité × prix + frais.' },
  vente: { label: 'Vente', help: 'Quantité × prix − frais.' },
  dividende: { label: 'Dividende / coupon', help: 'Montant versé (sort de la ligne).' },
  reinvesti: { label: 'Dividende réinvesti', help: 'Dividende ou loyer réinvesti en parts : quantité × prix. Pas d’argent nouveau, la performance le compte comme un gain. Récompense de staking : prix 0.' },
  impot: { label: 'Impôt payé', help: 'Impôt payé de votre poche pour cette ligne (loyers de SCPI…) : compté comme un apport, la performance devient nette d’impôt.' },
  versement: { label: 'Versement', help: 'Argent versé sur l’enveloppe (ou sur un support sans cours, comme un fonds euros).' },
  retrait: { label: 'Retrait', help: 'Argent retiré de l’enveloppe (ou d’un support sans cours).' },
  frais: { label: 'Frais de gestion', help: 'Frais prélevés en parts par l’assureur : la quantité baisse sans argent sorti de votre poche, la performance est nette de ces frais. Saisis tout seuls chaque fin de mois quand l’enveloppe a un taux de frais.' },
};

const DAY = 86400000;
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const ts = (date) => Date.parse(`${date}T00:00:00Z`);
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const today = () => parisDate();
export function addYears(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const out = new Date(Date.UTC(y + n, m - 1, d));
  if (out.getUTCMonth() !== m - 1) out.setUTCDate(0); // 29 février
  return out.toISOString().slice(0, 10);
}
const yearsBetween = (a, b) => (ts(b) - ts(a)) / (365.25 * DAY);

/** Clé d'une position ou d'un mouvement : enveloppe + ISIN (à défaut le nom du support). */
export function positionKey(p) {
  return `${norm(p.envelope)}|${norm(p.isin || p.label)}`;
}

/**
 * Reporte sur les positions de la page les seuls champs de cotation d'une réponse de mise à jour
 * des cours (cours, date du cours, symbole trouvé), ligne par ligne. Le reste de la réponse
 * (notes, quantités, commentaires…) peut être plus ancien que la page selon l'ordre d'arrivée des
 * réponses : il n'est jamais repris. Une ligne dont la page a changé le symbole (ou passée en
 * « manuel ») garde ses valeurs. La révision des positions n'est reprise que si la page et la
 * réponse ne diffèrent que par ces champs.
 */
export function mergeRefreshedPrices(data, fresh) {
  if (data.pricesAt && fresh?.pricesAt && fresh.pricesAt < data.pricesAt) return data;
  const sym = (v) => String(v ?? '').trim().toLowerCase();
  const byKey = new Map((fresh?.positions || []).map((p) => [positionKey(p), p]));
  for (const p of data.positions || []) {
    const f = byKey.get(positionKey(p));
    if (!f || !(f.price > 0) || sym(p.quoteSymbol) === 'manuel') continue;
    if (sym(p.quoteSymbol) && sym(p.quoteSymbol) !== sym(f.quoteSymbol)) continue;
    if (p.priceDate && f.priceDate && f.priceDate < p.priceDate) continue;
    p.price = f.price;
    p.priceDate = f.priceDate;
    if (!p.quoteSymbol && f.quoteSymbol) p.quoteSymbol = f.quoteSymbol;
  }
  if (fresh?.pricesAt) data.pricesAt = fresh.pricesAt;
  if (fresh?.indexQuotes) data.indexQuotes = fresh.indexQuotes;
  const strip = (list) => JSON.stringify((list || []).map(({ id: _id, price: _p, priceDate: _d, ...rest }) => Object.keys(rest).sort().map((k) => [k, rest[k] ?? null])));
  if (data.revisions && fresh?.revisions?.positions && strip(data.positions) === strip(fresh.positions)) data.revisions.positions = fresh.revisions.positions;
  return data;
}

/** Montant brut d'un mouvement (quantité × prix, sinon le montant saisi). */
export function grossAmount(m) {
  const q = num(m.quantity);
  const price = num(m.price);
  if (m.type === 'reprise') return num(m.amount) ?? (q !== null && price !== null ? q * price : 0);
  if (q !== null && price !== null) return q * price;
  return num(m.amount) ?? 0;
}

/** Prix unitaire de marché connu grâce au mouvement (pour la valorisation à cette date), ou null. */
export function marketPrice(m) {
  const q = num(m.quantity);
  if (m.type === 'reprise') return q > 0 && num(m.amount) > 0 ? num(m.amount) / q : num(m.price);
  if (m.type !== 'achat' && m.type !== 'vente' && m.type !== 'reinvesti' && m.type !== 'frais') return null;
  if (num(m.price) > 0) return num(m.price);
  return q > 0 && num(m.amount) > 0 ? num(m.amount) / q : null;
}

/**
 * Flux d'argent entrant dans une ligne (positif) ou en sortant (négatif), frais compris :
 * la performance est nette des frais de courtage.
 */
export function movementFlow(m) {
  const fees = num(m.fees) ?? 0;
  switch (m.type) {
    case 'reprise':
      return grossAmount(m);
    case 'achat':
      return grossAmount(m) + fees;
    case 'vente':
      return -(grossAmount(m) - fees);
    case 'dividende':
      return -(num(m.amount) ?? 0);
    case 'impot':
      return num(m.amount) ?? 0;
    case 'versement':
      return m.label ? num(m.amount) ?? 0 : 0;
    case 'retrait':
      return m.label ? -(num(m.amount) ?? 0) : 0;
    default:
      return 0;
  }
}

/** Dividende versé (sorti de la ligne) : revenu compté dans le TWR, pas une baisse de la valeur des parts. */
const dividendIncome = (m) => (m.type === 'dividende' ? num(m.amount) ?? 0 : 0);

const sortMovements = (ms) => [...ms].sort((a, b) => a.date.localeCompare(b.date) || (a.type === 'reprise' ? -1 : 0) - (b.type === 'reprise' ? -1 : 0) || (a.id ?? 0) - (b.id ?? 0));

/**
 * Vente crypto marquée « échange » : passage en stablecoin ou dans une autre crypto, sans retour en
 * euros. Ce n'est pas une cession imposable (CGI, art. 150 VH bis) : le gain est reporté.
 */
export const isSwap = (m) => m?.type === 'vente' && !!m.swap;

/** Mouvement d'une crypto : classe de sa ligne dans Positions, à défaut type de son enveloppe. */
export function isCryptoLine(m, { positions = [], accounts = [] } = {}) {
  const p = positions.find((x) => positionKey(x) === positionKey(m));
  if (p) return p.assetClass === 'Crypto';
  const env = norm(m.envelope);
  const kind = accounts.find((a) => norm(a.name) === env)?.kind;
  return (kind || guessKind(m.envelope, positions.filter((x) => norm(x.envelope) === env))) === 'Crypto';
}

/** Cette vente peut-elle être marquée « échange » ? Seulement pour une crypto. */
export const canSwap = (m, context) => m?.type === 'vente' && !!m.label && isCryptoLine(m, context);

/** Écart admis entre ce qui est vendu et ce qui est acheté dans un échange (frais, cours relevés à des heures différentes). */
const SWAP_GAP = 0.02;
/** À écart voisin, le lien le plus simple l'emporte ; deux liens plus proches que SWAP_TIE sont à égalité. */
const SWAP_SIZE_COST = 0.003;
const SWAP_TIE = 0.002;

/** Sous-ensembles non vides d'une liste, de `max` éléments au plus. */
function subsets(list, max) {
  let out = [[]];
  for (const x of list) out = out.concat(out.filter((s) => s.length < max).map((s) => [...s, x]));
  return out.slice(1);
}

/**
 * Contreparties des échanges crypto. Le journal garde une vente et un ou plusieurs achats séparés, sans
 * lien entre eux : on relie les ventes marquées « échange » aux achats d'autres cryptos du même jour dont
 * le total est le même, à SWAP_GAP près. Un cas ambigu (deux achats possibles) reste sans lien.
 * Sert seulement à l'affichage : aucun calcul n'en dépend.
 * Renvoie Map indice du mouvement → { sold: [indices des ventes], bought: [indices des achats] }.
 */
export function swapLinks(movements, context) {
  const links = new Map();
  const days = new Map();
  movements.forEach((m, i) => {
    if (isSwap(m) && m.label && grossAmount(m) > 0) days.set(m.date, [...(days.get(m.date) || []), i]);
  });
  const name = (i) => norm(movements[i].label);
  const names = (g) => [...g.sold, 0, ...g.bought].map((i, k) => (k === g.sold.length ? '>' : name(i))).join('|');
  const sum = (list) => list.reduce((s, i) => s + Math.abs(movementFlow(movements[i])), 0);
  for (const [date, sales] of days) {
    const buys = [];
    movements.forEach((m, i) => {
      if (m.type === 'achat' && m.date === date && m.label && grossAmount(m) > 0 && isCryptoLine(m, context)) buys.push(i);
    });
    // Journée hors norme : trop de combinaisons pour deviner.
    if (!buys.length || sales.length > 8 || buys.length > 12) continue;
    const boughtSets = subsets(buys, 4);
    let groups = [];
    for (const sold of subsets(sales, 4)) {
      const out = sum(sold);
      const from = new Set(sold.map(name));
      for (const bought of boughtSets) {
        if (sold.length > 2 && bought.length > 1) continue;
        if (bought.length > 2 && sold.length > 1) continue;
        const gap = Math.abs(sum(bought) - out) / out;
        if (gap > SWAP_GAP || bought.some((i) => from.has(name(i)))) continue;
        groups.push({ sold, bought, score: gap + SWAP_SIZE_COST * (sold.length + bought.length - 2) });
      }
    }
    groups.sort((a, b) => a.score - b.score);
    const overlap = (a, b) => a.sold.some((i) => b.sold.includes(i)) || a.bought.some((i) => b.bought.includes(i));
    while (groups.length) {
      const [best] = groups;
      const size = best.sold.length + best.bought.length;
      const tied = groups.filter((g) => g.sold.length + g.bought.length === size && g.score - best.score < SWAP_TIE);
      // Liens à égalité qui se disputent un même mouvement, de proche en proche.
      const rivals = [best];
      for (const r of rivals) for (const g of tied) if (!rivals.includes(g) && overlap(g, r) && names(g) !== names(r)) rivals.push(g);
      if (rivals.length > 1) {
        groups = groups.filter((g) => !rivals.includes(g));
        continue;
      }
      const link = { sold: best.sold, bought: best.bought };
      for (const i of [...best.sold, ...best.bought]) links.set(i, link);
      groups = groups.filter((g) => !overlap(g, best));
    }
  }
  return links;
}

/**
 * Situation de chaque ligne d'après le journal (prix moyen pondéré, méthode française).
 * Renvoie Map clé → { key, envelope, label, isin, quantity, cost, pru, realized, deferred, recaptured,
 *   dividends, invested, withdrawn, first, last, lots: [{ date, quantity }], count }.
 * realized : gain des ventes par rapport au PRU ; deferred : gain des échanges crypto, non imposable
 * (voir isSwap) ; recaptured : gains d'échange reportés que les vraies ventes de la ligne rendent
 * imposables. Gain imposable des ventes = realized + recaptured.
 * context : { positions, accounts }, pour reconnaître les cryptos (à défaut, d'après le nom de l'enveloppe).
 */
export function ledger(movements, context) {
  return replay(movements, context).lines;
}

/**
 * Gains d'échange encore reportés, par enveloppe : Map enveloppe normalisée → euros (négatif pour une
 * perte). La crypto reçue entre au journal à sa valeur du jour, plus haute que l'argent vraiment
 * dépensé : l'écart est à ôter de la base imposable. Le report est suivi sur l'ensemble des cryptos,
 * comme la règle fiscale (portefeuille global) : la crypto reçue peut être dans une autre enveloppe.
 * Il est réparti entre les enveloppes selon le coût des cryptos qu'elles détiennent.
 */
export function deferredGains(movements, context) {
  const { lines, pool } = replay(movements, context);
  const out = new Map();
  if (!(pool.cost > 1e-6)) return out;
  for (const l of lines.values()) {
    if (!pool.keys.has(l.key) || !(l.cost > 0)) continue;
    const env = norm(l.envelope);
    out.set(env, (out.get(env) ?? 0) + (pool.deferred * l.cost) / pool.cost);
  }
  return out;
}

function replay(movements, context) {
  const out = new Map();
  // Ensemble des cryptos, toutes enveloppes confondues : lignes, coût détenu et gains d'échange reportés.
  const pool = { keys: new Set((movements || []).filter(isSwap).map(positionKey)), cost: 0, deferred: 0 };
  for (const m of sortMovements(movements || [])) {
    if (!m.label && (m.type === 'versement' || m.type === 'retrait')) continue;
    const key = positionKey(m);
    if (!out.has(key)) {
      if (isCryptoLine(m, context)) pool.keys.add(key);
      out.set(key, { key, envelope: m.envelope, label: m.label, isin: m.isin, quantity: 0, cost: 0, pru: null, realized: 0, deferred: 0, recaptured: 0, dividends: 0, invested: 0, withdrawn: 0, first: m.date, last: m.date, lots: [], count: 0 });
    }
    const l = out.get(key);
    const costBefore = l.cost;
    l.count++;
    l.last = m.date;
    const q = num(m.quantity) ?? 0;
    const flow = movementFlow(m);
    if (flow > 0) l.invested += flow;
    else l.withdrawn -= flow;
    if (m.type === 'reprise' && !q) {
      // Support sans cours (fonds euros, PEE…) : la valeur du jour sert de coût de départ.
      l.cost += flow;
      l.lots.push({ date: m.date, quantity: flow, reprise: true });
    } else if (m.type === 'reprise' || m.type === 'achat' || m.type === 'reinvesti') {
      // Dividende réinvesti : des parts en plus, au prix de réinvestissement, sans argent nouveau.
      const cost = m.type === 'reprise' ? q * (num(m.price) ?? marketPrice(m) ?? 0) : m.type === 'reinvesti' ? grossAmount(m) : flow;
      if (m.type === 'reinvesti') l.dividends += grossAmount(m);
      l.cost += cost;
      l.quantity += q;
      if (q > 0) l.lots.push({ date: m.date, quantity: q, reprise: m.type === 'reprise' });
    } else if (m.type === 'vente') {
      const sold = Math.min(q, l.quantity);
      const pru = l.quantity > 0 ? l.cost / l.quantity : 0;
      const gain = -flow - sold * pru;
      if (isSwap(m)) {
        l.deferred += gain;
        pool.deferred += gain;
      } else {
        l.realized += gain;
        if (pool.keys.has(key)) {
          // Sortie en euros : la part du report qui correspond au coût vendu devient imposable.
          const left = pool.cost - sold * pru;
          const released = left > 1e-6 ? pool.deferred * (1 - left / pool.cost) : pool.deferred;
          l.recaptured += released;
          pool.deferred -= released;
        }
      }
      l.cost -= sold * pru;
      l.quantity -= sold;
      let rest = sold;
      while (rest > 1e-12 && l.lots.length) {
        const lot = l.lots[0];
        const used = Math.min(rest, lot.quantity);
        lot.quantity -= used;
        rest -= used;
        if (lot.quantity <= 1e-12) l.lots.shift();
      }
      if (l.quantity < 1e-9) {
        l.quantity = 0;
        l.cost = 0;
      }
    } else if (m.type === 'frais') {
      // Frais prélevés en parts : moins de parts pour le même coût (le PRU monte d'autant).
      const taken = Math.min(q, l.quantity);
      l.quantity -= taken;
      let rest = taken;
      while (rest > 1e-12 && l.lots.length) {
        const lot = l.lots.at(-1);
        const used = Math.min(rest, lot.quantity);
        lot.quantity -= used;
        rest -= used;
        if (lot.quantity <= 1e-12) l.lots.pop();
      }
      if (l.quantity < 1e-9) {
        l.quantity = 0;
        l.cost = 0;
      }
    } else if (m.type === 'dividende') {
      l.dividends += num(m.amount) ?? 0;
    } else if (m.type === 'versement') {
      l.cost += num(m.amount) ?? 0;
      l.lots.push({ date: m.date, quantity: num(m.amount) ?? 0 });
    } else if (m.type === 'retrait') {
      l.cost = Math.max(0, l.cost - (num(m.amount) ?? 0));
    }
    l.pru = l.quantity > 0 ? l.cost / l.quantity : null;
    if (pool.keys.has(key)) pool.cost += l.cost - costBefore;
  }
  return { lines: out, pool };
}

/**
 * Positions de départ pour démarrer le journal sans l'historique des transactions :
 * une « reprise » datée du jour par position qui n'a encore aucun mouvement, au cours
 * du jour (PRU par défaut = cours du jour, à corriger avec celui du courtier).
 * Les livrets et comptes courants sont laissés de côté.
 */
export function startingMovements(positions, movements, date = today()) {
  const tracked = new Set((movements || []).filter((m) => m.label).map(positionKey));
  const out = [];
  for (const p of positions || []) {
    const value = positionValue(p);
    if (!(value > 0) || tracked.has(positionKey(p))) continue;
    const kind = guessKind(p.envelope, (positions || []).filter((x) => x.envelope === p.envelope));
    if (kind === 'Livret' || kind === 'Compte') continue;
    const q = num(p.quantity);
    const price = num(p.price);
    const priced = q > 0 && price > 0;
    out.push({
      date, type: 'reprise', envelope: p.envelope || 'Sans enveloppe', label: p.label, isin: p.isin || null,
      quantity: priced ? q : null, price: priced ? price : null, amount: Math.round(value * 100) / 100, fees: null,
      note: 'Position au démarrage du journal',
    });
    tracked.add(positionKey(p));
  }
  return out;
}

/** Ligne du journal correspondant à une position (ou undefined). */
export const ledgerFor = (book, p) => book.get(positionKey(p));

/** Coût de revient d'une position : quantité actuelle × PRU, sinon coût net du journal (support sans cours). */
export function costBasis(line, p) {
  if (!line) return null;
  if (line.pru !== null && num(p.quantity) !== null) return num(p.quantity) * line.pru;
  return line.cost;
}

/** Versements nets sur chaque enveloppe : { [enveloppe]: { paid, withdrawn, first } } (versements et retraits seulement). */
export function contributionsByEnvelope(movements) {
  const out = {};
  for (const m of movements || []) {
    if (m.type !== 'versement' && m.type !== 'retrait') continue;
    const e = (out[m.envelope || ''] ||= { paid: 0, withdrawn: 0, first: m.date });
    if (m.type === 'versement') e.paid += num(m.amount) ?? 0;
    else e.withdrawn += num(m.amount) ?? 0;
    if (m.date < e.first) e.first = m.date;
  }
  return out;
}

// ------------------------------------------------------------------ performance

/** Durée minimale de détention effective (en jours) pour annualiser un TRI sans extrapoler le bruit. */
export const MIN_IRR_DAYS = 90;

/** Durée effective (en jours) entre le premier et le dernier flux non nul. */
function cashflowSpanDays(cashflows) {
  const flows = (cashflows || []).filter((f) => Math.abs(f.amount) > 1e-9);
  if (flows.length < 2) return 0;
  const times = flows.map((f) => ts(f.date));
  return Math.max(0, (Math.max(...times) - Math.min(...times)) / DAY);
}

/** TRI (taux annuel, en %) de flux [{ date, amount }] du point de vue de l'investisseur (versé < 0, reçu > 0). */
export function xirr(cashflows) {
  const flows = cashflows.filter((f) => Math.abs(f.amount) > 1e-9);
  if (flows.length < 2 || !flows.some((f) => f.amount > 0) || !flows.some((f) => f.amount < 0)) return null;
  const t0 = Math.min(...flows.map((f) => ts(f.date)));
  const span = (Math.max(...flows.map((f) => ts(f.date))) - t0) / (365 * DAY);
  if (span < 1 / 365) return null;
  const npv = (r) => flows.reduce((s, f) => s + f.amount / (1 + r) ** ((ts(f.date) - t0) / (365 * DAY)), 0);
  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  const fhi = npv(hi);
  if (!Number.isFinite(flo) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-7 || hi - lo < 1e-10) return mid * 100;
    if (fm * flo < 0) hi = mid;
    else {
      lo = mid;
      flo = fm;
    }
  }
  return ((lo + hi) / 2) * 100;
}

/**
 * Série de cours d'une ligne : cours enregistrés (historique, mouvements) puis
 * interpolation géométrique entre deux cours connus ; avant le premier ou après
 * le dernier, le plus proche.
 */
export function priceSeries(points) {
  const map = new Map();
  for (const p of points) if (p.price > 0 && p.date) map.set(p.date, p.price);
  const list = [...map].sort((a, b) => a[0].localeCompare(b[0]));
  const at = (date) => {
    if (!list.length) return null;
    if (map.has(date)) return map.get(date);
    if (date <= list[0][0]) return list[0][1];
    if (date >= list.at(-1)[0]) return list.at(-1)[1];
    let lo = 0;
    let hi = list.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (list[mid][0] <= date) lo = mid;
      else hi = mid;
    }
    const [da, pa] = list[lo];
    const [db, pb] = list[hi];
    const w = (ts(date) - ts(da)) / (ts(db) - ts(da));
    return pa * (pb / pa) ** w;
  };
  /**
   * Dernière clôture connue à une date (cours enregistré ce jour-là ou avant, à 7 jours près),
   * sinon le cours interpolé. Sert au départ d'une période : un jour sans cotation (week-end,
   * jour férié de la bourse) vaut la clôture précédente, pas un cours glissé vers le suivant.
   */
  at.close = (date) => at(at.closeDate(date));
  /** Date du cours retenu par close(date) : la clôture précédente, ou la date demandée si le cours est interpolé. */
  at.closeDate = (date) => {
    if (!list.length || date < list[0][0]) return date;
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (list[mid][0] <= date) lo = mid;
      else hi = mid - 1;
    }
    return (ts(date) - ts(list[lo][0])) / 86_400_000 <= 7 ? list[lo][0] : date;
  };
  /** Date du dernier cours connu, ou null. */
  at.lastDate = list.length ? list.at(-1)[0] : null;
  return at;
}

/**
 * Historique enregistré remis à l'échelle des cours réellement payés. Une source d'historique peut
 * donner une autre échelle que le courtier : cotation dans une autre devise, autre part du fonds,
 * division ou regroupement de parts survenu depuis (cours passés ajustés). Mélangé tel quel aux
 * cours des mouvements, il creuse un faux trou dans la courbe entre deux mouvements.
 * Si tous les mouvements disent le même écart d'échelle (au moins ×1,5 ou ÷1,5, cohérents entre
 * eux à 15 % près), l'historique est multiplié par cet écart ; sinon il est gardé tel quel.
 */
export function alignHistory(stored, traded) {
  if (!stored.length || !traded.length) return stored;
  // Dates converties une fois, puis recherche dichotomique du cours le plus proche (à 5 jours
  // près) : l'historique quotidien compte des milliers de points par ligne.
  const sorted = stored.filter((p) => p.price > 0 && p.date).map((p) => ({ t: ts(p.date), price: p.price })).sort((a, b) => a.t - b.t);
  const near = (date) => {
    const t = ts(date);
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    let best = null;
    for (const p of [sorted[lo - 1], sorted[lo]]) {
      if (!p) continue;
      const gap = Math.abs(p.t - t) / DAY;
      if (gap <= 5 && (!best || gap < best.gap)) best = { gap, price: p.price };
    }
    return best?.price ?? null;
  };
  const ratios = traded.map((t) => {
    const h = near(t.date);
    return h ? t.price / h : null;
  }).filter((r) => r > 0).sort((a, b) => a - b);
  if (!ratios.length) return stored;
  const r = ratios[Math.floor(ratios.length / 2)];
  if (r < 1.5 && r > 1 / 1.5) return stored;
  if (ratios.some((x) => Math.abs(x / r - 1) > 0.15)) return stored;
  return stored.map((p) => ({ ...p, price: p.price * r }));
}

/**
 * Cours enregistrés groupés par ligne : Map(clé → [{ date, price }]). Une page qui calcule
 * beaucoup de performances le fait une fois et passe la Map à performance() à la place du tableau.
 */
export function priceIndex(prices) {
  const out = new Map();
  for (const x of prices || []) {
    if (!out.has(x.key)) out.set(x.key, []);
    out.get(x.key).push(x.source === PRICE_CHANGE_SOURCE ? { date: x.date, price: x.price, source: x.source, buy: x.buy ?? null } : { date: x.date, price: x.price });
  }
  return out;
}

/**
 * Reporte dans des cours déjà groupés (priceIndex) le dernier cours connu des indices de
 * comparaison, reçu avec les positions (data.indexQuotes) : l'indice avance pendant la séance en
 * même temps que les lignes, sans relire tout l'historique. Un cours plus ancien que le dernier
 * enregistré, ou un indice sans historique, est laissé de côté.
 */
export function mergeIndexQuotes(index, quotes) {
  for (const q of quotes || []) {
    const points = index.get(q.key);
    const last = points?.at(-1);
    if (!last || !(q.price > 0) || q.date < last.date || (q.date === last.date && q.price === last.price)) continue;
    index.set(q.key, [...(q.date === last.date ? points.slice(0, -1) : points), { date: q.date, price: q.price }]);
  }
  return index;
}

/**
 * Changements de prix de part saisis (SCPI…) : cours enregistrés avec cette source, un par date
 * d'effet. Jamais écrasés par les cours du jour enregistrés chaque soir.
 */
export const PRICE_CHANGE_SOURCE = 'saisi';

/**
 * Changements de prix d'une ligne, du plus ancien au plus récent : [{ date, price, buy }].
 * price : prix de retrait (valeur des parts détenues) ; buy : prix de souscription ou null.
 */
export function priceChanges(prices, key) {
  const list = prices instanceof Map ? prices.get(key) || [] : (prices || []).filter((x) => x.key === key);
  return list.filter((x) => x.source === PRICE_CHANGE_SOURCE).map((x) => ({ date: x.date, price: x.price, buy: x.buy ?? null })).sort((a, b) => a.date.localeCompare(b.date));
}

/** Prix de souscription en vigueur à une date (dernier changement saisi qui en a un), ou null. */
export function buyPriceAt(changes, date) {
  const c = (changes || []).filter((x) => x.buy > 0 && x.date <= date).at(-1);
  return c ? c.buy : null;
}

/** Prix en escalier : le dernier prix connu à cette date (avant le premier : le premier). */
export function stepSeries(points) {
  const list = [...new Map(points.filter((p) => p.price > 0 && p.date).map((p) => [p.date, p.price]))].sort((a, b) => a[0].localeCompare(b[0]));
  return (date) => {
    if (!list.length) return null;
    let lo = 0;
    let hi = list.length - 1;
    if (date < list[0][0]) return list[0][1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (list[mid][0] <= date) lo = mid;
      else hi = mid - 1;
    }
    return list[lo][1];
  };
}

/**
 * Indices de comparaison des fonds actions : ETF capitalisants en euros (Xetra), dividendes
 * réinvestis et frais de l'ETF déduits, donc une performance nette atteignable.
 * Cours stockés avec les cours historiques sous la clé `indice|<id>`.
 */
export const BENCHMARKS = {
  'msci-world': { label: 'MSCI World', symbol: 'EUNL.DE', etf: 'iShares Core MSCI World UCITS ETF (Acc)' },
  sp500: { label: 'S&P 500', symbol: 'SXR8.DE', etf: 'iShares Core S&P 500 UCITS ETF (Acc)' },
  nasdaq100: { label: 'Nasdaq-100', symbol: 'SXRV.DE', etf: 'iShares Nasdaq 100 UCITS ETF (Acc)' },
  // Chez Yahoo, l'historique d'Amundi Core Stoxx Europe 600 (MEUD.PA, relancé sous ce nom) ne
  // remonte qu'à 2024 : trop court pour les lignes plus anciennes, l'indice n'était alors jamais
  // comparé. Xtrackers 1C (XSX6.DE) est capitalisant en euros sur Xetra, historique depuis 2009.
  // Cours rangés sous une clé à part, sans mélange avec les anciens cours de MEUD.PA.
  stoxx600: { label: 'Stoxx Europe 600', symbol: 'XSX6.DE', etf: 'Xtrackers Stoxx Europe 600 UCITS ETF 1C', store: 'stoxx600-xsx6' },
};
export const benchmarkKey = (id) => `indice|${BENCHMARKS[id]?.store || id}`;

/** Indice de comparaison des cryptos : le Bitcoin en euros. Clé `indice|bitcoin`. */
export const CRYPTO_BENCHMARK = { id: 'bitcoin', label: 'Bitcoin', symbol: 'BTC-EUR' };

/**
 * Indices de comparaison des fonds obligataires, choisis d'office selon la poche de la ligne
 * (comme le Bitcoin pour les cryptos) : ETF capitalisants en euros, coupons réinvestis et frais
 * déduits. Court terme : emprunts d'État de la zone euro à 1-3 ans ; long terme : emprunts
 * d'État de la zone euro toutes maturités. `symbols` : essayés dans l'ordre (Yahoo, puis justETF
 * par l'ISIN si Yahoo ne répond pas).
 */
export const BOND_BENCHMARKS = {
  'Court terme': { id: 'oblig-court', label: 'Obligations € 1-3 ans', symbol: 'DBXP.DE', symbols: ['DBXP.DE', 'justetf:LU0290356871'], etf: 'Xtrackers II Eurozone Government Bond 1-3 UCITS ETF 1C' },
  'Long terme': { id: 'oblig-long', label: 'Obligations € toutes maturités', symbol: 'DBXN.DE', symbols: ['DBXN.DE', 'justetf:LU0290355717'], etf: 'Xtrackers II Eurozone Government Bond UCITS ETF 1C' },
};

/** « au MSCI World », « aux obligations € 1-3 ans » ; « dans le MSCI World », « dans les obligations… ». */
export const benchAu = (label) => (/^Obligations/.test(label) ? `aux o${label.slice(1)}` : `au ${label}`);
export const benchDans = (label) => (/^Obligations/.test(label) ? `dans les o${label.slice(1)}` : `dans le ${label}`);

/** Indices à télécharger chaque jour : [[id, { label, symbol, symbols? }]]. */
export const ALL_BENCHMARKS = () => [
  ...Object.entries(BENCHMARKS),
  [CRYPTO_BENCHMARK.id, CRYPTO_BENCHMARK],
  ...Object.values(BOND_BENCHMARKS).map((b) => [b.id, b]),
];

/**
 * Ligne d'actions (comparée à l'indice) : classe « Actions » de la position. Ligne entièrement
 * vendue (plus de position) : classe d'une position de même ISIN, sinon nom d'un support non
 * actions (fonds euros, monétaire, obligations, SCPI…), sinon classe dominante (en valeur) des
 * positions de la même enveloppe (PEA, compte-titres → actions ; Ledger → crypto), sinon nom de l'enveloppe.
 */
const NOT_EQUITY_RE = /fonds? (en )?euros?|eurolife|mon[ée]taire|money market|\b(e|€)str\b|tr[ée]sorerie|\boblig|\bbonds?\b|cr[ée]dit|scpi|visio|sofidynamic|immobili|livret/i;

const BOND_RE = /\boblig|\bbonds?\b|\bgovt\b|\baggregate\b/i;

/** Classe d'actifs d'une ligne (« Actions », « Crypto »…), y compris une ligne entièrement vendue (voir isEquityKey). */
export function keyAssetClass(positions, key, label = '') {
  const ps = positions || [];
  const p = ps.find((x) => positionKey(x) === key);
  if (p) return p.assetClass || null;
  const [envelope, id] = key.split('|');
  const same = ps.find((x) => x.isin && x.isin.toLowerCase() === id);
  if (same) return same.assetClass || null;
  // SCPI vendue : son nom le dit (« SCPI … »).
  if (/\bscpi\b/i.test(label || '') || /\bscpi\b/i.test(id)) return 'SCPI';
  // Fonds obligataire vendu : son nom le dit (« … Obligations … », « … Bond … »).
  if (BOND_RE.test(label || '') || BOND_RE.test(id)) return 'Obligations';
  // Nom qui trahit un support non actions (fonds euros, monétaire, obligations, SCPI…).
  if (NOT_EQUITY_RE.test(id) || NOT_EQUITY_RE.test(label || '')) return null;
  const byClass = {};
  for (const x of ps) if (norm(x.envelope) === envelope) byClass[x.assetClass] = (byClass[x.assetClass] || 0) + positionValue(x);
  const top = Object.entries(byClass).sort((a, b) => b[1] - a[1])[0];
  // Enveloppe vidée (plus aucune position) : son nom suffit pour un compte-titres ou un PEA.
  if (top) return top[0] || null;
  const kind = guessKind(envelope);
  if (kind === 'PEA' || kind === 'PEA-PME' || /\bcto\b|compte[\s-]titres/.test(envelope)) return 'Actions';
  return kind === 'Crypto' ? 'Crypto' : null;
}

export function isEquityKey(positions, key, label = '') {
  return keyAssetClass(positions, key, label) === 'Actions';
}

/** Ligne de crypto (comparée au Bitcoin). */
export function isCryptoKey(positions, key, label = '') {
  return keyAssetClass(positions, key, label) === 'Crypto';
}

/**
 * Ligne de SCPI : pas d'indice de comparaison, mais une courbe (prix de part saisi à la main,
 * loyers réinvestis en parts comptés comme un gain, pas comme un versement).
 */
export function isScpiKey(positions, key, label = '') {
  return keyAssetClass(positions, key, label) === 'SCPI';
}

/** Ligne d'un fonds obligataire (comparée à l'indice de sa poche, court ou long terme). */
export function isBondKey(positions, key, label = '') {
  return keyAssetClass(positions, key, label) === 'Obligations';
}

/**
 * Indice d'un fonds obligataire : « Court terme » ou « Long terme ». D'après la poche de la position
 * (ou d'une position de même ISIN ; moyen terme comparé à l'indice long terme), sinon d'après le nom
 * (« court terme », « 1-3 ans »…), sinon long terme.
 */
export function bondSleeveOfKey(positions, key, label = '') {
  const ps = positions || [];
  const id = key.slice(key.indexOf('|') + 1);
  const p = ps.find((x) => positionKey(x) === key) || ps.find((x) => x.isin && x.isin.toLowerCase() === id);
  const s = p ? bondSleeve(p) : null;
  if (s === 'Court terme' || s === 'Long terme') return s;
  if (s === 'Moyen terme') return 'Long terme';
  const name = `${label || ''} ${p?.label || ''} ${id}`;
  return /court|short|ultra|mon[ée]taire|\b0-[1-3]\b|\b1-3\b/i.test(name) ? 'Court terme' : 'Long terme';
}

/** Ordre des classes d'actifs dans les listes de l'onglet Performance. */
export const CLASS_ORDER = ['Actions', 'Crypto', 'SCPI', 'Obligations', 'Immobilier', 'Fonds euros', 'Liquidités', 'Autre'];
const classRank = (c) => {
  const i = CLASS_ORDER.indexOf(c);
  return i < 0 ? CLASS_ORDER.length : i;
};

/**
 * Classe d'un groupe de lignes : celle qui pèse le plus en valeur actuelle, sinon (lignes
 * vendues) la plus fréquente. labels : Map clé → nom (journal), pour les lignes vendues.
 */
export function groupClass(positions, keys, labels = new Map()) {
  const byValue = new Map();
  const byCount = new Map();
  for (const k of keys) {
    const c = keyAssetClass(positions, k, labels.get(k)) || 'Autre';
    const p = (positions || []).find((x) => positionKey(x) === k);
    byValue.set(c, (byValue.get(c) || 0) + (p ? positionValue(p) : 0));
    byCount.set(c, (byCount.get(c) || 0) + 1);
  }
  const best = (m) => [...m].sort((a, b) => b[1] - a[1] || classRank(a[0]) - classRank(b[0]))[0];
  const v = best(byValue);
  return v && v[1] > 0.005 ? v[0] : best(byCount)?.[0] || 'Autre';
}

/**
 * Groupes triés pour l'onglet Performance : par classe (actions, cryptos, SCPI, obligations,
 * puis le reste), puis par valeur actuelle décroissante, puis par nom. Ajoute `assetClass` et `value`.
 */
export function orderGroups(groups, positions, labels = new Map()) {
  const value = (keys) => {
    const set = new Set(keys);
    return (positions || []).reduce((s, p) => s + (set.has(positionKey(p)) ? positionValue(p) : 0), 0);
  };
  return groups
    .map((g) => ({ ...g, assetClass: groupClass(positions, g.keys, labels), value: value(g.keys) }))
    .sort((a, b) => classRank(a.assetClass) - classRank(b.assetClass) || b.value - a.value || a.name.localeCompare(b.name, 'fr'));
}

const shiftDay = (date, delta) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};

const GAIN_MONTHS = { '1m': 1, '3m': 3, '6m': 6, '1y': 12, '3y': 36, '5y': 60 };

/**
 * Début d'une période de la page Positions (ordinateur et mobile) : 7 jours, année en cours ou
 * mois pleins, ramené à la fin du mois si le jour n'existe pas (31 mars − 1 mois = 28 février).
 * null pour une période inconnue ; « 1 jour » : voir sessionStart.
 */
export function gainStart(period, end = today()) {
  if (period === 'ytd') return periodStart(period, end);
  if (period === '1w' || period === '7d') return shiftDay(end, -7);
  const months = GAIN_MONTHS[period];
  if (!months) return null;
  const [y, m, d] = end.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Jours d'ancienneté au-delà desquels le dernier cours n'est plus « la dernière séance ». */
const SESSION_MAX_AGE = 5;

/**
 * Départ de la période « 1 jour » : la veille de la dernière séance cotée, pas la veille du
 * calendrier. Sinon le gain retombe à 0 dès minuit, tout le week-end et les jours fériés.
 */
export function sessionStart(positions, asOf = today()) {
  const oldest = shiftDay(asOf, -SESSION_MAX_AGE);
  let last = null;
  for (const p of positions || []) {
    if (p.assetClass === 'Crypto' || !(num(p.quantity) > 0) || !p.priceDate) continue;
    if (p.priceDate <= asOf && p.priceDate >= oldest && (!last || p.priceDate > last)) last = p.priceDate;
  }
  return shiftDay(last || asOf, -1);
}

/** Variation sur 24 h (en %) d'une ligne crypto, lue dans le détail « Aujourd'hui » (/today) ; null si absente. */
export const cryptoDayChange = (day, p) => {
  const line = p.assetClass === 'Crypto' ? (day?.lines || []).find((l) => l.crypto && l.name === p.label) : null;
  return Number.isFinite(line?.change) && line.change > -100 ? line.change : null;
};

/**
 * Performance de la dernière séance d'un ensemble de lignes : les supports cotés en bourse
 * partent de la veille de leur dernière séance. Les cryptos, cotées en continu, suivent les
 * 24 dernières heures comme « Aujourd'hui » (day : réponse de /today), sinon partent de la veille.
 * Mêmes arguments que performance() ; renvoie { gain, twr, twrMissing, warnings }.
 */
export function sessionPerformance({ keys, positions, asOf = today(), day = null, ...rest }) {
  const crypto = new Set((positions || []).filter((p) => p.assetClass === 'Crypto').map(positionKey));
  const rolling = (positions || []).filter((p) => keys.includes(positionKey(p)) && positionValue(p) > 0 && cryptoDayChange(day, p) !== null);
  const done = new Set(rolling.map(positionKey));
  const parts = [
    [keys.filter((k) => !crypto.has(k)), sessionStart(positions, asOf)],
    [keys.filter((k) => crypto.has(k) && !done.has(k)), shiftDay(asOf, -1)],
  ].filter(([ks]) => ks.length).map(([ks, from]) => performance({ ...rest, keys: ks, positions, asOf, from }));
  if (rolling.length) {
    const startValue = rolling.reduce((s, p) => s + positionValue(p) / (1 + cryptoDayChange(day, p) / 100), 0);
    const gain = rolling.reduce((s, p) => s + positionValue(p), 0) - startValue;
    parts.push({ gain, startValue, twr: (gain / startValue) * 100, twrMissing: false, warnings: [] });
  }
  if (!parts.length || parts.some((r) => !r)) return null;
  if (parts.length === 1) return parts[0];
  const base = (r) => r.startValue || r.invested || 0;
  const total = parts.reduce((s, r) => s + base(r), 0);
  const known = total > 0 && parts.every((r) => r.twr !== null);
  return {
    gain: parts.reduce((s, r) => s + r.gain, 0),
    twr: known ? parts.reduce((s, r) => s + r.twr * base(r), 0) / total : null,
    twrMissing: parts.some((r) => r.twrMissing),
    warnings: parts.flatMap((r) => r.warnings),
  };
}

export const PERIODS = {
  all: 'Depuis l’origine',
  ytd: 'Année en cours',
  '1y': '12 mois',
  '3y': '3 ans',
  '5y': '5 ans',
};
export function periodStart(period, end = today()) {
  if (period === 'ytd') return `${end.slice(0, 4)}-01-01`;
  const years = { '1y': 1, '3y': 3, '5y': 5 }[period];
  return years ? addYears(end, -years) : null;
}

/**
 * Performance d'un ensemble de lignes.
 * keys : clés des lignes retenues ; positions : positions actuelles (valeur finale) ;
 * movements : journal complet ; prices : [{ key, date, price }] cours enregistrés ;
 * prices peut aussi être une Map issue de priceIndex() ; cache : Map facultative partagée entre
 * plusieurs appels sur les mêmes données (courbes de cours par ligne calculées une seule fois).
 * from : début de période explicite (« AAAA-MM-JJ », prioritaire sur period).
 * Renvoie { start, end, startValue, endValue, invested, withdrawn, gain, capital, moneyPct, twr,
 *   twrYearly, irr, years, episodes, gaps, exited, twrMissing, warnings, lines }.
 *  - TWR : rendement des supports, indépendant du calendrier des versements (chaînage
 *    des sous-périodes entre deux mouvements) ;
 *  - TRI : rendement de votre argent, pondéré par les montants et leurs dates ;
 *  - capital : votre mise, le plus d'argent engagé en même temps. L'argent d'une vente replacé
 *    ensuite n'est compté qu'une fois ; moneyPct : plus-value / mise, toujours du signe de la plus-value ;
 *  - episodes : périodes où l'ensemble des lignes est investi [{ from, to }] ; gaps : périodes sans
 *    rien entre deux ([{ from, to, days }]) ; exited : date de la dernière sortie si tout est vendu.
 *    L'indice n'est compté que pendant ces périodes, et years est leur durée totale.
 */
export function performance({ keys, positions, movements, prices = [], period = 'all', from = null, end = today(), benchmark = null, withCurve = false, cache = null, asOf = today() }) {
  const keySet = new Set(keys);
  const ms = sortMovements((movements || []).filter((m) => m.label && keySet.has(positionKey(m)) && m.date <= end));
  const warnings = [];
  const posByKey = new Map();
  for (const p of positions || []) if (keySet.has(positionKey(p))) posByKey.set(positionKey(p), p);
  if (!ms.length) return null;

  const book = ledger(ms);
  const first = ms[0].date;
  let start = from || periodStart(period, end);
  if (!start || start < first) start = first;
  const fromOrigin = start === first;

  // Mouvements par ligne (dans l'ordre).
  const msByKey = new Map([...keySet].map((k) => [k, []]));
  for (const m of ms) msByKey.get(positionKey(m)).push(m);

  // Ligne dont l'état actuel est postérieur à la fin de la période (mouvement après la fin) :
  // sa valeur finale se reconstruit à cette date (parts du journal × cours connu), jamais avec
  // les parts et le cours d'aujourd'hui.
  const movedAfter = new Set();
  for (const m of movements || []) if (m.label && m.date > end && keySet.has(positionKey(m))) movedAfter.add(positionKey(m));
  // Cours actuel de la position, s'il vaut à la fin de la période : daté au plus tard ce jour-là ;
  // sans date (prix saisi), il ne vaut qu'aujourd'hui (asOf) : jamais pour une clôture passée.
  const currentPriceAt = (p, key, at) => {
    if (!p || !(num(p.price) > 0)) return null;
    if (p.priceDate) return p.priceDate <= at ? { date: p.priceDate, price: num(p.price) } : null;
    return !movedAfter.has(key) && at >= asOf ? { date: asOf, price: num(p.price) } : null;
  };
  // Date du dernier cours enregistré ou payé connu à la fin de la période, par ligne.
  const latestKnown = new Map();
  // Cours par ligne : historique enregistré + cours des mouvements + cours actuel.
  const byKey = prices instanceof Map ? prices : null;
  const series = new Map();
  const quantityKnown = new Map();
  for (const key of keySet) {
    const lineMs = msByKey.get(key);
    const p = posByKey.get(key);
    const cacheKey = `${key}\n${end}\n${asOf}`;
    let s = cache?.get(cacheKey);
    if (!s) {
      // Cours connus à la fin de la période seulement : un cours plus récent ne sert jamais à valoriser une date passée.
      const stored = (byKey ? [...(byKey.get(key) || [])] : prices.filter((x) => x.key === key).map((x) => ({ date: x.date, price: x.price, source: x.source, buy: x.buy }))).filter((x) => x.date <= end);
      // Journal complet de la ligne (pas seulement la période) : mêmes cours quel que soit l'appel.
      const traded = [];
      const feePrices = [];
      for (const m of movements || []) if (m.label && m.date <= end && positionKey(m) === key && marketPrice(m)) (m.type === 'frais' ? feePrices : traded).push({ date: m.date, price: marketPrice(m) });
      const latest = [...stored, ...traded, ...feePrices].reduce((d, x) => (x.price > 0 && (!d || x.date > d) ? x.date : d), null);
      const label = lineMs[0]?.label || p?.label || '';
      if (isScpiKey(positions, key, label)) {
        // SCPI : prix de part en escalier (il change à une date précise, il ne glisse pas).
        // Changements saisis : ils font foi à partir du premier ; avant, cours des mouvements.
        // Parts détenues valorisées au prix de retrait ; achats au prix payé (souscription) :
        // juste après un achat, la performance est négative des frais de souscription.
        let pts = [...stored, ...traded, ...feePrices];
        const changes = pts.filter((x) => x.source === PRICE_CHANGE_SOURCE && x.date <= end);
        if (changes.length) pts = [...pts.filter((x) => x.source !== PRICE_CHANGE_SOURCE && x.date < changes.reduce((d, x) => (x.date < d ? x.date : d), changes[0].date)), ...changes];
        else if (currentPriceAt(p, key, end)) pts.push(currentPriceAt(p, key, end));
        s = stepSeries(pts);
        s.latest = latest;
      } else {
        const pts = [...alignHistory(stored.filter((x) => x.source !== PRICE_CHANGE_SOURCE), traded.length ? traded : feePrices), ...traded];
        // Frais de gestion : le cours retenu par l'assureur (souvent celui d'un autre jour, ou un
        // montant arrondi divisé par des parts) ferait une fausse pointe d'un jour sur la courbe.
        // Il ne sert que sans aucun autre cours dans la semaine.
        const known = pts.map((x) => ts(x.date));
        pts.push(...feePrices.filter((x) => !known.some((t) => Math.abs(t - ts(x.date)) <= 7 * DAY)));
        if (currentPriceAt(p, key, end)) pts.push(currentPriceAt(p, key, end));
        s = priceSeries(pts);
        s.latest = latest;
      }
      cache?.set(cacheKey, s);
    }
    series.set(key, s);
    latestKnown.set(key, s.latest ?? null);
    quantityKnown.set(key, lineMs.some((m) => num(m.quantity) !== null));
  }

  // Quantité de chaque ligne après les mouvements d'une date (incluse).
  const qtyAt = (key, date, inclusive) => {
    let q = 0;
    for (const m of msByKey.get(key)) {
      if (inclusive ? m.date > date : m.date >= date) break;
      const mq = num(m.quantity) ?? 0;
      if (m.type === 'reprise' || m.type === 'achat' || m.type === 'reinvesti') q += mq;
      else if (m.type === 'vente' || m.type === 'frais') q = Math.max(0, q - mq);
    }
    return q;
  };
  let twrMissing = false;
  const valueAt = (date, inclusive, atClose = false) => {
    let v = 0;
    for (const key of keySet) {
      const q = qtyAt(key, date, inclusive);
      if (!q) {
        // Support sans cours (fonds euros…) : valeur inconnue entre deux dates.
        if (!quantityKnown.get(key) && msByKey.get(key).some((m) => (inclusive ? m.date <= date : m.date < date))) twrMissing = true;
        continue;
      }
      const s = series.get(key);
      const price = atClose && s.close ? s.close(date) : s(date);
      if (price === null) twrMissing = true;
      else v += q * price;
    }
    return v;
  };

  // Valeur finale. Ligne inchangée depuis la fin et dont le cours actuel est le dernier connu à
  // cette date : valeur des positions (vraie valeur). Sinon (mouvement après la fin, cours actuel
  // postérieur, cours enregistré plus récent que celui de la ligne, prix saisi sans date pour une
  // clôture passée) : parts à la fin × dernier cours daté connu à la fin, quel que soit le reste.
  let endValue = 0;
  // Valeur finale de chaque ligne et date du cours qui la donne : l'indice est arrêté à cette
  // même date (la valeur liquidative d'un fonds peut avoir plusieurs jours de retard).
  const lineEnd = new Map();
  const addEnd = (key, value, date = end) => {
    endValue += value;
    lineEnd.set(key, { value, date: date && date < end ? date : end });
  };
  const isStep = (key) => !series.get(key)?.close; // SCPI : le prix de part vaut jusqu'au changement suivant
  for (const key of keySet) {
    const p = posByKey.get(key);
    const line = book.get(key);
    const moved = movedAfter.has(key);
    const cur = currentPriceAt(p, key, end);
    const latest = latestKnown.get(key);
    // Une ligne en montant ne peut être valorisée rétroactivement par sa valeur actuelle.
    if (end < asOf && !quantityKnown.get(key)) {
      const closing = msByKey.get(key).filter((m) => m.date === end);
      if (closing.length === 1 && closing[0].type === 'reprise' && num(closing[0].amount) !== null) {
        addEnd(key, num(closing[0].amount));
        continue;
      }
      return null;
    }
    const current = p && !moved && (!quantityKnown.get(key) || (cur && !(latest && latest > cur.date)));
    if (current || (p && !moved && !quantityKnown.get(key))) {
      addEnd(key, positionValue(p), quantityKnown.get(key) && !isStep(key) ? cur?.date : end);
      if (line && line.pru !== null && num(p.quantity) !== null && Math.abs(num(p.quantity) - line.quantity) > Math.max(1e-6, line.quantity * 0.001)) {
        warnings.push(`${p.label} (${p.envelope || 'sans enveloppe'}) : ${fmtQty(num(p.quantity))} parts dans les positions, ${fmtQty(line.quantity)} d’après le journal.`);
      }
    } else if (quantityKnown.get(key) && (p || moved)) {
      // Parts : celles des positions si rien n'a bougé depuis, sinon celles du journal à la fin.
      const q = !moved && num(p?.quantity) !== null ? num(p.quantity) : qtyAt(key, end, true);
      if (q > 1e-9) {
        const price = series.get(key)(end);
        if (price === null) {
          twrMissing = true;
          warnings.push(`${line?.label || p?.label || key} : pas de cours connu au ${end.split('-').reverse().join('/')}, ligne comptée à 0.`);
        } else addEnd(key, q * price, isStep(key) ? end : latest);
      }
    } else if (line && line.quantity > 1e-9) {
      warnings.push(`${line.label} (${line.envelope || 'sans enveloppe'}) : encore ${fmtQty(line.quantity)} parts d’après le journal mais plus dans les positions (comptée à 0).`);
    }
  }

  const inPeriod = ms.filter((m) => (fromOrigin ? m.date >= start : m.date > start));
  // Départ : dernière clôture connue de chaque ligne à cette date (un dimanche ou un jour férié
  // de la bourse vaut la clôture précédente, pas un cours interpolé jusqu'au cours suivant).
  const startValue = fromOrigin ? 0 : valueAt(start, true, true);
  const benchLines = () => new Map([...keySet].map((key) => {
    const s = series.get(key);
    const q = fromOrigin ? 0 : qtyAt(key, start, true);
    const price = q ? (s.close ? s.close(start) : s(start)) : null;
    const e = lineEnd.get(key);
    return [key, {
      startValue: price === null ? 0 : q * price,
      startDate: s.closeDate ? s.closeDate(start) : start,
      endValue: e?.value ?? 0,
      endDate: e?.value > 0 ? e.date : end,
    }];
  }));

  // TWR : sous-périodes entre deux dates de mouvement.
  const dates = [...new Set(inPeriod.map((m) => m.date))];
  // Valeur juste après les mouvements d'une date = valeur juste avant + argent entré ou sorti :
  // les frais pèsent sur la performance, un dividende versé compte comme un gain, un dividende
  // réinvesti (aucun argent nouveau) aussi.
  const flowsOn = (d) => inPeriod.filter((m) => m.date === d).map(movementFlow);
  // Dividende versé : un revenu de la sous-période qui se termine ce jour-là. Le cours a déjà
  // baissé à la date de détachement (ou ne baisse pas : SCPI), la valeur des parts n'en est pas
  // diminuée une seconde fois.
  const incomeOn = (d) => inPeriod.reduce((sum, m) => sum + (m.date === d ? dividendIncome(m) : 0), 0);
  // Une valeur quasi nulle (ligne soldée, reste d'arrondi des frais) ne compte pas comme
  // une sous-période : sinon le TWR d'une ligne vendue tomberait à −100 %.
  const scale = inPeriod.reduce((mx, m) => Math.max(mx, Math.abs(movementFlow(m))), Math.max(1, startValue));
  const tiny = (v) => v <= 0.005 * scale;
  // Étapes du calcul, reprises telles quelles par la courbe et par l'indice : après chaque date de
  // mouvement, rendement cumulé, valeur de départ de la sous-période suivante, encore investi ou non.
  const steps = new Map();
  let episodes = tiny(startValue) ? [] : [{ from: start, to: null }];
  let growth = 1;
  let base = tiny(startValue) ? 0 : startValue;
  for (const d of dates) {
    let open = episodes.length > 0 && episodes.at(-1).to === null;
    const before = fromOrigin && d === start ? 0 : valueAt(d, false);
    const after = valueAt(d, true);
    const flows = flowsOn(d);
    const income = incomeOn(d);
    if (open && base > 0) growth *= (before + income) / base;
    base = before + flows.reduce((s, f) => s + f, 0) + income;
    // Encore investi : d'après les parts qui restent, pas d'après l'argent sorti. Sur une petite ligne
    // soldée, les frais de la vente passeraient sinon pour un reste de valeur, perdu ensuite.
    if (!tiny(after) || (twrMissing && !tiny(base))) {
      if (!open) episodes.push({ from: d, to: null });
      open = true;
    } else {
      if (open) {
        // Tout est sorti ce jour-là : l'écart entre la valeur et l'argent reçu (frais de la vente) est une perte de ce jour.
        if (before + income > 0) growth *= (before + income - (base - after)) / (before + income);
        episodes.at(-1).to = d;
      } else {
        // Achat et vente le même jour : aucune sous-période, le rendement est celui de l'aller-retour.
        const bought = flows.reduce((s, f) => s + Math.max(0, f), 0);
        const sold = flows.reduce((s, f) => s - Math.min(0, f), 0);
        if (bought > 0 && sold > 0) {
          growth *= (sold + after) / bought;
          episodes.push({ from: d, to: d });
        }
      }
      open = false;
      base = 0;
    }
    steps.set(d, { growth, base, open });
  }
  if (episodes.length && episodes.at(-1).to === null) {
    if (base > 0) growth *= endValue / base;
  }
  // Support sans cours connu : impossible de savoir quand il était investi, toute la période compte.
  if (twrMissing) episodes = [{ from: start, to: null }];
  const exited = episodes.length ? episodes.at(-1).to : null;
  const gaps = episodes.slice(1).map((e, i) => ({ from: episodes[i].to, to: e.from, days: Math.round((ts(e.from) - ts(episodes[i].to)) / DAY) }));
  // Durée réellement investie : une ligne vendue il y a deux ans ne voit pas son rendement annuel fondre depuis.
  const years = episodes.reduce((s, e) => s + Math.max(0, yearsBetween(e.from, e.to || end)), 0);
  const twr = twrMissing ? null : (growth - 1) * 100;
  const twrYearly = twr === null || years < 0.998 ? /* 365 jours ne font pas tout à fait 365,25 */ null : (growth ** (1 / years) - 1) * 100;

  // TRI : flux de l'investisseur, valeur de départ et valeur finale.
  // Sous MIN_IRR_DAYS jours de détention effective, l'annualisation extrapole le bruit à court terme.
  const cashflows = [];
  if (startValue > 0) cashflows.push({ date: start, amount: -startValue });
  let invested = 0;
  let withdrawn = 0;
  for (const m of inPeriod) {
    const f = movementFlow(m);
    if (f > 0) invested += f;
    else withdrawn -= f;
    cashflows.push({ date: m.date, amount: -f });
  }
  // Mise : le plus d'argent engagé en même temps (au soir de chaque date).
  let net = startValue;
  let capital = startValue;
  for (const d of dates) {
    const flows = flowsOn(d);
    net += flows.reduce((s, f) => s + f, 0);
    // Aller-retour dans la journée : l'argent acheté était bien engagé.
    if (!capital) capital = Math.max(0, net) || flows.reduce((s, f) => s + Math.max(0, f), 0);
    capital = Math.max(capital, net);
  }
  cashflows.push({ date: end, amount: endValue });
  const days = cashflowSpanDays(cashflows);
  const irrShort = days < MIN_IRR_DAYS;
  const irr = irrShort ? null : xirr(cashflows);
  const gain = endValue + withdrawn - invested - startValue;
  const moneyPct = capital > 0 ? (gain / capital) * 100 : null;
  const bench = benchmark ? benchmarkResult({ points: benchmark, start, end, startValue, inPeriod, dates, steps, episodes, twrMissing, invested, withdrawn, gain, capital, lines: benchLines() }) : null;
  if (twrMissing) warnings.push('TWR indisponible : un support sans cours (fonds euros, valeur saisie à la main) n’a pas de valeur connue entre deux mouvements. Le TRI reste juste.');
  const curve = withCurve ? valueCurve({ start, end, startValue, endValue, inPeriod, valueAt, steps, episodes, twrMissing, bench }) : null;
  if (bench) delete bench.track;
  // Rien en portefeuille au début de la période : le suivi part du premier achat.
  const since = episodes.length ? episodes[0].from : start;
  return { start: since, end, startValue, endValue, invested, withdrawn, gain, capital, moneyPct, twr, twrYearly, irr, irrShort, days, years, episodes, gaps, exited, twrMissing, warnings, lines: [...keySet], bench, curve };
}

/**
 * Le même argent, aux mêmes dates, placé dans l'indice : chaque apport achète des parts de
 * l'indice au cours du jour, chaque sortie (vente, dividende versé) en revend pour le même
 * montant. Les parts peuvent devenir négatives si la ligne a fait beaucoup mieux que l'indice
 * avant une vente : c'est voulu (méthode PME), l'écart reste juste.
 * L'indice est investi seulement quand vous l'êtes : le jour où tout est vendu, ses parts restantes
 * sont vendues aussi et l'écart est figé jusqu'au prochain achat. Sans cela, il continuerait de bouger
 * avec la bourse alors que votre argent est ailleurs.
 * Même date des deux côtés : la part de l'indice qui répond à une ligne est prise au jour du
 * cours de cette ligne, au départ (dernière clôture) comme à la fin (dernière valeur liquidative
 * publiée). Sinon l'écart mesurerait surtout les séances que le fonds n'a pas encore publiées.
 * Un mouvement daté d'un jour sans cotation prend la clôture précédente, jamais un cours déjà
 * glissé vers la séance suivante.
 * lines : Map clé → { startValue, startDate, endValue, endDate } ; dates, steps, episodes : voir performance().
 * Renvoie { endValue, gain, moneyPct, irr, twr, diff, asOf } ou null sans cours de l'indice ; asOf : date la
 * plus ancienne à laquelle l'indice est arrêté pour suivre une ligne, null s'il va jusqu'au bout.
 */
const benchSeriesMemo = new WeakMap();
/** Courbe de l'indice, construite une fois par tableau de cours. */
function benchSeries(points) {
  if (!benchSeriesMemo.has(points)) benchSeriesMemo.set(points, priceSeries(points));
  return benchSeriesMemo.get(points);
}

function benchmarkResult({ points, start, end, startValue, inPeriod, dates, steps, episodes, twrMissing, invested, withdrawn, gain, capital, lines }) {
  if (!points?.length || points[0].date > start) return null;
  const px = benchSeries(points);
  const stop = (key, date) => (date < lines.get(key).endDate ? date : lines.get(key).endDate);
  const valueOf = (units, date) => [...units].reduce((s, [key, u]) => s + (u ? u * px(stop(key, date)) : 0), 0);
  // État après chaque date de mouvement : parts d'indice par ligne, et cash = écart figé aux sorties.
  let units = new Map();
  let cash = 0;
  for (const [key, l] of lines) units.set(key, l.startValue > 0 ? l.startValue / px.close(l.startDate) : 0);
  const states = [{ date: start, units, cash }];
  const cashflows = startValue > 0 ? [{ date: start, amount: -startValue }] : [];
  for (const d of dates) {
    units = new Map(units);
    const price = px.close(d);
    let flow = 0;
    for (const m of inPeriod) {
      const f = m.date === d ? movementFlow(m) : 0;
      if (!f) continue;
      units.set(positionKey(m), (units.get(positionKey(m)) || 0) + f / price);
      flow += f;
    }
    let left = 0;
    if (!steps.get(d).open && !twrMissing) {
      left = [...units.values()].reduce((s, u) => s + u, 0) * price;
      cash += left;
      units = new Map();
    }
    cashflows.push({ date: d, amount: left - flow });
    states.push({ date: d, units, cash });
  }
  const stateAt = (date) => {
    let i = states.length - 1;
    while (i > 0 && states[i].date > date) i--;
    return states[i];
  };
  const valueAt = (date) => {
    const s = stateAt(date);
    return s.cash + valueOf(s.units, date);
  };
  // Rendement de l'indice : seulement pendant les périodes investies, enchaînées. Aux mêmes dates que
  // les lignes, chacune comptant pour les parts d'indice que vaut sa valeur (moyenne harmonique des cours).
  const weighted = (field, at, none) => {
    const list = [...lines].filter(([, l]) => l[field] > 0);
    const total = list.reduce((s, [, l]) => s + l[field], 0);
    return total > 0 ? total / list.reduce((s, [key, l]) => s + l[field] / at(key, l), 0) : none;
  };
  const entries = episodes.map((e) => (e.from === start && startValue > 0 ? weighted('startValue', (_, l) => px.close(l.startDate), px.close(start)) : px.close(e.from)));
  const pctAt = (date) => {
    let g = 1;
    episodes.forEach((e, i) => {
      if (date <= e.from) return;
      if (e.to !== null) g *= (date >= e.to ? px.close(e.to) : px(date)) / entries[i];
      else g *= weighted('endValue', (key) => px(stop(key, date)), px(date)) / entries[i];
    });
    return (g - 1) * 100;
  };
  const endValue = valueAt(end);
  cashflows.push({ date: end, amount: endValue - states.at(-1).cash });
  const benchGain = endValue + withdrawn - invested - startValue;
  const irr = cashflowSpanDays(cashflows) < MIN_IRR_DAYS ? null : xirr(cashflows);
  const behind = [...lines.values()].map((l) => l.endDate).filter((d) => d < end && d < px.lastDate).sort()[0];
  const track = { valueAt, pctAt }; // rejoué jour par jour par valueCurve()
  return { endValue, gain: benchGain, moneyPct: capital > 0 ? (benchGain / capital) * 100 : null, irr, twr: pctAt(end), diff: gain - benchGain, asOf: behind || null, track };
}

/** Durée (en jours) à partir de laquelle une période sans rien est retirée de la courbe ; en dessous, un simple délai de virement. */
export const MIN_GAP_DAYS = 8;

/**
 * Courbe de comparaison, une date par jour ouvré investi (plus chaque date de mouvement) :
 * [{ date, value, net, bench, pct, benchPct }] avec value la valeur des lignes, net l'argent investi
 * net cumulé, bench la valeur du même argent placé dans l'indice (null sans indice), pct le
 * rendement cumulé des lignes depuis le début (TWR, indépendant des versements ; null si un
 * support n'a pas de cours) et benchPct celui de l'indice sur la même période ; moneyPct et
 * benchMoneyPct : plus-value (vos fonds, même argent dans l'indice) / votre mise à cette date.
 * Le jour où tout est vendu, value, net et bench sont montrés juste avant la sortie de l'argent
 * (exit: true) : la courbe s'arrête sur ce que la ligne valait, pas sur zéro. Une période sans rien
 * n'a qu'un point sans montant (gap: true) ; voir timeAxis() pour la retirer de l'axe des dates.
 */
function valueCurve({ start, end, startValue, endValue, inPeriod, valueAt, steps, episodes, twrMissing = false, bench = null }) {
  const index = bench?.track || null;
  const dates = new Set();
  // Un point par jour ouvré (un sur deux au-delà de 6 ans) : les cours sont quotidiens.
  const step = ts(end) - ts(start) > 6 * 365 * DAY ? 2 : 1;
  let n = 0;
  for (const e of episodes) {
    const to = e.to || end;
    dates.add(e.from).add(to);
    for (let t = ts(e.from) + DAY; t < ts(to); t += DAY) {
      const wd = new Date(t).getUTCDay();
      if (wd !== 0 && wd !== 6 && n++ % step === 0) dates.add(new Date(t).toISOString().slice(0, 10));
    }
  }
  const inside = (d) => episodes.some((e) => d >= e.from && d <= (e.to || end));
  for (const m of inPeriod) if (inside(m.date)) dates.add(m.date);
  const out = [];
  let i = 0;
  let net = startValue;
  let invested = startValue;
  let withdrawn = 0;
  let capital = startValue;
  let last = { growth: 1, base: startValue, open: true };
  for (const date of [...dates].sort()) {
    let flow = 0;
    let sold = 0;
    while (i < inPeriod.length && inPeriod[i].date <= date) {
      const d = inPeriod[i].date;
      flow = 0;
      sold = 0;
      let bought = 0;
      for (; i < inPeriod.length && inPeriod[i].date === d; i++) {
        const f = movementFlow(inPeriod[i]);
        flow += f;
        if (f > 0) {
          invested += f;
          bought += f;
        } else {
          withdrawn -= f;
          sold -= f;
        }
      }
      net += flow;
      // Aller-retour dans la journée : l'argent acheté était bien engagé (comme dans performance()).
      if (!capital) capital = Math.max(0, net) || bought;
      capital = Math.max(capital, net);
      last = steps.get(d);
      if (d !== date) flow = 0;
    }
    const exit = episodes.some((e) => e.to === date);
    const sameDay = episodes.some((e) => e.from === date && e.to === date);
    const leaving = sameDay ? sold : exit ? Math.max(0, -flow) : 0; // argent sorti ce jour-là, remis pour montrer la valeur avant la vente
    const value = date === end ? endValue : date === start && startValue ? startValue : valueAt(date, true);
    const pct = twrMissing ? null : (last.open && last.base > 0 && !exit ? last.growth * (value / last.base) - 1 : last.growth - 1) * 100;
    const same = !index ? null : date === start && startValue ? startValue : index.valueAt(date);
    // Rendement de votre argent : plus-value rapportée à la mise jusque-là (montants et dates comptent).
    const moneyPct = capital > 0 ? ((value + withdrawn - invested) / capital) * 100 : null;
    const benchMoneyPct = capital > 0 && same !== null ? ((same + withdrawn - invested) / capital) * 100 : null;
    const benchPct = index ? index.pctAt(date) : null;
    out.push({ date, value: value + leaving, net: net + leaving, invested, capital, bench: same === null ? null : same + leaving, pct, benchPct, moneyPct, benchMoneyPct, ...(exit && { exit: true }) });
    const next = exit && episodes[episodes.findIndex((e) => e.to === date) + 1];
    if (next && (ts(next.from) - ts(date)) / DAY >= MIN_GAP_DAYS) {
      const mid = new Date((ts(date) + ts(next.from)) / 2).toISOString().slice(0, 10);
      out.push({ date: mid, value: null, net: null, invested, capital, bench: null, pct, benchPct, moneyPct, benchMoneyPct, gap: true });
    }
  }
  // Argent reçu après la dernière vente (dividende versé plus tard) : la courbe finit sur le même écart que le tableau.
  const late = inPeriod.slice(i).reduce((s, m) => s - movementFlow(m), 0);
  if (late && out.length) {
    const p = out.at(-1);
    p.value += late;
    if (p.moneyPct !== null) p.moneyPct += (late / capital) * 100;
  }
  return out;
}

/**
 * Axe des dates d'une courbe de performance, sans les périodes où rien n'était investi : chacune est
 * réduite à une bande étroite (share de la durée investie), les dates restant à l'échelle partout ailleurs.
 * Renvoie { xOf(date), dateAt(x), min, max, breaks: [{ x0, x1, from, to, days }] } ; x en millisecondes,
 * égal à la date réelle avant la première période retirée.
 */
export function timeAxis(curve, gaps = [], share = 0.04) {
  const first = ts(curve[0].date);
  const last = ts(curve.at(-1).date);
  const long = (gaps || []).filter((g) => g.days >= MIN_GAP_DAYS && ts(g.from) >= first && ts(g.to) <= last);
  const held = last - first - long.reduce((s, g) => s + g.days * DAY, 0);
  const breaks = [];
  let removed = 0;
  for (const g of long) {
    const real = g.days * DAY;
    const width = Math.min(real, Math.max(DAY, held * share));
    const x0 = ts(g.from) - removed;
    breaks.push({ x0, x1: x0 + width, from: g.from, to: g.to, days: g.days });
    removed += real - width;
  }
  const convert = (v, a0, a1, b0, b1) => {
    let shift = 0;
    for (const b of breaks) {
      if (v <= b[a0]) break;
      if (v < b[a1]) return b[b0] + ((v - b[a0]) * (b[b1] - b[b0])) / (b[a1] - b[a0]);
      shift = b[b1] - b[a1];
    }
    return v + shift;
  };
  for (const b of breaks) Object.assign(b, { t0: ts(b.from), t1: ts(b.to) });
  const xOf = (date) => convert(ts(date), 't0', 't1', 'x0', 'x1');
  const dateAt = (x) => new Date(convert(x, 'x0', 'x1', 't0', 't1')).toISOString().slice(0, 10);
  return { xOf, dateAt, min: xOf(curve[0].date), max: xOf(curve.at(-1).date), breaks: breaks.map(({ t0: _a, t1: _b, ...b }) => b) };
}

const fmtQty = (q) => q.toLocaleString('fr-FR', { maximumFractionDigits: 4 });

/**
 * Lignes groupées pour le tableau de performance. by : 'fund' (une ligne par enveloppe) |
 * 'support' (un même fonds toutes enveloppes confondues) | 'envelope' | 'pocket'.
 * Renvoie [{ name, keys }] : uniquement les lignes qui ont des mouvements. 'support' ajoute
 * parts: [{ name, key }] (une par enveloppe, la plus récente d'abord) quand il y en a plusieurs.
 */
export function groupKeys({ positions, movements, by }) {
  const book = ledger(movements);
  const posByKey = new Map((positions || []).map((p) => [positionKey(p), p]));
  if (by === 'support') return groupBySupport(book, positions);
  const groups = new Map();
  for (const [key, line] of book) {
    const p = posByKey.get(key);
    let name;
    if (by === 'envelope') name = line.envelope || p?.envelope || 'Sans enveloppe';
    else if (by === 'pocket') name = p?.pocket || (positions || []).find((x) => line.isin && x.isin === line.isin)?.pocket || 'Lignes soldées';
    else name = `${line.label}${line.envelope ? ` · ${line.envelope}` : ''}`;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(key);
  }
  return [...groups].map(([name, keys]) => ({ name, keys })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

const GENERIC_RE = /fonds? (en )?euros?|liquidit|esp[èe]ces|\bcash\b|livret/i;

/**
 * Un même fonds (ISIN, sinon même nom) suivi d'une enveloppe à l'autre : un transfert ne remet pas son
 * historique à zéro. Les supports sans cours (fonds euros, liquidités) portent souvent le même nom d'un
 * contrat à l'autre sans être le même support : sans ISIN, ils restent séparés.
 */
function groupBySupport(book, positions) {
  const isinOf = new Map();
  for (const x of [...book.values(), ...(positions || [])]) if (x.isin && x.label) isinOf.set(norm(x.label), norm(x.isin));
  const groups = new Map();
  for (const [key, line] of book) {
    const id = norm(line.isin) || (GENERIC_RE.test(line.label || '') ? key : isinOf.get(norm(line.label)) || norm(line.label));
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(line);
  }
  const full = (l) => `${l.label}${l.envelope ? ` · ${l.envelope}` : ''}`;
  return [...groups.values()].map((lines) => {
    const sorted = [...lines].sort((a, b) => (b.quantity > 1e-9) - (a.quantity > 1e-9) || b.last.localeCompare(a.last));
    const keys = sorted.map((l) => l.key);
    if (sorted.length === 1) return { name: full(sorted[0]), keys };
    return { name: sorted[0].label, keys, parts: sorted.map((l) => ({ name: l.envelope || 'Sans enveloppe', key: l.key })) };
  }).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/**
 * Journal vu par la performance : pour une enveloppe limitée à ses supports actuels
 * (accounts[].perfHeldOnly), les lignes entièrement vendues sont ignorées. Les arbitrages vers
 * un support encore détenu y comptent comme des achats : on mesure ce support seul, depuis son
 * premier achat. Les autres onglets (journal, fiscalité) gardent le journal complet.
 */
export function perfMovements(movements, accounts) {
  const only = new Set((accounts || []).filter((a) => a.perfHeldOnly).map((a) => norm(a.name)));
  if (!only.size) return movements || [];
  const book = ledger(movements);
  return (movements || []).filter((m) => {
    if (!only.has(norm(m.envelope))) return true;
    if (!m.label) return false; // versements et retraits de l'enveloppe : sans effet sur la performance des lignes
    return (book.get(positionKey(m))?.quantity ?? 0) > 1e-9;
  });
}

// ------------------------------------------------------------------ fiscalité en cas de vente

export const ACCOUNT_KINDS = {
  PEA: 'PEA',
  'PEA-PME': 'PEA-PME',
  AV: 'Assurance-vie',
  CTO: 'Compte-titres',
  PEE: 'PEE / PERCO',
  PER: 'PER',
  Crypto: 'Crypto',
  SCPI: 'SCPI en direct',
  Livret: 'Livret réglementé',
  Compte: 'Compte courant',
};

// Taux 2026 : prélèvements sociaux 18,6 % (17,2 % pour l'assurance-vie et l'immobilier), PFU 12,8 % d'impôt.
export const RATES = { ps: 18.6, psAv: 17.2, psImmo: 17.2, ir: 12.8, irAv8: 7.5, irImmo: 19 };

/** Type d'enveloppe deviné à partir de son nom et de ses positions. */
export function guessKind(name, positions = []) {
  const n = String(name || '');
  if (/PEA[\s-]?PME/i.test(n)) return 'PEA-PME';
  if (/\bPEA\b/i.test(n)) return 'PEA';
  if (/\bPEE\b|PERCO|PERECO/i.test(n)) return 'PEE';
  if (/\bPER\b/i.test(n)) return 'PER';
  if (/assurance|\bAV\b|lucya|linxea|spirit|louve|cnp|suravenir|generali|ramify|yomoni|nalo/i.test(n)) return 'AV';
  if (/livret|LDDS|LEP/i.test(n)) return 'Livret';
  if (/compte courant|compte pro|banque|boursobank|société générale/i.test(n) && positions.every((p) => p.assetClass === 'Liquidités')) return 'Compte';
  if (/ledger|crypto|binance|kraken|coinbase/i.test(n) || (positions.length && positions.every((p) => p.assetClass === 'Crypto'))) return 'Crypto';
  if (positions.length && positions.every((p) => p.assetClass === 'SCPI')) return 'SCPI';
  if (positions.length && positions.every((p) => p.assetClass === 'Liquidités')) return 'Compte';
  return 'CTO';
}

/** Abattements pour durée de détention des plus-values immobilières : { ir, ps } en % (0–100). */
export function immoAllowance(years) {
  const y = Math.floor(years);
  let ir = 0;
  let ps = 0;
  for (let k = 6; k <= y; k++) {
    ir += k <= 21 ? 6 : k === 22 ? 4 : 0;
    ps += k <= 21 ? 1.65 : k === 22 ? 1.6 : 9;
  }
  return { ir: Math.min(100, ir), ps: Math.min(100, ps) };
}

/**
 * Versements restants d'une enveloppe (PEA, assurance-vie, épargne salariale) après ses retraits.
 * Un retrait partiel rend une part de capital et une part de gains, dans la même proportion que
 * l'enveloppe ce jour-là : capital rendu = versements restants × retrait / valeur avant le retrait.
 * Retirer tout le montant des versements gonflerait le gain encore imposable.
 * Valeur avant le retrait : parts du journal × cours connu, plus l'argent resté en espèces.
 * Sans valeur connue ce jour-là, le retrait entier est ôté des versements (estimation prudente).
 * movements : mouvements de l'enveloppe ; initial : versements avant le journal ; prices : cours
 * enregistrés (Map de priceIndex() ou liste). Renvoie { basis, estimated } : estimated si un retrait n'a
 * pas pu être partagé.
 */
export function remainingContributions({ movements, positions = [], initial = 0, prices = [], date = today() }) {
  const ms = sortMovements((movements || []).filter((m) => m.date <= date));
  const lines = ms.filter((m) => m.label);
  const series = new Map();
  const priceOf = (key, at) => {
    if (!series.has(key)) {
      const stored = prices instanceof Map ? prices.get(key) || [] : (prices || []).filter((x) => x.key === key);
      const traded = lines.filter((m) => positionKey(m) === key && marketPrice(m)).map((m) => ({ date: m.date, price: marketPrice(m) }));
      const p = positions.find((x) => positionKey(x) === key);
      const last = p && num(p.price) > 0 ? [{ date: p.priceDate || date, price: num(p.price) }] : [];
      series.set(key, priceSeries([...alignHistory(stored.filter((x) => x.source !== PRICE_CHANGE_SOURCE), traded), ...last, ...traded]));
    }
    return series.get(key)(at);
  };
  /** Valeur des supports avant les mouvements d'une date, ou null si l'un d'eux n'a pas de cours. */
  const linesBefore = (at) => {
    let v = 0;
    for (const l of ledger(lines.filter((m) => m.date < at)).values()) {
      if (l.quantity <= 1e-9) {
        if (l.cost > 0.005) return null; // support suivi en montant (fonds euros) : valeur inconnue
        continue;
      }
      const price = priceOf(l.key, at);
      if (price === null) return null;
      v += l.quantity * price;
    }
    return v;
  };
  let basis = initial;
  let cash = 0;
  let estimated = false;
  for (const day of [...new Set(ms.map((m) => m.date))]) {
    const list = ms.filter((m) => m.date === day);
    const sum = (type) => list.reduce((s, m) => s + (!m.label && m.type === type ? num(m.amount) ?? 0 : 0), 0);
    const paid = list.reduce((s, m) => s + (m.type === 'versement' ? num(m.amount) ?? 0 : 0), 0);
    const out = list.reduce((s, m) => s + (m.type === 'retrait' ? num(m.amount) ?? 0 : 0), 0);
    basis += paid;
    if (out > 0) {
      const before = linesBefore(day);
      const value = before === null ? null : before + cash + sum('versement');
      if (value > 0) basis *= Math.max(0, 1 - out / Math.max(value, out));
      else {
        basis -= out;
        estimated = true;
      }
    }
    // Espèces : versements et ventes moins achats et retraits. Un achat sans versement saisi ne
    // crée pas de dette.
    const moved = list.reduce((s, m) => s + (m.label && m.type !== 'reprise' && m.type !== 'versement' && m.type !== 'retrait' ? -movementFlow(m) : 0), 0);
    cash = Math.max(0, cash + sum('versement') - sum('retrait') + moved);
  }
  return { basis, estimated };
}

/**
 * Impôt estimé si tout l'enveloppe était vendue aujourd'hui.
 * account : { name, kind, opened, contributions } ; positions de l'enveloppe ;
 * movements : journal (PRU, versements) ; prices : cours enregistrés (valeur de l'enveloppe aux dates
 * de retrait, facultatif) ; options : { avAllowance, avShare, date } ;
 * context : { positions, accounts } de tout le patrimoine, pour suivre les échanges crypto d'une
 * enveloppe à l'autre (à défaut, cette enveloppe seule est connue) ;
 * avShare : part de l'abattement annuel de l'assurance-vie revenant à ce contrat (0 à 1, voir saleTaxes).
 * Renvoie { name, kind, value, basis, basisSource, gain, tax, net, rate, opened, years,
 *   unlockDate, unlocked, waitSaving, warning, notes, missing, deferred }.
 * deferred : gains d'échange crypto reportés, déjà ôtés de basis (0 hors crypto).
 */
export function saleTax({ account, positions, movements, prices = [], avAllowance = 4600, avShare = 1, date = today(), context = { positions, accounts: [account] } }) {
  const kind = account.kind || guessKind(account.name, positions);
  const value = positions.reduce((s, p) => s + positionValue(p), 0);
  const book = ledger(movements);
  const notes = [];
  const out = { name: account.name, kind, value, opened: account.opened || null, years: account.opened ? yearsBetween(account.opened, date) : null, unlockDate: null, unlocked: null, waitSaving: 0, warning: null, notes, missing: [], deferred: 0 };

  // Base imposable : versements nets pour les enveloppes « à versements » (PEA, assurance-vie,
  // épargne salariale), coût de revient (PRU) ligne par ligne ailleurs.
  const envMovements = (movements || []).filter((m) => norm(m.envelope) === norm(account.name));
  const contrib = envMovements.some((m) => m.type === 'versement' || m.type === 'retrait');
  const initial = num(account.contributions);
  const perLine = positions.map((p) => ({ p, value: positionValue(p), cost: costBasis(ledgerFor(book, p), p) }));
  const linesKnown = perLine.every((l) => l.cost !== null || l.value === 0);
  const linesCost = perLine.reduce((s, l) => s + (l.cost ?? 0), 0);
  let basis = null;
  let basisSource = null;
  let sharedSwaps = false; // report d'échanges réparti entre plusieurs enveloppes crypto
  if (['PEA', 'PEA-PME', 'AV', 'PEE', 'PER'].includes(kind) && (initial !== null || contrib)) {
    const left = remainingContributions({ movements: envMovements, positions, initial: initial ?? 0, prices, date });
    basis = left.basis;
    if (left.estimated) notes.push(ui('Valeur de l’enveloppe inconnue à la date d’un retrait : le retrait entier est déduit des versements, l’impôt est sans doute surestimé.', 'Account value unknown on a withdrawal date: the whole withdrawal is deducted from deposits, so the tax is probably overestimated.'));
    basisSource = 'versements';
  } else if (linesKnown && perLine.length && !['PEA', 'PEA-PME', 'AV', 'PEE', 'PER'].includes(kind)) {
    basis = linesCost;
    basisSource = 'pru';
    if (kind === 'Crypto' || kind === 'CTO') {
      // Échanges entre cryptos : le gain n'est pas imposé sur le moment, il l'est à la sortie en euros.
      const deferred = deferredGains(movements, context);
      basis = Math.max(0, linesCost - (deferred.get(norm(account.name)) ?? 0));
      sharedSwaps = deferred.size > 1;
      out.deferred = linesCost - basis;
    }
  } else if (['Livret', 'Compte'].includes(kind)) {
    basis = value;
    basisSource = 'capital';
  }
  out.basis = basis;
  out.basisSource = basisSource;
  out.gain = basis === null ? null : value - basis;
  if (basis === null) {
    out.missing.push(['PEA', 'PEA-PME', 'AV', 'PEE', 'PER'].includes(kind) ? 'versements cumulés' : 'PRU des lignes');
    for (const l of perLine) if (l.cost === null && l.value) notes.push(ui(`PRU inconnu : ${l.p.label}`, `Unknown average cost: ${l.p.label}`));
  }
  const gain = Math.max(0, out.gain ?? 0);
  const opened = account.opened;
  const holding = (years) => {
    if (!opened) {
      out.missing.push('date d’ouverture');
      return null;
    }
    out.unlockDate = addYears(opened, years);
    out.unlocked = date >= out.unlockDate;
    return out.unlocked;
  };

  let tax = 0;
  switch (kind) {
    case 'PEA':
    case 'PEA-PME': {
      const ok = holding(5);
      const after = (gain * RATES.ps) / 100;
      const before = (gain * (RATES.ps + RATES.ir)) / 100;
      tax = ok === false ? before : after;
      if (ok === false) {
        out.waitSaving = before - after;
        out.warning = ui(
          `Moins de 5 ans : gains soumis à la flat tax (${fmtPct(RATES.ir + RATES.ps)}) et retrait = clôture du plan. Après le ${frDate(out.unlockDate)}, seuls les prélèvements sociaux (${fmtPct(RATES.ps)}) restent dus.`,
          `Under 5 years: gains subject to the flat tax (${fmtPct(RATES.ir + RATES.ps)}) and a withdrawal closes the plan. After ${frDate(out.unlockDate)}, only social charges (${fmtPct(RATES.ps)}) are due.`);
      }
      if (ok === null) notes.push(ui('Sans date d’ouverture, estimation faite comme si le plan avait plus de 5 ans.', 'No opening date: estimated as if the plan were over 5 years old.'));
      break;
    }
    case 'AV': {
      const ok = holding(8);
      const ps = (gain * RATES.psAv) / 100;
      const before = ps + (gain * RATES.ir) / 100;
      const after = ps + (Math.max(0, gain - avAllowance * avShare) * RATES.irAv8) / 100;
      tax = ok === false ? before : after;
      if (ok === false) {
        out.waitSaving = before - after;
        out.warning = ui(
          `Moins de 8 ans : ${fmtPct(RATES.ir)} d’impôt sur les gains en plus des prélèvements sociaux. Après le ${frDate(out.unlockDate)}, abattement de ${euro(avAllowance)} par an puis ${fmtPct(RATES.irAv8)}.`,
          `Under 8 years: ${fmtPct(RATES.ir)} income tax on gains on top of social charges. After ${frDate(out.unlockDate)}, a ${euro(avAllowance)} yearly allowance, then ${fmtPct(RATES.irAv8)}.`);
      }
      if (ok === null) notes.push(ui('Sans date d’ouverture, estimation faite comme si le contrat avait plus de 8 ans.', 'No opening date: estimated as if the contract were over 8 years old.'));
      notes.push(ui('Prélèvements sociaux du fonds euros déjà prélevés chaque année : ils sont comptés ici sur tout le gain (estimation prudente). Versements au-delà de 150 000 € non gérés.', 'Social charges on the euro fund are already taken every year: they are counted here on the whole gain (cautious estimate). Contributions above €150,000 are not handled.'));
      break;
    }
    case 'PEE': {
      const ok = holding(5);
      tax = (gain * RATES.ps) / 100;
      if (ok === false) out.warning = ui(
        `Avoirs bloqués 5 ans par versement (jusqu’au ${frDate(out.unlockDate)} pour les premiers), sauf cas de déblocage anticipé. Gains exonérés d’impôt, seuls les prélèvements sociaux s’appliquent.`,
        `Holdings locked 5 years per contribution (until ${frDate(out.unlockDate)} for the first ones), except for early release cases. Gains are income-tax free, only social charges apply.`);
      break;
    }
    case 'PER':
      tax = null;
      notes.push(ui('PER : sortie imposée au barème sur les versements déduits et à la flat tax sur les gains, bloqué jusqu’à la retraite. Non estimé.', 'PER: withdrawals taxed at the income scale on deducted contributions and at the flat tax on gains, locked until retirement. Not estimated.'));
      break;
    case 'CTO':
    case 'Crypto':
      tax = ((out.gain ?? 0) > 0 ? out.gain : 0) * ((RATES.ir + RATES.ps) / 100);
      if (kind === 'Crypto') notes.push(ui('Crypto : imposé seulement à la conversion en euros, calcul simplifié par le PRU (la formule officielle porte sur l’ensemble du portefeuille crypto). Exonéré si les cessions de l’année ne dépassent pas 305 €.', 'Crypto: taxed only on conversion to euros, simplified calculation from the average cost (the official formula covers the whole crypto portfolio). Exempt if the year’s disposals do not exceed €305.'));
      if (Math.abs(out.deferred) >= 0.5) {
        const amount = euro(Math.abs(out.deferred));
        notes.push(out.deferred > 0
          ? ui(`Échanges en stablecoin ou entre cryptos : ${amount} de gains non imposés sur le moment, reportés dans la plus-value ci-dessus jusqu’à la conversion en euros.`, `Swaps into stablecoins or other crypto: ${amount} of gains not taxed at the time, carried into the gain above until conversion to euros.`)
          : ui(`Échanges en stablecoin ou entre cryptos : ${amount} de pertes non déduites sur le moment, reportées dans la plus-value ci-dessus jusqu’à la conversion en euros.`, `Swaps into stablecoins or other crypto: ${amount} of losses not deducted at the time, carried into the gain above until conversion to euros.`));
        if (sharedSwaps) notes.push(ui('Report des échanges suivi sur toutes vos enveloppes crypto, puis réparti entre elles selon le coût des cryptos détenues.', 'Carried-forward swaps are tracked across all your crypto accounts, then split between them by the cost of the crypto held.'));
      }
      if (kind !== 'Crypto') notes.push(ui('Moins-values imputables sur les plus-values des 10 années suivantes.', 'Losses can be offset against gains over the next 10 years.'));
      break;
    case 'SCPI': {
      // Plus-value immobilière : abattements selon la durée de détention de chaque lot.
      let ir = 0;
      let ps = 0;
      let irNextYear = 0;
      let psNextYear = 0;
      let soonest = null;
      for (const l of perLine) {
        const line = ledgerFor(book, l.p);
        const g = l.cost === null ? 0 : l.value - l.cost;
        if (g <= 0) continue;
        // Lot repris de l'existant : détenu au moins depuis l'ouverture de l'enveloppe, si elle est connue.
        const lots = line?.lots?.length ? line.lots.map((x) => (x.reprise && opened && opened < x.date ? { ...x, date: opened } : x)) : opened ? [{ date: opened, quantity: 1 }] : [];
        if (!lots.length) {
          out.missing.push('date d’achat');
          ir += (g * RATES.irImmo) / 100;
          ps += (g * RATES.psImmo) / 100;
          continue;
        }
        const totalQ = lots.reduce((s, x) => s + x.quantity, 0) || 1;
        for (const lot of lots) {
          const share = (g * lot.quantity) / totalQ;
          const y = yearsBetween(lot.date, date);
          const a = immoAllowance(y);
          const next = immoAllowance(Math.floor(y) + 1);
          ir += (share * RATES.irImmo * (1 - a.ir / 100)) / 100;
          ps += (share * RATES.psImmo * (1 - a.ps / 100)) / 100;
          irNextYear += (share * RATES.irImmo * (1 - next.ir / 100)) / 100;
          psNextYear += (share * RATES.psImmo * (1 - next.ps / 100)) / 100;
          if (Math.floor(y) + 1 >= 6 && Math.floor(y) < 30) {
            const d = addYears(lot.date, Math.floor(y) + 1);
            if (!soonest || d < soonest) soonest = d;
          }
        }
      }
      tax = ir + ps;
      if (soonest && tax - (irNextYear + psNextYear) > 1) {
        out.waitSaving = tax - (irNextYear + psNextYear);
        out.unlockDate = soonest;
        out.warning = ui(
          `Abattement pour durée de détention : un an de plus (à partir du ${frDate(soonest)}) réduit l’impôt. Exonération d’impôt à 22 ans, de prélèvements sociaux à 30 ans.`,
          `Holding-period allowance: one more year (from ${frDate(soonest)}) lowers the tax. Income-tax exempt after 22 years, social charges after 30 years.`);
      }
      notes.push(ui('Plus-value immobilière : 19 % d’impôt + 17,2 % de prélèvements sociaux, avec abattements à partir de la 6e année. Surtaxe au-delà de 50 000 € de plus-value non gérée.', 'Real-estate capital gain: 19% income tax + 17.2% social charges, with allowances from the 6th year. Surtax above a €50,000 gain is not handled.'));
      break;
    }
    case 'Livret':
    case 'Compte':
      tax = 0;
      break;
    default:
      tax = null;
  }
  if (out.gain !== null && out.gain <= 0 && tax !== null) {
    tax = 0;
    out.waitSaving = 0;
  }
  out.tax = out.gain === null && !['Livret', 'Compte'].includes(kind) ? null : tax;
  out.net = out.tax === null ? null : value - out.tax;
  out.rate = out.tax === null || !value ? null : (out.tax / value) * 100;
  out.missing = [...new Set(out.missing)];
  return out;
}

/**
 * saleTax() de toutes les enveloppes. L'abattement annuel de l'assurance-vie vaut pour l'ensemble
 * des contrats du foyer, pas pour chacun : il est partagé entre eux au prorata de leurs gains.
 * accounts : liste d'accountList() ; positions : toutes les positions.
 */
export function saleTaxes({ accounts, positions = [], ...options }) {
  const one = (account, avShare) => saleTax({ context: { positions, accounts }, ...options, account, positions: positions.filter((p) => (p.envelope || 'Sans enveloppe') === account.name), avShare });
  const list = accounts.map((a) => one(a, 1));
  const gainOf = (r) => Math.max(0, r.gain ?? 0);
  const av = list.filter((r) => r.kind === 'AV' && gainOf(r) > 0);
  if (av.length < 2) return list;
  // Contrats de plus de 8 ans : partage entre eux. Plus jeunes : partage avec tous les autres,
  // pour l'économie attendue le jour où ils y auront droit.
  const total = (rows) => rows.reduce((s, r) => s + gainOf(r), 0);
  const mature = total(av.filter((r) => r.unlocked !== false));
  return list.map((r, i) => (av.includes(r) ? one(accounts[i], gainOf(r) / (r.unlocked === false ? total(av) : mature)) : r));
}

/**
 * Synthèse globale des enveloppes issues de saleTax() : impôt total, plus-values imposables,
 * net après impôt, gain à attendre et parts respectives dans le patrimoine (taxPct vs gainPct).
 */
export function saleTaxSummary(results, totalValue) {
  // Enveloppes vides (ni valeur ni base) : absentes du tableau, donc pas comptées.
  const list = (results || []).filter((r) => r.value === undefined || r.value > 0 || r.basis);
  const known = list.filter((r) => r.tax !== null);
  const totalTax = known.reduce((s, r) => s + r.tax, 0);
  const totalGain = known.reduce((s, r) => s + Math.max(0, r.gain ?? 0), 0);
  const totalWait = list.reduce((s, r) => s + (r.waitSaving || 0), 0);
  const val = Number(totalValue) || 0;
  return {
    knownCount: known.length,
    totalCount: list.length,
    totalTax,
    totalGain,
    totalWait,
    netAfterTax: val - totalTax,
    taxPct: val > 0 ? (totalTax / val) * 100 : null,
    gainPct: val > 0 ? (totalGain / val) * 100 : null,
  };
}

// ------------------------------------------------------------------ plafonds de versements

/** Plafonds légaux de versements (2026) : PEA 150 000 €, PEA + PEA-PME 225 000 € au total. */
export const CONTRIBUTION_CEILINGS = { PEA: 150000, 'PEA-PME': 225000 };

/**
 * Remplissage du plafond de versements des PEA et PEA-PME.
 * Versé = versements avant le journal (saisis dans les réglages de l'enveloppe) + versements du journal.
 * Les retraits ne libèrent pas de plafond : seuls les versements comptent. Le plafond du PEA-PME est
 * ce qui reste des 225 000 € une fois les versements des PEA déduits.
 * Renvoie { [enveloppe]: { kind, ceiling, paid, remaining, pct, incomplete } } ; incomplete quand
 * l'enveloppe a été ouverte bien avant son premier versement du journal sans versements antérieurs saisis.
 */
export function contributionCeilings({ positions, movements, accounts }) {
  const list = accountList({ positions, movements, accounts }).filter((a) => CONTRIBUTION_CEILINGS[a.kind]);
  if (!list.length) return {};
  const byEnv = new Map();
  for (const m of movements || []) {
    if (m.type !== 'versement') continue;
    const k = norm(m.envelope);
    const e = byEnv.get(k) || { paid: 0, first: m.date };
    e.paid += num(m.amount) ?? 0;
    if (m.date < e.first) e.first = m.date;
    byEnv.set(k, e);
  }
  const rows = list.map((a) => {
    const j = byEnv.get(norm(a.name));
    const prior = num(a.contributions);
    const gapDays = a.opened && j?.first ? (Date.parse(j.first) - Date.parse(a.opened)) / 86400000 : null;
    const incomplete = prior === null && (!j || gapDays === null || gapDays > 31);
    return { name: a.name, kind: a.kind, paid: (prior ?? 0) + (j?.paid ?? 0), incomplete };
  });
  const peaPaid = rows.filter((r) => r.kind === 'PEA').reduce((s, r) => s + r.paid, 0);
  const out = {};
  for (const r of rows) {
    const ceiling = r.kind === 'PEA' ? CONTRIBUTION_CEILINGS.PEA : Math.max(0, CONTRIBUTION_CEILINGS['PEA-PME'] - Math.min(peaPaid, CONTRIBUTION_CEILINGS.PEA));
    out[r.name] = {
      kind: r.kind, ceiling, paid: r.paid, remaining: Math.max(0, ceiling - r.paid),
      pct: ceiling > 0 ? Math.min(100, (r.paid / ceiling) * 100) : 100, incomplete: r.incomplete,
    };
  }
  return out;
}

/** Versements encore possibles sur les PEA (hors PEA-PME), d'après contributionCeilings(). null sans PEA. */
function peaRoom(ceilings) {
  const rows = Object.values(ceilings || {}).filter((c) => c.kind === 'PEA');
  return rows.length ? Math.max(0, CONTRIBUTION_CEILINGS.PEA - rows.reduce((s, c) => s + c.paid, 0)) : null;
}

/**
 * Mois (AAAA-MM) où le PEA atteint son plafond si tous les apports prévus y vont, à partir du mois
 * suivant `from`. null : pas de PEA, plafond déjà atteint, ou pas atteint avant 40 ans.
 */
export function peaFullMonth(ceilings, settings, from = currentMonth()) {
  let room = peaRoom(ceilings);
  if (!(room > 0)) return null;
  for (let i = monthIndex(from) + 1; i <= monthIndex(from) + 480; i++) {
    room -= contributionFor(settings, monthFrom(i));
    if (room <= 0) return monthFrom(i);
  }
  return null;
}

/**
 * Portefeuille au début de la rente, pour l'impôt sur les retraits (withdrawalTax) :
 * - gainShare : part de gains = 1 − (versements réels restants + apports à venir) ÷ capital projeté.
 *   Les versements réels sont la base de l'onglet Fiscalité ; si celle d'une enveloppe est inconnue,
 *   estimation d'après la courbe (gainShareAt), known = false ;
 * - mix : valeur par enveloppe fiscale. Avec un PEA, les apports à venir y vont jusqu'à son plafond,
 *   puis en assurance-vie ; sans PEA, répartition actuelle ;
 * - peaFull : mois où le PEA est plein, s'il l'est avant la rente.
 */
export function renteProfile({ positions, movements, accounts, prices = [], settings, curve, goal, today: month = currentMonth() }) {
  const list = accountList({ positions, movements, accounts });
  const values = new Map();
  for (const p of (positions || []).filter(isLongTerm)) {
    const v = Math.max(0, positionValue(p));
    if (v > 0) values.set(taxGroup(p), (values.get(taxGroup(p)) || 0) + v);
  }
  const future = curve.rows.filter((r) => monthIndex(r.month) > monthIndex(month) && monthIndex(r.month) <= monthIndex(goal));

  const atGoal = curve.rows.filter((r) => monthIndex(r.month) <= monthIndex(goal)).at(-1);
  const capital = atGoal?.projection ?? null;
  const taxes = saleTaxes({ accounts: list, positions: positions || [], movements, prices });
  const known = capital > 0 && taxes.length > 0 && taxes.every((t) => t.basis !== null || !(t.value > 0));
  const paid = taxes.reduce((s, t) => s + (t.basis ?? 0), 0) + future.reduce((s, r) => s + r.contribution, 0);
  const gainShare = known ? Math.max(0, Math.min(0.95, 1 - paid / capital)) : gainShareAt(curve, goal);

  let room = peaRoom(contributionCeilings({ positions, movements, accounts }));
  let peaFull = null;
  if (room !== null) {
    const growth = (1 + (Number(curve.annualReturn) || 0) / 100) ** (1 / 12);
    for (const r of future) {
      for (const [g, v] of values) values.set(g, v * growth);
      const toPea = Math.max(0, Math.min(room, r.contribution));
      if (toPea > 0) values.set('PEA', (values.get('PEA') || 0) + toPea);
      if (r.contribution > toPea) values.set('AV', (values.get('AV') || 0) + r.contribution - toPea);
      if (toPea > 0 && toPea >= room) peaFull = r.month;
      room -= toPea;
    }
  }
  return { gainShare, known, peaFull, peaFirst: room !== null, mix: [...values].map(([group, value]) => ({ group, value })) };
}

const fmtPct = (v) => ui(`${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`, `${v.toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`);
const euro = (v) => ui(`${Math.round(v).toLocaleString('fr-FR')} €`, `€${Math.round(v).toLocaleString('en-GB')}`);
export const frDate = (d) => (d ? d.split('-').reverse().join('/') : '—');

/**
 * Enveloppes de la personne (noms des positions et du journal) avec leurs réglages :
 * [{ name, kind, opened, contributions, fee, feePeriod, saved }].
 */
export function accountList({ positions, movements, accounts }) {
  const names = new Set();
  for (const p of positions || []) names.add(p.envelope || 'Sans enveloppe');
  for (const m of movements || []) if (m.envelope) names.add(m.envelope);
  for (const a of accounts || []) if (a.name) names.add(a.name);
  const saved = new Map((accounts || []).map((a) => [a.name, a]));
  return [...names]
    .map((name) => {
      const a = saved.get(name);
      const ps = (positions || []).filter((p) => (p.envelope || 'Sans enveloppe') === name);
      return {
        name,
        kind: a?.kind || guessKind(name, ps),
        opened: a?.opened || null,
        contributions: a?.contributions ?? null,
        fee: a?.fee ?? null,
        feePeriod: a?.feePeriod || null,
        perfHeldOnly: !!a?.perfHeldOnly,
        broker: a?.broker || null,
        logo: a?.logo || null,
        saved: !!a,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

// ------------------------------------------------------------------ frais de gestion

/** Enveloppes qui prélèvent des frais de gestion en parts (assurance-vie, PER). */
export const FEE_KINDS = ['AV', 'PER'];

const daysInMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
/** Dernier jour d'un mois « AAAA-MM ». */
export const monthEnd = (month) => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

/** Rythme de prélèvement des frais de gestion : mois (défaut) ou trimestre. */
export const FEE_PERIODS = { mois: ui('par mois', 'monthly'), trimestre: ui('par trimestre', 'quarterly') };

const addMonths = (month, n) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

/**
 * Cours d'une ligne valable au jour « end » (frais de gestion) : le plus récent des cours datés
 * connus à cette date (cours actuel s'il n'est pas postérieur, cours enregistrés, cours payés),
 * qu'il y ait eu ou non un mouvement depuis. Prix actuel sans date : en dernier recours seulement
 * (il ne change que le montant affiché, pas les parts prélevées).
 */
function feePriceAt(p, own, stored, end) {
  const current = num(p.price);
  let best = current > 0 && p.priceDate && p.priceDate <= end ? { date: p.priceDate, price: current } : null;
  for (const x of stored || []) if (x.date <= end && x.price > 0 && (!best || x.date > best.date)) best = x;
  for (const m of own) {
    const mp = m.date <= end ? marketPrice(m) : null;
    if (mp && (!best || m.date > best.date)) best = { date: m.date, price: mp };
  }
  return best?.price ?? null;
}

/**
 * Frais de gestion à prélever en parts à la fin du mois « AAAA-MM », ligne par ligne,
 * pour les enveloppes qui ont un taux annuel (accounts[].fee, en %) : chaque mois
 * (valeur × taux / 12) ou, avec feePeriod « trimestre », en fin de mars, juin,
 * septembre et décembre (valeur × taux / 4) ; au prorata des jours détenus sur la
 * première période. Seules les lignes déjà suivies dans le journal sont concernées, et
 * une ligne qui a déjà ses frais sur la période est laissée.
 * Renvoie [{ movement, key, quantity }] (mouvements « frais » datés du dernier jour du mois).
 */
export function managementFees({ positions, movements, accounts, month, prices = [] }) {
  const end = monthEnd(month);
  const out = [];
  const ms = movements || [];
  const stored = prices instanceof Map ? prices : priceIndex(prices);
  for (const a of accounts || []) {
    const rate = num(a.fee);
    if (!(rate > 0) || (a.kind && !FEE_KINDS.includes(a.kind))) continue;
    const quarterly = a.feePeriod === 'trimestre';
    if (quarterly && Number(month.slice(5, 7)) % 3 !== 0) continue;
    const months = quarterly ? [addMonths(month, -2), addMonths(month, -1), month] : [month];
    const start = `${months[0]}-01`;
    const periodDays = (ts(end) - ts(start)) / DAY + 1;
    // Lignes de l'enveloppe : positions actuelles, plus celles vendues depuis la fin du mois
    // (encore détenues à cette date d'après le journal).
    const lines = new Map();
    for (const p of positions || []) if (norm(p.envelope) === norm(a.name) && !lines.has(positionKey(p))) lines.set(positionKey(p), p);
    for (const m of ms) if (m.label && norm(m.envelope) === norm(a.name) && !lines.has(positionKey(m))) lines.set(positionKey(m), { envelope: m.envelope, label: m.label, isin: m.isin || null, quantity: 0, price: null });
    for (const [key, p] of lines) {
      const own = ms.filter((m) => m.label && positionKey(m) === key);
      const first = own.reduce((d, m) => (d && d < m.date ? d : m.date), null);
      if (!first || first > end) continue;
      // Rattrapage d'un mois passé : parts détenues à la fin du mois (journal) et dernier cours
      // connu à cette date, pas les parts et le cours d'aujourd'hui.
      const later = own.some((m) => m.date > end);
      const q = later ? ledger(own.filter((m) => m.date <= end)).get(key)?.quantity ?? 0 : num(p.quantity);
      const price = feePriceAt(p, own, stored.get(key), end);
      if (!(q > 0) || !(price > 0)) continue;
      if (own.some((m) => m.type === 'frais' && months.some((mo) => m.date.startsWith(`${mo}-`)))) continue;
      const share = first > start ? ((ts(end) - ts(first)) / DAY + 1) / periodDays : 1;
      const amount = Math.round(q * price * (rate / 100 / (quarterly ? 4 : 12)) * share * 100) / 100;
      if (!(amount > 0)) continue;
      const quantity = Math.round((amount / price) * 1e6) / 1e6;
      if (!(quantity > 0)) continue;
      out.push({
        key,
        quantity,
        movement: {
          date: end, type: 'frais', envelope: p.envelope, label: p.label, isin: p.isin || null, quantity, price, amount, fees: null,
          note: `Frais de gestion de ${String(rate).replace('.', ',')} %/an ${FEE_PERIODS[quarterly ? 'trimestre' : 'mois']} (calcul automatique)`,
        },
      });
    }
  }
  return out;
}
