// Normalisation des libellés bancaires français/européens et correspondance
// avec la base locale d'enseignes (100 % hors ligne, aucune dépendance).
//
// Module pur partagé entre le serveur (src/budget-engine.js) et le navigateur
// (/budget-normalizer.js, utilisé par le sélecteur de mots du Word Picker).

const PAYMENT_WRAPPERS = [
  /^(?:paypal|pp)\s*\*\s*/i,
  /^(?:sumup|zettle|izettle|sq|square|stripe|mollie|adyen|payplug|lydia|wero|paylib)\s*[\*_\-:]\s*/i,
];

const BANK_PREFIXES = [
  /^(?:paiement\s+par\s+carte|paiement\s+cb|achat\s+cb|retrait\s+dab|retrait\s+cb|facture\s+carte|carte(?:\s+x?\d{1,4})?|cb\*?)\s+/i,
  /^(?:prlv\s+sepa|prelevement\s+sepa|prlv|prelevement|tip\s+sepa)\s+/i,
  /^(?:vir\s+sepa\s+recu|vir\s+sepa\s+emis|vir\s+inst\s+recu|vir\s+inst\s+emis|vir\s+inst|virement\s+sepa|virement\s+instantane|virement|vir\s+sepa|vir)\s+/i,
  /^(?:chq|cheque|remise\s+cheque|avoir\s+cb|remboursement\s+cb)\s+/i,
];

const NOISE_PATTERNS = [
  /\b(?:ref|rum|ics|id|mandat|motif|libelle|echeance|facture)\s*[:#=-]\s*\S+/gi,
  /\bcb\s*(?:\*+|x+)\s*\d{2,6}\b/gi,
  /\b(?:x{2,}|\*{2,})\d{2,6}\b/gi,
  /(?:^|\s)\*\d{3,6}\b/g,
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{2}[\/.\-]\d{2}(?:[\/.\-]\d{2,4})?\b/g,
  /\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/gi,
  /\b\d{7,}\b/g,
  /\b(?:fr|de|ie|nl|lu|be|gb|us)\d{2}[a-z0-9]{8,}\b/gi,
];

const SMALL_WORDS = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'au', 'aux', 'sur', 'pour', 'par', 'a']);
const ACRONYMS = new Set(['edf', 'sncf', 'ratp', 'sfr', 'free', 'bnp', 'cic', 'lcl', 'sg', 'amex', 'cpam', 'urssaf', 'dgfip', 'caf', 'ikea', 'fnac', 'ldlc', 'kfc', 'h&m', 'b&b', 'u', 'vtc', 'tgv', 'ter', 'rer', 'pme', 'tva', 'impots', 'gmf', 'maif', 'macif', 'matmut', 'axa', 'allianz', 'ag2r', 'alan', 'qonto', 'n26', 'wise', 'aws', 'ovh', 'openai']);

/** Clé de correspondance normalisée : minuscule, sans accents, apostrophes supprimées, espaces simples. */
export function matchKey(input) {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9+&]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function titleCase(str) {
  const words = str.split(/\s+/).filter(Boolean);
  return words
    .map((w, i) => {
      const low = w.toLowerCase();
      if (ACRONYMS.has(low)) return low.toUpperCase();
      if (i > 0 && SMALL_WORDS.has(low)) return low;
      return low.charAt(0).toUpperCase() + low.slice(1);
    })
    .join(' ');
}

/**
 * Nettoie un libellé bancaire brut (counterparty + description) pour produire
 * un nom marchand lisible (« CB CARREFOUR MARKET 12/11 PARIS » → « Carrefour Market Paris »).
 */
export function normalizeMerchant(counterparty, description = '') {
  const rawCp = String(counterparty ?? '').trim();
  const rawDesc = String(description ?? '').trim();
  let s = rawCp && rawCp.length >= 2 ? rawCp : rawDesc;
  if (!s) return 'Opération sans libellé';

  // Retrait itératif des préfixes bancaires FR (ex. « CARTE 12/11 … », « CB PAIEMENT … »).
  for (let pass = 0; pass < 3; pass++) {
    const before = s;
    for (const re of BANK_PREFIXES) s = s.replace(re, '').trim();
    if (s === before) break;
  }

  // Strip technical references, dates, card suffixes (CB*1234…), and UUIDs.
  for (const re of NOISE_PATTERNS) s = s.replace(re, ' ');
  s = s.trim();

  // Retrait des enveloppes de prestataires de paiement (garde ce qui suit le dernier '*').
  for (const re of PAYMENT_WRAPPERS) {
    if (re.test(s)) {
      const idx = s.lastIndexOf('*');
      s = idx >= 0 && s.slice(idx + 1).trim() ? s.slice(idx + 1).trim() : s.replace(re, '').trim();
    }
  }

  s = s
    .replace(/\*+(?=\s|$)/g, ' ')
    .replace(/[|·•]+/g, ' ')
    .replace(/^[\s\-_*,.;:/]+|[\s\-_*,.;:/]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!s) {
    const fallback = (rawDesc || rawCp).replace(/\s+/g, ' ').trim();
    return fallback.slice(0, 80) || 'Opération sans libellé';
  }
  return titleCase(s.slice(0, 120));
}

/**
 * Découpe un libellé en jetons cliquables pour le Word Picker de création de règle.
 * Préserve la casse d'affichage mais fournit aussi la forme normalisée (key) utilisée par la règle.
 */
export function tokenizeLabel(label) {
  const raw = String(label ?? '').trim();
  if (!raw) return [];
  const parts = raw.split(/[\s,;/|·•()[\]{}]+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const clean = p.replace(/^[^a-zA-Z0-9À-ÿ]+|[^a-zA-Z0-9À-ÿ+&]+$/g, '');
    if (!clean) continue;
    const key = matchKey(clean);
    if (!key) continue;
    const isNoise = /^[a-f0-9-]{16,}$/i.test(clean) || /^\d{6,}$/.test(clean);
    out.push({ text: clean, key, noise: isNoise });
  }
  return out;
}

/**
 * Construit un index en mémoire à partir du tableau d'enseignes (data/merchant-brands.json).
 * Priorité : alias multi-mots (PHRASE, du plus long au plus court) puis mots simples (WORD).
 */
export function createMerchantKB(brands = []) {
  const bySlug = new Map();
  const phrases = [];
  const words = new Map();

  for (const b of brands || []) {
    if (!b?.slug) continue;
    bySlug.set(b.slug, b);
    for (const a of b.aliases || []) {
      const pattern = matchKey(typeof a === 'string' ? a : a.pattern);
      if (!pattern) continue;
      const explicitType = typeof a === 'object' ? a.type : null;
      const isPhrase = explicitType === 'phrase' || pattern.includes(' ');
      if (isPhrase) {
        phrases.push({ pattern, brand: b });
      } else if (!words.has(pattern)) {
        words.set(pattern, b);
      }
    }
  }
  // Plus long d'abord : « carrefour market » bat « carrefour ».
  phrases.sort((a, b) => b.pattern.length - a.pattern.length);

  function matchText(text) {
    const key = matchKey(text);
    if (!key) return null;
    const padded = ` ${key} `;
    for (const { pattern, brand } of phrases) {
      if (padded.includes(` ${pattern} `)) return brand;
    }
    const tokens = key.split(' ');
    for (const tok of tokens) {
      if (words.has(tok)) return words.get(tok);
    }
    return null;
  }

  return {
    size: bySlug.size,
    get: (slug) => bySlug.get(slug) || null,
    match(merchantLabel, counterparty = '', description = '') {
      return matchText(merchantLabel) || matchText(counterparty) || matchText(description) || null;
    },
  };
}
