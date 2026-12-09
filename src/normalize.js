// Rapprochement des sociétés entre sources et nettoyage des lignes hors actions.
//
// « NVIDIA » (MSCI), « NVIDIA CORP » (iShares) et « Nvidia Corporation » doivent
// tomber sur la même ligne. Même chose pour les classes d'actions (Alphabet A/C,
// Berkshire B…) : l'objectif est l'exposition par société.

import { countryCode } from './countries.js';

// Formes juridiques, classes d'actions, bruit de cotation.
const DROP = new Set([
  'INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'COS', 'COMPANIES', 'LTD', 'LIMITED', 'PLC',
  // KGAA est gardé : « MERCK KGAA » (Allemagne) n'est pas « MERCK & CO » (États-Unis).
  'SA', 'AG', 'NV', 'SE', 'ASA', 'AB', 'SPA', 'OYJ', 'AS', 'LLC', 'LP', 'SAB', 'DE', 'CV',
  'BHD', 'TBK', 'PCL', 'PJSC', 'JSC', 'KK', 'THE', 'AND', 'ORD', 'SHS', 'SHARES', 'REG', 'REGISTERED',
  'NPV', 'ADR', 'ADS', 'GDR', 'SPONSORED', 'UNSPONSORED', 'NEW', 'COMMON', 'STOCK', 'PREF', 'PRF',
  'NON', 'VOTING', 'NVTG', 'CLASS', 'CL', 'SER', 'SERIES', 'PAR', 'USD', 'EUR', 'REIT',
  'ACT', 'ACTION', 'ACTIONS', 'NOM', 'PORT', // « ACT.A », « NOM. », « AU PORT. » dans les libellés français
]);
// Mots génériques présents ou non selon la source (« AIRBUS » / « AIRBUS GROUP »,
// « ASML » / « ASML HOLDING ») : retirés après normalisation des abréviations.
const GENERIC = new Set(['GRP', 'HLDG']);
// Abréviations ramenées à une forme unique.
const CANON = {
  MANUFACTURING: 'MFG',
  HOLDINGS: 'HLDG', HOLDING: 'HLDG', HLDGS: 'HLDG', HOLDG: 'HLDG',
  GROUP: 'GRP',
  INTERNATIONAL: 'INTL',
  TECHNOLOGIES: 'TECH', TECHNOLOGY: 'TECH', TECHNOLOG: 'TECH',
  INDUSTRIES: 'IND', INDUSTRIAL: 'IND', INDS: 'IND',
  FINANCIAL: 'FIN', FINL: 'FIN',
  SERVICES: 'SVC', SERVICE: 'SVC', SVCS: 'SVC',
  SYSTEMS: 'SYS', SYSTEM: 'SYS',
  PHARMACEUTICALS: 'PHARMA', PHARMACEUTICAL: 'PHARMA', PHARM: 'PHARMA',
  COMMUNICATIONS: 'COMM', COMMUNICATION: 'COMM', COMMS: 'COMM',
  LABORATORIES: 'LABS', LAB: 'LABS',
  SEMICONDUCTOR: 'SEMI', SEMICONDUCTORS: 'SEMI', SEMICON: 'SEMI', SEMICONDUCT: 'SEMI',
  PROPERTIES: 'PPTY', PROPERTY: 'PPTY', PPTYS: 'PPTY',
  MANAGEMENT: 'MGMT',
  BANCORPORATION: 'BANCORP',
  GPO: 'GRUPO', BCO: 'BANCO', BK: 'BANK',
  ENTERPRISES: 'ENTPR', ENTERPRISE: 'ENTPR',
  RESOURCES: 'RES', RESOURCE: 'RES',
  SOLUTIONS: 'SOL', SOLUTION: 'SOL',
  PLATFORMS: 'PLATFORM',
};

// Suffixes de classe ou de catégorie d'action, retirés seulement en fin de nom :
// « VALE ON », « PETROBRAS PN » (Brésil), « RWE STAMM », « FIN RICHEMONT NAMEN »,
// « ROCHE HOLDING PART », « FEMSA UNIT UBD », « INDUSTRIAS PENOLES CP ».
const CLASS_SUFFIX = new Set([
  'ON', 'PN', 'PNA', 'PNB', 'PNC', 'UNIT', 'UNITS', 'UNT', 'NAMEN', 'STAMM', 'PART', 'PS', 'CP', 'CPO', 'UBD', 'UBL', 'CDI',
]);

const NON_EQUITY_NAME = new RegExp(
  '\\b(CASH|COLLATERAL|MARGIN|FUTURES?|FUT|SWAPS?|FORWARDS?|MONEY MARKET|TREASURY BILL|T-BILL|' +
    'CURRENCY|US DOLLAR|LIQUIDIT[EÉ]S?|BLK CSH|FX SPOT)\\b',
  'i',
);
// Actions, y compris certificats de dépôt (ADR / GDR) et foncières cotées (REIT).
// Vanguard : EQ.STOCK, EQ.REIT, EQ.PREF (actions de préférence), EQ.DRCPT (certificats de dépôt),
// EQ.FSH (actions « foreign shares », Thaïlande) ; ses droits (EQ.RIGHT) restent exclus.
const EQUITY_ASSET_CLASS = /equit|stock|action|share|\b(adr|gdr|ads)\b|deposit[ao]ry|reit|^eq\.(pref|drcpt|fsh)$/i;

const asciiUpper = (text) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase();

/** Mots significatifs d'un nom de société (sans forme juridique, classe d'action ni mots génériques). */
export function nameTokens(name) {
  if (!name) return [];
  const text = asciiUpper(String(name))
    // Pays de cotation ajouté par MSCI : « NEBIUS GROUP A(NL) », « TENCENT HOLDINGS LI (CN) ».
    // « (WW) » de « GRAINGER (WW) » n'est pas un pays : seuls les codes pays connus sont retirés.
    // « (HK-C) » (actions A chinoises) est gardé : retiré, « NEW CHINA LIFE INS H » et
    // « CHINA LIFE INS A (HK-C) », deux sociétés distinctes, auraient la même clé.
    .replace(/\(\s*([A-Z]{2})\s*\)\s*$/, (m, code) => (countryCode(code) === code ? ' ' : m))
    // Description de titres jumelés ajoutée par certains émetteurs : « UNIBAIL-RODAMCO-WESTFIELD SE
    // STAPLED SECS CONS OF 1 SH UNIBAIL RODAMCO + 1 SH WFD UNIB ROD » est « UNIBAIL-RODAMCO-WESTFIELD ».
    .replace(/\s(STAPLED|PAIRED)\b.*$/, ' ')
    // « MCDONALD'S » (MSCI) / « MCDONALDS » (iShares), « LOWE'S » / « LOWES ».
    .replace(/([A-Z])['’`]S\b/g, '$1S')
    // Apostrophe perdue par l'émetteur : « MCDONALD S » est « MCDONALD'S » (seulement en fin de nom).
    .replace(/([A-Z]{3,}) S\s*$/, '$1S')
    .replace(/[()]/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ');
  const tokens = text
    .split(' ')
    .filter(Boolean)
    .filter((t) => !DROP.has(t))
    .map((t) => CANON[t] || t)
    .filter((t) => !GENERIC.has(t));
  while (tokens.length > 1 && (/^[A-Z]$/.test(tokens.at(-1)) || CLASS_SUFFIX.has(tokens.at(-1)))) tokens.pop();
  return tokens;
}

/** Clé de rapprochement insensible à la forme juridique, la classe d'action et l'ordre des mots. */
export function companyKey(name) {
  if (!name) return '';
  const tokens = nameTokens(name);
  if (!tokens.length) return asciiUpper(String(name)).replace(/\s+/g, '');
  return [...tokens].sort().join('');
}

// ------------------------------------------------------------------ rapprochement souple
// Les sources abrègent différemment : « AUTOMATIC DATA PROCESS » (MSCI) et
// « AUTOMATIC DATA PROCESSING INC » (iShares), « HUNT (J.B.) TRANSPORT » et
// « J B HUNT TRANSPORT SERVICES INC ». Sans ISIN commun, la clé exacte ne suffit
// pas. Règle, volontairement stricte pour ne pas fusionner deux sociétés :
//   - chaque mot du nom le plus court correspond à un mot distinct de l'autre
//     (identique, ou début de mot d'au moins 4 lettres : PROCESS / PROCESSING) ;
//   - le nom le plus court a au moins 2 mots, sauf si les deux en ont autant ;
//   - le nom le plus long a au plus 2 mots de plus ;
//   - exception pour le dernier mot d'un nom d'au moins 3 mots : MSCI coupe les
//     noms à 24 caractères (« TAKE-TWO INTERACTIVE SOF »), un début de 3 lettres
//     suffit alors.

const MIN_PREFIX = 4;
const MIN_TRUNCATED = 3;
const MAX_EXTRA = 2;

const tokenMatches = (a, b, min = MIN_PREFIX) =>
  a === b || (a.length >= min && b.length >= min && (b.startsWith(a) || a.startsWith(b)));

/** Vrai si les mots `short` sont tous retrouvés, chacun dans un mot distinct de `long`. */
export function fuzzyTokensMatch(short, long) {
  if (!short.length || short.length > long.length) return false;
  if (long.length - short.length > MAX_EXTRA) return false;
  // Un seul mot : il faudrait l'identité (déjà couverte par companyKey). Un simple
  // début de mot fusionnerait « VALE » et « VALEO », « PRIO » et « PRIORTECH ».
  if (short.length < 2) return false;
  const used = new Set();
  for (const [k, t] of short.entries()) {
    const i = long.findIndex((u, j) => {
      if (used.has(j)) return false;
      const truncated =
        (k === short.length - 1 && short.length >= 3) || (j === long.length - 1 && long.length >= 3);
      return tokenMatches(t, u, truncated ? MIN_TRUNCATED : MIN_PREFIX);
    });
    if (i < 0) return false;
    used.add(i);
  }
  return true;
}

// Rapprochement lâche, réservé au complément pays / secteur (jamais à la fusion
// de sociétés) : une erreur n'y coûte qu'un pays, et l'appelant exige en plus que
// les meilleurs candidats s'accordent sur ce pays.
//   - un mot peut être l'abréviation d'un autre : même première lettre et lettres
//     dans l'ordre, 3 lettres au moins (« NATL » / « NATIONAL », « MATRLS » /
//     « MATERIALS »), ou début de mot d'au moins 3 lettres ;
//   - au moins un mot de 4 lettres ou plus est identique des deux côtés ;
//   - le nom court peut n'avoir qu'un mot (3 lettres ou plus) s'il est
//     exactement le premier mot du nom long (« JABIL » / « JABIL CIRCUIT », « LVMH » / « LVMH MOET HENNESSY ») ;
//   - le nom long a au plus 3 mots de plus.
const isAbbreviation = (a, b) => {
  if (a.length < 3 || a.length >= b.length || a[0] !== b[0] || /\d/.test(a + b)) return false;
  let j = 0;
  for (const ch of b) if (ch === a[j]) j++;
  return j === a.length;
};
const looseTokenMatches = (a, b) =>
  tokenMatches(a, b, MIN_TRUNCATED) || isAbbreviation(a, b) || isAbbreviation(b, a);

/** Nombre de mots rapprochés (0 si les noms ne correspondent pas). */
export function looseTokensMatch(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!short.length || long.length - short.length > MAX_EXTRA + 1) return 0;
  if (short.length === 1) return short[0].length >= MIN_TRUNCATED && short[0] === long[0] ? 1 : 0;
  // Au moins un mot de 4 lettres ou plus identique des deux côtés : des débuts de
  // mots et des abréviations seuls (« HUA HONG SC » / « HUATAI SECURITIES ») ne suffisent pas.
  if (!short.some((t) => t.length >= MIN_PREFIX && long.includes(t))) return 0;
  const used = new Set();
  for (const t of short) {
    const i = long.findIndex((u, j) => !used.has(j) && looseTokenMatches(t, u));
    if (i < 0) return 0;
    used.add(i);
  }
  return short.length;
}

export function fuzzyNamesMatch(a, b) {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  return ta.length <= tb.length ? fuzzyTokensMatch(ta, tb) : fuzzyTokensMatch(tb, ta);
}

// Les 3 premières lettres d'un mot (ou le mot entier s'il est court) servent
// d'index : deux mots qui se correspondent partagent toujours cette clé.
const bucketOf = (token) => token.slice(0, MIN_TRUNCATED);

/**
 * Index de noms pour retrouver, parmi beaucoup, ceux qui correspondent à un nom
 * selon la règle ci-dessus. Chaque entrée porte un identifiant libre.
 */
export class FuzzyIndex {
  constructor() {
    this.entries = [];
    this.buckets = new Map();
    this.letters = new Map(); // première lettre de chaque mot → entrées (pour findLoose)
  }

  add(id, name) {
    const tokens = nameTokens(name);
    if (!tokens.length) return;
    const entry = { id, tokens };
    this.entries.push(entry);
    for (const b of new Set(tokens.map(bucketOf))) {
      if (!this.buckets.has(b)) this.buckets.set(b, []);
      this.buckets.get(b).push(entry);
    }
    for (const l of new Set(tokens.map((t) => t[0]))) {
      if (!this.letters.has(l)) this.letters.set(l, []);
      this.letters.get(l).push(entry);
    }
  }

  /**
   * Identifiants des entrées d'au moins autant de mots que `name` qui lui
   * correspondent. Toute paire a un côté « plus court ou égal » : chercher depuis
   * ce côté suffit à toutes les trouver. Chaque mot de `name` devant figurer dans
   * le candidat, on ne parcourt que le groupe d'index le plus petit.
   */
  find(name) {
    const tokens = nameTokens(name);
    if (!tokens.length) return [];
    let smallest = null;
    for (const t of tokens) {
      const bucket = this.buckets.get(bucketOf(t)) || [];
      if (!smallest || bucket.length < smallest.length) smallest = bucket;
    }
    const ids = new Set();
    for (const c of smallest) {
      if (c.tokens.length >= tokens.length && fuzzyTokensMatch(tokens, c.tokens)) ids.add(c.id);
    }
    return [...ids];
  }

  /**
   * Rapprochement lâche (looseTokensMatch), dans les deux sens : identifiants des
   * entrées qui partagent le plus de mots avec `name` (« CUMMINS INDIA KIRLOSKAR »
   * retient Cummins India plutôt que Cummins Inc).
   */
  findLoose(name) {
    // « (HK-C) » (actions A chinoises) ne gêne pas ici : seul le pays est cherché.
    const tokens = nameTokens(String(name).replace(/\(\s*HK-C\s*\)\s*$/i, ''));
    if (!tokens.length) return [];
    let best = 0;
    let ids = [];
    // Une abréviation ne partage que sa première lettre avec le mot complet.
    for (const c of this.letters.get(tokens[0][0]) || []) {
      const score = looseTokensMatch(tokens, c.tokens);
      if (!score || score < best) continue;
      if (score > best) [best, ids] = [score, []];
      ids.push(c.id);
    }
    return [...new Set(ids)];
  }
}

export function isEquityRow(row, useAssetClass) {
  if (useAssetClass) return Boolean(row.assetClass && EQUITY_ASSET_CLASS.test(row.assetClass));
  return !NON_EQUITY_NAME.test(row.name || '');
}

/**
 * Garde les actions, retire les poids nuls ou négatifs et ramène la somme à 1.
 * Renvoie aussi des statistiques pour afficher ce qui a été retiré.
 */
export function cleanHoldings(rows) {
  const rawSum = rows.reduce((s, r) => s + r.weight, 0);
  let useAssetClass = rows.some((r) => r.assetClass);
  // Colonne présente mais aucune ligne reconnue comme action : elle ne veut rien dire.
  if (useAssetClass && !rows.some((r) => isEquityRow(r, true))) useAssetClass = false;
  const kept = [];
  const dropped = [];
  for (const row of rows) (isEquityRow(row, useAssetClass) && row.weight > 0 ? kept : dropped).push(row);
  const total = kept.reduce((s, r) => s + r.weight, 0);
  if (total <= 0) throw new Error('Aucune ligne action avec un poids positif.');
  const droppedWeight = dropped.reduce((s, r) => s + Math.max(r.weight, 0), 0);
  return {
    holdings: kept.map((r) => ({ ...r, weight: r.weight / total })),
    stats: {
      rawWeightSum: rawSum,
      rowsTotal: rows.length,
      rowsKept: kept.length,
      rowsDropped: dropped.length,
      droppedWeightShare: rawSum ? droppedWeight / rawSum : 0,
      droppedExamples: dropped.sort((a, b) => b.weight - a.weight).slice(0, 5).map((r) => r.name),
    },
  };
}
