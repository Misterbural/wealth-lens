// Petits logos ronds pour donner un repère visuel aux lignes : émetteurs d'ETF,
// indices, cryptos, banques, classes d'actifs. Deux sortes :
//  - img : logo fourni avec le projet, mis en pastille ronde (public/logos/etablissements/ et pictos/, servi en /logos/) ;
//  - svg : pictogramme dessiné ici (classes d'actifs, cryptos, drapeaux…).
// Module pur, partagé par le site /patrimoine et l'appli /app (servi en /brand-logos.js).

const T = (txt, size = 11, fill = '#fff', weight = 800, y = 16.2, x = 12) =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="Inter,system-ui,Arial,sans-serif" letter-spacing="-0.3">${txt}</text>`;
const S = 'fill="none" stroke="#fff" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"';
// Pictogramme un peu réduit pour tenir dans le rond.
const inner = (svg, k = 0.82) => `<g transform="translate(12 12) scale(${k}) translate(-12 -12)">${svg}</g>`;
const star = (cx, cy, r) => {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.42 : r;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(2)},${(cy + rr * Math.sin(a)).toFixed(2)}`);
  }
  return `<polygon points="${pts.join(' ')}"/>`;
};
const EU_STARS = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  return star(12 + 6.3 * Math.sin(a), 12 - 6.3 * Math.cos(a), 1.25);
}).join('');
const US_STRIPES = Array.from({ length: 7 }, (_, i) => `<rect x="0" y="${i * 3.43}" width="24" height="1.72" fill="#c8102e"/>`).join('');

const US_FLAG = `${US_STRIPES}<rect x="0" y="0" width="11" height="10.3" fill="#3c3b6e"/><g fill="#fff">${star(3, 2.8, 1.1)}${star(7.4, 2.8, 1.1)}${star(5.2, 5.4, 1.1)}${star(3, 8, 1.1)}${star(7.4, 8, 1.1)}</g>`;

/** Chaque logo : { img } (fichier rond) ou { bg, svg } (contenu SVG dans une boîte 24×24). badge : petit repère en bas à droite. */
export const LOGOS = {
  // Logos fournis (fichiers ronds).
  amundi: { img: 'etablissements/amundi' },
  ishares: { img: 'etablissements/ishares' },
  ubs: { img: 'etablissements/ubs' },
  iam: { img: 'etablissements/independance-am' },
  iroko: { img: 'etablissements/iroko' },
  saxo: { img: 'etablissements/saxo' },
  sofidy: { img: 'etablissements/sofidy' },
  boursobank: { img: 'etablissements/boursobank' },
  cnp: { img: 'etablissements/cnp-assurances' },
  louve: { img: 'etablissements/louve-invest' },
  sg: { img: 'etablissements/societe-generale' },
  remake: { img: 'etablissements/remake' },
  atland: { img: 'etablissements/atland-voisin' },
  alderan: { img: 'etablissements/alderan' },
  carmignac: { img: 'etablissements/carmignac' },
  ecofi: { img: 'etablissements/ecofi' },
  ostrum: { img: 'etablissements/ostrum' },
  earth: { img: 'pictos/terre' },
  earthUp: { img: 'pictos/terre', badge: 'up' },
  earth2x: { img: 'pictos/terre', badge: '2×' },
  // Drapeaux.
  usa: { bg: '#fff', svg: US_FLAG },
  usa2x: { bg: '#fff', svg: US_FLAG, badge: '2×' },
  eu: { bg: '#003399', svg: `<g fill="#ffcc00">${EU_STARS}</g>` },
  // Cryptos et portefeuille sans logo fourni.
  btc: { bg: '#f7931a', svg: inner('<g transform="rotate(12 12 12)"><path d="M9.2 7h4a2.3 2.3 0 0 1 0 4.6h-4m0 0h4.6a2.4 2.4 0 0 1 0 4.8H9.2zM9.2 7v9.4M10.8 5.4V7m2.4-1.6V7m-2.4 9.4V18m2.4-1.6V18" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g>') },
  eth: { bg: '#627eea', svg: inner('<path d="M12 4.6l4.4 7.4L12 14.6 7.6 12z" fill="#fff"/><path d="M7.6 13l4.4 6.4 4.4-6.4-4.4 2.6z" fill="#fff" opacity=".75"/>') },
  hype: { bg: '#0c2a25', svg: inner('<path d="M4.8 12c0-2.6 1.6-4 3.3-4 2.5 0 2.6 2.4 3.9 2.4S13.4 8 15.9 8c1.7 0 3.3 1.4 3.3 4s-1.6 4-3.3 4c-2.5 0-2.6-2.4-3.9-2.4S10.6 16 8.1 16c-1.7 0-3.3-1.4-3.3-4z" fill="#97fce4"/>', 0.78) },
  ledger: { bg: '#111111', svg: inner(`<g ${S}><path d="M6.5 10V6.5H10M14 6.5h3.5V10M17.5 14v3.5H14M10 17.5H6.5V14"/></g>`) },
  // Classes d'actifs et repères génériques.
  actions: { bg: '#3d3aa0', svg: inner(`<g ${S}><path d="M5.5 16.5l4.2-4.2 3 3 5.8-6.3"/><path d="M14.8 9h3.7v3.7"/></g>`) },
  scpi: { bg: '#2a9d8f', svg: inner(`<g ${S}><path d="M6.5 18.5V7.5l6-2.5v13.5M12.5 9.5l5 2v7M5 18.5h14"/><path d="M8.8 9.5v.1M8.8 12.5v.1M8.8 15.5v.1M15 13.5v.1M15 16v.1"/></g>`) },
  immo: { bg: '#8c6d4f', svg: inner(`<g ${S}><path d="M5.5 11.5L12 6l6.5 5.5M7.5 10v8.5h9V10"/><path d="M10.5 18.5v-4h3v4"/></g>`) },
  crypto: { bg: '#d9a520', svg: inner(`<g ${S}><path d="M12 5l6 3.5v7L12 19l-6-3.5v-7z"/><path d="M12 9.2l2.6 1.5v2.8L12 15l-2.6-1.5v-2.8z"/></g>`) },
  cash: { bg: '#5d9c45', svg: inner(`<g ${S}><path d="M15.8 8.2a4.6 4.6 0 1 0 0 7.6M6.6 10.8h6.2M6.6 13.4h6.2"/></g>`) },
  cashInvest: { bg: '#0e9472', svg: inner(`<g ${S}><path d="M12.6 10.2a3.6 3.6 0 1 0 0 6M6.2 12.2h4.8M6.2 14.2h4.8"/><path d="M13.6 9.8l4.9-4.9M14.9 4.9h3.6v3.6"/></g>`) },
  checking: { bg: '#3a9fd8', svg: inner(`<g ${S}><rect x="4.5" y="6.8" width="15" height="10.4" rx="2"/><path d="M4.5 10.4h15M7.5 14h3.5"/></g>`) },
  eurofund: { bg: '#5d9c45', svg: inner(`<g ${S}><path d="M12 4.8l6.2 2.3v4.6c0 3.7-2.6 6.3-6.2 7.6-3.6-1.3-6.2-3.9-6.2-7.6V7.1z"/></g>${T('€', 7.5, '#fff', 800, 14.4)}`) },
  bonds: { bg: '#7a5fc9', svg: inner(`<g ${S}><path d="M7.5 5.5h6.5l3 3v10h-9.5z"/><path d="M10 11.5h4.5M10 14.5h4.5"/></g>`) },
  savings: { bg: '#3a9fd8', svg: inner(`<g ${S}><path d="M6 10.5h12M7 10.5v6M10.3 10.5v6M13.7 10.5v6M17 10.5v6M5.5 18.5h13M12 5.5l6.5 3.5h-13z"/></g>`) },
  // Poches d'épargne et projets.
  piggy: { bg: '#c2588f', svg: inner(`<g ${S}><path d="M6.2 11.4c0-2.9 2.6-4.9 5.9-4.9 2.2 0 3.6.6 4.6 1.6l1.8-.8-.4 2.3c.5.6.8 1.2.9 1.9h1v2.4h-1.2c-.5 1-1.3 1.8-2.3 2.3v1.8h-2.2v-1.2c-.7.1-1.5.1-2.3 0v1.2H9.8v-1.8c-2.2-.9-3.6-2.6-3.6-4.8z"/><path d="M10.2 8.6c.9-.3 2-.4 3-.2"/><path d="M6.2 11.2c-.9 0-1.5-.6-1.5-1.4"/></g><circle cx="15.6" cy="10.4" r=".75" fill="#fff"/>`) },
  palm: { bg: '#e07a4f', svg: inner(`<g ${S}><path d="M12.6 19c.6-3.4.4-6.6-.8-9.6"/><path d="M11.8 9.4C10.4 7.2 7.6 6.6 5.4 7.8c2.2.1 4.2.9 6.4 1.6z"/><path d="M11.8 9.4c1.2-2.4 4-3.6 6.6-2.8-2.2.5-4.4 1.6-6.6 2.8z"/><path d="M11.8 9.4c-2.6-.2-4.8 1.4-5.6 3.8 1.6-1.6 3.6-2.8 5.6-3.8z"/><path d="M11.8 9.4c2.6.2 4.6 2 5 4.4-1.4-1.8-3.2-3.2-5-4.4z"/><path d="M8.5 19h8"/></g>`) },
  project: { bg: '#3a9fd8', svg: inner(`<g ${S}><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="3.5"/><circle cx="12" cy="12" r=".6" fill="#fff"/></g>`) },
  other: { bg: '#8790a2', svg: '<g fill="#fff"><circle cx="8" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="16" cy="12" r="1.3"/></g>' },
};
/** Built-in image files served under /logos/<name>.png. */
export const LOGO_FILES = [...new Set(Object.values(LOGOS).map((l) => l.img).filter(Boolean))];

/** Built-in brokers & financial institutions selectable for accounts/envelopes. */
export const INSTITUTION_LIST = [
  { id: 'boursobank', label: 'BoursoBank' },
  { id: 'saxo', label: 'Saxo Bank' },
  { id: 'sg', label: 'Société Générale' },
  { id: 'cnp', label: 'CNP Assurances' },
  { id: 'louve', label: 'Louve Invest' },
  { id: 'ledger', label: 'Ledger' },
  { id: 'amundi', label: 'Amundi' },
  { id: 'ishares', label: 'iShares / BlackRock' },
  { id: 'ubs', label: 'UBS' },
  { id: 'iam', label: 'Indépendance AM' },
  { id: 'iroko', label: 'Iroko' },
  { id: 'sofidy', label: 'Sofidy' },
  { id: 'remake', label: 'Remake' },
  { id: 'atland', label: 'Atland Voisin' },
  { id: 'alderan', label: 'Alderan' },
  { id: 'carmignac', label: 'Carmignac' },
  { id: 'ecofi', label: 'Ecofi' },
  { id: 'ostrum', label: 'Ostrum' },
];

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const RULES = (rules, text) => rules.find(([re]) => re.test(text))?.[1] || null;

const ISSUERS = [
  [/\bamundi\b|\blyxor\b/, 'amundi'],
  [/\bishares\b|\bblackrock\b/, 'ishares'],
  [/\bubs\b/, 'ubs'],
  [/independance/, 'iam'],
  [/\biroko\b/, 'iroko'],
  [/sofid/, 'sofidy'],
  [/remake/, 'remake'],
  [/atland|epargne pierre/, 'atland'],
  [/alderan|activimmo/, 'alderan'],
  [/carmignac/, 'carmignac'],
  [/ecofi/, 'ecofi'],
  [/ostrum/, 'ostrum'],
];
const COINS = [
  [/\bbitcoin\b|\bbtc\b/, 'btc'],
  [/\bethereum\b|\beth\b|\bether\b/, 'eth'],
  [/hyperliquid|\bhype\b/, 'hype'],
];
// Recognized brokers and institutions matched by explicit broker field or institution name in the label.
const INSTITUTIONS = [
  [/bourso/, 'boursobank'],
  [/societe generale|\bsg\b/, 'sg'],
  [/\bsaxo\b/, 'saxo'],
  [/\bledger\b/, 'ledger'],
  [/\bcnp\b|lucya/, 'cnp'],
  [/\blouve\b/, 'louve'],
  [/\bscpi\b/, 'scpi'],
  ...ISSUERS,
];
const LEVERAGED = /x ?2\b|2x|levier|leverag/;
const US = /nasdaq|\busa?\b|s&p/;
const INDICES = [
  [{ test: (t) => LEVERAGED.test(t) && US.test(t) }, 'usa2x'],
  [LEVERAGED, 'earth2x'],
  [/momentum/, 'earthUp'],
  [US, 'usa'],
  [/europe|independance|\beuro\b|stoxx/, 'eu'],
  [/acwi|global|monde|world|msci/, 'earth'],
  [/oblig|bond|credit/, 'bonds'],
];
const CLASSES = {
  actions: 'actions', equities: 'actions', scpi: 'scpi', 'reits / scpi': 'scpi', immobilier: 'immo', 'real estate': 'immo',
  crypto: 'crypto', liquidites: 'cash', cash: 'cash', 'fonds euros': 'eurofund', 'euro funds': 'eurofund',
  obligations: 'bonds', bonds: 'bonds', autre: 'other', other: 'other',
  epargne: 'piggy', savings: 'piggy', 'liquidites a investir': 'cashInvest', 'cash to invest': 'cashInvest',
  'comptes courants': 'checking', 'checking accounts': 'checking',
};

/** Asset class icon key. */
export const classLogo = (name) => CLASSES[norm(name)] || null;
const SAVINGS_POCKETS = [
  [/precaution|securite|urgence|matelas|safety|emergency/, 'piggy'],
  [/loisir|vacance|voyage|travel|holiday/, 'palm'],
  [/immo|maison|appart|residence|house|home/, 'immo'],
  [/projet|objectif|project|goal/, 'project'],
];
export const pocketLogo = (name) => RULES(INDICES, norm(name)) || RULES(SAVINGS_POCKETS, norm(name)) || classLogo(name);

/** Broker / institution logo key for an account/envelope (uses explicit account.logo or account.broker first). */
export function envelopeLogo(name, accounts = null) {
  if (Array.isArray(accounts) && name) {
    const acc = accounts.find((a) => a && norm(a.name) === norm(name));
    if (acc?.logo) return acc.logo;
    if (acc?.broker) {
      const byBroker = RULES(INSTITUTIONS, norm(acc.broker));
      if (byBroker) return byBroker;
    }
  }
  return RULES(INSTITUTIONS, norm(name));
}

/** Portfolio line icon key: fund issuer, crypto, account broker for cash, or asset class. */
export function lineLogo(p = {}, accounts = null) {
  const label = norm(p.label);
  const cls = norm(p.assetClass);
  if (cls === 'crypto') return RULES(COINS, label) || 'crypto';
  const issuer = RULES(ISSUERS, label);
  if (issuer) return issuer;
  if (cls === 'liquidites' || cls === 'cash') return envelopeLogo(p.envelope, accounts) || (/livret|ldds|lep|pel|savings/.test(label) ? 'savings' : 'cash');
  if (cls === 'actions' || cls === 'equities') return RULES(INDICES, label) || 'actions';
  return classLogo(p.assetClass) || 'other';
}

// Monogramme de repli : initiales sur une teinte stable tirée du nom.
const MONO = ['#3d3aa0', '#e07a4f', '#2a9d8f', '#c2588f', '#5d9c45', '#7a5fc9', '#3a9fd8', '#8c6d4f'];
function initials(name) {
  const words = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 1 && words[0].length <= 3) return words[0].toUpperCase(); // PEA, CTO, PEE
  return ((words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)) || '?').toUpperCase();
}
function mono(name) {
  let h = 0;
  for (const c of String(name || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  const txt = initials(name).replace(/[<&>]/g, '');
  return { bg: MONO[h % MONO.length], svg: T(txt, txt.length > 2 ? 7 : 8.5, '#fff', 700, 15) };
}

const badgeHtml = (b) => {
  if (!b) return '';
  if (b === 'rec') {
    return '<b class="lb lb-rec" title="Abonnement récurrent"><svg viewBox="0 0 10 10"><path d="M7.6 6.7A3 3 0 1 1 7.7 3.6M7.9 1.3v2.4H5.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></b>';
  }
  return `<b class="lb">${b === 'up' ? '<svg viewBox="0 0 10 10"><path d="M5 8V2.5M2.6 4.8L5 2.4l2.4 2.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' : b}</b>`;
};

const escAttr = (s) => String(s ?? '').replace(/["<>]/g, '');

// Pictogrammes vectoriels 24×24 monochromes blancs pour les catégories budgétaires.
const BS = 'fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const bi = (paths, k = 0.8) => inner(`<g ${BS}>${paths}</g>`, k);

const BUDGET_ICONS = {
  // Logement
  home: bi('<path d="M4.5 11.2L12 5l7.5 6.2"/><path d="M6.8 9.8V19h10.4V9.8"/><path d="M10.2 19v-4.8h3.6V19"/>'),
  key: bi('<circle cx="8.2" cy="15.2" r="3.2"/><path d="M10.5 12.9l7.3-7.3M15.4 8l2 2M17.3 6.1l1.8 1.8"/>'),
  bolt: bi('<path d="M13.2 4.5L6.5 13h5l-1 6.5 7-8.5h-5z"/>'),
  wifi: bi('<path d="M4.8 9.6a10.2 10.2 0 0 1 14.4 0"/><path d="M7.5 12.6a6.4 6.4 0 0 1 9 0"/><path d="M10.1 15.5a2.7 2.7 0 0 1 3.8 0"/><circle cx="12" cy="18.2" r="1.1" fill="#fff" stroke="none"/>'),
  shield: bi('<path d="M12 4.5l6.5 2.4v4.8c0 3.9-2.7 6.7-6.5 8-3.8-1.3-6.5-4.1-6.5-8V6.9z"/><path d="M9.4 12.2l1.8 1.8 3.6-3.8"/>'),
  wrench: bi('<path d="M15.4 5.4a4.2 4.2 0 0 0-5 5.4l-4.6 4.6a1.65 1.65 0 0 0 2.3 2.3l4.6-4.6a4.2 4.2 0 0 0 5.4-5l-2.3 2.3-2.7-2.7z"/>'),
  // Alimentation
  utensils: bi('<path d="M6.8 5.2v4.8a2.2 2.2 0 0 0 4.4 0V5.2M9 5.2V19M15.2 19V5.2c1.8.4 2.8 2.4 2.8 5.4v2.2h-2.8"/>'),
  cart: bi('<path d="M4.5 6.5h2.2l1.8 7.8h8.6l1.7-5.5H7.3"/><circle cx="9.6" cy="17.6" r="1.2" fill="#fff" stroke="none"/><circle cx="16.2" cy="17.6" r="1.2" fill="#fff" stroke="none"/>'),
  // Transports
  train: bi('<rect x="6.5" y="4.8" width="11" height="11.2" rx="2.5"/><path d="M6.5 11.2h11M9.2 16l-1.7 3M14.8 16l1.7 3M8.2 18h7.6"/><circle cx="9.4" cy="13.6" r=".85" fill="#fff" stroke="none"/><circle cx="14.6" cy="13.6" r=".85" fill="#fff" stroke="none"/>'),
  fuel: bi('<path d="M5.2 18.8V6.8a1.6 1.6 0 0 1 1.6-1.6h5.2a1.6 1.6 0 0 1 1.6 1.6v12M4.4 18.8h10.2M7.2 8.2h4.4v3.2H7.2zM13.6 9.6h1.4a1.4 1.4 0 0 1 1.4 1.4v4.2a1.3 1.3 0 0 0 2.6 0V9.5l-2-2"/>'),
  car: bi('<path d="M5.4 12.8l1.4-4a2 2 0 0 1 1.9-1.4h6.6a2 2 0 0 1 1.9 1.4l1.4 4M4.8 12.8h14.4a1 1 0 0 1 1 1v2.8a1 1 0 0 1-1 1H4.8a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1zM6.8 17.6V19M17.2 17.6V19"/><circle cx="7.6" cy="15.2" r=".85" fill="#fff" stroke="none"/><circle cx="16.4" cy="15.2" r=".85" fill="#fff" stroke="none"/>'),
  // Autres dépenses
  medical: bi('<path d="M9.6 5.5h4.8v4.1h4.1v4.8h-4.1v4.1H9.6v-4.1H5.5V9.6h4.1z"/>'),
  tax: bi('<path d="M4.8 9.8L12 5.2l7.2 4.6zM6.8 9.8v6.8M10.3 9.8v6.8M13.7 9.8v6.8M17.2 9.8v6.8M4.8 16.6h14.4M4.2 19h15.6"/>'),
  gamepad: bi('<path d="M6.6 9h10.8a3.1 3.1 0 0 1 3 3.7l-.6 2.9a2.1 2.1 0 0 1-3.6 1l-1.7-1.6H9.5l-1.7 1.6a2.1 2.1 0 0 1-3.6-1l-.6-2.9A3.1 3.1 0 0 1 6.6 9z"/><path d="M7.6 12.1h2.6M8.9 10.8v2.6"/><circle cx="15.3" cy="11.5" r=".85" fill="#fff" stroke="none"/><circle cx="16.9" cy="13.1" r=".85" fill="#fff" stroke="none"/>', 0.78),
  bag: bi('<path d="M6.2 8.8h11.6l.9 9.2a1.2 1.2 0 0 1-1.2 1.3H6.5a1.2 1.2 0 0 1-1.2-1.3z"/><path d="M9 8.8V7.4a3 3 0 0 1 6 0v1.4"/>'),
  plane: bi('<path d="M18.6 5.4c-.7-.7-2.2-.2-3.4 1L12.6 9 6 7l-1.2 1.2 5 3.3-2.5 2.5-2.1-.4-1 1 2.7 1.3 1.3 2.7 1-1-.4-2.1 2.5-2.5 3.3 5 1.2-1.2-2-6.6 2.6-2.6c1.2-1.2 1.7-2.7 1-3.4z"/>', 0.78),
  cloud: bi('<path d="M17.5 17.2H7.2a3.8 3.8 0 0 1-.4-7.5 5 5 0 0 1 9.6-.5 4.1 4.1 0 0 1 1.1 8z"/>'),
  bike: bi('<circle cx="6.8" cy="15.4" r="2.8"/><circle cx="17.2" cy="15.4" r="2.8"/><path d="M6.8 15.4l3.4-5.2h4.6l2.4 5.2M10.2 10.2l1.6 5.2H6.8M9 8.4h2.6M13.8 7.8h2l-.9 2.4"/>', 0.78),
  dice: bi('<rect x="5.5" y="5.5" width="13" height="13" rx="2.6"/><circle cx="9.2" cy="9.2" r="1.05" fill="#fff" stroke="none"/><circle cx="14.8" cy="9.2" r="1.05" fill="#fff" stroke="none"/><circle cx="12" cy="12" r="1.05" fill="#fff" stroke="none"/><circle cx="9.2" cy="14.8" r="1.05" fill="#fff" stroke="none"/><circle cx="14.8" cy="14.8" r="1.05" fill="#fff" stroke="none"/>'),
  heart: bi('<path d="M12 18.6l-5.8-5.4a3.9 3.9 0 0 1 5.8-5.2 3.9 3.9 0 0 1 5.8 5.2z"/>'),
  tag: bi('<path d="M5.6 12.2V6.4a.8.8 0 0 1 .8-.8h5.8l6.2 6.2a1.2 1.2 0 0 1 0 1.7l-4.9 4.9a1.2 1.2 0 0 1-1.7 0z"/><circle cx="9.2" cy="9.2" r="1.05" fill="#fff" stroke="none"/>'),
  // Revenus
  wallet: bi('<path d="M5 7.8A1.8 1.8 0 0 1 6.8 6h10.4A1.8 1.8 0 0 1 19 7.8v8.6a1.8 1.8 0 0 1-1.8 1.8H6.8A1.8 1.8 0 0 1 5 16.4z"/><path d="M19 10.4h-3.4a1.6 1.6 0 0 0 0 3.2H19"/><circle cx="15.7" cy="12" r=".75" fill="#fff" stroke="none"/>'),
  trendingUp: bi('<path d="M5 16.5l4.8-4.8 3.2 3.2 6-6.4"/><path d="M14.8 8.5H19v4.2"/>'),
  refund: bi('<path d="M9 6.8L5.4 10.4 9 14"/><path d="M5.8 10.4h7.8a3.8 3.8 0 1 1 0 7.6H9"/>'),
  star: bi(star(12, 12.2, 7.2)),
  plus: bi('<path d="M12 6.2v11.6M6.2 12h11.6"/>'),
  // Transferts
  transfer: bi('<path d="M5.5 9h13m-3-3l3 3-3 3M18.5 15h-13m3-3l-3 3 3 3"/>'),
  piggy: LOGOS.piggy.svg,
  invest: bi('<path d="M5 18.6h14M7.4 18.6v-4M12 18.6v-6.8M16.6 18.6V8.4M6.2 11l4.8-4.2 2.4 2 4.4-3.8M15 5h2.8v2.8"/>'),
  // Non catégorisé
  unknown: T('?', 13, '#fff', 700, 16.6),
};

const BUDGET_SLUG_ICONS = {
  // Logement
  logement: 'home',
  loyer: 'key',
  energie: 'bolt',
  telecom: 'wifi',
  'assurance-habitation': 'shield',
  'logement-charges': 'wrench',
  // Alimentation
  alimentation: 'utensils',
  courses: 'cart',
  restaurants: 'utensils',
  // Transports
  transports: 'train',
  'transports-commun': 'train',
  carburant: 'fuel',
  'auto-entretien': 'car',
  // Autres dépenses
  sante: 'medical',
  impots: 'tax',
  loisirs: 'gamepad',
  shopping: 'bag',
  vacances: 'plane',
  'services-numeriques': 'cloud',
  sport: 'bike',
  'pratique-equipement': 'bike',
  'assurance-sport': 'shield',
  'jeux-dargent': 'dice',
  'jeux-argent': 'dice',
  dons: 'heart',
  'autres-depenses': 'tag',
  // Revenus
  salaire: 'wallet',
  'revenus-capital': 'trendingUp',
  remboursements: 'refund',
  primes: 'star',
  'autres-revenus': 'plus',
  // Transferts
  'virement-interne': 'transfer',
  epargne: 'piggy',
  investissement: 'invest',
};

const BUDGET_NAME_RULES = [
  [/assurance/, 'shield'],
  [/sport/, 'bike'],
  [/\bdon(?:s|ations?)?\b/, 'heart'],
  [/numerique|logiciel|\bia\b/, 'cloud'],
  [/\bjeux?\b/, 'dice'],
];

function resolveDirectBudgetIcon(cat) {
  if (!cat) return null;
  if (cat.icon) {
    if (BUDGET_ICONS[cat.icon]) return cat.icon;
    if (BUDGET_SLUG_ICONS[cat.icon]) return BUDGET_SLUG_ICONS[cat.icon];
  }
  if (cat.slug && BUDGET_SLUG_ICONS[cat.slug]) return BUDGET_SLUG_ICONS[cat.slug];
  const byName = RULES(BUDGET_NAME_RULES, norm(cat.name));
  if (byName) return byName;
  return null;
}

/** Clé d'icône vectorielle d'une catégorie budgétaire ('unknown' si non catégorisé, null si monogramme de repli). */
export function budgetCategoryIcon(cat = null, parent = null) {
  if (!cat || cat.slug === '__uncat__') return 'unknown';
  const direct = resolveDirectBudgetIcon(cat);
  if (direct) return direct;
  const parentCat = parent || cat.parent || (cat.parentSlug ? { slug: cat.parentSlug } : null);
  return parentCat ? resolveDirectBudgetIcon(parentCat) : null;
}

/**
 * Pastille ronde d'une catégorie budgétaire (SVG 24×24 blanc sur fond `color`).
 * Si `recurring === true`, ajoute un mini-badge rond `↻` en bas à droite (.has-badge > b.lb).
 */
export function budgetCategoryLogoHtml(cat = null, { recurring = false, cls = 'logo', parent = null } = {}) {
  const safeCls = escAttr(cls || 'logo');
  const badge = recurring ? 'rec' : null;
  const badgeMark = badge ? ' has-badge' : '';
  if (!cat || cat.slug === '__uncat__') {
    const bg = escAttr(cat?.color || '#94a3b8');
    return `<span class="${safeCls}${badgeMark}" data-icon="unknown" aria-hidden="true"><span class="lc"><svg viewBox="0 0 24 24" width="100%" height="100%"><rect width="24" height="24" fill="${bg}"/>${BUDGET_ICONS.unknown}</svg></span>${badgeHtml(badge)}</span>`;
  }
  const iconKey = budgetCategoryIcon(cat, parent);
  let bg;
  let svg;
  if (iconKey) {
    bg = cat.color || parent?.color || cat.parent?.color || '#64748b';
    svg = BUDGET_ICONS[iconKey];
  } else if (cat.icon && LOGOS[cat.icon]?.svg) {
    bg = cat.color || LOGOS[cat.icon].bg || '#64748b';
    svg = LOGOS[cat.icon].svg;
  } else {
    const m = mono(cat.name || cat.slug || '?');
    bg = cat.color || m.bg;
    svg = m.svg;
  }
  const safeBg = escAttr(bg);
  const iconAttr = iconKey ? ` data-icon="${escAttr(iconKey)}"` : '';
  return `<span class="${safeCls}${badgeMark}"${iconAttr} aria-hidden="true"><span class="lc"><svg viewBox="0 0 24 24" width="100%" height="100%"><rect width="24" height="24" fill="${safeBg}"/>${svg}</svg></span>${badgeHtml(badge)}</span>`;
}

/**
 * Round HTML badge logo. key: LOGOS key, "custom:<file>" uploaded logo, or null for monogram.
 * cls: CSS class (.logo).
 */
export function logoHtml(key, name = '', cls = 'logo') {
  if (typeof key === 'string' && key.startsWith('custom:') && /^custom:[a-z0-9][a-z0-9._-]{0,80}\.(png|jpg|jpeg|webp|svg)$/i.test(key)) {
    const file = encodeURIComponent(key.slice(7));
    return `<span class="${escAttr(cls)}" aria-hidden="true"><span class="lc"><img src="/logos/custom/${file}" alt="" loading="lazy" decoding="async"></span></span>`;
  }
  const l = (key && LOGOS[key]) || mono(name);
  const body = l.img
    ? `<img src="/logos/${l.img}.png" alt="" loading="lazy" decoding="async">`
    : `<svg viewBox="0 0 24 24" width="100%" height="100%"><rect width="24" height="24" fill="${l.bg}"/>${l.svg}</svg>`;
  return `<span class="${escAttr(cls)}${l.badge ? ' has-badge' : ''}" aria-hidden="true"><span class="lc">${body}</span>${badgeHtml(l.badge)}</span>`;
}

/** Group header logo (envelope, assetClass, pocket); empty for goals. */
export function groupLogo(group, name, accounts = null) {
  if (group === 'envelope') return logoHtml(envelopeLogo(name, accounts), name);
  if (group === 'assetClass') return logoHtml(classLogo(name), name);
  if (group === 'pocket') return logoHtml(pocketLogo(name), name);
  return '';
}
