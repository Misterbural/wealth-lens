// Variation du jour des lignes cotées (ETF, actions, cryptos), en % seulement.
//
// - Widget Android « Aujourd'hui » : GET /api/widget avec la clé du widget (en-tête
//   X-Widget-Key). Cette adresse est hors Cloudflare Access (règle « Bypass » sur
//   /api/widget) : elle ne renvoie que des pourcentages, jamais de montant, et refuse
//   toute requête sans clé valable. Cours rafraîchis comme à l'ouverture de l'appli
//   (au plus toutes les 10 minutes en bourse).
// - Récapitulatif de la séance : notification push après la clôture (17 h 55), si
//   l'option est cochée (Réglages › Notifications, réglage alerts.closeSummary).
//
// Variation = dernier cours / cours de référence donné par la source avec ce cours (table
// day_quotes) : clôture de la veille pour les ETF (Yahoo, justETF), 24 h glissantes pour les
// cryptos (CoinGecko). Lignes sans cotation du jour exclues : fonds
// valorisés une fois par jour (identifiant Morningstar « 0P… » sur Yahoo : PEE,
// fonds Indépendance AM), SCPI, liquidités, prix manuels.

import crypto from 'node:crypto';
import { movementFlow, positionKey } from './patrimoine-ledger.js';
import { positionValue } from './patrimoine-model.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS widget_keys (hash TEXT PRIMARY KEY, person TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT);
CREATE TABLE IF NOT EXISTS close_summaries (person TEXT NOT NULL, date TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (person, date));
`;

const STALE_DAYS = 5;
const norm = (v) => String(v || '').trim().toUpperCase();
const days = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/** Ligne cotée en continu (pas un fonds à valeur liquidative quotidienne ni un prix saisi). */
function intraday(p) {
  const symbol = String(p.quoteSymbol || '').trim();
  if (!(Number(p.quantity) > 0) || !(Number(p.price) > 0) || !p.priceDate) return false;
  if (/^manuel$/i.test(symbol) || /^(0P|amundi:)/i.test(symbol)) return false;
  if (p.assetClass === 'Crypto') return true;
  return !!symbol || !!p.isin;
}

/**
 * Lignes cotées sans cours de référence enregistré (table day_quotes vide après une mise à jour,
 * nouvelle ligne…) : le cache de cours ne suffit pas, il faut les redemander à la source.
 */
export function missingDayQuotes(positions, quotes) {
  const keys = new Set((quotes || []).map((q) => q.key));
  return (positions || []).some((p) => intraday(p) && !keys.has(positionKey(p)));
}

/** Nom court affiché : poche (« Nasdaq-100 », « World x2 »…) ; une ligne par crypto. */
const groupName = (p) => (p.assetClass === 'Crypto' ? p.label : p.pocket || p.label) || 'Sans nom';

/**
 * Variation du jour par poche (cryptos : par ligne) : gain du jour rapporté à la valeur de la veille.
 * positions : positions de la personne ; quotes : cours du jour avec leur référence, donnés par
 * la source de cours ([{ key, date, price, prev }] : prev = clôture de la veille, cryptos : il y a
 * 24 h). Une ligne sans référence est ignorée (pas de calcul sur l'historique enregistré, qui peut
 * contenir des prix d'achat ou manquer la veille).
 * Renvoie { date, total, lines: [{ name, change, crypto, date }] } (variations en %), sans montant.
 * amounts (appli, derrière Cloudflare Access ; jamais pour le widget) : ajoute le gain du jour en
 * euros (gain, par ligne et au total), la valeur des lignes suivies (value) et le cours actuel en
 * euros (price, par ligne ; null si la poche regroupe plusieurs supports), et pour l'en-tête la date
 * et l'heure des cours de bourse (market : { date, at }) et des cours crypto (crypto : { at }).
 * movements (journal) : les parts achetées ou vendues pendant la séance gagnent depuis leur prix
 * d'achat (ou jusqu'à leur prix de vente), pas depuis la clôture de la veille, comme la période 1J.
 * Le pourcentage d'une ligne reste celui de son cours. Cryptos : 24 h glissantes, sans ce détail.
 */
export function dayMoves(positions, quotes, today = new Date().toISOString().slice(0, 10), { amounts = false, movements = [] } = {}) {
  const byKey = new Map((quotes || []).map((q) => [q.key, q]));
  const groups = new Map();
  const cryptoLine = (p) => p.assetClass === 'Crypto';
  // Dernière séance connue : une ligne dont le dernier cours est plus ancien garde sa variation
  // (avec sa date) mais n'entre pas dans le total du jour, sinon on y compterait une autre séance.
  const usable = (p) => {
    const q = intraday(p) ? byKey.get(positionKey(p)) : null;
    return q && q.price > 0 && q.prev > 0 && days(q.date, today) <= STALE_DAYS && positionValue(p) > 0 ? q : null;
  };
  const session = (positions || []).reduce((d, p) => {
    const q = cryptoLine(p) ? null : usable(p);
    return q && q.date > d ? q.date : d;
  }, '');
  // Gain réel d'une ligne et montant sur lequel il porte (valeur de la veille + achats du jour).
  const lineGain = (p, q, value) => {
    const key = positionKey(p);
    const trades = cryptoLine(p) ? [] : (movements || []).filter((m) => m.date === q.date && m.label && ['achat', 'vente'].includes(m.type) && positionKey(m) === key);
    const bought = trades.reduce((s, m) => s + (m.type === 'achat' ? 1 : -1) * (Number(m.quantity) || 0), 0);
    const start = Math.max(0, Number(p.quantity) - bought) * (value / Number(p.quantity)) * (q.prev / q.price);
    const flows = trades.map(movementFlow);
    return { base: start + flows.reduce((s, f) => s + Math.max(0, f), 0), gain: value - start - flows.reduce((s, f) => s + f, 0) };
  };
  const day = { start: 0, gain: 0 };
  for (const p of positions || []) {
    if (!intraday(p)) continue;
    const q = byKey.get(positionKey(p));
    if (!q || !(q.price > 0) || !(q.prev > 0) || days(q.date, today) > STALE_DAYS) continue;
    const value = positionValue(p);
    if (!(value > 0)) continue;
    const name = groupName(p);
    if (!groups.has(name)) groups.set(name, { name, crypto: p.assetClass === 'Crypto', value: 0, start: 0, move: 0, gain: 0, date: q.date, at: q.at || null, ids: new Set(), price: null });
    const g = groups.get(name);
    // Cours affiché : seulement si la poche ne contient qu'un support (même ETF dans plusieurs
    // enveloppes compris) ; une poche de plusieurs supports n'a pas de cours unique.
    g.ids.add(norm(p.isin || p.quoteSymbol || p.label));
    g.price = Number(p.price);
    g.value += value;
    // Valeur de la veille (mêmes parts au cours de référence) : base du pourcentage.
    g.start += value * (q.prev / q.price);
    g.move += value * (1 - q.prev / q.price);
    const real = lineGain(p, q, value);
    g.gain += real.gain;
    if (cryptoLine(p) || q.date === session) {
      day.start += real.base;
      day.gain += real.gain;
    }
    if (q.date > g.date) g.date = q.date;
    if (q.at && (!g.at || q.at > g.at)) g.at = q.at;
  }
  const list = [...groups.values()].sort((a, b) => b.value - a.value);
  const all = list.reduce((s, g) => s + g.value, 0);
  const round = (v) => Math.round(v * 10000) / 100;
  // Horodatages de l'en-tête (appli) : la bourse a des séances (date du dernier cours, heure de la
  // dernière mise à jour ce jour-là), les cryptos cotent en continu (heure du dernier cours).
  const latest = (gs) => gs.reduce((a, g) => (g.at && (!a || g.at > a) ? g.at : a), null);
  const markets = list.filter((g) => !g.crypto);
  const marketDate = markets.reduce((d, g) => (g.date > d ? g.date : d), '');
  const cryptos = list.filter((g) => g.crypto);
  // Pourcentage = gain du jour / valeur de la veille (et non pondéré par la valeur d'aujourd'hui).
  return {
    date: list.reduce((d, g) => (g.date > d ? g.date : d), ''),
    total: day.start > 0 ? round(day.gain / day.start) : null,
    lines: list.map((g) => ({ name: g.name, change: round(g.move / g.start), crypto: g.crypto, date: g.date, ...(amounts && { gain: Math.round(g.gain * 100) / 100, value: Math.round(g.value * 100) / 100, price: g.ids.size === 1 ? g.price : null }) })),
    ...(amounts && {
      gain: Math.round(day.gain * 100) / 100,
      value: Math.round(all * 100) / 100,
      market: markets.length ? { date: marketDate, at: latest(markets.filter((g) => g.date === marketDate)) } : null,
      crypto: cryptos.length ? { at: latest(cryptos) } : null,
    }),
  };
}

/**
 * Détail des cours utilisés par le widget (Réglages › Widget, page protégée) : pour chaque ligne
 * cotée, symbole de la source, dernier cours, cours de référence et date. Cours unitaires
 * seulement : ni quantité ni valeur. Sert à comparer avec le courtier.
 */
export function dayDetail(positions, quotes, today = new Date().toISOString().slice(0, 10)) {
  const byKey = new Map((quotes || []).map((q) => [q.key, q]));
  const out = [];
  for (const p of positions || []) {
    if (!intraday(p)) continue;
    const q = byKey.get(positionKey(p));
    const ok = q && q.price > 0 && q.prev > 0 && days(q.date, today) <= STALE_DAYS;
    out.push({
      name: groupName(p),
      label: p.label || '',
      envelope: p.envelope || '',
      symbol: String(p.quoteSymbol || '').trim() || null,
      price: q?.price ?? null,
      prev: q?.prev ?? null,
      date: q?.date ?? null,
      at: q?.at ?? null,
      change: ok ? Math.round((q.price / q.prev - 1) * 10000) / 100 : null,
      reason: !q ? 'Pas de cours de référence' : ok ? null : 'Cours trop ancien',
    });
  }
  return out;
}

const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
const dayFr = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * Notification de fin de séance : variation pondérée puis chaque ligne. other : { id, name }
 * pour un autre patrimoine que celui affiché par défaut (nom en tête, appli ouverte sur ce patrimoine).
 */
export function closePayload(moves, date, other = null) {
  const q = other ? `?p=${encodeURIComponent(other.id)}` : '';
  return {
    title: `${other ? `${other.name} · ` : ''}Séance du ${dayFr(date)} : ${signed(moves.total)}`,
    body: moves.lines.filter((l) => l.crypto || !l.date || l.date === date).map((l) => `${l.name} ${signed(l.change)}`).join(' · '),
    url: `/patrimoine${q}#performance`,
    appUrl: `/app${q}#performance`,
    tag: other ? `patrimoine-seance-${other.id}` : 'patrimoine-seance',
  };
}

const hash = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');

/**
 * Clés du widget, réponse du widget et récapitulatif de séance.
 * refresh(id) : met à jour les cours si le cache est périmé (refreshPrices avec ifStale).
 * push : { send(personId, payload) } (notifications), facultatif.
 */
export function openToday(store, { refresh = async () => {}, push = null, now = () => new Date() } = {}) {
  const { db } = store;
  db.exec(SCHEMA);
  const cache = new Map();

  function moves(id, options) {
    const data = store.read(id);
    return { ...dayMoves(data.positions, store.dayQuotes(id), now().toISOString().slice(0, 10), { ...options, movements: data.movements }), pricesAt: data.pricesAt || null };
  }

  return {
    moves,
    detail(id) {
      const data = store.read(id);
      return dayDetail(data.positions, store.dayQuotes(id), now().toISOString().slice(0, 10));
    },
    /** État de la clé du widget d'une personne (jamais la clé elle-même). */
    status(id) {
      store.read(id);
      const r = db.prepare('SELECT created_at, last_used_at FROM widget_keys WHERE person = ? ORDER BY created_at DESC LIMIT 1').get(id);
      return r ? { linked: true, createdAt: r.created_at, lastUsedAt: r.last_used_at } : { linked: false };
    },
    /** Nouvelle clé (remplace l'ancienne) : renvoyée une seule fois, seule son empreinte est gardée. */
    createKey(id) {
      store.read(id);
      const key = crypto.randomBytes(24).toString('base64url');
      db.prepare('DELETE FROM widget_keys WHERE person = ?').run(id);
      db.prepare('INSERT INTO widget_keys (hash, person, created_at) VALUES (?, ?, ?)').run(hash(key), id, now().toISOString());
      cache.clear();
      return { key, ...this.status(id) };
    },
    revoke(id) {
      db.prepare('DELETE FROM widget_keys WHERE person = ?').run(id);
      cache.clear();
      return this.status(id);
    },
    /** Retire les clés de tous les patrimoines (changement de mot de passe). */
    revokeAll() {
      db.prepare('DELETE FROM widget_keys').run();
      cache.clear();
    },
    /** Réponse du widget pour une clé ; erreur « Clé refusée » sinon. Cache d'une minute. */
    async widget(key) {
      const row = key ? db.prepare('SELECT person FROM widget_keys WHERE hash = ?').get(hash(key)) : null;
      if (!row) {
        const e = new Error('Clé du widget refusée : reliez le widget depuis l’appli (Réglages › Widget Android).');
        e.status = 401;
        throw e;
      }
      const id = row.person;
      db.prepare('UPDATE widget_keys SET last_used_at = ? WHERE hash = ?').run(now().toISOString(), hash(key));
      const hit = cache.get(id);
      if (hit && now() - hit.at < 60_000) return hit.value;
      try {
        await refresh(id);
      } catch {
        // Source de cours indisponible : derniers cours connus.
      }
      const value = moves(id);
      cache.set(id, { at: now(), value });
      return value;
    },
    /**
     * Récapitulatif de la séance (une fois par jour et par personne) si l'option est cochée.
     * Renvoie true si une notification est partie.
     */
    async closeSummary(id, date) {
      const data = store.read(id);
      if (!data.settings?.alerts?.closeSummary || !push) return false;
      if (db.prepare('SELECT 1 FROM close_summaries WHERE person = ? AND date = ?').get(id, date)) return false;
      const m = dayMoves(data.positions, store.dayQuotes(id), date, { movements: data.movements });
      // Rien de coté ce jour-là (jour férié) : pas de notification.
      if (m.total === null || !m.lines.some((l) => !l.crypto && l.date === date)) return false;
      db.prepare('INSERT INTO close_summaries (person, date, sent_at) VALUES (?, ?, ?)').run(id, date, now().toISOString());
      return push.send(id, closePayload(m, date, id === store.defaultPerson?.() ? null : { id, name: data.person?.name || id }));
    },
  };
}
