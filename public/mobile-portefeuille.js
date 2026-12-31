// Onglet Portefeuille de l'appli mobile : positions (par enveloppe, classe, poche ou
// objectif, détail et réglages de chaque ligne) et journal des mouvements (ajout,
// PRU des positions de départ, suppression). Quantités et PRU découlent du journal.
import { ASSET_CLASSES, canBePrecaution, EURO_FUND_RE, isValueClass, isClosedLine, isLongTerm, isPrecaution, looksLikeCurrentAccount, linkToGoal, normalizeScope, positionValue, SCOPES, sortPocketsByClass, totals } from '/patrimoine-model.js';
import { groupLogo, lineLogo, logoHtml } from '/brand-logos.js';
import { buyPriceAt, canSwap, contributionCeilings, costBasis, gainStart, isCryptoLine, ledger, ledgerFor, marketPrice, MOVEMENT_TYPES, peaFullMonth, performance, perfMovements, positionKey, sessionPerformance, sessionStart, startingMovements, swapLinks } from '/patrimoine-ledger.js';
import { drawChart as drawPerfChart, invalidatePrices, loadedPrices, loadPrices, perfHtml, taxHtml } from '/mobile-perf.js';
import { setupStaking } from '/staking-ui.js';
import { swapTitle } from '/swap-view.js';
import {
  $, api, base, chev, cls, confirmTap, DAY, dayText, edits, esc, euro, hooks, labelClass, labelScope, num, openSheet, pct, pending, PERSON, plural, pref, qty, refreshSheet, save, seg, setPref,
  signedEuro, signedPct, srow, state, subtabs, toast, today, tr, labelMovement, labelMovementHelp, labelMovementType, locale, swapHelp, maskText, monthName, unitPrice,
} from '/mobile-core.js';

const GROUPS = {
  envelope: { label: tr('Account', 'Enveloppe'), of: (p) => p.envelope || '', name: (k) => k || tr('No account', 'Sans enveloppe') },
  assetClass: { label: tr('Class', 'Classe'), of: (p) => p.assetClass || 'Autre', name: (k) => labelClass(k) },
  pocket: { label: tr('Pocket', 'Poche'), of: (p) => p.pocket || '', name: (k) => k || tr('No pocket', 'Sans poche') },
  goal: { label: tr('Goal', 'Objectif'), of: (p) => ((state.data.goals || []).some((g) => g.key === p.goal) ? p.goal : ''), name: (k) => (k ? (state.data.goals || []).find((g) => g.key === k)?.name || k : tr('No goal', 'Sans objectif')) },
};
const local = {
  sub: pref('pf-sub', 'positions'), group: pref('pf-group', 'envelope'), collapsed: new Set(pref('pf-collapsed', [])),
  period: pref('pf-period', 'all'), cash: null, pos: null, mv: null, form: null, mvEnv: '', mvKey: null, mvAll: false, catalog: null,
};

export const getSub = () => local.sub;
export function setSub(sub) {
  if (['positions', 'mouvements', 'perf', 'tax'].includes(sub)) {
    local.sub = sub;
    setPref('pf-sub', sub);
  }
}

const isCash = (p) => isValueClass(p.assetClass);

const PF_PERIODS = [
  ['1d', tr('1 day', '1 jour'), tr('1D', '1J')],
  ['7d', tr('7 days', '7 jours'), tr('7D', '7J')],
  ['1m', tr('1 month', '1 mois'), '1M'],
  ['3m', tr('3 months', '3 mois'), '3M'],
  ['6m', tr('6 months', '6 mois'), '6M'],
  ['ytd', tr('Year to date', 'Depuis le 1er janvier'), 'YTD'],
  ['1y', tr('1 year', '1 an'), tr('1Y', '1A')],
  ['3y', tr('3 years', '3 ans'), tr('3Y', '3A')],
  ['5y', tr('5 years', '5 ans'), tr('5Y', '5A')],
  ['all', tr('Since inception', 'Depuis le début'), tr('All', 'Tout')],
];
function periodFrom(period) {
  const now = today();
  // 1 jour : la dernière séance, pas la veille du calendrier (0 € dès minuit et le week-end).
  return period === '1d' ? sessionStart(state.data.positions, now) : gainStart(period, now);
}
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
function manualPrice(p) {
  if (isCash(p)) return false;
  const sym = String(p.quoteSymbol || '').trim().toLowerCase();
  if (sym === 'manuel') return true;
  if (!sym && ['SCPI', 'Immobilier'].includes(p.assetClass)) return true;
  const auto = !!sym || p.assetClass === 'Crypto' || ISIN_RE.test(String(p.isin || '').trim().toUpperCase());
  return !auto || !p.priceDate;
}
const movements = () => (state.data.movements ||= []);
const book = () => ledger(movements());
function gainOf(p, b) {
  const line = ledgerFor(b, p);
  if (!line) return null;
  const cost = costBasis(line, p);
  return { pru: line.pru, cost, gain: cost === null ? null : positionValue(p) - cost };
}
const quantityKeys = () => new Set(movements().filter((m) => m.label && num(m.quantity) > 0).map(positionKey));
const round6 = (v) => Math.round(v * 1e6) / 1e6;

function quantityMismatches() {
  const keys = quantityKeys();
  const b = book();
  const out = [];
  state.data.positions.forEach((p, index) => {
    if (!keys.has(positionKey(p))) return;
    const q = round6(Math.max(0, ledgerFor(b, p)?.quantity ?? 0));
    const cur = num(p.quantity);
    if (cur === null || Math.abs(cur - q) > Math.max(1e-6, Math.abs(q) * 1e-9)) out.push({ index, position: p, quantity: q });
  });
  return out;
}

function alignQuantities(onlyKeys = null, newLine = null) {
  const b = book();
  let changed = false;
  for (const { position, quantity } of quantityMismatches()) {
    if (onlyKeys && !onlyKeys.has(positionKey(position))) continue;
    position.quantity = quantity;
    if (!(num(position.price) > 0) && quantity > 0) {
      const last = movements().filter((m) => positionKey(m) === positionKey(position) && marketPrice(m)).sort((x, y) => x.date.localeCompare(y.date)).at(-1);
      if (last) position.price = round6(marketPrice(last));
    }
    changed = true;
  }
  if (newLine) {
    const key = positionKey(newLine);
    const line = b.get(key);
    if (line && line.quantity > 0 && !state.data.positions.some((p) => positionKey(p) === key)) {
      state.data.positions.push({
        envelope: newLine.envelope, label: newLine.label, isin: newLine.isin || null, assetClass: newLine.assetClass, pocket: '',
        scope: isValueClass(newLine.assetClass) ? 'securite' : 'invest', quantity: round6(line.quantity), price: num(newLine.price), value: null, goal: null,
      });
      changed = true;
    }
  }
  if (changed) save('positions', 0);
  return changed;
}

// ------------------------------------------------------------------ render

export function render() {
  if (!local.priceChanges) loadPriceChanges().catch(() => {});
  $('#main').innerHTML = `<section class="screen">
    ${subtabs('data-pf-sub', [['positions', 'Positions'], ['mouvements', tr('Movements', 'Mouvements')], ['perf', 'Perf'], ['tax', tr('Tax', 'Fiscalité')]], local.sub)}
    ${local.sub === 'positions' ? positionsHtml()
      : local.sub === 'mouvements' ? movementsHtml()
      : local.sub === 'perf' ? perfHtml()
      : taxHtml()}
  </section>`;
  if (local.sub === 'perf') drawPerfChart();
}

/** Détail « Aujourd'hui » reçu : la période 1J des cryptos en dépend. */
export function dayLoaded() {
  if (local.sub === 'positions' && local.period === '1d') render();
}

function positionsHtml() {
  const ps = state.data.positions;
  const open = ps.filter((p) => !isClosedLine(p));
  const t = totals(ps);
  const b = book();
  if (!(state.data.goals || []).length && local.group === 'goal') local.group = 'envelope';
  const def = GROUPS[local.group];
  const map = new Map();
  ps.forEach((p, i) => {
    if (isClosedLine(p)) return;
    const k = def.of(p);
    if (!map.has(k)) map.set(k, { key: k, name: def.name(k), rows: [] });
    map.get(k).rows.push([p, i]);
  });
  const sum = (rows) => {
    let value = 0;
    let gain = 0;
    let cost = 0;
    let has = false;
    for (const [p] of rows) {
      value += positionValue(p);
      const g = gainOf(p, b);
      if (g?.gain !== null && g?.gain !== undefined) {
        has = true;
        gain += g.gain;
        cost += g.cost || 0;
      }
    }
    return { value, gain: has ? gain : null, cost };
  };
  const from = local.period === 'all' ? null : periodFrom(local.period);
  const prices = from ? loadedPrices() : null;
  if (from && !prices) loadPrices();
  const pm = prices ? perfMovements(movements(), state.data.accounts || []) : null;
  const cache = new Map();
  const perfOf = (keys) => {
    if (!prices || !keys.length) return null;
    const args = { keys, positions: ps, movements: pm, prices, cache };
    const r = local.period === '1d' ? sessionPerformance({ ...args, day: state.today }) : performance({ ...args, from });
    return r && !r.twrMissing && r.twr !== null && !r.warnings.length ? r : null;
  };
  const linePerf = new Map();
  const off = new Set(quantityMismatches().map(({ position }) => positionKey(position)));
  if (prices) for (const p of ps) if (!isCash(p) && !off.has(positionKey(p)) && !linePerf.has(positionKey(p))) linePerf.set(positionKey(p), perfOf([positionKey(p)]));
  const periodSum = (rows) => {
    const keys = [...new Set(rows.map(([p]) => positionKey(p)))].filter((k) => linePerf.get(k));
    const r = perfOf(keys);
    return { value: rows.reduce((s2, [p]) => s2 + positionValue(p), 0), gain: r ? r.gain : null, pctv: r ? r.twr : null };
  };
  const summed = (rows) => (from ? periodSum(rows) : sum(rows));
  const sorted = [...map.values()].map((g) => ({ ...g, ...summed(g.rows) })).sort((x, y) => (x.key === '') - (y.key === '') || y.value - x.value);
  const byClass = local.group === 'pocket';
  const groups = byClass ? sortPocketsByClass(sorted) : sorted;
  const classValue = (c) => groups.filter((g) => g.key !== '' && g.cls === c).reduce((s2, g) => s2 + g.value, 0);
  // Lignes vendues exclues, comme les blocs : le total du haut est la somme affichée dessous.
  const all = summed(open.map((p) => [p]));
  const periodLabel = PF_PERIODS.find(([k]) => k === local.period)?.[1] || '';
  const mism = quantityMismatches();
  const gainChip = (g, c) => (g === null ? '' : `<span class="${cls(g)}">${signedEuro(g)}${c ? ` · ${signedPct((g / c) * 100)}` : ''}</span>`);
  const pctChip = (g, v) => (g === null || g === undefined ? '' : `<span class="${cls(g)}">${signedEuro(g)} · ${signedPct(v)}</span>`);
  const groupChip = (g) => (from ? pctChip(g.gain, g.pctv) : gainChip(g.gain, g.cost));
  const share = (p) => (t.total ? pct((positionValue(p) / t.total) * 100) : '');
  const lineChip = (p) => {
    if (from) {
      const r = linePerf.get(positionKey(p));
      return r ? pctChip(r.gain, r.twr) : share(p);
    }
    const gn = gainOf(p, b);
    return gn?.gain !== null && gn?.gain !== undefined ? gainChip(gn.gain, gn.cost) : share(p);
  };
  const heroChip = from
    ? all.gain !== null ? `<span class="chip ${all.gain >= 0 ? 'pos' : 'neg'}">${signedEuro(all.gain)} ${esc(local.period === 'ytd' ? periodLabel.toLowerCase() : `${tr('over', 'sur')} ${periodLabel.toLowerCase()}`)} (${signedPct(all.pctv)})</span>` : `<span class="chip">${prices ? esc(tr('Performance unavailable for period', 'Perf indisponible sur la période')) : esc(tr('Loading quotes…', 'Chargement des cours…'))}</span>`
    : all.gain !== null ? `<span class="chip ${all.gain >= 0 ? 'pos' : 'neg'}">${signedEuro(all.gain)} ${esc(tr('unrealized', 'latents'))}${all.cost ? ` (${signedPct((all.gain / all.cost) * 100)})` : ''}</span>` : '';
  const options = Object.entries(GROUPS).filter(([k]) => k !== 'goal' || (state.data.goals || []).length).map(([k, v]) => [k, v.label]);
  const accs = state.data.accounts || [];
  const ceilings = local.group === 'envelope' ? contributionCeilings({ positions: state.data.positions, movements: movements(), accounts: accs }) : {};
  const peaFull = peaFullMonth(ceilings, state.data.settings);
  return `<div class="card hero slim">
      <div class="lbl">${plural(open.length, tr('holding', 'ligne'), tr('holdings', 'lignes'))}</div>
      <div class="big">${euro(t.total)}</div>
      <div class="chips"><span class="chip">${euro(t.invested)} ${esc(tr('long-term', 'long terme'))}</span>${heroChip}</div>
    </div>
    ${mism.length ? `<div class="alert" style="margin-top:8px"><span class="ico">!</span><div><b>${esc(tr('Quantities differ from ledger', 'Quantités différentes du journal'))}</b><small>${mism.map(({ position: p, quantity: q }) => `${esc(p.label)}: ${qty(p.quantity)} vs ${qty(q)}`).join(' ; ')}</small>
      <button type="button" class="link" data-pf-align>${esc(tr('Sync quantities from ledger', 'Reprendre les quantités du journal'))}</button></div></div>` : ''}
    <div class="btn-row" style="margin-top:10px">
      <button type="button" class="btn primary" data-pf-newmv>${esc(tr('+ Movement', '+ Mouvement'))}</button>
      <button type="button" class="btn" data-pf-cash>${esc(tr('+ Cash', '+ Liquidités'))}</button>
    </div>
    <div class="field bare">${esc(tr('Group by', 'Regrouper par'))}${seg('data-pf-group', options, local.group)}</div>
    <div class="periods pe-periods pf-periods" role="group" aria-label="${esc(tr('Performance period', 'Période de performance'))}">${PF_PERIODS.map(([k, v, short]) => `<button type="button" data-pf-period="${k}" aria-pressed="${k === local.period}" title="${esc(v)}">${short}</button>`).join('')}</div>
    ${groups.map((g, n) => {
      const id = `${local.group}:${g.key}`;
      const title = byClass && g.cls && g.cls !== groups[n - 1]?.cls
        ? `<div class="perf-cls">${esc(labelClass(g.cls))} <span>${euro(classValue(g.cls))}${t.total ? ` · ${pct((classValue(g.cls) / t.total) * 100)}` : ''}</span></div>` : '';
      const isOpen = !local.collapsed.has(id);
      const goal = local.group === 'goal' && g.key ? (state.data.goals || []).find((x) => x.key === g.key) : null;
      return `${title}<div class="pgroup">
        <button type="button" class="pg-head" data-pf-toggle="${esc(id)}" aria-expanded="${isOpen}">
          <span class="chev ${isOpen ? 'open' : ''}" aria-hidden="true">›</span>
          ${g.key ? groupLogo(local.group, g.key, accs) : ''}<span class="pg-n">${esc(g.name)}<small>${plural(g.rows.length, tr('line', 'ligne'), tr('lines', 'lignes'))}${t.total ? ` · ${pct((g.value / t.total) * 100)}` : ''}${goal?.target ? ` · ${pct(Math.min(999, (g.value / goal.target) * 100), 0)} ${esc(tr('of', 'de'))} ${euro(goal.target)}` : ''}</small></span>
          <span class="pg-v">${euro(g.value)}<small>${groupChip(g)}</small></span>
        </button>
        ${ceilingGauge(ceilings[g.key], ceilings[g.key]?.kind === 'PEA' ? peaFull : null)}
        ${isOpen ? `<div class="card flush">${g.rows.sort(([x], [y]) => positionValue(y) - positionValue(x)).map(([p, i]) => {
          const sub = local.group === 'envelope' ? [labelClass(p.assetClass), p.pocket].filter(Boolean).join(' · ') : p.envelope || '';
          return `<button type="button" class="prow ${!isLongTerm(p) ? 'savings' : ''}" data-pf-pos="${i}">
            ${logoHtml(lineLogo(p, accs), p.label)}<span class="pn" data-scope="${esc(labelScope(normalizeScope(p)))}">${esc(p.label || tr('Untitled', 'Sans nom'))}<small>${p.pending ? `<b class="pending-tag">${esc(tr('pending settlement', 'en attente de règlement'))}</b> · ` : ''}${esc(sub)}</small></span>
            <span class="pv">${bankDot(state.data.bankSynced?.[positionKey(p)])}${euro(positionValue(p))}<small>${lineChip(p)}</small></span>
          </button>`;
        }).join('')}</div>` : ''}
      </div>`;
    }).join('') || `<div class="card empty">${esc(tr('No positions yet.', 'Aucune position.'))}</div>`}
    <p class="note">${esc(tr('Net worth is recorded automatically each trading day at market close. Quantities and cost basis derive from movements. Gains cover the holdings shown; sold ones are in Perf.', 'Le patrimoine est enregistré tout seul chaque jour de bourse à la clôture. Les quantités et le PRU découlent des mouvements. Les gains portent sur les lignes affichées ; les lignes vendues sont dans Perf.'))}</p>`;
}

/** Jauge de remplissage du plafond de versements (PEA, PEA-PME) sous l'en-tête de l'enveloppe. */
function ceilingGauge(c, fullMonth) {
  if (!c) return '';
  const level = c.pct >= 100 ? 'full' : c.pct >= 90 ? 'near' : '';
  return `<div class="pg-ceiling ${level}">
    <div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(c.pct)}" aria-label="${esc(tr('Contribution ceiling used', 'Plafond de versements utilisé'))}"><div class="fill" style="width:${c.pct.toFixed(1)}%"></div></div>
    <div class="legend"><span>${esc(tr('Ceiling:', 'Plafond :'))} ${euro(c.paid)} / ${euro(c.ceiling)} (${pct(c.pct, 0)})</span><span>${c.remaining > 0 ? `${esc(tr('left', 'reste'))} ${euro(c.remaining)}` : esc(tr('reached', 'atteint'))}</span></div>
    ${fullMonth && !c.incomplete ? `<div class="legend">${esc(tr(`Full around ${monthName(fullMonth)} if all planned contributions go here`, `Plein vers ${monthName(fullMonth)} si tous les apports prévus y vont`))}</div>` : ''}
    ${c.incomplete ? `<div class="legend">${esc(tr('Add contributions made before the ledger in Settings → Accounts.', 'Ajoutez les versements avant le journal dans Réglages → Enveloppes.'))}</div>` : ''}
  </div>`;
}

// ------------------------------------------------------------------ détail d'une position

/** Pastille d'état de la synchro bancaire : vert à jour, orange accès bientôt expiré ou échec, rouge expiré. */
const BANK_ISSUE = () => ({ expiring: tr('Access expiring soon', 'Accès bientôt expiré'), expired: tr('Access expired', 'Accès expiré'), sync: tr('Failing', 'En échec') });
const bankLabel = (bank) => BANK_ISSUE()[bank.issue] || (bank.state === 'alert' ? tr('Stopped', 'Arrêtée') : bank.state === 'warn' ? tr('To watch', 'À surveiller') : tr('Up to date', 'À jour'));
const stampFr = (iso) => new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' }).replace(' ', tr(' ', ' à '));
const bankDot = (bank) => (bank ? `<i class="sync-dot ${esc(bank.state || 'ok')}" aria-label="${esc(tr('Bank sync:', 'Synchro bancaire :'))} ${esc(bankLabel(bank))}"></i>` : '');

/** Récompenses de staking importées depuis l'adresse publique (staking-ui.js). */
const stakingHtml = setupStaking({
  root: '.sheet',
  mobile: true,
  person: () => PERSON,
  position: () => state.data?.positions[local.pos],
  data: () => state.data,
  call: async (body) => {
    // Une saisie encore en attente part d'abord : l'import écrit les mêmes lignes.
    for (let i = 0; (pending.size || edits.inFlight) && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
    return api(`${base()}/staking`, body);
  },
  saved: () => hooks.reload(),
  render: refreshSheet,
});

function positionSheet() {
  const p = state.data.positions[local.pos];
  if (!p) return `<p class="empty">${tr('Holding not found.', 'Ligne introuvable.')}</p>`;
  const b = book();
  const g = gainOf(p, b);
  const t = totals(state.data.positions);
  const linked = !!g;
  const bank = state.data.bankSynced?.[positionKey(p)];
  const tracked = quantityKeys().has(positionKey(p));
  const computed = num(p.quantity) !== null && num(p.price) > 0;
  const stale = p.priceDate && (Date.now() - Date.parse(`${p.priceDate}T00:00:00Z`)) / DAY > 7;
  const goals = state.data.goals || [];
  const pockets = [...new Set(state.data.positions.map((x) => x.pocket).filter(Boolean))].sort();
  const input = (field, label, value, attrs = '') => `<label class="field">${label}<input id="pf-field-${field}" name="pf-field-${field}" data-pf-field="${field}" value="${esc(value ?? '')}" ${attrs}></label>`;
  const catalog = local.catalog || [];
  return `<h3 class="with-logo">${logoHtml(lineLogo(p, state.data.accounts), p.label, 'logo lg')}${esc(p.label || tr('Untitled', 'Sans nom'))}</h3><div class="sub">${esc([p.envelope, labelClass(p.assetClass), p.pocket].filter(Boolean).join(' · '))}</div>
    ${srow(tr('Value', 'Valeur'), euro(positionValue(p), 2))}
    ${srow(tr('Share of net worth', 'Part du patrimoine'), t.total ? pct((positionValue(p) / t.total) * 100) : '—')}
    ${isCash(p) ? '' : srow(tr('Quantity', 'Quantité'), `${qty(p.quantity)}${tracked ? '' : ` <small class="muted">${tr('no unit movements', 'sans mouvement en parts')}</small>`}`)}
    ${isCash(p) ? '' : srow(tr('Price', 'Cours'), `${num(p.price) === null ? '—' : euro(p.price, Math.abs(p.price) >= 100 ? 2 : 4)}${p.priceDate ? ` <small class="${stale ? 'neg' : 'muted'}">${tr('on', 'au')} ${dayText(p.priceDate)}</small>` : ''}`)}
    ${g ? srow(tr('Avg. cost', 'PRU'), g.pru === null ? '—' : euro(g.pru, 2)) : ''}
    ${g?.gain !== null && g?.gain !== undefined ? srow(tr('Unrealized gain/loss', 'Plus ou moins-value latente'), `${signedEuro(g.gain)}${g.cost ? ` · ${signedPct((g.gain / g.cost) * 100)}` : ''}`, cls(g.gain)) : ''}
    ${isCash(p) && p.pending ? `<p class="note">${tr('<b>Pending settlement.</b> Counted in net worth meanwhile; buys and sales don’t touch it. Clear it once the money has reached a tracked account or been reinvested.', '<b>En attente de règlement.</b> Compté dans le patrimoine en attendant ; les achats et ventes n’y touchent pas. Videz-le quand l’argent est arrivé sur un compte suivi ou a été réinvesti.')}</p>
    <button type="button" class="btn block primary" data-pf-pendingclear style="margin-top:8px">${tr('Clear', 'Vider')} (${euro(positionValue(p), 2)})</button>` : ''}
    ${bank ? `${srow(tr('Bank sync', 'Synchro bancaire'), `${bankDot(bank)}${esc(bankLabel(bank))}`)}
    ${srow(tr('Last sync', 'Dernière synchro'), bank.syncedAt ? stampFr(bank.syncedAt) : '—')}
    ${bank.date ? srow(tr('Balance on', 'Solde au'), dayText(bank.date)) : ''}
    ${bank.validUntil ? srow(tr('Access valid until', 'Accès valable jusqu’au'), dayText(String(bank.validUntil).slice(0, 10))) : ''}
    <p class="note">${bank.title ? `${esc(bank.title)}. ` : ''}${tr('Balance read from', 'Solde lu chez')} ${esc(bank.bank)}.${bank.state !== 'ok' && bank.error ? ` ${esc(bank.error)}` : ''} ${tr('To enter it by hand, unlink the account in Settings.', 'Pour le saisir à la main, détachez le compte dans Réglages.')}</p>` : ''}
    <div class="btn-row" style="margin-top:12px">
      ${isCash(p) ? '' : `<button type="button" class="btn primary" data-pf-posmv>${tr('+ Movement', '+ Mouvement')}</button>`}
      ${linked ? `<button type="button" class="btn" data-pf-posjournal>${tr('Its movements', 'Ses mouvements')}</button>` : ''}
    </div>
    ${stakingHtml()}
    <h2>${tr('Holding settings', 'Réglages de la ligne')}</h2>
    ${linked || bank ? '' : input('label', tr('Asset', 'Support'), p.label)}
    ${linked || bank ? '' : input('envelope', tr('Account', 'Enveloppe'), p.envelope)}
    ${p.assetClass === 'SCPI' ? priceChangesHtml(p) : manualPrice(p) ? input('price', tr('Price (€, no public quote)', 'Prix (€, pas de cours public)'), p.price, 'type="number" inputmode="decimal" step="any"') : ''}
    ${!computed && !bank ? input('value', tr('Value (€)', 'Valeur (€)'), p.value, 'type="number" inputmode="decimal" step="any"') : ''}
    <label class="field">${tr('Class', 'Classe')}<select id="pf-field-assetClass" name="pf-field-assetClass" data-pf-field="assetClass">${ASSET_CLASSES.map((c) => `<option value="${esc(c)}" ${c === p.assetClass ? 'selected' : ''}>${esc(labelClass(c))}</option>`).join('')}</select></label>
    ${input('pocket', tr('Pocket', 'Poche'), p.pocket, 'list="pf-pockets"')}<datalist id="pf-pockets">${pockets.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    <div class="field">${tr('Portfolio', 'Portefeuille')}${seg('data-pf-scope', Object.keys(SCOPES).map((k) => [k, labelScope(k)]), normalizeScope(p))}</div>
    ${looksLikeCurrentAccount(p) || p.asSavings ? `<div class="field">${tr('Counted as savings (not as a checking account)', 'Compté comme épargne (et non compte courant)')}${seg('data-pf-savings', [['0', tr('No', 'Non')], ['1', tr('Yes', 'Oui')]], p.asSavings ? '1' : '0')}</div>` : ''}
    ${canBePrecaution(p) ? `<label class="field check"><input id="pf-precaution" name="pf-precaution" type="checkbox" data-sn-acc="${local.pos}" ${isPrecaution(p) ? 'checked' : ''}> ${tr('Emergency savings (counted in the safety net)', 'Épargne de précaution (comptée dans le matelas de sécurité)')}</label>` : ''}
    ${isCash(p) && !bank ? `<div class="field">${tr('Pending settlement (sale not paid yet)', 'En attente de règlement (vente pas encore versée)')}${seg('data-pf-pending', [['0', tr('No', 'Non')], ['1', tr('Yes', 'Oui')]], p.pending ? '1' : '0')}</div>` : ''}
    ${goals.length ? `<label class="field">${tr('Goal', 'Objectif')}<select id="pf-field-goal" name="pf-field-goal" data-pf-field="goal"><option value="">—</option>${goals.map((x) => `<option value="${esc(x.key)}" ${x.key === p.goal ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : ''}
    ${p.assetClass === 'Actions' ? `<label class="field">${tr('Replicated index (look-through)', 'Indice répliqué (analyse)')}<select id="pf-field-indexKey" name="pf-field-indexKey" data-pf-field="indexKey"><option value="">—</option>${catalog.filter((c) => !c.hidden || c.key === p.indexKey).map((c) => `<option value="${esc(c.key)}" ${c.key === p.indexKey ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}${p.indexKey && !catalog.some((c) => c.key === p.indexKey) ? `<option selected value="${esc(p.indexKey)}">${esc(p.indexKey)}</option>` : ''}</select></label>` : ''}
    ${p.assetClass === 'Actions' ? input('leverage', tr('Leverage (e.g. 2 for a 2x ETF)', 'Levier (ex. 2 pour un ETF x2)'), p.leverage, 'type="number" inputmode="decimal" step="any"') : ''}
    ${p.assetClass === 'Actions' && p.indexKey && catalog.find((c) => c.key === p.indexKey)?.kind !== 'active' ? (() => {
      const base = catalog.find((c) => c.key === p.indexKey)?.label || p.indexKey;
      const lev = Number(p.leverage) > 1 ? Number(p.leverage) : 0;
      return `<button type="button" class="btn block" style="margin-top:4px" data-m-td-measure="${esc(lev ? `${p.indexKey}_x${lev}` : p.indexKey)}" data-m-td-label="${esc(lev ? `${base} ×${lev}` : base)}" data-m-td-isin="${esc(String(p.isin || '').trim().toUpperCase())}" data-m-td-from="${esc(p.label || '')}">${esc(tr('Gap vs its index (fees included)', 'Écart à son indice (frais compris)'))}</button>`;
    })() : ''}
    ${linked ? '' : input('isin', 'ISIN', p.isin, 'autocapitalize="characters"')}
    ${isCash(p) ? '' : input('quoteSymbol', tr('Quote symbol (empty: automatic, “manuel”: never)', 'Cotation (vide : automatique, « manuel » : jamais)'), p.quoteSymbol, 'placeholder="auto"')}
    <label class="field">${tr('Comment', 'Commentaire')}<textarea id="pf-field-comment" name="pf-field-comment" rows="2" data-pf-field="comment">${esc(p.comment || '')}</textarea></label>
    ${tracked && num(p.quantity) > 0 ? '' : `<button type="button" class="btn block ghost" data-pf-posdel>${tr('Delete the holding', 'Supprimer la ligne')}</button>`}`;
}

/** Nouvelle ligne de liquidités : rien n'est créé avant « Ajouter ». */
function cashSheet() {
  const c = local.cash || { label: '', envelope: '', value: '' };
  const envs = [...new Set(state.data.positions.map((x) => x.envelope).filter(Boolean))].sort();
  return `<h3>${tr('New cash', 'Nouvelles liquidités')}</h3>
    <label class="field">${tr('Account name', 'Compte')}<input id="pf-cash-label" name="pf-cash-label" value="${esc(c.label)}" placeholder="${esc(tr('e.g. Livret A, euro fund', 'Ex. Livret A, fonds euros'))}"></label>
    <label class="field">${tr('Account / bank (optional)', 'Enveloppe (facultatif)')}<input id="pf-cash-env" name="pf-cash-env" value="${esc(c.envelope)}" list="pf-cash-envs" placeholder="${esc(tr('e.g. Boursorama', 'Ex. Boursorama'))}"></label><datalist id="pf-cash-envs">${envs.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    <label class="field">${tr('Balance (€)', 'Solde (€)')}<input id="pf-cash-value" name="pf-cash-value" type="number" inputmode="decimal" step="any" value="${esc(c.value)}" placeholder="0"></label>
    <label class="field check"><input id="pf-cash-pending" name="pf-cash-pending" type="checkbox" ${c.pending ? 'checked' : ''}> ${tr('Pending settlement (sale proceeds not paid yet)', 'En attente de règlement (produit d’une vente pas encore versé)')}</label>
    <button type="button" class="btn block primary" data-pf-cashsave>${tr('Add', 'Ajouter')}</button>`;
}

// ------------------------------------------------------------------ prix de part d'une SCPI

/** Changements de prix de part saisis, par ligne (chargés à la première fiche de SCPI). */
async function loadPriceChanges() {
  if (local.priceChanges) return;
  const r = await api(`${base()}/price-changes`);
  local.priceChanges = r.changes || {};
}

function priceChangesHtml(p) {
  const key = positionKey(p);
  if (!local.priceChanges) {
    loadPriceChanges().then(refreshSheet).catch(() => {});
    return `<div class="field">${tr('Unit price', 'Prix de part')}<p class="note">${tr('Loading…', 'Chargement…')}</p></div>`;
  }
  if (local.pcDraft?.key !== key) local.pcDraft = { key, list: (local.priceChanges[key] || []).map((c) => ({ ...c })) };
  const n = (j, f, v, label) => `<label class="pc-num"><small>${label}</small><input id="pc-${j}-${f}" name="pc-${j}-${f}" type="number" inputmode="decimal" step="any" min="0" value="${v ?? ''}" placeholder="€" data-pc="${j}" data-pc-field="${f}" aria-label="${esc(tr(`${label} price (€)`, `Prix de ${label.toLowerCase()} (€)`))}"></label>`;
  const rows = local.pcDraft.list.map((c, j) => `<div class="pc-row">
      <label class="pc-num pc-date"><small>${tr('Effective date', 'Date d’effet')}</small><input id="pc-${j}-date" name="pc-${j}-date" type="date" value="${esc(c.date || '')}" max="${today()}" data-pc="${j}" data-pc-field="date"></label>
      <button type="button" class="link" data-pc-del="${j}" aria-label="${esc(tr('Remove this change', 'Retirer ce changement'))}">✕</button>
      ${n(j, 'buy', c.buy, tr('Subscription', 'Souscription'))}
      ${n(j, 'price', c.price, tr('Redemption', 'Retrait'))}
    </div>`).join('');
  return `<div class="field">${tr('Unit price, at each effective date', 'Prix de part, à chaque date d’effet')}
    <div class="pc-list">${rows || `<p class="note">${tr('No change entered: performance starts from your movement prices', 'Aucun changement saisi : la performance part du prix de vos mouvements')}${num(p.price) > 0 ? ` ${tr('and the current price', 'et du prix actuel')} (${euro(p.price, 2)})` : ''}.</p>`}</div>
    <button type="button" class="btn block" data-pc-add>${tr('+ Add a price change', '+ Ajouter un changement de prix')}</button>
    <p class="note" data-pc-state>${tr('Your units are worth the redemption price and your purchases count at the price paid: right after a purchase, performance is negative by the subscription fees.', 'Vos parts valent le prix de retrait, vos achats comptent au prix payé : juste après un achat, la performance est négative des frais de souscription.')}</p></div>`;
}

let pcTimer = null;
function savePriceChanges(delay = 600) {
  clearTimeout(pcTimer);
  const draft = local.pcDraft;
  if (!draft) return;
  pcTimer = setTimeout(async () => {
    const changes = draft.list.filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(c.date || '') && Number(c.price) > 0).map((c) => ({ date: c.date, price: Number(c.price), buy: Number(c.buy) > 0 ? Number(c.buy) : null }));
    const note = document.querySelector('.sheet [data-pc-state]');
    if (new Set(changes.map((c) => c.date)).size !== changes.length) {
      if (note) note.textContent = tr('Two changes on the same date: keep only one.', 'Deux changements à la même date : gardez-en un seul.');
      return;
    }
    try {
      const r = await api(`${base()}/price-changes`, { key: draft.key, changes });
      local.priceChanges[draft.key] = r.changes;
      invalidatePrices();
      const current = r.changes.filter((c) => c.date <= today()).at(-1);
      const p = state.data.positions.find((x) => positionKey(x) === draft.key);
      if (current && p && Number(p.price) !== current.price) {
        p.price = current.price;
        save('positions', 0);
      }
      const missing = draft.list.length - r.changes.length;
      const pl = r.changes.length > 1 ? 's' : '';
      if (note) note.textContent = tr(`Saved: ${r.changes.length} effective date${pl}.${missing > 0 ? ` ${missing} without a date or redemption price.` : ''}`, `Enregistré : ${r.changes.length} date${pl} d’effet.${missing > 0 ? ` ${missing} sans date ou sans prix de retrait.` : ''}`);
    } catch (err) {
      if (note) note.textContent = `${tr('Save failed:', 'Échec de l’enregistrement :')} ${err.message}`;
    }
  }, delay);
}

document.addEventListener('click', (e) => {
  const draft = local.pcDraft;
  if (!draft || !e.target.closest?.('.sheet')) return;
  if (e.target.closest('[data-pc-add]')) {
    const last = draft.list.at(-1);
    draft.list.push({ date: today(), buy: last?.buy ?? null, price: last?.price ?? num(state.data.positions[local.pos]?.price) ?? '' });
    refreshSheet();
    return savePriceChanges();
  }
  const del = e.target.closest('[data-pc-del]');
  if (del) {
    draft.list.splice(Number(del.dataset.pcDel), 1);
    refreshSheet();
    savePriceChanges(0);
  }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.matches?.('.sheet [data-pc]') || !local.pcDraft) return;
  const c = local.pcDraft.list[Number(el.dataset.pc)];
  if (!c) return;
  c[el.dataset.pcField] = el.dataset.pcField === 'date' ? el.value : num(el.value);
  savePriceChanges();
});

function setPositionField(field, raw) {
  const p = state.data.positions[local.pos];
  if (!p) return;
  p[field] = ['price', 'value', 'leverage'].includes(field) ? num(raw) : field === 'isin' ? raw.trim().toUpperCase() || null : raw === '' && ['goal', 'indexKey', 'quoteSymbol'].includes(field) ? null : raw;
  if (field === 'goal' && p.goal) {
    linkToGoal(p, p.goal);
    save('positions');
    return refreshSheet();
  }
  save('positions');
}

// ------------------------------------------------------------------ mouvements

const MV_FIELDS = {
  reprise: { quantity: 1, price: 1, amount: 1, priceLabel: tr('Avg. cost (€)', 'PRU (€)'), amountLabel: tr('Value on that day (€)', 'Valeur ce jour-là (€)'), line: true },
  achat: { quantity: 1, price: 1, fees: 1, line: true },
  vente: { quantity: 1, price: 1, fees: 1, line: true },
  dividende: { amount: 1, line: true },
  reinvesti: { quantity: 1, price: 1, line: true },
  impot: { amount: 1, line: true },
  versement: { amount: 1 },
  retrait: { amount: 1 },
  frais: { quantity: 1, amount: 1, line: true, amountLabel: tr('Fee amount (€)', 'Montant des frais (€)') },
};
const OPENS_LINE = ['reprise', 'achat', 'reinvesti'];
// Signe vu de l'investisseur : un dividende versé est un gain, une vente change seulement la forme de l'argent.
const AMOUNT_STYLE = {
  dividende: { sign: '+', cls: 'pos' },
  retrait: { sign: '−', cls: 'neg' },
  frais: { sign: '−', cls: 'fee' },
  impot: { sign: '−', cls: 'fee' },
};

function movementsHtml() {
  const ms = movements();
  const envs = [...new Set(ms.map((m) => m.envelope).filter(Boolean))].sort();
  if (local.mvEnv && !envs.includes(local.mvEnv)) local.mvEnv = '';
  const keyLabel = local.mvKey ? state.data.positions.find((p) => positionKey(p) === local.mvKey)?.label || tr('this holding', 'cette ligne') : null;
  const shown = ms.map((m, i) => [m, i]).filter(([m]) => (!local.mvEnv || m.envelope === local.mvEnv) && (!local.mvKey || positionKey(m) === local.mvKey)).reverse();
  const list = local.mvAll ? shown : shown.slice(0, 60);
  const starts = startingMovements(state.data.positions, ms);
  const links = swapLinks(ms, lineContext());
  let month = '';
  const rows = list.map(([m, i]) => {
    const head = m.date.slice(0, 7) !== month ? `<div class="mv-month">${new Date(`${m.date.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric' })}</div>` : '';
    month = m.date.slice(0, 7);
    const gross = grossOf(m);
    const { sign, cls: amtCls } = AMOUNT_STYLE[m.type] || { sign: '', cls: '' };
    return `${head}<button type="button" class="mrow mv" data-pf-mv="${i}">
      <span class="mv-d">${new Date(`${m.date}T00:00:00Z`).getUTCDate()}</span>
      <span class="mt">${links.has(i) ? swapTitle(ms, links.get(i), i, esc) : esc(m.label || labelMovementType(m.type))}<small>${esc(movementDetail(m, links.get(i)))}</small></span>
      <span class="mv-a ${amtCls}">${gross !== null ? `${sign}${euro(gross, gross < 1000 ? 2 : 0)}` : ''}</span></button>`;
  }).join('');
  return `<div class="btn-row mv-actions" style="margin-top:12px">
      <button type="button" class="btn primary" data-pf-newmv>${tr('+ Movement', '+ Mouvement')}</button>
      <label class="select-btn"><select id="pf-mvenv" name="pf-mvenv" data-pf-mvenv aria-label="${esc(tr('Account', 'Enveloppe'))}"><option value="">${tr('All accounts', 'Toutes enveloppes')}</option>${envs.map((e) => `<option ${e === local.mvEnv ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></label>
    </div>
    ${keyLabel ? `<div class="filter-chip">${tr('Movements of', 'Mouvements de')} ${esc(keyLabel)} <button type="button" data-pf-mvkey aria-label="${esc(tr('Remove the filter', 'Retirer le filtre'))}">✕</button></div>` : ''}
    ${starts.length ? `<button type="button" class="btn block" data-pf-starts>${ms.length ? tr(`Add the ${plural(starts.length, 'holding')} without movements`, `Ajouter les ${plural(starts.length, 'ligne')} sans mouvement`) : tr('Start from current positions', 'Partir des positions actuelles')}</button>` : ''}
    <div class="card flush mv-list">${rows || `<p class="empty" style="padding:14px">${tr('No movements.', 'Aucun mouvement.')}</p>`}</div>
    ${shown.length > list.length ? `<button type="button" class="more" data-pf-mvall>${tr(`Show all ${shown.length} movements`, `Afficher les ${shown.length} mouvements`)}</button>` : ''}
    <p class="note">${tr(`${plural(ms.length, 'movement')}. Buys, sales, dividends, deposits, and withdrawals: average cost, position quantities, and performance derive from them.`, `${plural(ms.length, 'mouvement')}. Achats, ventes, dividendes, versements et retraits : le PRU, la quantité des positions et la performance en découlent.`)}</p>`;
}

const lineContext = () => ({ positions: state.data.positions, accounts: state.data.accounts || [] });

/** Vente d'une crypto : peut être un échange (stablecoin, autre crypto), non imposable. */
const swappable = (m) => canSwap(m, lineContext());

/** Seconde ligne d'un mouvement : « Achat · PEA · 3 parts », ou « Vendu 2,5 · Ledger » dans un échange dont on connaît l'autre côté. */
function movementDetail(m, link) {
  const q = num(m.quantity) === null ? '' : qty(m.quantity);
  if (link) return [`${m.type === 'vente' ? tr('Sold', 'Vendu') : tr('Received', 'Reçu')} ${q}`.trim(), m.envelope].filter(Boolean).join(' · ');
  return `${labelMovement(m)} · ${m.envelope || ''}${q ? ` · ${q}${isCryptoLine(m, lineContext()) ? '' : ` ${tr('units', 'parts')}`}` : ''}`;
}

const grossOf = (m) => num(m.amount) ?? (num(m.quantity) !== null && num(m.price) !== null ? m.quantity * m.price : null);

/** Fiche d'un échange : tout ce qui est vendu, puis tout ce qui est reçu. */
function swapRows(ms, link) {
  const row = (label) => (i) => {
    const gross = grossOf(ms[i]);
    return srow(label, `${num(ms[i].quantity) === null ? '' : `${qty(ms[i].quantity)} `}${esc(ms[i].label)}${gross === null ? '' : `<small>${euro(gross, 2)}</small>`}`, 'swap-side');
  };
  return link.sold.map(row(tr('Sold', 'Vendu'))).join('') + link.bought.map(row(tr('Received', 'Reçu'))).join('');
}

function movementSheet() {
  const ms = movements();
  const m = ms[local.mv];
  if (!m) return `<p class="empty">${tr('Movement not found.', 'Mouvement introuvable.')}</p>`;
  const gross = grossOf(m);
  const link = swapLinks(ms, lineContext()).get(local.mv);
  return `<h3>${link ? tr('Crypto swap', 'Échange crypto') : esc(labelMovement(m))}</h3><div class="sub">${link ? `${swapTitle(ms, link, local.mv, esc)}${m.envelope ? ` · ${esc(m.envelope)}` : ''}` : esc([m.label, m.envelope].filter(Boolean).join(' · '))}</div>
    ${srow('Date', dayText(m.date))}
    ${m.isin ? srow('ISIN', esc(m.isin)) : ''}
    ${link ? swapRows(ms, link) : num(m.quantity) !== null ? srow(tr('Quantity', 'Quantité'), qty(m.quantity)) : ''}
    ${m.type === 'reprise' && num(m.quantity) > 0
      ? `<label class="srow"><span>${tr('Your broker’s avg. cost (€)', 'PRU de votre courtier (€)')}</span><input id="pf-pru" name="pf-pru" class="inline-num" type="number" inputmode="decimal" step="any" min="0" data-pf-pru value="${m.price ?? ''}"></label>`
      : num(m.price) !== null ? srow(tr('Unit price', 'Prix unitaire'), unitPrice(m.price)) : ''}
    ${gross !== null && !link ? srow(m.type === 'reprise' ? tr('Value on that day', 'Valeur ce jour-là') : tr('Amount', 'Montant'), euro(gross, 2)) : ''}
    ${m.fees ? srow(tr('Fees', 'Frais'), euro(m.fees, 2)) : ''}
    ${m.note ? `<p class="note">${esc(maskText(m.note))}</p>` : ''}
    ${swappable(m) ? `<div class="field">${tr('Type of sale', 'Nature de la vente')}${seg('data-pf-swap', [['0', tr('Sold for euros', 'Vendue en euros')], ['1', tr('Crypto swap', 'Échange crypto')]], m.swap ? '1' : '0')}</div><p class="note">${esc(swapHelp())}</p>` : ''}
    ${m.type === 'reprise' ? `<p class="note">${tr('Opening position: the average cost drives the unrealized gain and the tax (brokerage, crypto, REIT/SCPI). Performance starts from the value on the opening day.', 'Position de départ : le PRU sert à la plus-value latente et à l’impôt (compte-titres, crypto, SCPI). La performance part de la valeur du jour de départ.')}</p>` : ''}
    <button type="button" class="btn block ghost" data-pf-mvdel>${link ? esc(m.type === 'vente' ? tr(`Delete the ${m.label} sale`, `Supprimer la vente ${m.label}`) : tr(`Delete the ${m.label} buy`, `Supprimer l’achat ${m.label}`)) : tr('Delete this movement', 'Supprimer ce mouvement')}</button>`;
}

function newForm(prefill = {}) {
  local.form = { date: today(), type: 'achat', line: '', envelope: '', label: '', isin: '', quantity: '', price: '', amount: '', fees: '', note: '', swap: '0', assetClass: 'Actions', error: '', ...prefill };
}

function fillFromLine(f) {
  const p = state.data.positions[f.line];
  if (!p) return;
  f.envelope = p.envelope || '';
  f.label = p.label || '';
  f.isin = p.isin || '';
  // SCPI : achat et loyer réinvesti au prix de souscription du jour, vente au prix de retrait.
  const buy = ['achat', 'reinvesti'].includes(f.type) ? buyPriceAt(local.priceChanges?.[positionKey(p)], f.date || today()) : null;
  if (!f.price && (buy || num(p.price)) && ['achat', 'vente', 'reinvesti'].includes(f.type)) f.price = String(buy || p.price);
}

function formSheet() {
  const f = local.form;
  const def = MV_FIELDS[f.type] || {};
  const ps = state.data.positions;
  const envs = [...new Set([...ps.map((p) => p.envelope), ...movements().map((m) => m.envelope)].filter(Boolean))].sort();
  const labels = [...new Set([...ps.map((p) => p.label), ...movements().map((m) => m.label)].filter(Boolean))].sort();
  const fld = (k, label, type = 'number', attrs = '') => `<label class="field">${label}<input id="mvf-${k}" name="mvf-${k}" data-mvf="${k}" type="${type}" ${type === 'number' ? 'inputmode="decimal" step="any" min="0"' : ''} value="${esc(f[k])}" ${attrs}></label>`;
  const freeLine = f.line === '';
  return `<h3>${tr('New movement', 'Nouveau mouvement')}</h3>
    <label class="field">Type<select id="mvf-type" name="mvf-type" data-mvf="type">${Object.keys(MOVEMENT_TYPES).map((k) => `<option value="${k}" ${k === f.type ? 'selected' : ''}>${esc(labelMovementType(k))}</option>`).join('')}</select></label>
    <p class="note">${esc(labelMovementHelp(f.type, MOVEMENT_TYPES[f.type]?.help))}</p>
    ${fld('date', 'Date', 'date')}
    <label class="field">${tr('Holding', 'Ligne')}<select id="mvf-line" name="mvf-line" data-mvf="line"><option value="">${tr('— New asset (free entry) —', '— Nouveau support (saisie libre) —')}</option>${ps.map((p, i) => `<option value="${i}" ${String(i) === String(f.line) ? 'selected' : ''}>${esc(p.label)}${p.envelope ? ` · ${esc(p.envelope)}` : ''}</option>`).join('')}</select></label>
    ${freeLine ? `${fld('envelope', tr('Account', 'Enveloppe'), 'text', 'list="mvf-envs"')}<datalist id="mvf-envs">${envs.map((e) => `<option value="${esc(e)}">`).join('')}</datalist>
      ${fld('label', def.line ? tr('Asset', 'Support') : tr('Asset (optional: euro fund…)', 'Support (facultatif : fonds euros…)'), 'text', 'list="mvf-labels"')}<datalist id="mvf-labels">${labels.map((e) => `<option value="${esc(e)}">`).join('')}</datalist>
      ${fld('isin', tr('ISIN (optional)', 'ISIN (facultatif)'), 'text', 'autocapitalize="characters"')}
      ${OPENS_LINE.includes(f.type) ? `<label class="field">${tr('Class of the new holding', 'Classe de la nouvelle ligne')}<select id="mvf-assetClass" name="mvf-assetClass" data-mvf="assetClass">${ASSET_CLASSES.filter((c) => !isValueClass(c)).map((c) => `<option value="${esc(c)}" ${c === f.assetClass ? 'selected' : ''}>${esc(labelClass(c))}</option>`).join('')}</select></label>` : ''}` : ''}
    ${def.quantity ? fld('quantity', tr('Quantity', 'Quantité')) : ''}
    ${def.price ? fld('price', def.priceLabel || tr('Unit price (€)', 'Prix unitaire (€)')) : ''}
    ${def.amount ? fld('amount', def.amountLabel || tr('Amount (€)', 'Montant (€)')) : ''}
    ${def.fees ? fld('fees', tr('Fees (€)', 'Frais (€)')) : ''}
    ${swappable(f) ? `<label class="field">${tr('Type of sale', 'Nature de la vente')}<select id="mvf-swap" name="mvf-swap" data-mvf="swap"><option value="0">${tr('Sold for euros', 'Vendue en euros')}</option><option value="1" ${f.swap === '1' ? 'selected' : ''}>${tr('Swap to stablecoin or other crypto (not taxable)', 'Échange en stablecoin ou autre crypto (non imposable)')}</option></select></label>` : ''}
    ${fld('note', tr('Note (optional)', 'Note (facultatif)'), 'text')}
    ${f.error ? `<p class="errmsg">${esc(f.error)}</p>` : ''}
    <button type="button" class="btn block primary" data-pf-mvadd>${tr('Add the movement', 'Ajouter le mouvement')}</button>`;
}

function addMovement() {
  const f = local.form;
  const def = MV_FIELDS[f.type];
  const m = {
    date: f.date, type: f.type, envelope: f.envelope.trim(), label: f.label.trim() || null, isin: f.isin.trim().toUpperCase() || null,
    quantity: def.quantity ? num(f.quantity) : null, price: def.price ? num(f.price) : null, amount: def.amount ? num(f.amount) : null,
    fees: def.fees ? num(f.fees) : null, note: f.note.trim() || null,
  };
  if (f.swap === '1' && swappable(m)) m.swap = true;
  const err = (msg) => {
    f.error = msg;
    refreshSheet();
  };
  if (!m.date) return err(tr('Date missing.', 'Date manquante.'));
  if (!m.envelope) return err(tr('Account missing.', 'Enveloppe manquante.'));
  if (def.line && !m.label) return err(tr('Pick a holding or type the asset name.', 'Choisissez une ligne ou saisissez le nom du support.'));
  if (def.quantity && !(m.quantity > 0)) return err(tr('A positive quantity is expected.', 'Quantité positive attendue.'));
  if (def.price && !(m.price > 0) && !(m.amount > 0) && !(f.type === 'reinvesti' && m.price === 0)) return err(f.type === 'reprise' ? tr('Average cost expected.', 'PRU attendu.') : tr('Unit price expected.', 'Prix unitaire attendu.'));
  if ((!def.quantity || f.type === 'frais') && !(m.amount > 0)) return err(tr('A positive amount is expected.', 'Montant positif attendu.'));
  const known = state.data.positions.some((p) => positionKey(p) === positionKey(m));
  movements().push(m);
  movements().sort((a, b) => a.date.localeCompare(b.date));
  save('movements', 0);
  const created = !known && OPENS_LINE.includes(f.type) && m.quantity > 0;
  alignQuantities(new Set([positionKey(m)]), created ? { ...m, assetClass: f.assetClass || 'Actions' } : null);
  toast(tr(`${labelMovement(m)} added${created ? ': new holding created' : ''}`, `${m.swap ? labelMovement(m) : MOVEMENT_TYPES[f.type].label} ajouté${created ? ' : nouvelle ligne créée' : ''}`));
  history.back();
}

// ------------------------------------------------------------------ événements

const inPf = () => state.tab === 'portefeuille';

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  if (el.dataset.pfSub) {
    return hooks.goSub(el.dataset.pfSub);
  }
  if (el.dataset.pfPeriod) {
    local.period = el.dataset.pfPeriod;
    setPref('pf-period', local.period);
    return hooks.render();
  }
  if (el.dataset.pfGroup) {
    local.group = el.dataset.pfGroup;
    setPref('pf-group', local.group);
    return hooks.render();
  }
  if (el.dataset.pfToggle) {
    const id = el.dataset.pfToggle;
    if (local.collapsed.has(id)) local.collapsed.delete(id);
    else local.collapsed.add(id);
    setPref('pf-collapsed', [...local.collapsed]);
    return hooks.render();
  }
  if (el.dataset.pfPos !== undefined) {
    local.pos = Number(el.dataset.pfPos);
    local.pcDraft = null;
    if (!local.catalog) api('/api/catalog').then((c) => { local.catalog = c.indices || []; refreshSheet(); }).catch(() => (local.catalog = []));
    return openSheet(positionSheet);
  }
  if (el.dataset.pfSavings) {
    state.data.positions[local.pos].asSavings = el.dataset.pfSavings === '1';
    save('positions', 0);
    return refreshSheet();
  }
  if (el.dataset.pfPending) {
    const p = state.data.positions[local.pos];
    p.pending = el.dataset.pfPending === '1';
    if (p.pending) p.scope = 'invest';
    save('positions', 0);
    return refreshSheet();
  }
  if (el.hasAttribute('data-pf-pendingclear')) {
    if (!confirmTap(el, 'Confirmer : vider')) return;
    state.data.positions.splice(local.pos, 1);
    save('positions', 0);
    toast('Liquidités vidées');
    return history.back();
  }
  if (el.dataset.pfScope) {
    const p = state.data.positions[local.pos];
    p.scope = el.dataset.pfScope;
    save('positions', 0);
    return refreshSheet();
  }
  if (el.hasAttribute('data-pf-newmv')) {
    newForm({ envelope: local.mvEnv });
    return openSheet(formSheet);
  }
  if (el.hasAttribute('data-pf-posmv')) {
    newForm({ line: String(local.pos) });
    fillFromLine(local.form);
    return openSheet(formSheet);
  }
  if (el.hasAttribute('data-pf-posjournal')) {
    local.mvKey = positionKey(state.data.positions[local.pos]);
    local.mvEnv = '';
    return hooks.goSub('mouvements', { fromSheet: true });
  }
  if (el.hasAttribute('data-pf-posdel')) {
    if (!confirmTap(el, 'Confirmer la suppression')) return;
    state.data.positions.splice(local.pos, 1);
    save('positions', 0);
    return history.back();
  }
  if (el.hasAttribute('data-pf-cash')) {
    local.cash = { label: '', envelope: '', value: '' };
    return openSheet(cashSheet);
  }
  if (el.hasAttribute('data-pf-cashsave')) {
    const c = local.cash;
    c.label = $('#pf-cash-label').value.trim();
    c.envelope = $('#pf-cash-env').value.trim();
    c.value = $('#pf-cash-value').value;
    c.pending = $('#pf-cash-pending').checked;
    if (!c.label) return toast('Nom du compte manquant');
    const assetClass = EURO_FUND_RE.test(c.label) ? 'Fonds euros' : 'Liquidités';
    state.data.positions.push({ envelope: c.envelope, label: c.label, assetClass, scope: c.pending ? 'invest' : 'securite', pocket: '', quantity: null, price: null, value: num(c.value) ?? 0, goal: null, pending: c.pending });
    save('positions', 0);
    local.cash = null;
    toast(assetClass === 'Fonds euros' ? 'Fonds euros ajouté' : 'Liquidités ajoutées');
    return history.back();
  }
  if (el.hasAttribute('data-pf-align')) {
    alignQuantities();
    toast('Quantités reprises du journal');
    return hooks.render();
  }
  if (el.dataset.pfMv !== undefined) {
    local.mv = Number(el.dataset.pfMv);
    return openSheet(movementSheet);
  }
  if (el.dataset.pfSwap) {
    const m = movements()[local.mv];
    if (el.dataset.pfSwap === '1') m.swap = true;
    else delete m.swap;
    save('movements', 0);
    return refreshSheet();
  }
  if (el.hasAttribute('data-pf-mvkey')) {
    local.mvKey = null;
    return hooks.render();
  }
  if (el.hasAttribute('data-pf-mvall')) {
    local.mvAll = true;
    return hooks.render();
  }
  if (el.hasAttribute('data-pf-starts')) {
    if (!confirmTap(el, 'Confirmer : une position de départ par ligne, au cours du jour')) return;
    const starts = startingMovements(state.data.positions, movements());
    movements().push(...starts);
    movements().sort((a, b) => a.date.localeCompare(b.date));
    save('movements', 0);
    toast(`${plural(starts.length, 'position de départ ajoutée', 'positions de départ ajoutées')}`);
    return hooks.render();
  }
  if (el.hasAttribute('data-pf-mvdel')) {
    if (!confirmTap(el, 'Confirmer la suppression')) return;
    const m = movements()[local.mv];
    const p = state.data.positions.find((x) => positionKey(x) === positionKey(m));
    const wasTracked = p && quantityKeys().has(positionKey(p));
    movements().splice(local.mv, 1);
    save('movements', 0);
    if (wasTracked) {
      if (quantityKeys().has(positionKey(p))) alignQuantities(new Set([positionKey(m)]));
      else if (num(m.quantity) > 0) {
        p.quantity = 0;
        save('positions', 0);
      }
    }
    toast('Mouvement supprimé');
    return history.back();
  }
  if (el.hasAttribute('data-pf-mvadd')) return addMovement();
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.matches('[data-mvf]') && local.form && el.tagName !== 'SELECT') local.form[el.dataset.mvf] = el.value;
  if (el.matches('[data-pf-field]') && el.tagName !== 'SELECT') setPositionField(el.dataset.pfField, el.value);
  if (el.matches('[data-pf-pru]')) {
    const m = movements()[local.mv];
    const v = num(el.value);
    if (m && v > 0) {
      m.price = v;
      save('movements', 800);
    }
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('select[data-mvf]') && local.form) {
    const f = local.form;
    f[el.dataset.mvf] = el.value;
    if (el.dataset.mvf === 'line') {
      if (f.line === '') Object.assign(f, { label: '', isin: '' });
      else fillFromLine(f);
    }
    f.error = '';
    return refreshSheet();
  }
  if (el.matches('select[data-pf-field]')) {
    setPositionField(el.dataset.pfField, el.value);
    return refreshSheet();
  }
  if (el.matches('[data-pf-mvenv]') && inPf()) {
    local.mvEnv = el.value;
    local.mvKey = null;
    return hooks.render();
  }
});
// Saisie de la nouvelle ligne de liquidités gardée si le panneau se redessine.
document.addEventListener('input', (e) => {
  const map = { 'pf-cash-label': 'label', 'pf-cash-env': 'envelope', 'pf-cash-value': 'value' };
  if (local.cash && map[e.target.id]) local.cash[map[e.target.id]] = e.target.value;
});
