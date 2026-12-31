// Mise à jour automatique du suivi de patrimoine :
// - cours des positions (quantité connue) depuis Yahoo Finance / CoinGecko, à
//   l'ouverture de la page (cache de 10 minutes pendant la bourse, jusqu'à la
//   réouverture quand elle est fermée) et chaque jour de bourse à la clôture
//   (17 h 55, heure de Paris : séance finie à 17 h 35, cours de la source différés de 15 à 20 minutes) ;
// - cours de bourse seuls pendant la séance, toutes les 10 minutes par défaut
//   (WEALTH_LENS_MARKET_REFRESH_MINUTES) ;
// - avec eux, cours du jour des indices de comparaison (Performance), pour que l'écart à l'indice
//   compare les mêmes jours pendant la séance ;
// - cours des cryptos seules, 7 j/7, toutes les 10 minutes par défaut
//   (WEALTH_LENS_CRYPTO_REFRESH_MINUTES) ;
// - récompenses de staking des lignes qui ont une adresse publique, toutes les 3 heures
//   (staking-sync.js) ;
// - juste après la mise à jour de clôture : point daté de la valeur du
//   patrimoine chaque jour de bourse (du lundi au vendredi par défaut) et le
//   dernier jour du mois, avec le relevé mensuel ce jour-là. Quand un fonds publie son cours avec
//   retard, les points déjà enregistrés sont corrigés de la différence (31 jours au plus) ;
// - le dernier jour du mois : frais de gestion des assurances-vie qui ont un taux
//   (mouvement « frais » par ligne, quantité de la position diminuée d'autant).
// Aucune action n'est demandée : le planificateur tourne dans le serveur.

import fs from 'node:fs';
import path from 'node:path';

import { recordIndexEvent } from './index-source-status.js';
import { ALL_BENCHMARKS, benchmarkKey, BENCHMARKS, BOND_BENCHMARKS, CRYPTO_BENCHMARK, ledger, positionKey } from './patrimoine-ledger.js';
import { r2ConfigFromEnv, uploadBackup } from './r2-backup.js';
import { fetchHistory as defaultFetchHistory, fetchQuotes as defaultFetchQuotes, historySymbolForIsin } from './quotes.js';
import { syncStaking } from './staking-sync.js';
import { rebalanceSlotKey, resolveRebalanceCadence } from './rebalances.js';

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Heures de Paris. close : première heure à laquelle les sources (cours différés d'environ
 * 15 minutes) donnent le vrai cours de clôture du fixing de 17 h 35. Avant, un cours relevé juste
 * après la séance serait gardé comme clôture jusqu'au lendemain matin.
 */
export const MARKET = { open: '09:00', close: '17:55' };
export const CACHE_MINUTES = 10;
const RETRY_UNTIL = '19:00';

const symKey = (v) => String(v ?? '').trim().toLowerCase();
/** Positions dont le cours peut être mis à jour : quantité saisie et source connue. */
const quotable = (p) => Number(p.quantity) > 0 && String(p.quoteSymbol || '').toLowerCase() !== 'manuel' && (p.isin || p.quoteSymbol || p.assetClass === 'Crypto');

/** Date, heure et jour de la semaine à Paris (le VPS est à l'heure UTC). local : « AAAA-MM-JJ HH:MM ». */
export function parisNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const next = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
  return { date, time, local: `${date} ${time}`, month: date.slice(0, 7), weekday, lastDayOfMonth: next.getUTCDate() === 1 };
}

const tradingDay = (weekday) => weekday >= 1 && weekday <= 5;
const shiftDate = (date, days) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Cours encore en mouvement (Euronext, du lundi au vendredi, 9 h – 17 h 55 avec le différé ; jours fériés non gérés). */
export function marketOpen(now = new Date()) {
  const t = parisNow(now);
  return tradingDay(t.weekday) && t.time >= MARKET.open && t.time < MARKET.close;
}

/** Dernière clôture passée, en heure de Paris (« AAAA-MM-JJ 17:55 »). */
export function lastClose(now = new Date()) {
  const t = parisNow(now);
  let date = t.date;
  let weekday = t.weekday;
  if (tradingDay(weekday) && t.time >= MARKET.close) return `${date} ${MARKET.close}`;
  do {
    date = shiftDate(date, -1);
    weekday = (weekday + 6) % 7;
  } while (!tradingDay(weekday));
  return `${date} ${MARKET.close}`;
}

/**
 * Faut-il redemander les cours ? Bourse ouverte : plus de 10 minutes depuis la
 * dernière mise à jour. Bourse fermée : seulement si la dernière mise à jour
 * précède la dernière clôture.
 */
export function pricesStale(pricesAt, now = new Date()) {
  if (!pricesAt) return true;
  const at = new Date(pricesAt);
  if (Number.isNaN(at.getTime())) return true;
  if (marketOpen(now)) return now - at > CACHE_MINUTES * 60_000;
  return parisNow(at).local < lastClose(now);
}

let requestNumber = 0;
const lastAppliedByStore = new WeakMap();
const cryptoAtByStore = new WeakMap();
const isCrypto = (p) => p.assetClass === 'Crypto' || /^coingecko:/i.test(String(p.quoteSymbol || '').trim());

/** Heure (ISO) de la dernière mise à jour des cours crypto d'une personne (en mémoire), ou null. */
export function cryptoPricesAt(store, id) {
  return cryptoAtByStore.get(store)?.[id] || null;
}

export const CRYPTO_REFRESH_MINUTES = 10;

/**
 * Intervalle de mise à jour des cours crypto, en minutes (WEALTH_LENS_CRYPTO_REFRESH_MINUTES,
 * 10 par défaut ; 0 désactive ; au moins 2, pour rester loin de la limite d'environ
 * 5 appels/minute de l'API CoinGecko sans clé).
 */
export function cryptoRefreshMinutes(env = process.env) {
  const raw = String(env.WEALTH_LENS_CRYPTO_REFRESH_MINUTES ?? '').trim();
  if (raw === '') return CRYPTO_REFRESH_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return CRYPTO_REFRESH_MINUTES;
  if (n === 0) return 0;
  return Math.max(2, n);
}

export const MARKET_REFRESH_MINUTES = 10;

/**
 * Intervalle de mise à jour des cours de bourse pendant la séance, en minutes
 * (WEALTH_LENS_MARKET_REFRESH_MINUTES, 10 par défaut ; 0 désactive ; au moins 2).
 */
export function marketRefreshMinutes(env = process.env) {
  const raw = String(env.WEALTH_LENS_MARKET_REFRESH_MINUTES ?? '').trim();
  if (raw === '') return MARKET_REFRESH_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return MARKET_REFRESH_MINUTES;
  return n === 0 ? 0 : Math.max(2, n);
}

/**
 * Cours de bourse seuls (Yahoo Finance, justETF ; pas les cryptos, qui ont leur propre minuteur),
 * seulement pendant la séance (lundi-vendredi, 9 h – 17 h 55, heure de Paris). Pour chaque personne
 * qui a des lignes cotées, si les derniers cours de bourse (pricesAt, mis à jour aussi par la page et
 * le bouton) datent de plus de « minutes ». Renvoie la liste des actions faites.
 */
export async function refreshMarketPrices(store, { minutes = MARKET_REFRESH_MINUTES, now = new Date(), fetchQuotes = defaultFetchQuotes, log = () => {} } = {}) {
  const done = [];
  if (!(minutes > 0) || !marketOpen(now)) return done;
  for (const { id } of store.people()) {
    const data = store.read(id);
    if (!data.positions.some((p) => quotable(p) && !isCrypto(p))) continue;
    const last = Date.parse(data.pricesAt || '');
    if (Number.isFinite(last) && now - last < minutes * 60_000 - 30_000) continue;
    try {
      const r = await refreshPrices(store, id, { fetchQuotes, now, only: 'market' });
      if (r.updated) done.push(`${id}: bourse (${r.updated})`);
      if (r.failed.length) log(`patrimoine ${id} : cours non trouvés pour ${r.failed.map((f) => f.label).join(', ')}`);
    } catch (e) {
      log(`patrimoine ${id} : mise à jour des cours de bourse impossible (${e.message})`);
    }
  }
  return done;
}

/**
 * Cours crypto seuls (CoinGecko), en continu, 7 j/7 : marché ouvert jour et nuit. Pour chaque
 * personne qui détient des cryptos, si la dernière mise à jour des cryptos (complète ou non)
 * date de plus de « minutes ». Renvoie la liste des actions faites.
 */
export async function refreshCryptoPrices(store, { minutes = CRYPTO_REFRESH_MINUTES, now = new Date(), fetchQuotes = defaultFetchQuotes, log = () => {} } = {}) {
  const done = [];
  if (!(minutes > 0)) return done;
  for (const { id } of store.people()) {
    const data = store.read(id);
    if (!data.positions.some((p) => quotable(p) && isCrypto(p))) continue;
    const last = Date.parse(cryptoPricesAt(store, id) || '');
    // 30 s de marge : le minuteur ne tombe pas pile sur l'intervalle.
    if (Number.isFinite(last) && now - last < minutes * 60_000 - 30_000) continue;
    try {
      const r = await refreshPrices(store, id, { fetchQuotes, now, only: 'crypto' });
      if (r.updated) done.push(`${id}: crypto (${r.updated})`);
      if (r.failed.length) log(`patrimoine ${id} : cours crypto non trouvés pour ${r.failed.map((f) => f.label).join(', ')}`);
    } catch (e) {
      log(`patrimoine ${id} : mise à jour des cours crypto impossible (${e.message})`);
    }
  }
  return done;
}

/**
 * Cours du jour des indices auxquels les lignes mises à jour sont comparées. Sans eux, l'indice
 * resterait à la clôture de la veille pendant que les lignes suivent la séance, et l'écart
 * compterait la variation du jour. Seulement les indices qui ont déjà un historique (backfillPrices).
 * Renvoie [{ key, date, price, source }] ; une source qui ne répond pas ne bloque rien.
 */
async function fetchIndexQuotes(data, targets, fetchQuotes) {
  const held = new Set(targets.map(({ p }) => (isCrypto(p) ? 'Crypto' : p.assetClass)));
  const known = new Set((data.indexQuotes || []).map((q) => q.key));
  const wanted = [
    ...(held.has('Actions') ? Object.entries(BENCHMARKS) : []),
    ...(held.has('Obligations') ? Object.values(BOND_BENCHMARKS).map((b) => [b.id, b]) : []),
    ...(held.has('Crypto') ? [[CRYPTO_BENCHMARK.id, CRYPTO_BENCHMARK]] : []),
  ].map(([id, b]) => ({ key: benchmarkKey(id), label: b.label, quoteSymbol: b.symbol })).filter((b) => known.has(b.key));
  if (!wanted.length) return [];
  try {
    const quotes = await fetchQuotes(wanted.map(({ label, quoteSymbol }) => ({ label, quoteSymbol, assetClass: 'Indice' })));
    return quotes.filter((q) => wanted[q.index] && !q.error && q.price > 0 && q.date).map((q) => ({ key: wanted[q.index].key, date: q.date, price: round(q.price, 4), source: 'indice' }));
  } catch {
    return [];
  }
}

/**
 * Met à jour les cours d'une personne. Avec ifStale, ne fait rien si le cache est encore valable.
 * Renvoie { updated, failed: [{ label, error }], skipped, data }.
 */
export async function refreshPrices(store, id, { fetchQuotes = defaultFetchQuotes, ifStale = false, now = new Date(), only = null } = {}) {
  const data = store.read(id);
  if (ifStale && !only && !pricesStale(data.pricesAt, now)) return { updated: 0, failed: [], skipped: true, data };
  const targets = data.positions.map((p, index) => ({ p, index, symbol: symKey(p.quoteSymbol) })).filter(({ p }) => quotable(p) && (only === 'crypto' ? isCrypto(p) : only === 'market' ? !isCrypto(p) : true));
  if (!targets.length) return { updated: 0, failed: [], skipped: false, data };
  const request = ++requestNumber;
  if (!lastAppliedByStore.has(store)) lastAppliedByStore.set(store, new Map());
  const appliedRequests = lastAppliedByStore.get(store);
  // Mise à jour partielle (cryptos seules ou bourse seule) : comparée aux autres demandes qui touchent
  // les mêmes lignes (clé « id:crypto » ou « id:market »), pour qu'une mise à jour complète plus lente,
  // partie avant, ne soit pas écartée.
  const raceKey = only ? `${id}:${only}` : id;
  const [quotes, indexRows] = await Promise.all([fetchQuotes(targets.map(({ p }) => p)), fetchIndexQuotes(data, targets, fetchQuotes)]);
  // Les cours arrivent après quelques secondes : entre-temps, la page a pu enregistrer des positions
  // (quantité recalculée après un achat, nouvelle ligne…). On repart donc des positions du moment
  // et on n'y change que les cours, ligne par ligne (clé enveloppe + ISIN ou nom), sans écraser le reste.
  const latest = store.read(id);
  if (request < (appliedRequests.get(raceKey) || 0)) return { updated: 0, failed: [], skipped: true, data: latest };
  const positions = latest.positions.map((p) => ({ ...p }));
  const byKey = new Map();
  positions.forEach((p, index) => {
    const key = positionKey(p);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(index);
  });
  let updated = 0;
  const failed = [];
  const day = [];
  for (const q of quotes) {
    const { p, symbol } = targets[q.index];
    if (q.error || !(q.price > 0)) {
      failed.push({ label: p.label, envelope: p.envelope, error: q.error || 'Pas de cours' });
      continue;
    }
    const indexes = byKey.get(positionKey(p)) || [];
    let applied = false;
    for (const index of indexes) {
      // Ligne changée pendant la requête (autre symbole, passée en « manuel », plus cotable) :
      // ce cours a été demandé pour l'ancien réglage, il ne s'applique pas.
      const cur = symKey(positions[index].quoteSymbol);
      if (!quotable(positions[index]) || (cur !== symbol && !(symbol === '' && cur === symKey(q.symbol)))) continue;
      if (positions[index].priceDate > (q.date || now.toISOString().slice(0, 10))) continue;
      positions[index].price = round(q.price, 4);
      positions[index].priceDate = q.date || now.toISOString().slice(0, 10);
      if (!positions[index].quoteSymbol && q.symbol) positions[index].quoteSymbol = q.symbol;
      applied = true;
    }
    if (!applied) continue;
    updated++;
    if (q.prev > 0) day.push({ key: positionKey(p), date: q.date || now.toISOString().slice(0, 10), price: q.price, prev: q.prev });
  }
  if (updated) {
    store.write(id, 'positions', positions, null, { quotes: true });
    // Une ligne introuvable n'empêche pas le cache : elle restera en prix manuel.
    appliedRequests.set(raceKey, request);
    if (!only) appliedRequests.set(`${id}:market`, Math.max(request, appliedRequests.get(`${id}:market`) || 0));
    if (targets.some(({ p }) => isCrypto(p))) {
      appliedRequests.set(`${id}:crypto`, Math.max(request, appliedRequests.get(`${id}:crypto`) || 0));
      cryptoAtByStore.set(store, { ...cryptoAtByStore.get(store), [id]: now.toISOString() });
    }
    const previous = Date.parse(latest.pricesAt);
    const at = Number.isFinite(previous) ? new Date(Math.max(now.getTime(), previous + 1)) : now;
    // pricesAt est l'heure des derniers cours de bourse : avancée par les seules cryptos, elle ferait
    // croire les cours de bourse frais (cache de 10 minutes) et ils ne seraient plus demandés.
    if (only !== 'crypto') store.setPricesAt(id, at.toISOString());
    // Cours du jour gardés pour le calcul de la performance (TWR) des lignes.
    store.recordPrices(id, now.toISOString().slice(0, 10));
    if (indexRows.length) store.addPrices(id, indexRows);
    store.correctLatePoints?.(id, parisNow(now).date);
    if (day.length && store.setDayQuotes) store.setDayQuotes(id, day, at.toISOString());
  }
  return { updated, failed, skipped: false, data: store.read(id) };
}

const historyFetchedOn = new Map();
// Symbole trouvé pour l'ISIN d'une ligne entièrement vendue (plus de position) : une recherche par ISIN.
const symbolByIsin = new Map();

/**
 * Complète les cours historiques quotidiens des lignes qui ont des mouvements, depuis leur
 * premier mouvement : lignes détenues, lignes à 0 part et lignes entièrement vendues (symbole
 * retrouvé par l'ISIN du journal), Yahoo ou justETF. Une fois par jour et par personne
 * (sauf force). Renvoie { added, failed: [{ label, error }], skipped }.
 */
export async function backfillPrices(store, id, { fetchHistory = defaultFetchHistory, findSymbol = historySymbolForIsin, force = false, now = new Date() } = {}) {
  const day = now.toISOString().slice(0, 10);
  if (!force && historyFetchedOn.get(id) === day) return { added: 0, failed: [], skipped: true };
  historyFetchedOn.set(id, day);
  const data = store.read(id);
  const firstByKey = new Map();
  for (const m of data.movements) {
    if (!m.label) continue;
    const k = positionKey(m);
    if (!firstByKey.has(k) || m.date < firstByKey.get(k)) firstByKey.set(k, m.date);
  }
  // Lignes dont les dividendes sont saisis au journal : cours cotés (non ajustés des distributions),
  // sinon le dividende compterait deux fois (dans le cours ajusté et comme flux).
  const withDividends = new Set(data.movements.filter((m) => m.label && (m.type === 'dividende' || m.type === 'reinvesti')).map(positionKey));
  let added = 0;
  const failed = [];
  function saveHistory(key, label, source, rows, dates = rows.missingDates || []) {
    if (!rows.length && !dates.length) return;
    added += store.addPrices(id, rows.map((r) => ({ key, date: r.date, price: round(r.price, 4), source })), { key, source, dates });
    if (dates.length) failed.push({ label, error: `Taux de change indisponible pour ${dates.length} date(s).`, dates });
  }
  const lines = new Map();
  for (const p of data.positions) {
    const key = positionKey(p);
    if (firstByKey.has(key) && !lines.has(key)) lines.set(key, { label: p.label, symbol: p.quoteSymbol || null, isin: p.isin, crypto: p.assetClass === 'Crypto' });
  }
  for (const [key, line] of ledger(data.movements)) {
    if (lines.has(key) || !firstByKey.has(key)) continue;
    // Même ISIN dans une autre enveloppe : même symbole.
    const twin = line.isin && data.positions.find((p) => p.isin && p.isin.toUpperCase() === line.isin.toUpperCase() && p.quoteSymbol);
    lines.set(key, { label: line.label, symbol: twin?.quoteSymbol || null, isin: line.isin, crypto: false });
  }
  // Cours « historique » datés d'un week-end : restes d'anciens téléchargements hebdomadaires, rangés au
  // dimanche mais valant la clôture de la semaine suivante. Un jour férié ou un début de période
  // tombant juste après prenait ce cours d'avance (plusieurs % d'écart).
  const weekend = new Map();
  for (const p of store.prices(id)) {
    if (p.source === 'historique' && [0, 6].includes(new Date(`${p.date}T00:00:00Z`).getUTCDay())) weekend.set(p.key, [...(weekend.get(p.key) || []), p.date]);
  }
  for (const [key, line] of lines) {
    try {
      let symbol = line.symbol;
      if (!symbol && line.isin && !line.crypto) {
        const isin = line.isin.trim().toUpperCase();
        if (!symbolByIsin.has(isin)) symbolByIsin.set(isin, await findSymbol(isin));
        symbol = symbolByIsin.get(isin);
      }
      if (!symbol) continue;
      const rows = await fetchHistory(symbol, firstByKey.get(key), '1d', { adjusted: !withDividends.has(key), isin: line.isin });
      saveHistory(key, line.label, 'historique', rows);
      // Supprimés seulement là où la source quotidienne vient de répondre sans les donner (jamais pour une crypto, cotée le week-end).
      if (rows.length && !line.crypto) {
        const fresh = new Set(rows.map((r) => r.date));
        // Le reste précède souvent de quelques jours le premier cours quotidien : une semaine de marge.
        const from = new Date(Date.parse(rows[0].date) - 7 * 86400000).toISOString().slice(0, 10);
        const stale = (weekend.get(key) || []).filter((d) => !fresh.has(d) && d >= from);
        if (stale.length) store.addPrices(id, [], { key, source: 'historique', dates: stale });
      }
    } catch (e) {
      if (e.missingDates) saveHistory(key, line.label, 'historique', [], e.missingDates);
      else failed.push({ label: line.label, error: e.message });
    }
  }
  // Indices de comparaison (fonds actions), cours quotidiens depuis le premier mouvement.
  const first = [...firstByKey.values()].sort()[0];
  if (first) {
    for (const [bid, b] of ALL_BENCHMARKS()) {
      try {
        // Plusieurs sources possibles (Yahoo, puis justETF) : la première qui répond.
        let rows = [];
        let lastError = null;
        for (const symbol of b.symbols || [b.symbol]) {
          try {
            rows = await fetchHistory(symbol, first, '1d');
          } catch (e) {
            lastError = e;
          }
          if (rows.length) break;
        }
        if (!rows.length && lastError) throw lastError;
        saveHistory(benchmarkKey(bid), b.label, 'indice', rows);
      } catch (e) {
        if (e.missingDates) saveHistory(benchmarkKey(bid), b.label, 'indice', [], e.missingDates);
        else failed.push({ label: b.label, error: e.message });
      }
    }
  }
  if (added) store.correctLatePoints?.(id, parisNow(now).date);
  return { added, failed, skipped: false };
}

/** Jours des points datés par défaut : chaque jour de bourse, à la clôture. */
export const SNAPSHOT_DAYS = [1, 2, 3, 4, 5];

const historyScheduledOn = new Map();

const previousMonth = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
};

/**
 * Un passage du planificateur. Options : days (jours des points datés, 0 = dimanche),
 * now, fetchQuotes, log. À partir de la clôture (17 h 55) : cours du jour (jour de
 * bourse ou dernier jour du mois), puis point daté et relevé mensuel s'il y a lieu.
 * Renvoie la liste des actions faites.
 */
export async function runSchedule(store, { days = SNAPSHOT_DAYS, now = new Date(), fetchQuotes, fetchHistory = null, log = () => {}, alerts = null, notify = null, today = null } = {}) {
  const t = parisNow(now);
  const done = [];
  const afterClose = t.time >= MARKET.close;
  for (const { id } of store.people()) {
    // Rattrapage : relevé du mois précédent à partir de son dernier point.
    if (store.closeMonth(id, previousMonth(t.month))) done.push(`${id}: relevé ${previousMonth(t.month)}`);
    // Changements de cible programmés arrivés à échéance : reportés dans la cible, avec une alerte
    // (achats et ventes pour s'y conformer).
    try {
      const applied = store.applyTargetPlan?.(id, t.date) || [];
      if (applied.length) {
        done.push(`${id}: cible programmée appliquée (${applied.map((e) => e.when).join(', ')})`);
        if (alerts) await alerts.check(id, { today: t.date, now, notify });
      }
    } catch (e) {
      log(`patrimoine ${id} : cible programmée non appliquée (${e.message})`);
    }
    const data = store.read(id);
    if (!afterClose || !data.positions.length) continue;
    const pointDue = (days.includes(t.weekday) || t.lastDayOfMonth) && !data.points.some((p) => p.date === t.date && p.source === 'auto');
    let pricesOk = true;
    if (tradingDay(t.weekday) || pointDue) {
      try {
        const r = await refreshPrices(store, id, { fetchQuotes, ifStale: true, now });
        if (!r.skipped) done.push(`${id}: cours (${r.updated})`);
        if (r.failed.length) log(`patrimoine ${id} : cours non trouvés pour ${r.failed.map((f) => f.label).join(', ')}`);
        pricesOk = r.skipped || r.updated > 0 || !r.failed.length;
      } catch (e) {
        pricesOk = false;
        log(`patrimoine ${id} : mise à jour des cours impossible (${e.message})`);
      }
    }
    // Historique quotidien des cours (performance) une fois par jour de bourse après la clôture :
    // la page n'a plus à attendre ces téléchargements à sa première ouverture.
    if (fetchHistory && tradingDay(t.weekday) && pricesOk && historyScheduledOn.get(id) !== t.date) {
      historyScheduledOn.set(id, t.date);
      try {
        const r = await backfillPrices(store, id, { fetchHistory, force: true, now });
        if (r.added) done.push(`${id}: historique (${r.added})`);
        if (r.failed.length) log(`patrimoine ${id} : historique non trouvé pour ${r.failed.map((f) => f.label).join(', ')}`);
      } catch (e) {
        log(`patrimoine ${id} : historique des cours en erreur (${e.message})`);
      }
    }
    // Alertes de la séance (une fois par jour de bourse, après les cours de clôture).
    if (alerts && tradingDay(t.weekday) && (pricesOk || t.time >= RETRY_UNTIL) && !alerts.hasMark(id, t.date)) {
      try {
        const opened = await alerts.check(id, { today: t.date, withMark: true, now, notify });
        if (opened.length) done.push(`${id}: ${opened.length} alerte${opened.length > 1 ? 's' : ''}`);
      } catch (e) {
        log(`patrimoine ${id} : alertes en erreur (${e.message})`);
      }
    }
    // Récapitulatif de la séance en notification (variation du jour en %), si l'option est cochée.
    if (today && tradingDay(t.weekday) && (pricesOk || t.time >= RETRY_UNTIL)) {
      try {
        if (await today.closeSummary(id, t.date)) done.push(`${id}: récapitulatif de séance`);
      } catch (e) {
        log(`patrimoine ${id} : récapitulatif de séance en erreur (${e.message})`);
      }
    }
    // Cours indisponibles (réseau, source en panne) : nouvel essai au passage suivant,
    // le point est enregistré quand même à partir de 19 h.
    // Frais de gestion des assurances-vie (taux de l'enveloppe) : le dernier jour du mois
    // après les cours de clôture, avec rattrapage du mois précédent si le serveur était arrêté.
    for (const month of [previousMonth(t.month), ...(t.lastDayOfMonth && (pricesOk || t.time >= RETRY_UNTIL) ? [t.month] : [])]) {
      try {
        const added = store.applyManagementFees(id, month);
        if (added.length) done.push(`${id}: frais de gestion ${month} (${added.length})`);
      } catch (e) {
        log(`patrimoine ${id} : frais de gestion en erreur (${e.message})`);
      }
    }
    if (!pointDue || (!pricesOk && t.time < RETRY_UNTIL)) continue;
    store.recordPoint(id, t.date, 'auto');
    done.push(`${id}: point ${t.date}`);
    if (t.lastDayOfMonth && store.closeMonth(id, t.month, { replace: true })) done.push(`${id}: relevé ${t.month}`);
  }
  return done;
}

/**
 * Lance le planificateur (toutes les 5 minutes). Jours des points datés : PATRIMOINE_SNAPSHOT_DAYS (« 1,2,3,4,5 »).
 * getReports : bilans mensuels par email (voir patrimoine-report.js), facultatif.
 * getBank : soldes bancaires par open banking (voir patrimoine-bank.js), facultatif.
 * getToday : récapitulatif de séance en notification (voir patrimoine-today.js), facultatif.
 */
const offsite = { date: null, sent: new Set(), tries: 0 };
/**
 * Envoie dans le bucket R2 (voir r2-backup.js) la sauvegarde du jour et, si elle est là, la copie de
 * l'historique des indices (voir indices-backup.js). Chacune une fois par jour ; en cas d'échec, nouvel
 * essai aux passages suivants, 6 au plus. Renvoie les noms envoyés ou null.
 */
export async function offsiteBackup(store, date, log = console.log, { config = r2ConfigFromEnv(), upload = uploadBackup } = {}) {
  if (!config) return null;
  if (offsite.date !== date) Object.assign(offsite, { date, sent: new Set(), tries: 0 });
  const file = store.backupFile?.(date);
  if (offsite.tries >= 6 || !file) return null;
  const indices = path.join(path.dirname(file), `indices-${date}.json.gz`);
  const keys = [];
  try {
    for (const f of [file, indices]) {
      if (offsite.sent.has(f) || (f === indices && !fs.existsSync(f))) continue;
      keys.push(await upload(f, config));
      offsite.sent.add(f);
    }
  } catch (e) {
    offsite.tries++;
    log(`patrimoine : sauvegarde hors serveur en échec, essai ${offsite.tries}/6 (${e.message})`);
  }
  return keys.join(', ') || null;
}

const periodicState = { rebalanceDate: null, rebalanceSlot: null, indexRefreshDate: null, backtestWeek: null, activeFundsDate: null, updateCheckDate: null };

/** Time (Europe/Paris) of the daily index download: ETF providers have published the previous day's holdings by then. */
export const INDEX_REFRESH_TIME = '10:00';

/** Time (Europe/Paris) of the nightly warm-up of index pages (ETF price histories, rebalance history). */
export const INDEX_WARMUP_TIME = '05:00';

/**
 * Executes Wealth Lens periodic maintenance jobs inside the Node scheduler:
 * - Scheduled physical-ETF / index rebalance check (default: twice a month on the 1st & 15th
 *   from 07:00 Europe/Paris; configurable via WEALTH_LENS_REBALANCE_CADENCE=bimonthly|monthly|daily)
 * - Weekly backtest dataset refresh (Saturday from 07:00 Europe/Paris)
 * - Daily active-funds monthly report check (from 06:30 Europe/Paris)
 * - Daily GitHub Release update check (from 09:00 Europe/Paris) + Web Push notification once per new version
 * - Nightly warm-up of the index pages (from 05:00 Europe/Paris, in the background): ETF price
 *   histories and profiles of the tracking card, rebalance history, so a page opens at once
 */
export async function runPeriodicJobs(
  store,
  { now = new Date(), getRebalances = null, getIndicesData = null, afterIndicesRefresh = null, rebalanceCadence = null, refreshBacktest = null, refreshActiveFunds = null, getUpdates = null, getPush = null, notify = null, warmIndexPages = null, log = () => {}, state = periodicState } = {},
) {
  const t = parisNow(now);
  const done = [];

  // Préchargement des fiches d'indice, une fois par jour (la nuit, ou au premier passage après un
  // redémarrage) : il tourne à part, sans retarder les autres tâches du passage.
  if (warmIndexPages && t.time >= INDEX_WARMUP_TIME && state.warmDate !== t.date && !state.warming) {
    state.warmDate = t.date;
    state.warming = true;
    Promise.resolve()
      .then(() => warmIndexPages())
      .then((n) => { if (n) log(`wealth-lens: index pages warmed up (${n})`); })
      .catch((e) => log(`wealth-lens: index pages warm-up failed (${e.message})`))
      .finally(() => { state.warming = false; });
    done.push('index pages warm-up started');
  }

  const notifyChanges = async (changes) => {
    if (!notify || !changes.length) return;
    const defId = store.defaultPerson();
    if (!defId) return;
    const alertList = changes.map((c) => ({
      level: 'warn',
      title: `${c.label}: ${c.kind === 'rebalancement' ? 'rebalance' : 'composition change'}`,
      text: c.tracking === 'entries' && c.bigEntries?.length
        ? `New: ${c.bigEntries.map((e) => `${e.company} (${e.pct.toFixed(2)}%)`).join(', ')}.`
        : `${c.entries} added, ${c.exits} removed (turnover ${c.turnoverPct.toFixed(1)}%).`,
    }));
    await notify(defId, alertList, store.read(defId)).catch(() => {});
  };

  // Active funds (Indépendance AM): look for a new monthly report every morning, before the
  // index download so the stored composition uses it the same day. A new report is recorded as
  // an event (in-app alert + push) with the manager's entries and exits.
  if (refreshActiveFunds && t.time >= INDEX_REFRESH_TIME && state.activeFundsDate !== t.date) {
    state.activeFundsDate = t.date;
    try {
      const r = await refreshActiveFunds();
      const updated = typeof r === 'number' ? r : r?.count || 0;
      if (updated) done.push(`active funds updated (${updated})`);
      for (const m of r?.moves || []) {
        recordIndexEvent(store.db, { key: m.key, label: m.label, kind: 'fund-report', date: t.date, detail: m });
      }
    } catch (e) {
      log(`wealth-lens: active funds check failed (${e.message})`);
    }
  }

  // Daily index download: every index of the list is downloaded once, stored in SQLite (used
  // all day by the look-through and index pages) and compared with its last rebalance snapshot.
  if (getIndicesData) {
    if (t.time >= INDEX_REFRESH_TIME && state.indexRefreshDate !== t.date) {
      state.indexRefreshDate = t.date;
      try {
        const { results, changes } = await (await getIndicesData()).refreshAll({ now });
        const failed = results.filter((r) => r.status === 'error').length;
        done.push(`indices downloaded (${results.length - failed}/${results.length}${changes.length ? `, ${changes.length} rebalance${changes.length > 1 ? 's' : ''}` : ''})`);
        // Recorded as events: in-app alerts (and push) on the default profile, see index-source-status.js.
        for (const c of changes) {
          recordIndexEvent(store.db, {
            key: c.index, label: c.label, kind: 'rebalance', date: c.date || t.date,
            detail: {
              entries: c.entries, exits: c.exits, turnoverPct: c.turnoverPct, rebalance: c.kind === 'rebalancement',
              tracking: c.tracking || null, bigEntries: (c.bigEntries || []).slice(0, 5),
            },
          });
        }
        if (afterIndicesRefresh) await afterIndicesRefresh();
      } catch (e) {
        log(`wealth-lens: daily index download failed (${e.message})`);
      }
    }
  }

  // Without the index store (CLI, tests): scheduled rebalance check on its own cadence.
  const cadence = rebalanceCadence || resolveRebalanceCadence();
  const rebSlot = rebalanceSlotKey(t.date, cadence);
  const lastRebSlot = state.rebalanceSlot ?? (cadence === 'daily' ? state.rebalanceDate : null);
  if (!getIndicesData && getRebalances && t.time >= '07:00' && lastRebSlot !== rebSlot) {
    state.rebalanceSlot = rebSlot;
    state.rebalanceDate = t.date;
    try {
      const reb = await getRebalances();
      const { results, changes } = await reb.checkAll({ now });
      const changedCount = changes.length;
      if (changedCount) {
        done.push(`rebalances (${changedCount} change${changedCount > 1 ? 's' : ''})`);
        await notifyChanges(changes);
      } else if (results.some((r) => r.status === 'baseline')) {
        done.push('rebalances baseline recorded');
      }
    } catch (e) {
      log(`wealth-lens: rebalance check failed (${e.message})`);
    }
  }

  // Weekly backtest historical series refresh (Saturday from 07:00 Europe/Paris).
  const weekKey = `${t.date.slice(0, 7)}-${Math.floor(Number(t.date.slice(8, 10)) / 7)}`;
  if (refreshBacktest && t.weekday === 6 && t.time >= '07:00' && state.backtestWeek !== weekKey) {
    state.backtestWeek = weekKey;
    try {
      const added = await refreshBacktest();
      if (added) done.push(`backtest data refreshed (+${added})`);
    } catch (e) {
      log(`wealth-lens: backtest data refresh failed (${e.message})`);
    }
  }

  // Daily Wealth Lens release check (from 09:00 Europe/Paris) + optional Web Push notification once per version.
  if (getUpdates && t.time >= '09:00' && state.updateCheckDate !== t.date) {
    state.updateCheckDate = t.date;
    try {
      const updates = await getUpdates();
      const push = getPush ? await getPush() : null;
      const res = await updates.checkAndNotify({ push, now });
      if (res.notified && res.latestVersion) done.push(`update push sent (v${res.latestVersion})`);
    } catch (e) {
      log(`wealth-lens: update check failed (${e.message})`);
    }
  }

  return done;
}

export function startScheduler(
  getStore,
  { log = console.log, getAlerts = null, notify = null, getReports = null, getBank = null, getToday = null, getRebalances = null, getIndicesData = null, afterIndicesRefresh = null, getUpdates = null, getPush = null, refreshBacktest = null, refreshActiveFunds = null, warmIndexPages = null, backupIndices = null } = {},
) {
  const days = String(process.env.WEALTH_LENS_SNAPSHOT_DAYS || process.env.PATRIMOINE_SNAPSHOT_DAYS || SNAPSHOT_DAYS.join(','))
    .split(',')
    .map((d) => Number(d.trim()))
    .filter((d) => d >= 0 && d <= 6);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const store = await getStore();
      const now = parisNow();
      const done = getBank ? await (await getBank()).tick() : [];
      // Récompenses de staking avant le point du jour : la quantité est à jour.
      done.push(...await syncStaking(store, { log }));
      done.push(...await runSchedule(store, { days, log, fetchHistory: defaultFetchHistory, alerts: getAlerts ? await getAlerts() : null, notify, today: getToday ? await getToday() : null }));
      if (getReports) done.push(...(await (await getReports()).tick()));
      done.push(...await runPeriodicJobs(store, { getRebalances, getIndicesData, afterIndicesRefresh, refreshBacktest, refreshActiveFunds, getUpdates, getPush, notify, warmIndexPages, log }));

      const saved = store.backup?.({ date: now.date });
      if (saved) done.push(`backup ${saved}`);
      try {
        const copy = backupIndices?.(now.date);
        if (copy) done.push(`index history backup ${copy}`);
      } catch (e) {
        log(`wealth-lens: index history backup failed (${e.message})`);
      }
      const sent = await offsiteBackup(store, now.date, log);
      if (sent) done.push(`off-site backup uploaded (${sent})`);
      if (done.length) log(`wealth-lens: ${done.join('; ')}`);
    } catch (e) {
      log(`wealth-lens: scheduler error (${e.message})`);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 60_000).unref();
  // Cours crypto : minuteur à part (l'intervalle peut être plus court que les 5 minutes du passage
  // principal). Premier passage à 3 minutes, après celui de démarrage.
  const cryptoMinutes = cryptoRefreshMinutes();
  if (cryptoMinutes > 0) {
    let cryptoRunning = false;
    const cryptoTick = async () => {
      if (cryptoRunning) return;
      cryptoRunning = true;
      try {
        const done = await refreshCryptoPrices(await getStore(), { minutes: cryptoMinutes, log });
        if (done.length) log(`wealth-lens: ${done.join('; ')}`);
      } catch (e) {
        log(`wealth-lens: crypto quotes error (${e.message})`);
      } finally {
        cryptoRunning = false;
      }
    };
    setTimeout(cryptoTick, 3 * 60_000).unref();
    setInterval(cryptoTick, cryptoMinutes * 60_000).unref();
  }
  // Cours de bourse pendant la séance : minuteur à part aussi (premier passage à 4 minutes).
  const marketMinutes = marketRefreshMinutes();
  if (marketMinutes > 0) {
    let marketRunning = false;
    const marketTick = async () => {
      if (marketRunning) return;
      marketRunning = true;
      try {
        const done = await refreshMarketPrices(await getStore(), { minutes: marketMinutes, log });
        if (done.length) log(`wealth-lens: ${done.join('; ')}`);
      } catch (e) {
        log(`wealth-lens: market quotes error (${e.message})`);
      } finally {
        marketRunning = false;
      }
    };
    setTimeout(marketTick, 4 * 60_000).unref();
    setInterval(marketTick, marketMinutes * 60_000).unref();
  }
  return setInterval(tick, 5 * 60_000).unref();
}
