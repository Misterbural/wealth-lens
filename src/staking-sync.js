// Import automatique des récompenses de staking : à partir de l'adresse publique saisie sur la fiche
// d'une crypto, chaque 1er du mois, un « dividende réinvesti » regroupe au journal les récompenses du
// mois qui vient de se terminer (quantité exacte, prix de revient 0 €) et s'ajoute à la quantité de la
// ligne. Serveur arrêté ce jour-là : le mouvement est créé plus tard, daté du 1er.
//
// Jamais deux fois la même : pour chaque adresse, l'heure de la dernière récompense importée est
// gardée (table staking_state) et seules les suivantes sont ajoutées. Un mouvement importé puis
// supprimé par la personne n'est donc pas recréé.
//
// Seule une adresse publique est acceptée (format vérifié avant tout envoi) : jamais de clé privée
// ni de phrase de récupération. Elle n'est écrite dans aucun journal du serveur.

import { positionKey } from './patrimoine-ledger.js';
import { parisDate } from './patrimoine-model.js';
import { fetchHyperliquidRewards } from './quotes.js';
import { applyRewards, endOfParisDay, monthStartTime, nextMonthStart, parseStaking, STAKING_NETWORKS, stakingNetworkOf, stakingStart } from './staking.js';

/** Une lecture toutes les 3 heures (un versement par jour, total du mois en cours affiché) ; après un échec, une heure. */
const CHECK_EVERY = 3 * 3_600_000;
const RETRY_AFTER = 3_600_000;

const FETCHERS = { hyperliquid: fetchHyperliquidRewards };

const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);
const dateOf = (time) => parisDate(new Date(time));

async function readRewards({ network, address }, fetchRewards) {
  const rows = await (fetchRewards || FETCHERS[network])(address);
  return rows.filter((r) => Number.isFinite(r.time) && r.amount > 0).sort((a, b) => a.time - b.time);
}

function findLine(data, key) {
  const position = data.positions.find((p) => positionKey(p) === key);
  if (!position) throw new Error('Ligne introuvable : rechargez la page.');
  return position;
}

function parseAddress(position, address) {
  const network = stakingNetworkOf(position);
  if (!network) throw new Error('Récompenses de staking non prises en charge pour cette crypto.');
  const parsed = parseStaking(`${network}:${String(address ?? '').trim()}`);
  if (!parsed) throw new Error(`Adresse ${STAKING_NETWORKS[network].label} invalide : 0x suivi de 40 caractères (adresse publique, jamais une clé privée ni une phrase de récupération).`);
  return parsed;
}

/**
 * Récompenses à prendre selon le choix : après celles déjà saisies, ou tout l'historique.
 * closed : mois terminés, à importer ; open : mois en cours, importées le 1er du mois prochain.
 */
function pick(rewards, start, mode, now) {
  const after = mode === 'all' ? start.floor : Math.max(start.floor, start.lastEntered ? endOfParisDay(start.lastEntered) : now.getTime());
  return { after, ...split(rewards.filter((r) => r.time > after), now), first: rewards.find((r) => r.time > after) };
}
function split(rows, now) {
  const month = monthStartTime(now);
  return { closed: rows.filter((r) => r.time < month), open: rows.filter((r) => r.time >= month) };
}

/** Ce que l'import ferait, sans rien écrire : récompenses trouvées et effet de chaque choix. */
export async function previewStaking(store, id, { key, address }, { fetchRewards, now = new Date() } = {}) {
  const position = findLine(store.read(id), key);
  const target = parseAddress(position, address);
  const rewards = await readRewards(target, fetchRewards);
  const data = store.read(id);
  const line = findLine(data, key);
  const start = stakingStart(line, data.movements);
  if (!start.tracked) throw new Error('Saisissez d’abord vos achats ou une « position de départ » au journal des mouvements : la quantité de cette ligne n’en découle pas encore.');
  const effect = (mode) => {
    const { closed, open, first } = pick(rewards, start, mode, now);
    const r = applyRewards({ position: line, movements: data.movements, rewards: closed, replaceFrom: mode === 'all' && first ? dateOf(first.time) : null });
    const months = new Set(closed.map((x) => dateOf(x.time).slice(0, 7))).size;
    return { months, total: sum(closed), open: sum(open), quantity: r.quantity };
  };
  return {
    network: target.network,
    unit: STAKING_NETWORKS[target.network].unit,
    address: target.address,
    count: rewards.length,
    total: sum(rewards),
    first: rewards.length ? dateOf(rewards[0].time) : null,
    last: rewards.length ? dateOf(rewards.at(-1).time) : null,
    entered: { count: start.entered.length, total: start.entered.reduce((s, m) => s + (Number(m.quantity) || 0), 0), last: start.lastEntered },
    quantity: Number(line.quantity) || 0,
    nextDate: nextMonthStart(parisDate(now)),
    next: effect('next'),
    all: effect('all'),
  };
}

/**
 * Active l'import d'une ligne. mode « next » : les récompenses qui suivent la dernière saisie (ou à
 * partir de maintenant) ; « all » : tout l'historique, à la place de celles déjà saisies.
 */
export async function activateStaking(store, id, { key, address, mode = 'next' }, { fetchRewards, now = new Date() } = {}) {
  if (!['next', 'all'].includes(mode)) throw new Error('Choix d’import inconnu.');
  const position = findLine(store.read(id), key);
  const target = parseAddress(position, address);
  const rewards = await readRewards(target, fetchRewards);
  if (mode === 'all' && !rewards.length) throw new Error('Aucune récompense trouvée pour cette adresse : rien à importer.');
  return store.importStaking(id, { source: target.source, key, checkedAt: now.toISOString() }, (data, line) => {
    if (data.positions.some((p) => p !== line && p.staking === target.source)) throw new Error('Cette adresse est déjà suivie sur une autre ligne.');
    const s = stakingStart(line, data.movements);
    if (!s.tracked) throw new Error('Saisissez d’abord vos achats ou une « position de départ » au journal des mouvements : la quantité de cette ligne n’en découle pas encore.');
    const { after, closed, open, first } = pick(rewards, s, mode, now);
    return {
      rewards: closed,
      cursor: Math.max(after, closed.at(-1)?.time || 0),
      pending: sum(open),
      replaceFrom: mode === 'all' && first ? dateOf(first.time) : null,
    };
  });
}

/** Arrête l'import : l'adresse est oubliée, les mouvements déjà créés restent. */
export function stopStaking(store, id, { key }) {
  return store.stopStaking(id, key);
}

/**
 * Importe les nouvelles récompenses de toutes les lignes suivies (ou d'une seule : key). Sans force,
 * seulement celles dont la dernière lecture est assez ancienne. Une erreur est gardée sur la ligne
 * (affichée sur sa fiche) sans arrêter les autres. Renvoie la liste des actions faites.
 */
export async function syncStaking(store, { person = null, key = null, force = false, fetchRewards, now = new Date(), log = () => {} } = {}) {
  const done = [];
  for (const { id } of store.people()) {
    if (person && id !== person) continue;
    const data = store.read(id);
    for (const p of data.positions) {
      const target = parseStaking(p.staking);
      const lineKey = positionKey(p);
      const state = target && data.staking.find((s) => s.source === target.source);
      if (!state || (key && lineKey !== key)) continue;
      const age = now - Date.parse(state.checkedAt || 0);
      if (!force && age >= 0 && age < (state.error ? RETRY_AFTER : CHECK_EVERY)) continue;
      try {
        const rewards = await readRewards(target, fetchRewards);
        let count = 0;
        store.importStaking(id, { source: target.source, key: lineKey, checkedAt: now.toISOString() }, (fresh) => {
          // Relu au moment d'écrire : une autre lecture a pu passer entre-temps.
          const cur = fresh.staking.find((s) => s.source === target.source);
          if (!cur) return null;
          const { closed, open } = split(rewards.filter((r) => r.time > cur.cursor), now);
          count = closed.length;
          return { rewards: closed, cursor: Math.max(cur.cursor, closed.at(-1)?.time || 0), pending: sum(open) };
        });
        if (count) done.push(`${id}: staking ${STAKING_NETWORKS[target.network].unit} (${count})`);
      } catch (e) {
        store.stakingError(id, target.source, e.message, now.toISOString());
        log(`patrimoine ${id} : récompenses de staking non lues (${e.message})`);
      }
    }
  }
  return done;
}
