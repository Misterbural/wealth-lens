// Harmonisation des pays : chaque source a sa propre orthographe (« USA »,
// « United States », « Korea (South) »…). On ramène tout à un code ISO puis à
// un libellé français, et on en déduit la devise.

const ALIASES = {
  US: ['usa', 'united states', 'united states of america', 'u.s.', 'us', 'etats-unis', 'états-unis'],
  CA: ['canada'],
  GB: ['united kingdom', 'uk', 'great britain', 'britain', 'royaume-uni'],
  IE: ['ireland', 'irlande'],
  FR: ['france'],
  DE: ['germany', 'allemagne'],
  NL: ['netherlands', 'the netherlands', 'holland', 'pays-bas'],
  BE: ['belgium', 'belgique'],
  LU: ['luxembourg'],
  CH: ['switzerland', 'suisse'],
  AT: ['austria', 'autriche'],
  IT: ['italy', 'italie'],
  ES: ['spain', 'espagne'],
  PT: ['portugal'],
  DK: ['denmark', 'danemark'],
  SE: ['sweden', 'suède', 'suede'],
  NO: ['norway', 'norvège', 'norvege'],
  FI: ['finland', 'finlande'],
  PL: ['poland', 'pologne'],
  CZ: ['czech republic', 'czechia', 'république tchèque', 'tchéquie'],
  HU: ['hungary', 'hongrie'],
  GR: ['greece', 'grèce', 'grece'],
  TR: ['turkey', 'turkiye', 'türkiye', 'turquie'],
  IL: ['israel', 'israël'],
  JP: ['japan', 'japon'],
  AU: ['australia', 'australie'],
  NZ: ['new zealand', 'nouvelle-zélande'],
  HK: ['hong kong', 'hong kong sar', 'hong kong sar china', 'hong kong sar, china', 'r.a.s. chinoise de hong kong'],
  SG: ['singapore', 'singapour'],
  CN: ['china', 'chine', "people's republic of china"],
  TW: ['taiwan', 'taïwan', 'taiwan, province of china'],
  KR: ['korea', 'south korea', 'korea (south)', 'korea, republic of', 'republic of korea', 'corée du sud'],
  IN: ['india', 'inde'],
  ID: ['indonesia', 'indonésie'],
  MY: ['malaysia', 'malaisie'],
  TH: ['thailand', 'thaïlande'],
  PH: ['philippines'],
  VN: ['vietnam', 'viet nam', 'viêt nam'],
  BR: ['brazil', 'brésil', 'bresil'],
  MX: ['mexico', 'mexique'],
  CL: ['chile', 'chili'],
  CO: ['colombia', 'colombie'],
  PE: ['peru', 'pérou'],
  AR: ['argentina', 'argentine'],
  ZA: ['south africa', 'afrique du sud'],
  EG: ['egypt', 'égypte'],
  SA: ['saudi arabia', 'arabie saoudite'],
  AE: ['united arab emirates', 'uae', 'émirats arabes unis'],
  QA: ['qatar'],
  KW: ['kuwait', 'koweït'],
  BM: ['bermuda', 'bermudes'],
  KY: ['cayman islands', 'îles caïmans'],
  JE: ['jersey'],
  MO: ['macau', 'macao', 'r.a.s. chinoise de macao'],
  UY: ['uruguay'],
  PA: ['panama'],
  PR: ['puerto rico', 'porto rico'],
  MT: ['malta', 'malte'],
  CY: ['cyprus', 'chypre'],
  IS: ['iceland', 'islande'],
  SI: ['slovenia', 'slovénie'],
  SK: ['slovakia', 'slovaquie'],
  EE: ['estonia', 'estonie'],
  LT: ['lithuania', 'lituanie'],
  LV: ['latvia', 'lettonie'],
  HR: ['croatia', 'croatie'],
  RO: ['romania', 'roumanie'],
  MC: ['monaco'],
  LI: ['liechtenstein'],
  IM: ['isle of man', 'île de man'],
  GG: ['guernsey', 'guernesey'],
  FO: ['faroe islands', 'îles féroé'],
  RU: ['russia', 'russian federation', 'russie'],
  KZ: ['kazakhstan'],
  PK: ['pakistan'],
  BH: ['bahrain', 'bahreïn'],
  OM: ['oman'],
  JO: ['jordan', 'jordanie'],
  MA: ['morocco', 'maroc'],
  NG: ['nigeria'],
  KE: ['kenya'],
  BD: ['bangladesh'],
  LK: ['sri lanka'],
};

const LOOKUP = new Map();
for (const [code, names] of Object.entries(ALIASES)) {
  LOOKUP.set(code.toLowerCase(), code);
  for (const n of names) LOOKUP.set(n, code);
}

// Devise de chaque pays. Les centres d'immatriculation (Bermudes, Caïmans,
// Jersey…) n'y figurent pas : on retombe alors sur la devise de cotation.
const CURRENCIES = {
  US: 'USD', CA: 'CAD', GB: 'GBP', IE: 'EUR', FR: 'EUR', DE: 'EUR', NL: 'EUR', BE: 'EUR', LU: 'EUR',
  CH: 'CHF', AT: 'EUR', IT: 'EUR', ES: 'EUR', PT: 'EUR', DK: 'DKK', SE: 'SEK', NO: 'NOK', FI: 'EUR',
  PL: 'PLN', CZ: 'CZK', HU: 'HUF', GR: 'EUR', TR: 'TRY', IL: 'ILS', JP: 'JPY', AU: 'AUD', NZ: 'NZD',
  HK: 'HKD', SG: 'SGD', CN: 'CNY', TW: 'TWD', KR: 'KRW', IN: 'INR', ID: 'IDR', MY: 'MYR', TH: 'THB',
  PH: 'PHP', VN: 'VND', BR: 'BRL', MX: 'MXN', CL: 'CLP', CO: 'COP', PE: 'PEN', AR: 'ARS', ZA: 'ZAR',
  EG: 'EGP', SA: 'SAR', AE: 'AED', QA: 'QAR', KW: 'KWD', MO: 'MOP', UY: 'UYU', PA: 'USD',
  PR: 'USD', MT: 'EUR', CY: 'EUR', IS: 'ISK', SI: 'EUR', SK: 'EUR', EE: 'EUR', LT: 'EUR', LV: 'EUR',
  HR: 'EUR', RO: 'RON', MC: 'EUR', LI: 'CHF', RU: 'RUB', KZ: 'KZT', PK: 'PKR', BH: 'BHD', OM: 'OMR',
  JO: 'JOD', MA: 'MAD', NG: 'NGN', KE: 'KES', BD: 'BDT', LK: 'LKR',
};

export function countryCode(value) {
  return value ? LOOKUP.get(String(value).trim().toLowerCase()) || null : null;
}

/** Devise du pays (code ISO 4217), ou null si le pays est inconnu ou sans devise propre retenue. */
export function currencyOfCountry(value) {
  return CURRENCIES[countryCode(value)] || null;
}

const displayNames = new Intl.DisplayNames(['fr'], { type: 'region' });
const displayNamesEn = new Intl.DisplayNames(['en'], { type: 'region' });

// Libellés usuels là où celui d'Intl est administratif (« R.A.S. chinoise de Hong Kong »).
const LABEL_FR = { HK: 'Hong Kong', MO: 'Macao', CZ: 'République tchèque', VN: 'Vietnam' };
const LABEL_EN = { HK: 'Hong Kong', MO: 'Macao', CZ: 'Czech Republic', KR: 'South Korea' };

/** Libellé français harmonisé ; les pays inconnus sont renvoyés tels quels. */
export function normalizeCountry(value) {
  if (!value) return null;
  const text = String(value).trim();
  const code = countryCode(text);
  if (!code) return text;
  if (LABEL_FR[code]) return LABEL_FR[code];
  try {
    return displayNames.of(code);
  } catch {
    return text;
  }
}

/** Libellé anglais d'un pays (libellé français, anglais ou code ISO), null si inconnu. */
export function countryLabelEn(value) {
  const code = countryCode(value);
  if (!code) return null;
  if (LABEL_EN[code]) return LABEL_EN[code];
  try {
    return displayNamesEn.of(code);
  } catch {
    return null;
  }
}

// Classement MSCI des marchés : pays développés ; les autres pays cotés dans les
// indices émergents sont regroupés en « Émergents ». Les centres
// d'immatriculation (Bermudes, Caïmans, Jersey…) restent non classés.
const DEVELOPED = new Set([
  'US', 'CA', 'GB', 'IE', 'FR', 'DE', 'NL', 'BE', 'LU', 'CH', 'AT', 'IT', 'ES', 'PT', 'DK', 'SE', 'NO', 'FI',
  'IL', 'JP', 'AU', 'NZ', 'HK', 'SG', 'PR', 'MC', 'LI', 'MT', 'IS',
]);
const EMERGING = new Set([
  'CN', 'TW', 'KR', 'IN', 'ID', 'MY', 'TH', 'PH', 'VN', 'BR', 'MX', 'CL', 'CO', 'PE', 'AR', 'ZA', 'EG', 'SA',
  'AE', 'QA', 'KW', 'PL', 'CZ', 'HU', 'GR', 'TR', 'MO', 'RU', 'KZ', 'PK', 'BH', 'OM', 'JO', 'MA', 'NG', 'KE',
  'BD', 'LK', 'UY', 'PA', 'RO', 'HR', 'SI', 'SK', 'EE', 'LT', 'LV', 'CY',
]);

/** « Développés » ou « Émergents » (classement MSCI), null si le pays est inconnu. */
export function marketOfCountry(value) {
  const code = countryCode(value);
  if (DEVELOPED.has(code)) return 'Développés';
  if (EMERGING.has(code)) return 'Émergents';
  return null;
}

const REGIONS = {
  'Amérique du Nord': ['US', 'CA', 'PR'],
  Europe: ['GB', 'IE', 'FR', 'DE', 'NL', 'BE', 'LU', 'CH', 'AT', 'IT', 'ES', 'PT', 'DK', 'SE', 'NO', 'FI', 'PL', 'CZ',
    'HU', 'GR', 'MT', 'CY', 'IS', 'SI', 'SK', 'EE', 'LT', 'LV', 'HR', 'RO', 'MC', 'LI', 'IM', 'GG', 'JE', 'FO'],
  Japon: ['JP'],
  'Asie-Pacifique (hors Japon)': ['AU', 'NZ', 'HK', 'SG', 'CN', 'TW', 'KR', 'IN', 'ID', 'MY', 'TH', 'PH', 'VN', 'MO',
    'PK', 'BD', 'LK', 'KZ'],
  'Amérique latine': ['BR', 'MX', 'CL', 'CO', 'PE', 'AR', 'UY', 'PA'],
  'Moyen-Orient et Afrique': ['IL', 'TR', 'ZA', 'EG', 'SA', 'AE', 'QA', 'KW', 'BH', 'OM', 'JO', 'MA', 'NG', 'KE', 'RU'],
};
const REGION_OF = new Map(Object.entries(REGIONS).flatMap(([region, codes]) => codes.map((c) => [c, region])));

/** Grande région du pays (Amérique du Nord, Europe, Japon…), null si inconnue. */
export function regionOfCountry(value) {
  return REGION_OF.get(countryCode(value)) || null;
}

// Zones économiques (classement MSCI) : grands blocs développés + « Pays émergents »
// (permet de distinguer Japon / Australie / Singapour / Hong Kong des marchés émergents d'Asie).
const ECONOMIC_ZONES = {
  'Amérique du Nord': ['US', 'CA', 'PR'],
  Europe: ['GB', 'IE', 'FR', 'DE', 'NL', 'BE', 'LU', 'CH', 'AT', 'IT', 'ES', 'PT', 'DK', 'SE', 'NO', 'FI',
    'MT', 'IS', 'MC', 'LI', 'IM', 'GG', 'JE', 'FO'],
  'Asie-Pacifique': ['JP', 'AU', 'NZ', 'HK', 'SG'],
  'Moyen-Orient': ['IL'],
  'Pays émergents': [...EMERGING],
};
const ECONOMIC_ZONE_OF = new Map(Object.entries(ECONOMIC_ZONES).flatMap(([zone, codes]) => codes.map((c) => [c, zone])));

/** Zone économique du pays (Amérique du Nord, Europe, Asie-Pacifique, Pays émergents…), null si inconnue. */
export function economicZoneOfCountry(value) {
  return ECONOMIC_ZONE_OF.get(countryCode(value)) || null;
}
