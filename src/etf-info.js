// Fiches ETF et listes d'ETF par indice, lues sur justETF (pages publiques en français) et
// gardées en base une semaine : encours, frais (TER), éligibilité PEA, date de lancement,
// réplication, distribution, cotations (place, devise, ticker, code Reuters → symbole Yahoo).
//
// Seuls les ISIN, les noms et l'éligibilité PEA des ETF proposés par défaut sont dans le dépôt
// (catalog.yaml, `tracking_etfs`) : encours et frais sont des données de marché, lues en direct.
//
// - Fiche : https://www.justetf.com/fr/etf-profile.html?isin=<ISIN>
// - Liste des ETF d'un indice : https://www.justetf.com/fr/how-to/<page>.html (catalog.yaml `justetf`)

const BASE = 'https://www.justetf.com/fr';
const UA = { 'User-Agent': 'Mozilla/5.0 (WealthLens)', Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'fr-FR,fr;q=0.9' };
const DAY = 86400000;
export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
export const PAGE_RE = /^[a-z0-9-]{3,80}$/;

const MONTHS = { janvier: 1, février: 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, août: 8, aout: 8, septembre: 9, octobre: 10, novembre: 11, décembre: 12, decembre: 12 };
// Places de cotation → suffixe Yahoo (cotations en euros d'abord, Paris en tête).
const EXCHANGES = [
  ['Euronext Paris', '.PA'],
  ['XETRA', '.DE'],
  ['Euronext Amsterdam', '.AS'],
  ['Borsa Italiana', '.MI'],
  ['Euronext Brussels', '.BR'],
  ['SIX Swiss Exchange', '.SW'],
  ['London Stock Exchange', '.L'],
];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (s) => String(s)
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+|#39);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

/** Texte d'une page HTML, une ligne par bloc de texte (sans scripts ni styles). */
export function htmlLines(html) {
  const body = String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '');
  return decode(body.replace(/<[^>]+>/g, '\n'))
    .split('\n')
    .map((l) => l.replace(/[\s\u202f\u00a0]+/g, ' ').trim())
    .filter(Boolean);
}

const frNumber = (s) => {
  const v = Number(String(s || '').replace(/[\s\u202f\u00a0]/g, '').replace(',', '.'));
  return Number.isFinite(v) ? v : null;
};
const pct = (s) => {
  const m = /(-?[\d\s\u202f,.]+)\s*%/.exec(String(s || ''));
  return m ? frNumber(m[1]) : null;
};
function frDate(s) {
  const m = /^(\d{1,2})\s+([a-zéû]+)\s+(\d{4})$/i.exec(String(s || '').trim());
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** Levier d'après le nom (« (2x) Leveraged », « Daily 2x ») ; 1 sinon. */
export function leverageOf(name) {
  const m = /\(\s*([23])x\s*\)|\b([23])x\b/i.exec(String(name || ''));
  return m ? Number(m[1] || m[2]) : 1;
}

/** Fiche justETF d'un ETF → { isin, name, ticker, pea, ter, aum, launch, replication, distribution, index, currency, listings, yahoo }. */
export function parseProfile(html, isin) {
  const lines = htmlLines(html);
  const after = (label, ok = () => true) => {
    for (let i = 0; i < lines.length - 1; i++) if (lines[i] === label && ok(lines[i + 1])) return lines[i + 1];
    return null;
  };
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(String(html || ''));
  const name = h1 ? decode(h1[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : null;
  const peaText = after('Éligible au PEA', (v) => /^(Oui|Non)$/i.test(v));
  const aumText = after('Taille du fonds', (v) => /^[A-Z]{3} [\d\s,.]+ ?M$/.test(v)) || after('Taille du fonds', (v) => /^[A-Z]{3} [\d\s,.]+$/.test(v));
  const aum = aumText ? frNumber(aumText.replace(/^[A-Z]{3}/, '').replace(/M$/, '')) : null;
  // Cotations : « Place | Devise | Ticker | Bloomberg | iNAV | Reuters RIC | ... »
  const listings = [];
  for (let i = 0; i < lines.length - 2; i++) {
    const ex = EXCHANGES.find(([n]) => n === lines[i]);
    if (!ex || !/^[A-Z]{3}$/.test(lines[i + 1])) continue;
    const ticker = lines[i + 2] !== '-' && /^[A-Z0-9.]{1,12}$/.test(lines[i + 2]) ? lines[i + 2] : null;
    const ric = lines.slice(i + 3, i + 8).find((v) => /^[A-Z0-9]{1,12}\.[A-Z]{1,3}$/.test(v)) || null;
    if (!ticker && !ric) continue;
    listings.push({ exchange: ex[0], currency: lines[i + 1], ticker, yahoo: ticker ? `${ticker}${ex[1]}` : ric });
  }
  const seen = new Set();
  const uniq = listings.filter((l) => (seen.has(l.yahoo) ? false : seen.add(l.yahoo)));
  const rank = (l) => (l.currency === 'EUR' ? 0 : 10) + EXCHANGES.findIndex(([n]) => n === l.exchange);
  const sorted = [...uniq].sort((a, b) => rank(a) - rank(b));
  return {
    isin,
    name,
    ticker: sorted.find((l) => l.exchange === 'Euronext Paris')?.ticker || after('Ticker', (v) => /^[A-Z0-9]{1,12}$/.test(v)),
    pea: peaText ? /^Oui$/i.test(peaText) : null,
    ter: pct(after('Frais totaux sur encours (TER)', (v) => /%/.test(v))),
    aum,
    launch: frDate(after('Date de lancement / première cotation')),
    replication: after('Réplication', (v) => /^(Physique|Synthétique|Échantillonnage|Réplication|Swap)/i.test(v)),
    distribution: after('Politique de distribution'),
    index: after('Indice'),
    currency: after('Devise du fonds', (v) => /^[A-Z]{3}$/.test(v)),
    leverage: leverageOf(name),
    listings: sorted,
  };
}

/** Page justETF « les ETF de l'indice X » → [{ isin, name, aum (M€), ter, distribution, domicile, replication }], par encours décroissant. */
export function parseIndexList(html) {
  const lines = htmlLines(html);
  const out = [];
  const seen = new Set();
  for (let i = 1; i < lines.length - 5; i++) {
    if (!ISIN_RE.test(lines[i]) || seen.has(lines[i])) continue;
    const ter = pct(lines[i + 2]);
    if (ter === null) continue;
    seen.add(lines[i]);
    out.push({
      isin: lines[i],
      name: lines[i - 1],
      aum: frNumber(lines[i + 1]),
      ter,
      distribution: lines[i + 3] || null,
      domicile: lines[i + 4] || null,
      replication: lines[i + 5] || null,
    });
  }
  return out.sort((a, b) => (b.aum ?? -1) - (a.aum ?? -1));
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS etf_info (
  isin TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  fetched_at TEXT NOT NULL
)`;

async function defaultFetchText(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} sur www.justetf.com`);
  return res.text();
}

/**
 * Service : fiches et listes en cache (une semaine), lues à la demande ; en cas d'échec, la dernière
 * version connue est rendue (marquée `stale`), sinon null.
 */
export function openEtfInfo({ store, fetchText = defaultFetchText, now = () => new Date(), ttlDays = 7 } = {}) {
  const { db } = store;
  db.exec(SCHEMA);
  const fresh = (at) => at && now().getTime() - Date.parse(at) < ttlDays * DAY;
  const inflight = new Map();
  const once = (key, fn) => {
    if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
    return inflight.get(key);
  };

  function cachedProfile(isin) {
    const row = db.prepare('SELECT data, fetched_at FROM etf_info WHERE isin = ?').get(isin);
    if (!row) return null;
    try {
      return { ...JSON.parse(row.data), fetchedAt: row.fetched_at };
    } catch {
      return null;
    }
  }

  async function profile(isin, { force = false } = {}) {
    const id = String(isin || '').trim().toUpperCase();
    if (!ISIN_RE.test(id)) return null;
    const cached = cachedProfile(id);
    if (cached && !force && fresh(cached.fetchedAt)) return cached;
    return once(`p:${id}`, async () => {
      try {
        const html = await fetchText(`${BASE}/etf-profile.html?isin=${id}`);
        const p = html ? parseProfile(html, id) : null;
        const at = now().toISOString();
        // Pas de fiche (page introuvable, ou renvoi vers la recherche) : ce n'est pas un ETF référencé
        // par justETF (fonds actif, FCPE…). Retenu aussi une semaine.
        if (!p?.name) {
          const none = { isin: id, notFound: true };
          db.prepare('INSERT INTO etf_info (isin, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(isin) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at').run(id, JSON.stringify(none), at);
          return { ...none, fetchedAt: at };
        }
        db.prepare('INSERT INTO etf_info (isin, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(isin) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at').run(id, JSON.stringify(p), at);
        return { ...p, fetchedAt: at };
      } catch {
        return cached ? { ...cached, stale: true } : null;
      }
    });
  }

  async function indexList(page, { force = false } = {}) {
    if (!PAGE_RE.test(String(page || ''))) return null;
    const key = `justetf-list:${page}`;
    let cached = null;
    try {
      cached = JSON.parse(db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value || 'null');
    } catch {
      cached = null;
    }
    if (cached && !force && fresh(cached.fetchedAt)) return cached;
    return once(`l:${page}`, async () => {
      try {
        const html = await fetchText(`${BASE}/how-to/${page}.html`);
        const etfs = html ? parseIndexList(html) : [];
        if (!etfs.length) throw new Error('liste vide');
        const value = { page, url: `${BASE}/how-to/${page}.html`, fetchedAt: now().toISOString(), etfs };
        db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
        return value;
      } catch {
        return cached ? { ...cached, stale: true } : null;
      }
    });
  }

  return { profile, indexList, cachedProfile };
}
