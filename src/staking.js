// Récompenses de staking d'une crypto, lues sur la blockchain à partir de l'adresse publique du
// portefeuille. Fonctions pures, utilisées par le serveur et par la page (servi tel quel au
// navigateur). Lecture du réseau et enregistrement : staking-sync.js.
//
// Pour ajouter un réseau : une entrée dans STAKING_NETWORKS ici, et sa lecture dans FETCHERS
// (staking-sync.js).

import { ledger, positionKey } from './patrimoine-ledger.js';
import { parisDate } from './patrimoine-model.js';

export const STAKING_NETWORKS = {
  hyperliquid: {
    label: 'Hyperliquid',
    unit: 'HYPE',
    symbol: 'coingecko:hyperliquid',
    name: /^(hyperliquid|hype)\b/i,
    address: /^0x[0-9a-f]{40}$/i,
    placeholder: '0x…',
  },
};

const AUTO_NOTE = /^(Récompenses de staking .*\(import automatique\)|.* staking rewards.* \(automatic import\))$/;
export const stakingNote = (unit, lang = 'fr') => (lang === 'en' ? `${unit} staking rewards, zero cost (automatic import)` : `Récompenses de staking ${unit}, prix de revient 0 € (import automatique)`);
export const isStakingImport = (m) => m?.type === 'reinvesti' && AUTO_NOTE.test(m.note || '');

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/** Réseau dont on sait lire les récompenses pour cette ligne, ou null. */
export function stakingNetworkOf(p) {
  if (p?.assetClass !== 'Crypto') return null;
  const symbol = String(p.quoteSymbol || '').trim().toLowerCase();
  const known = symbol.startsWith('coingecko:');
  return Object.keys(STAKING_NETWORKS).find((k) => (known ? symbol === STAKING_NETWORKS[k].symbol : STAKING_NETWORKS[k].name.test(String(p.label || '').trim()))) || null;
}

/** « réseau:adresse » (champ staking d'une position) → { network, address, source }, ou null si invalide. */
export function parseStaking(value) {
  const m = /^([a-z]+):(\S+)$/.exec(String(value ?? '').trim());
  const net = m && Object.hasOwn(STAKING_NETWORKS, m[1]) ? STAKING_NETWORKS[m[1]] : null;
  if (!net || !net.address.test(m[2])) return null;
  const address = m[2].toLowerCase();
  return { network: m[1], address, source: `${m[1]}:${address}` };
}

export const shortAddress = (a) => (String(a).length > 12 ? `${String(a).slice(0, 6)}…${String(a).slice(-4)}` : String(a));

/** Dernier instant (ms) d'un jour « AAAA-MM-JJ » à Paris. */
export function endOfParisDay(date) {
  const noon = Date.parse(`${date}T12:00:00Z`);
  let t = Date.parse(`${date}T21:00:00Z`);
  while (t - noon < 15 * 3_600_000 && parisDate(new Date(t)) === date) t += 1_800_000;
  return t - 1;
}

const shiftDay = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 1er du mois qui suit une date « AAAA-MM-JJ ». */
export function nextMonthStart(date) {
  const [y, m] = date.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
/** Instant (ms) où commence le mois en cours à Paris : les récompenses d'avant sont celles de mois terminés. */
export const monthStartTime = (now) => endOfParisDay(shiftDay(`${parisDate(now).slice(0, 7)}-01`, -1)) + 1;

const ownRewards = (movements, key) => (movements || []).filter((m) => m.type === 'reinvesti' && m.label && positionKey(m) === key);
/**
 * Dernier jour couvert par une récompense du journal : la veille pour un mouvement mensuel, importé ou
 * saisi à la main de la même façon (daté du 1er, prix 0), qui regroupe le mois d'avant ; sinon son jour.
 */
const coveredUntil = (m) => (isStakingImport(m)
  || (m.price === 0 && m.date.endsWith('-01'))
  ? shiftDay(m.date, -1) : m.date);

/**
 * Point de départ de l'import d'une ligne :
 * - tracked : le journal donne la quantité de la ligne (sans lui, un mouvement de récompense
 *   deviendrait à lui seul toute la quantité) ;
 * - entered : récompenses déjà au journal ; lastEntered : dernier jour qu'elles couvrent ;
 * - floor : les récompenses versées jusqu'à la position de départ sont déjà dans sa quantité.
 */
export function stakingStart(position, movements) {
  const key = positionKey(position);
  const own = (movements || []).filter((m) => m.label && positionKey(m) === key);
  const max = (dates) => dates.reduce((d, x) => (d && d > x ? d : x), null);
  const entered = ownRewards(movements, key);
  const opening = max(own.filter((m) => m.type === 'reprise').map((m) => m.date));
  return {
    key,
    tracked: (ledger(own).get(key)?.quantity || 0) > 0,
    entered,
    lastEntered: max(entered.map(coveredUntil)),
    floor: opening ? endOfParisDay(opening) : 0,
  };
}

/**
 * Ajoute au journal les récompenses [{ time (ms), amount }] de mois terminés : un « dividende
 * réinvesti » par mois, daté du 1er du mois suivant, avec la quantité totale et un prix de 0 € : des
 * parts en plus sans rien payer, le coût de la ligne ne change pas et son PRU baisse.
 * replaceFrom : les récompenses déjà au journal à partir de cette date sont retirées.
 * Renvoie { movements, quantity (nouvelle quantité de la ligne), removed }.
 */
export function applyRewards({ position, movements, rewards, replaceFrom = null, unit = '', lang = 'fr' }) {
  const key = positionKey(position);
  const held = (ms) => ledger(ms.filter((m) => m.label && positionKey(m) === key)).get(key)?.quantity || 0;
  const drop = new Set(replaceFrom ? ownRewards(movements, key).filter((m) => m.date >= replaceFrom) : []);
  const months = new Map();
  for (const r of rewards) {
    const date = nextMonthStart(parisDate(new Date(r.time)));
    months.set(date, (months.get(date) || 0) + r.amount);
  }
  const created = [...months].map(([date, quantity]) => ({
    date, type: 'reinvesti', envelope: position.envelope, label: position.label, isin: position.isin || null,
    quantity: round(quantity, 8), price: 0, amount: null, fees: null, note: stakingNote(unit, lang),
  }));
  const next = [...movements.filter((m) => !drop.has(m)), ...created].sort((a, b) => a.date.localeCompare(b.date) || (a.id ?? Infinity) - (b.id ?? Infinity) || 0);
  const sum = (rows) => rows.reduce((s, m) => s + (Number(m.quantity) || 0), 0);
  const removed = sum([...drop]);
  // Quantité déjà alignée sur le journal : elle le reste (les arrondis ne s'accumulent pas).
  // Sinon, l'écart voulu ou laissé par la personne est gardé.
  const current = Number(position.quantity) || 0;
  const aligned = Math.abs(current - held(movements)) < 1e-5;
  const quantity = round(Math.max(0, aligned ? held(next) : current + sum(created) - removed), 6);
  return { movements: next, quantity, removed };
}
