// Wealth Lens desktop UI — Positions table (columns, filters, groups), position and allocation drawers, SCPI unit prices, quote refresh.
import {
  ASSET_CLASSES, SCOPES, allocation, canBePrecaution, isClosedLine, isLongTerm, isPrecaution, isValueClass, looksLikeCurrentAccount, monthLabel, normalizeScope, parisDate, positionValue, sortPocketsByClass, totals,
} from '/patrimoine-model.js';
import { contributionCeilings, mergeRefreshedPrices, peaFullMonth, positionKey } from '/patrimoine-ledger.js';
import { groupLogo, lineLogo, logoHtml } from '/brand-logos.js';
import { labelClass, labelScope, locale, t, tr } from '/i18n-client.js';
import { $, $$, api, esc, euro, flushSaves, numOrNull, pct, pending, save, setSaveState, signedEuro, signedPct, state } from '/patrimoine-core.js';
import { DAY, ts } from '/patrimoine-charts.js';
import { loadToday } from '/patrimoine-overview.js';
import { setupStaking } from '/staking-ui.js';
import { ALLOC_SUB, NEAR_PTS, allocDisplayName, allocLogo, renderAllocation } from '/patrimoine-allocation.js';
import { perf, renderAll } from '/patrimoine.js';

// ------------------------------------------------------------------ positions

const POSITION_COLS = [
  ['label', () => tr('Asset', 'Support'), null],
  ['envelope', () => tr('Account', 'Enveloppe'), 'fit'],
  ['assetClass', () => tr('Class', 'Classe'), 'fit'],
  ['pocket', () => tr('Sleeve', 'Poche'), 'fit'],
  ['goal', () => tr('Goal', 'Objectif'), 'fit'],
  ['scope', () => tr('Scope', 'Portefeuille'), 'fit'],
  ['quantity', () => tr('Qty', 'Quantité'), 'fit'],
  ['price', () => tr('Price', 'Prix'), 'fit'],
  ['value', () => tr('Value (€)', 'Valeur (€)'), 124],
  ['pct', () => '%', 60],
  ['gain', () => (posView.period === 'all' ? tr('Unrealized P&L', '+/− latente') : `Perf (${t(`period${posView.period[0].toUpperCase()}${posView.period.slice(1)}`)})`), 144],
  ['pru', () => tr('Avg cost (€)', 'PRU (€)'), 104, true],
  ['indexKey', () => tr('Index (look-through)', 'Indice (look-through)'), 'fit', true],
  ['leverage', () => tr('Leverage', 'Levier'), 70, true],
  ['isin', () => 'ISIN', 136, true],
  ['quoteSymbol', () => tr('Ticker', 'Cotation'), 116, true],
  ['comment', () => tr('Note', 'Commentaire'), 240, true],
];
const colLabel = (c) => (typeof c[1] === 'function' ? c[1]() : c[1]);
const NUM_COLS = ['quantity', 'price', 'value', 'pct', 'leverage', 'pru', 'gain'];
const SUPPORT_MIN = 180;
const NARROW = matchMedia('(max-width: 640px)');
NARROW.addEventListener?.('change', () => state.data && state.tab === 'positions' && renderPositions());
const DEL_COL = 48;

const POS_GROUPS = {
  envelope: { field: 'envelope', of: (p) => p.envelope || '', name: (k) => k || tr('No account', 'Sans enveloppe') },
  assetClass: { field: 'assetClass', of: (p) => p.assetClass || 'Autre', name: (k) => labelClass(k) },
  goal: {
    field: 'goal',
    keepColumn: true,
    of: (p) => ((state.data.goals || []).some((g) => g.key === p.goal) ? p.goal : ''),
    name: (k) => (k ? (state.data.goals || []).find((g) => g.key === k)?.name || k : tr('No goal', 'Sans objectif')),
  },
  pocket: { field: 'pocket', of: (p) => p.pocket || '', name: (k) => k || tr('No sleeve', 'Sans poche') },
};
const posView = { group: 'envelope', period: 'all', details: false, collapsed: new Set(), widths: {} };
const COL_MIN = 44;
try {
  const v = JSON.parse(localStorage.getItem('patrimoine-pos-view') || '{}');
  if (v.group === '' || POS_GROUPS[v.group]) posView.group = v.group;
  if (['1d', '1w', '1m', 'ytd', '1y', '3y', 'all'].includes(v.period)) posView.period = v.period;
  posView.details = !!v.details;
  posView.collapsed = new Set(Array.isArray(v.collapsed) ? v.collapsed : []);
  for (const [k, w] of Object.entries(v.widths || {})) {
    if (POSITION_COLS.some((c) => c[0] === k) && Number.isFinite(w) && w >= COL_MIN) posView.widths[k] = Math.round(w);
  }
} catch {}
function savePosView() {
  try {
    localStorage.setItem('patrimoine-pos-view', JSON.stringify({ group: posView.group, period: posView.period, details: posView.details, collapsed: [...posView.collapsed], widths: posView.widths }));
  } catch {}
}

let measureCtx = null;
document.fonts?.ready.then(() => {
  if (state.data && state.tab === 'positions' && !document.activeElement?.closest?.('#positions-groups')) renderPositions();
});
function selectWidth(labels, max = 300) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  const probe = $('#positions-groups') || document.body;
  const cs = getComputedStyle(probe);
  measureCtx.font = `500 ${parseFloat(cs.fontSize) * 0.87}px ${cs.fontFamily}`;
  const w = Math.max(0, ...labels.map((l) => measureCtx.measureText(String(l)).width));
  return Math.min(max, Math.ceil(w + 50));
}
function fitWidth(key) {
  const goals = state.data.goals || [];
  const labels = {
    assetClass: ASSET_CLASSES.map((c) => labelClass(c)),
    scope: Object.keys(SCOPES).map((k) => labelScope(k)),
    goal: ['—', ...goals.map((g) => g.name)],
    indexKey: ['—', ...state.catalog.filter((c) => !c.hidden).map((c) => c.label), ...state.data.positions.map((p) => p.indexKey).filter((k) => k && !state.catalog.some((c) => c.key === k))],
  }[key];
  const head = selectWidth([colLabel(POSITION_COLS.find((c) => c[0] === key)).toUpperCase()]) - 20;
  if (key === 'quantity' || key === 'price') {
    const shown = state.data.positions.map((p) => (key === 'price' ? (numOrNull(p.price) === null ? '' : `${priceShown(p.price)} €`) : p.quantity) ?? '');
    return Math.max(head, selectWidth(shown, 190) + 14, 96);
  }
  if (!labels) return Math.max(head, selectWidth(state.data.positions.map((p) => p[key] || ''), 180) - 12, 96);
  return Math.max(selectWidth(labels, key === 'goal' ? 200 : 300), head);
}

function priceShown(v) {
  const n = numOrNull(v);
  if (n === null) return v ?? '';
  return Number(n.toFixed(Math.abs(n) >= 100 ? 2 : 4));
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const isCash = (p) => isValueClass(p.assetClass);
function manualPrice(p) {
  if (isCash(p)) return false;
  const sym = String(p.quoteSymbol || '').trim().toLowerCase();
  if (sym === 'manuel' || sym === 'manual') return true;
  if (!sym && ['SCPI', 'Immobilier'].includes(p.assetClass)) return true;
  const auto = !!sym || p.assetClass === 'Crypto' || ISIN_RE.test(String(p.isin || '').trim().toUpperCase());
  return !auto || !p.priceDate;
}
const qtyText = (v) => (numOrNull(v) === null ? '—' : Number(v).toLocaleString(locale(), { maximumFractionDigits: 6 }));
const readOnly = (text, title = '') => `<span class="cell-ro" ${title ? `title="${esc(title)}"` : ''}>${esc(text)}</span>`;

const BANK_ISSUE = { expiring: () => tr('access expiring soon', 'accès bientôt expiré'), expired: () => tr('access expired', 'accès expiré'), sync: () => tr('sync failed', 'synchro en échec') };
const bankLabel = (bank) => (BANK_ISSUE[bank.issue] ? BANK_ISSUE[bank.issue]() : bank.state === 'alert' ? tr('sync stopped', 'synchro arrêtée') : bank.state === 'warn' ? tr('needs attention', 'à surveiller') : tr('up to date', 'synchro à jour'));
const dateFrUtc = (d) => new Date(ts(String(d).slice(0, 10))).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const stampFr = (iso) => new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
function bankSyncTip(bank) {
  const st = bank.state || 'ok';
  return [
    `${bank.bank} · ${bankLabel(bank)}`,
    bank.syncedAt ? `${tr('Last sync:', 'Dernière synchro :')} ${stampFr(bank.syncedAt)}` : tr('Not synced yet', 'Pas encore synchronisé'),
    bank.date ? `${tr('Balance as of', 'Solde au')} ${dateFrUtc(bank.date)}` : '',
    bank.validUntil ? `${tr('Bank consent valid until', 'Accès bancaire valable jusqu’au')} ${dateFrUtc(new Date(bank.validUntil).toISOString())}` : '',
    st !== 'ok' && bank.error ? bank.error : '',
    tr('Manual editing: unlink account in Settings → Bank accounts.', 'Saisie manuelle : détacher le compte dans Réglages → Comptes bancaires.'),
  ].filter(Boolean).join('\n');
}
const bankSyncDot = (bank) => `<span class="sync-dot ${esc(bank.state || 'ok')}" tabindex="0" role="img" aria-label="${esc(bankSyncTip(bank).replace(/\n/g, '. '))}" data-tip="${esc(bankSyncTip(bank))}"></span>`;

let syncTip = null;
function showSyncTip(dot) {
  syncTip ??= Object.assign(document.body.appendChild(document.createElement('div')), { className: 'sync-tip', role: 'tooltip' });
  syncTip.textContent = dot.dataset.tip;
  syncTip.hidden = false;
  const r = dot.getBoundingClientRect();
  const w = syncTip.offsetWidth;
  const h = syncTip.offsetHeight;
  syncTip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  syncTip.style.top = `${r.top - h - 8 >= 8 ? r.top - h - 8 : r.bottom + 8}px`;
}
const hideSyncTip = () => syncTip && (syncTip.hidden = true);
document.addEventListener('mouseover', (e) => { const d = e.target.closest?.('.sync-dot[data-tip]'); d ? showSyncTip(d) : hideSyncTip(); });
document.addEventListener('focusin', (e) => { const d = e.target.closest?.('.sync-dot[data-tip]'); d ? showSyncTip(d) : hideSyncTip(); });
document.addEventListener('scroll', hideSyncTip, true);

function positionText(p, i, key) {
  const bank = state.data.bankSynced?.[positionKey(p)];
  const txt = (v, title = '') => readOnly(v === null || v === undefined || v === '' ? '—' : String(v), title);
  switch (key) {
    case 'label':
      return `<span class="pos-label" title="${esc(p.label || '')}">${esc(p.label || t('unnamed'))}</span>${p.pending ? `<span class="badge-pending" title="${esc(tr('Unsettled sale proceeds included in total net worth', 'Produit d’une vente pas encore versé'))}">${esc(t('pendingSettlementChip'))}</span>` : ''}`;
    case 'assetClass':
      return txt(labelClass(p.assetClass));
    case 'scope':
      return txt(labelScope(normalizeScope(p)));
    case 'indexKey':
      return txt(state.catalog.find((c) => c.key === p.indexKey)?.label || p.indexKey);
    case 'goal':
      return txt((state.data.goals || []).find((g) => g.key === p.goal)?.name || '');
    case 'leverage':
      return txt(p.leverage);
    case 'price': {
      if (isCash(p)) return '<span class="cell-ro muted">—</span>';
      const stale = p.priceDate && (Date.now() - ts(p.priceDate)) / DAY > 7;
      const date = p.priceDate ? `<span class="price-date ${stale ? 'stale' : ''}">${new Date(ts(p.priceDate)).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', timeZone: 'UTC' })}</span>` : manualPrice(p) && numOrNull(p.price) !== null ? `<span class="price-date">${esc(tr('manual', 'saisi'))}</span>` : '';
      return `${txt(numOrNull(p.price) === null ? '' : `${priceShown(p.price).toLocaleString(locale(), { maximumFractionDigits: 4 })} €`)}${date}`;
    }
    case 'value':
      return bank ? positionCell(p, i, key) : `<span data-value="${i}">${euro(positionValue(p), 2)}</span>`;
    case 'quantity':
    case 'pct':
    case 'pru':
    case 'gain':
      return positionCell(p, i, key);
    default:
      return txt(p[key], p[key] || '');
  }
}

function positionCell(p, i, key) {
  const attr = `data-pos="${i}" data-field="${key}"`;
  const titled = (label) => `title="${esc(label)}"`;
  const linked = state.posLinked?.has(i);
  if (linked && (key === 'label' || key === 'envelope' || key === 'isin')) return readOnly(p[key] || '—', p[key] || '');
  const bank = state.data.bankSynced?.[positionKey(p)];
  if (bank && (key === 'label' || key === 'envelope')) return readOnly(p[key] || '—', `${tr('Linked to bank account', 'Rattachée au compte')} ${bank.bank}`);
  if (bank && key === 'value') {
    return `<span class="cell-ro bank-value">${bankSyncDot(bank)}${esc(euro(numOrNull(p.value) ?? 0, 2))}</span>`;
  }
  switch (key) {
    case 'assetClass':
      return `<select ${attr} aria-label="${esc(tr('Class', 'Classe'))}">${ASSET_CLASSES.map((c) => `<option value="${esc(c)}" ${c === p.assetClass ? 'selected' : ''}>${esc(labelClass(c))}</option>`).join('')}</select>`;
    case 'scope':
      return `<select ${attr} aria-label="${esc(tr('Scope', 'Portefeuille'))}">${Object.keys(SCOPES).map((k) => `<option value="${k}" ${k === normalizeScope(p) ? 'selected' : ''}>${esc(labelScope(k))}</option>`).join('')}</select>`;
    case 'indexKey': {
      const cur = state.catalog.find((c) => c.key === p.indexKey);
      return `<select ${attr} aria-label="${esc(tr('Index', 'Indice'))}" ${titled(cur?.label || p.indexKey || '')}><option value="">—</option>${state.catalog
        .filter((c) => !c.hidden || c.key === p.indexKey)
        .map((c) => `<option value="${esc(c.key)}" ${c.key === p.indexKey ? 'selected' : ''}>${esc(c.label)}</option>`)
        .join('')}${p.indexKey && !cur ? `<option selected value="${esc(p.indexKey)}">${esc(p.indexKey)}</option>` : ''}</select>`;
    }
    case 'goal': {
      const goals = state.data.goals || [];
      return `<select ${attr} aria-label="${esc(tr('Goal', 'Objectif'))}" ${titled(goals.find((g) => g.key === p.goal)?.name || '')}><option value="">—</option>${goals
        .map((g) => `<option value="${esc(g.key)}" ${g.key === p.goal ? 'selected' : ''}>${esc(g.name)}</option>`)
        .join('')}</select>`;
    }
    case 'leverage':
      return `<input type="number" step="any" ${attr} value="${p[key] ?? ''}" aria-label="${esc(tr('Leverage', 'Levier'))}">`;
    case 'quantity':
      if (isCash(p)) return `<span class="cell-ro muted" title="${esc(tr('No market quote: value only', 'Sans cours : seule la valeur compte'))}">—</span>`;
      return readOnly(qtyText(p.quantity), state.posTracked?.has(i) ? tr('Computed from transaction ledger', 'D’après le journal des mouvements') : tr('No unit transactions recorded yet', 'Aucun mouvement en parts pour cette ligne'));
    case 'price': {
      if (isCash(p)) return `<span class="cell-ro muted">—</span>`;
      const stale = p.priceDate && (Date.now() - ts(p.priceDate)) / DAY > 7;
      const date = p.priceDate ? `<span class="price-date ${stale ? 'stale' : ''}" title="${esc(p.quoteSymbol || '')}">${new Date(ts(p.priceDate)).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', timeZone: 'UTC' })}</span>` : '';
      if (!manualPrice(p)) return `${readOnly(numOrNull(p.price) === null ? '—' : `${priceShown(p.price).toLocaleString(locale(), { maximumFractionDigits: 4 })} €`, `${tr('Auto-quoted', 'Cours automatique')}${p.quoteSymbol ? ` (${p.quoteSymbol})` : ''}`)}${date}`;
      return `<span class="with-unit"><input type="number" step="any" class="money" ${attr} value="${priceShown(p[key])}" aria-label="${esc(tr('Price', 'Prix'))}"><span class="unit">€</span></span>${date}`;
    }
    case 'quoteSymbol':
      return `<input ${attr} value="${esc(p.quoteSymbol ?? '')}" placeholder="auto" aria-label="${esc(tr('Quote ticker', 'Symbole de cotation'))}" title="${esc(tr('Leave blank for automatic ISIN/crypto lookup, or enter Yahoo symbol (e.g. CW8.PA), or "manual".', 'Vide : recherche automatique via ISIN/crypto, ou symbole Yahoo (ex. CW8.PA), ou « manuel ».'))}">`;
    case 'value': {
      const computed = numOrNull(p.quantity) !== null && numOrNull(p.price) > 0;
      return computed
        ? `<span data-value="${i}" title="${esc(tr('Quantity × price', 'Quantité × prix'))}">${euro(positionValue(p), 2)}</span>`
        : `<input type="number" step="any" class="money" ${attr} value="${p.value ?? ''}" aria-label="${esc(tr('Value', 'Valeur'))}">`;
    }
    case 'pct':
      return `<span data-pct="${i}"></span>`;
    case 'pru':
    case 'gain': {
      if (key === 'gain' && posView.period !== 'all') {
        const pr = perf.positionPeriodReturn(p, posView.period);
        if (!pr) return '<span class="muted">—</span>';
        const v = Number.isFinite(pr.pct) ? pr.pct : null;
        if (v === null) return '<span class="muted">—</span>';
        return `<span class="${v >= 0 ? 'pos' : 'neg'}">${signedPct(v, posView.period === '1d' ? 2 : 1)}${Number.isFinite(pr.gain) ? ` <small>${signedEuro(pr.gain)}</small>` : ''}</span>`;
      }
      const g = perf.positionGain(p, state.book);
      if (!g) return `<span class="muted" title="${esc(tr('No ledger transactions for this holding', 'Aucun mouvement pour cette ligne'))}">—</span>`;
      if (key === 'pru') return g.pru === null ? '—' : euro(g.pru, 2);
      return g.gain === null ? '—' : `<span class="${g.gain >= 0 ? 'pos' : 'neg'}" data-gain="${i}" ${g.pru === null ? '' : titled(`${tr('Avg cost', 'PRU')} ${euro(g.pru, 2)}`)}>${signedEuro(g.gain)}${g.cost ? ` <small>${signedPct((g.gain / g.cost) * 100)}</small>` : ''}</span>`;
    }
    case 'label':
    case 'comment':
    case 'envelope':
    case 'pocket':
      return `<input ${attr} value="${esc(p[key] ?? '')}" aria-label="${esc(colLabel(POSITION_COLS.find((c) => c[0] === key)))}" title="${esc(p[key] ?? '')}" ${key === 'pocket' ? 'list="pocket-list"' : ''}>`;
    default:
      return `<input ${attr} value="${esc(p[key] ?? '')}" aria-label="${esc(colLabel(POSITION_COLS.find((c) => c[0] === key) || [key, key]))}" ${key === 'pocket' ? 'list="pocket-list"' : ''}>`;
  }
}

function matchesFilter(p) {
  const f = state.filters;
  if (f.scope && normalizeScope(p) !== f.scope) return false;
  if (f.envelope && (p.envelope || '') !== f.envelope) return false;
  if (f.assetClass && p.assetClass !== f.assetClass) return false;
  if (f.pocket && (p.pocket || '') !== f.pocket) return false;
  if (f.goal && (f.goal === '-' ? p.goal : p.goal !== f.goal)) return false;
  const q = f.search.trim().toLowerCase();
  if (q && ![p.label, p.isin, p.envelope, p.pocket, p.comment, p.quoteSymbol].some((v) => String(v || '').toLowerCase().includes(q))) return false;
  return true;
}
const filterActive = () => Object.values(state.filters).some((v) => v);

function renderFilters() {
  const ps = state.data.positions;
  const uniq = (key) => [...new Set(ps.map((p) => p[key] || ''))].filter(Boolean).sort((a, b) => a.localeCompare(b, locale()));
  const opts = (values, current, all = t('all'), labelOf = (v) => v) =>
    `<option value="">${esc(all)}</option>${values.map((v) => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(labelOf(v))}</option>`).join('')}`;
  const f = state.filters;
  $('#pf-scope').innerHTML = opts(Object.keys(SCOPES), f.scope, t('all'), (v) => labelScope(v));
  $('#pf-envelope').innerHTML = opts(uniq('envelope'), f.envelope);
  $('#pf-class').innerHTML = opts(uniq('assetClass'), f.assetClass, t('all'), (c) => labelClass(c));
  $('#pf-pocket').innerHTML = opts(uniq('pocket'), f.pocket);
  const goals = state.data.goals || [];
  $('#pf-goal-wrap').hidden = !goals.length && !f.goal;
  $('#pf-goal').innerHTML = `${opts(goals.map((g) => g.key), f.goal, t('all'), (k) => goals.find((g) => g.key === k)?.name || k)}<option value="-" ${f.goal === '-' ? 'selected' : ''}>${esc(tr('No goal', 'Sans objectif'))}</option>`;
  if ($('#pf-search') !== document.activeElement) $('#pf-search').value = f.search;
  $('#pf-reset').hidden = !filterActive();
}

function positionGroups() {
  const shown = state.data.positions.map((p, i) => [p, i]).filter(([p]) => !isClosedLine(p) && matchesFilter(p));
  const def = POS_GROUPS[posView.group];
  if (!def) return [{ key: '', name: tr('All positions', 'Toutes les positions'), rows: shown }];
  const map = new Map();
  for (const row of shown) {
    const k = def.of(row[0]);
    if (!map.has(k)) map.set(k, { key: k, name: def.name(k), rows: [] });
    map.get(k).rows.push(row);
  }
  const value = (g) => g.rows.reduce((s, [p]) => s + positionValue(p), 0);
  const groups = [...map.values()];
  if (posView.group === 'goal' && !filterActive()) {
    for (const g of state.data.goals || []) if (!map.has(g.key)) groups.push({ key: g.key, name: g.name || g.key, rows: [] });
  }
  const sorted = groups.sort((a, b) => (a.key === '') - (b.key === '') || value(b) - value(a) || a.name.localeCompare(b.name, locale()));
  return posView.group === 'pocket' ? sortPocketsByClass(sorted) : sorted;
}

function groupSummary(rows) {
  let value = 0;
  let gain = 0;
  let cost = 0;
  let hasGain = false;
  for (const [p] of rows) {
    value += positionValue(p);
    const g = perf.positionGain(p, state.book);
    if (g && g.gain !== null) {
      hasGain = true;
      gain += g.gain;
      cost += g.cost || 0;
    }
  }
  return { value, gain: hasGain ? gain : null, cost };
}

function groupGoalNote(key) {
  if (posView.group !== 'goal' || !key) return '';
  const g = (state.data.goals || []).find((x) => x.key === key);
  const target = numOrNull(g?.target);
  if (!target) return '';
  return `<span class="pos-group-goal" data-group-goal="${esc(key)}" data-target="${target}"></span>`;
}

/** Jauge de remplissage du plafond de versements (PEA, PEA-PME) sous l'en-tête de l'enveloppe. */
function ceilingGauge(c, fullMonth) {
  if (!c) return '';
  const level = c.pct >= 100 ? 'full' : c.pct >= 90 ? 'near' : '';
  const pctText = tr(`${Math.round(c.pct)}%`, `${Math.round(c.pct)} %`);
  const hint = c.incomplete ? ` · ${tr('enter contributions made before the ledger in Settings → Accounts', 'saisissez les versements avant le journal dans Réglages → Enveloppes')}` : '';
  return `<div class="pos-ceiling ${level}" title="${esc(tr('Withdrawals do not free up the ceiling: only deposits count.', 'Les retraits ne libèrent pas de plafond : seuls les versements comptent.'))}">
    <div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(c.pct)}" aria-label="${esc(tr('Contribution ceiling used', 'Plafond de versements utilisé'))}"><div class="fill" style="width:${c.pct.toFixed(1)}%"></div></div>
    <div class="legend"><span>${esc(tr('Contribution ceiling:', 'Plafond de versements :'))} <b>${euro(c.paid)}</b> ${esc(tr('of', 'sur'))} ${euro(c.ceiling)} (${pctText})${esc(hint)}</span><span>${c.remaining > 0 ? `${esc(tr('Room left', 'Reste'))} ${euro(c.remaining)}` : esc(tr('Ceiling reached', 'Plafond atteint'))}${fullMonth && !c.incomplete ? ` · ${esc(tr(`full around ${monthLabel(fullMonth)} if all planned contributions go here`, `plein vers ${monthLabel(fullMonth)} si tous les apports prévus y vont`))}` : ''}</span></div>
  </div>`;
}

function renderPositions() {
  renderFilters();
  state.book = perf.book();
  const ps = state.data.positions;
  state.posLinked = new Set(ps.map((p, i) => [p, i]).filter(([p]) => perf.positionGain(p, state.book)).map(([, i]) => i));
  state.posTracked = new Set(ps.map((p, i) => [p, i]).filter(([p]) => perf.tracksQuantity(p)).map(([, i]) => i));
  renderQuantityCheck();
  for (const el of $$('input[name="pos-group"]')) el.checked = el.value === posView.group;
  for (const el of $$('input[name="pos-period"]')) el.checked = el.value === posView.period;
  $('#pos-details').checked = posView.details;
  const groupDef = POS_GROUPS[posView.group];
  const groupField = groupDef && !groupDef.keepColumn ? groupDef.field : null;
  const goals = state.data.goals || [];
  const anyGoal = ps.some((p) => goals.some((g) => g.key === p.goal));
  let cols = POSITION_COLS.filter(([k, , , tech]) => (!tech || posView.details) && k !== groupField && (k !== 'goal' || anyGoal || posView.group === 'goal'));
  if (NARROW.matches) {
    const first = ['label', 'value', 'pct', 'gain'];
    cols = [...first.map((k) => cols.find((c) => c[0] === k)).filter(Boolean), ...cols.filter((c) => !first.includes(c[0]))];
  }
  const resizable = !NARROW.matches;
  const widths = cols.map(([k, , w]) => (resizable && posView.widths[k]) || (w === 'fit' ? fitWidth(k) : w));
  const head = `<thead><tr>${cols.map((c) => {
    const k = c[0];
    return `<th class="${NUM_COLS.includes(k) ? 'num' : ''}">${esc(colLabel(c))}${resizable
      ? `<span class="col-resize" data-col-resize="${k}" title="${esc(tr('Drag to resize · double-click to reset', 'Glisser pour ajuster · double-clic : défaut'))}" aria-hidden="true"></span>`
      : ''}</th>`;
  }).join('')}<th><span class="sr-only">Actions</span></th></tr></thead>`;
  const colgroup = `<colgroup>${widths.map((w, n) => `<col data-col="${cols[n][0]}"${w ? ` style="width:${w}px"` : ''}>`).join('')}<col style="width:${DEL_COL}px"></colgroup>`;
  const tableStyle = posTableStyle(widths);
  $('#pos-widths-reset').hidden = !resizable || !Object.keys(posView.widths).length;
  const groups = positionGroups();
  const pockets = [...new Set(ps.map((p) => p.pocket).filter(Boolean))];
  const multi = !!POS_GROUPS[posView.group];
  const total = totals(ps).total;
  const accounts = state.data.accounts || [];
  const ceilings = posView.group === 'envelope' ? contributionCeilings(state.data) : {};
  const peaFull = peaFullMonth(ceilings, state.data.settings);
  const classValue = (c) => groups.filter((g) => g.key !== '' && g.cls === c).reduce((s, g) => s + g.rows.reduce((s2, [p]) => s2 + positionValue(p), 0), 0);
  const blocks = groups.map((g, gi) => {
    const id = `${posView.group}:${g.key}`;
    const classHead = g.cls && g.cls !== groups[gi - 1]?.cls
      ? `<h3 class="pos-class-head">${groupLogo('assetClass', g.cls, accounts)}${esc(labelClass(g.cls))} <span class="muted small">${euro(classValue(g.cls))}${total ? ` · ${pct((classValue(g.cls) / total) * 100)}` : ''}</span></h3>` : '';
    const open = !posView.collapsed.has(id);
    const n = g.rows.length;
    const body = n
      ? g.rows
          .map(([p, i]) => `<tr class="${isLongTerm(p) ? 'invest' : 'epargne'} pos-row${state.posOpen === i ? ' open' : ''}" data-pos-open="${i}" tabindex="0" title="${esc(tr('Click to edit position', 'Cliquer pour modifier la ligne'))}">${cols.map(([k]) => `<td class="${['value', 'pct', 'pru', 'gain'].includes(k) ? 'num computed' : ['quantity', 'price'].includes(k) ? 'num' : ''}${k === 'label' ? ' sticky-col' : ''}">${k === 'label' ? `<span class="with-logo">${logoHtml(lineLogo(p, accounts), p.label)}${positionText(p, i, k)}</span>` : positionText(p, i, k)}</td>`).join('')}
            <td class="del-col">${state.posTracked.has(i) && numOrNull(p.quantity) > 0
              ? `<button type="button" class="icon-btn" data-pos-move="${i}" aria-label="${esc(tr('Add transaction for', 'Nouveau mouvement sur'))} ${esc(p.label)}" title="${esc(tr('Add transaction (buy, sell…)', 'Nouveau mouvement (achat, vente…)'))}">＋</button>`
              : '<span class="row-chev" aria-hidden="true">›</span>'}</td></tr>`)
          .join('')
      : `<tr><td colspan="${cols.length + 1}" class="muted">${esc(tr('No holdings linked yet.', 'Aucune ligne rattachée.'))}</td></tr>`;
    return `${classHead}<section class="pos-group${open ? '' : ' collapsed'}" data-group="${esc(g.key)}">
      <div class="pos-group-head">
        ${multi ? `<button type="button" class="pos-group-toggle" data-group-toggle="${esc(id)}" aria-expanded="${open}"><span class="chev" aria-hidden="true">›</span>` : '<div class="pos-group-toggle static">'}
          ${g.key ? groupLogo(posView.group, g.key, accounts) : ''}<span class="pos-group-name">${esc(g.name)}</span>
          <span class="muted small">${n} ${tr(n > 1 ? 'holdings' : 'holding', n > 1 ? 'lignes' : 'ligne')}</span>
        ${multi ? '</button>' : '</div>'}
        <div class="pos-group-stats">
          ${groupGoalNote(g.key)}
          <span class="pos-group-gain" data-group-gain="${esc(g.key)}"></span>
          <span class="pos-group-value" data-group-value="${esc(g.key)}"></span>
          <span class="pos-group-pct muted" data-group-pct="${esc(g.key)}"></span>
          ${posView.group === 'envelope' ? `<button type="button" class="link-btn" data-pos-move-env="${esc(g.key)}" title="${esc(tr('Add transaction in this account', 'Nouveau mouvement dans cette enveloppe'))}">${esc(t('addMovement'))}</button>` : ''}
        </div>
        ${ceilingGauge(ceilings[g.key], ceilings[g.key]?.kind === 'PEA' ? peaFull : null)}
      </div>
      ${open ? `<div class="table-wrap pos-table-wrap"><table class="edit-table pos-table${tableStyle.fixed ? ' sized' : ''}" style="${tableStyle.css}">${colgroup}${head}<tbody>${body}</tbody></table></div>` : ''}
    </section>`;
  });
  $('#positions-groups').innerHTML = (blocks.join('') || `<p class="muted pos-empty">${esc(tr('No positions', 'Aucune position'))}${filterActive() ? esc(tr(' matching these filters', ' pour ces filtres')) : ''}.</p>`) +
    `<datalist id="pocket-list">${pockets.map((p) => `<option value="${esc(p)}">`).join('')}</datalist>`;
  refreshPositionNumbers();
}

/**
 * Largeur des tableaux de positions. Tant que la colonne Support n'a pas de largeur choisie, elle prend la place restante
 * (tableau sur toute la largeur, défilement au-delà). Une fois réglée, le tableau fait la somme exacte des colonnes, comme un tableur.
 */
function posTableStyle(widths) {
  const total = widths.reduce((s, w) => s + (w ?? (NARROW.matches ? 140 : SUPPORT_MIN)), 0) + DEL_COL;
  const fixed = widths.every((w) => w);
  return { fixed, css: fixed ? `width:${total}px;min-width:${total}px` : `min-width:${total}px` };
}

// Glisser la poignée d'un en-tête : la colonne de même clé suit en direct dans tous les blocs (un tableau par bloc).
let colDrag = null;
function applyColWidth(key, w) {
  for (const col of $$(`#positions-groups col[data-col="${key}"]`)) col.style.width = `${w}px`;
  for (const table of $$('#positions-groups table.pos-table')) {
    const ws = [...table.querySelectorAll('col[data-col]')].map((c) => parseFloat(c.style.width) || null);
    const st = posTableStyle(ws);
    table.style.cssText = st.css;
    table.classList.toggle('sized', st.fixed);
  }
}
document.addEventListener('pointerdown', (e) => {
  const handle = e.target.closest?.('[data-col-resize]');
  if (!handle || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const th = handle.closest('th');
  colDrag = { key: handle.dataset.colResize, x: e.clientX, w: th.getBoundingClientRect().width, handle, last: null };
  handle.setPointerCapture?.(e.pointerId);
  handle.classList.add('active');
  document.body.classList.add('col-resizing');
});
document.addEventListener('pointermove', (e) => {
  if (!colDrag) return;
  const w = Math.max(COL_MIN, Math.round(colDrag.w + e.clientX - colDrag.x));
  if (w === colDrag.last) return;
  colDrag.last = w;
  applyColWidth(colDrag.key, w);
});
function endColDrag() {
  if (!colDrag) return;
  const { key, last, handle } = colDrag;
  colDrag = null;
  handle.classList.remove('active');
  document.body.classList.remove('col-resizing');
  if (last) {
    posView.widths[key] = last;
    savePosView();
    $('#pos-widths-reset').hidden = false;
  }
}
document.addEventListener('pointerup', endColDrag);
document.addEventListener('pointercancel', endColDrag);
document.addEventListener('dblclick', (e) => {
  const handle = e.target.closest?.('[data-col-resize]');
  if (!handle) return;
  delete posView.widths[handle.dataset.colResize];
  savePosView();
  renderPositions();
});
document.addEventListener('click', (e) => {
  if (!e.target.closest?.('#pos-widths-reset')) return;
  posView.widths = {};
  savePosView();
  renderPositions();
});

/** Quantités enregistrées qui ne collent plus au journal (saisies avant qu'elles en découlent). */
function renderQuantityCheck() {
  const box = $('#qty-state');
  if (!box) return;
  const list = perf.quantityMismatches();
  box.innerHTML = list.length
    ? `<div class="alert">${tr('Quantity differs from the transaction ledger for', 'Quantité différente du journal des mouvements pour')} ${list.map(({ position: p, quantity: q }) => `<strong>${esc(p.label)}</strong>${p.envelope ? ` (${esc(p.envelope)})` : ''} : ${qtyText(p.quantity)} ${tr('here', 'ici')}, ${qtyText(q)} ${tr('per the ledger', 'd’après le journal')}`).join(' ; ')}.
      <button type="button" class="link-btn" id="align-qty">${tr('Use the ledger quantities', 'Reprendre les quantités du journal')}</button></div>`
    : '';
}

// ------------------------------------------------------------------ panneau latéral d'une ligne

// Champs modifiables, dans l'ordre du panneau ; les champs techniques viennent ensuite, repliés.
const DRAWER_MAIN = ['label', 'envelope', 'assetClass', 'pocket', 'goal', 'scope', 'price', 'value'];
const DRAWER_TECH = ['indexKey', 'leverage', 'isin', 'quoteSymbol', 'comment'];

function openPosDrawer(i) {
  if (!state.data.positions[i]) return;
  state.pcDraft = null;
  state.posOpen = i;
  state.posDrawerReturn = document.activeElement;
  renderPosDrawer();
  $('#pos-drawer').hidden = false;
  $('#pos-drawer-bg').hidden = false;
  document.body.classList.add('drawer-open');
  for (const tr of $$('tr[data-pos-open]')) tr.classList.toggle('open', Number(tr.dataset.posOpen) === i);
  requestAnimationFrame(() => $('#pos-drawer').classList.add('in'));
  $('#pos-drawer-close').focus({ preventScroll: true });
}

function closePosDrawer() {
  if ($('#pos-drawer').hidden) return;
  state.pcDraft = null;
  const wasAlloc = !!state.allocOpen || !!state.planDraft;
  state.posOpen = null;
  state.allocOpen = null;
  state.planDraft = null;
  const d = $('#pos-drawer');
  d.classList.remove('in');
  d.hidden = true;
  $('#pos-drawer-bg').hidden = true;
  document.body.classList.remove('drawer-open');
  if (wasAlloc) renderAllocation();
  else renderPositions();
  state.posDrawerReturn?.focus?.({ preventScroll: true });
}

/** Panneau d'une ligne de la cible (classe ou poche) : part visée et fourchette d'alerte. */
function openAllocDrawer(kind, name) {
  state.posOpen = null;
  state.allocOpen = { kind, name };
  state.posDrawerReturn = document.activeElement;
  renderAllocDrawer();
  $('#pos-drawer').hidden = false;
  $('#pos-drawer-bg').hidden = false;
  document.body.classList.add('drawer-open');
  for (const el of $$('[data-alloc-open]')) el.classList.toggle('open', el.dataset.allocOpen === `${kind}|${name}`);
  requestAnimationFrame(() => $('#pos-drawer').classList.add('in'));
  $('#pos-drawer-close').focus({ preventScroll: true });
}

function renderAllocDrawer() {
  const { kind, name } = state.allocOpen;
  const tgt = state.data.targets.find((x) => x.kind === kind && x.name === name);
  const disp = allocDisplayName(kind, name);
  $('#pos-drawer-title').innerHTML = `<span class="with-logo">${logoHtml(allocLogo(kind, name), disp)}<span>${esc(disp)}<small>${esc(ALLOC_SUB[kind]())}</small></span></span>`;
  const attrs = `data-target-kind="${kind}" data-target-name="${esc(name)}"`;
  const bound = (side, v) => `<span class="pct-input"><input type="number" min="0" max="100" step="0.5" value="${v ?? ''}" placeholder="—" data-bound="${side}" ${attrs} aria-label="${esc(side === 'min' ? tr('Alert below (%)', 'Alerte sous (%)') : tr('Alert above (%)', 'Alerte au-dessus de (%)'))}"><span>%</span></span>`;
  const pocketMetaHtml = kind === 'pocket'
    ? `<h3>${esc(tr('Composition & backtest', 'Composition et backtest'))}</h3>
    <div class="dfields">
      <label class="dfield"><span>${esc(tr('Target index', 'Indice cible'))}</span><select data-target-meta="indexKey" ${attrs} aria-label="${esc(tr('Target index', 'Indice cible'))}"><option value="">${esc(tr('Auto (from holdings)', 'Automatique (selon les lignes)'))}</option>${state.catalog
        .filter((c) => !c.hidden || c.key === tgt?.indexKey)
        .map((c) => `<option value="${esc(c.key)}" ${c.key === tgt?.indexKey ? 'selected' : ''}>${esc(c.label)}</option>`)
        .join('')}${tgt?.indexKey && !state.catalog.some((c) => c.key === tgt.indexKey) ? `<option selected value="${esc(tgt.indexKey)}">${esc(tgt.indexKey)}</option>` : ''}</select></label>
      <label class="dfield"><span>${esc(tr('Target leverage', 'Levier cible'))}</span><select data-target-meta="leverage" ${attrs} aria-label="${esc(tr('Target leverage', 'Levier cible'))}">${[['', tr('Auto (from holdings)', 'Automatique (selon les lignes)')], ['1', tr('×1 (unlevered)', '×1 (sans levier)')], ['2', '×2'], ['3', '×3'], ...(tgt?.leverage && ![1, 2, 3].includes(Number(tgt.leverage)) ? [[String(tgt.leverage), `×${tgt.leverage}`]] : [])]
        .map(([v, l]) => `<option value="${esc(v)}" ${(tgt?.leverage ? String(tgt.leverage) : '') === v ? 'selected' : ''}>${esc(l)}</option>`)
        .join('')}</select></label>
    </div>
    <p class="muted small d-note">${esc(tr('Used for target look-through and backtesting (auto uses current holdings in this sleeve).', 'Utilisés pour la cible dans Composition et le backtest (en automatique, reprend les lignes détenues).'))}</p>`
    : '';
  $('#pos-drawer-body').innerHTML = `
    <div class="d-hero" data-ahero></div>
    <h3>${esc(tr('Target', 'Cible'))}</h3>
    <div class="dfields">
      <label class="dfield"><span>${esc(tr('Target weight', 'Part visée'))}</span><span class="pct-input"><input type="number" min="0" max="100" step="0.5" value="${tgt?.pct ?? ''}" placeholder="—" ${attrs} data-target-main aria-label="${esc(tr('Target (%)', 'Cible (%)'))}"><span>%</span></span></label>
      <label class="dfield"><span>${esc(tr('Alert if below', 'Alerte si sous'))}</span>${bound('min', tgt?.min)}</label>
      <label class="dfield"><span>${esc(tr('Alert if above', 'Alerte si au-dessus'))}</span>${bound('max', tgt?.max)}</label>
    </div>
    ${pocketMetaHtml}
    <p class="muted small d-note">${esc(tr('When weight drifts outside this band, an alert appears in Overview and Advice. Clear target weight to remove.', 'Hors de la fourchette, une alerte apparaît sur la Synthèse et dans Conseils. Vider la part visée retire la ligne de la cible.'))}</p>
    ${tgt ? `<button type="button" class="btn-danger-link" data-del-target="${kind}|${esc(name)}">${esc(tr('Remove from target', 'Retirer de la cible'))}</button>` : ''}`;
  refreshAllocDrawer();
}

const ptsText = (v) => `${Math.abs(v).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} pt`;

function refreshAllocDrawer() {
  const box = $('#pos-drawer-body [data-ahero]');
  if (!state.allocOpen || !box) return;
  const { kind, name } = state.allocOpen;
  const a = allocation(state.data.positions, state.data.targets, kind);
  const r = a.rows.find((x) => x.name === name);
  if (!r) return;
  const near = r.targetPct !== null && Math.abs(r.gapPts) < NEAR_PTS;
  const breach = a.base > 0 && ((r.max !== null && r.pct > r.max) || (r.min !== null && r.pct < r.min));
  const chips = [`<span class="chip">${esc(euro(r.current))}</span>`];
  if (r.targetPct !== null) chips.push(`<span class="chip">${esc(tr('target', 'cible'))} ${esc(pct(r.targetPct))}</span>`);
  if (r.gap !== null) chips.push(`<span class="chip ${near ? 'pos' : r.gap >= 0 ? 'under' : 'neg'}">${near ? esc(tr('on target', 'proche de la cible')) : r.gap >= 0 ? `${esc(ptsText(r.gapPts))} ${esc(tr('underweight', 'en retard'))} · ${esc(euro(r.gap))} ${esc(tr('to buy', 'à renforcer'))}` : `${esc(ptsText(r.gapPts))} ${esc(tr('overweight', 'en trop'))} · ${esc(euro(-r.gap))} ${esc(tr('to trim', 'à alléger'))}`}</span>`);
  if (breach) chips.push(`<span class="chip neg">${esc(tr('out of band', 'hors de la fourchette'))}</span>`);
  box.innerHTML = `<div class="d-big">${esc(pct(r.pct))}</div><div class="chips">${chips.join('')}</div>`;
  for (const el of $$('#pos-drawer [data-bound], #pos-drawer [data-target-meta]')) el.disabled = r.targetPct === null;
}

/** Récompenses de staking importées depuis l'adresse publique (staking-ui.js). */
const stakingHtml = setupStaking({
  root: '#pos-drawer',
  person: () => state.person,
  position: () => state.data?.positions[state.posOpen],
  data: () => state.data,
  call: async (body) => {
    await flushSaves();
    return api(`/api/patrimoine/${encodeURIComponent(state.person)}/staking`, body);
  },
  saved: (data) => {
    if (data.person.id !== state.person) return;
    state.data = { bankSynced: state.data.bankSynced, ...data };
    renderAll();
  },
  render: () => { if (Number.isInteger(state.posOpen)) renderPosDrawer(); },
});

function renderPosDrawer() {
  const i = state.posOpen;
  const p = state.data.positions[i];
  if (!p) return closePosDrawer();
  const label = (k) => {
    const c = POSITION_COLS.find((x) => x[0] === k);
    return c ? colLabel(c) : k;
  };
  const goals = state.data.goals || [];
  const field = (k) => {
    if (k === 'goal' && !goals.length) return '';
    if (k === 'price' && (isCash(p) || isScpiLine(p))) return '';
    if (k === 'value' && !isCash(p) && numOrNull(p.quantity) !== null && numOrNull(p.price) > 0) return '';
    return `<label class="dfield"><span>${esc(label(k))}</span>${positionCell(p, i, k)}</label>`;
  };
  const tracked = state.posTracked?.has(i);
  $('#pos-drawer-title').innerHTML = `<span class="with-logo">${logoHtml(lineLogo(p, state.data.accounts), p.label)}<span>${esc(p.label || t('unnamed'))}<small>${esc([p.envelope, p.isin].filter(Boolean).join(' · '))}</small></span></span>`;
  $('#pos-drawer-body').innerHTML = `
    <div class="d-hero">
      <div class="d-big" data-dvalue></div>
      <div class="chips" data-dchips></div>
    </div>
    <div class="d-stats">
      <div><span>${esc(tr('Quantity', 'Quantité'))}</span><b>${isCash(p) ? '—' : esc(qtyText(p.quantity))}</b></div>
      <div><span>${esc(tr('Price', 'Prix'))}</span><b>${isCash(p) || numOrNull(p.price) === null ? '—' : `${esc(priceShown(p.price).toLocaleString(locale(), { maximumFractionDigits: 4 }))} €`}</b></div>
      <div><span>${esc(tr('Avg cost', 'PRU'))}</span><b>${positionCell(p, i, 'pru')}</b></div>
    </div>
    ${tracked && numOrNull(p.quantity) > 0 ? `<button type="button" class="btn-secondary d-move" data-pos-move="${i}">${esc(tr('+ Transaction (buy, sell…)', '+ Mouvement (achat, vente…)'))}</button>` : ''}
    ${p.indexKey && !isCash(p) && p.assetClass === 'Actions' && state.catalog.find((c) => c.key === p.indexKey)?.kind !== 'active' ? `<button type="button" class="btn-secondary d-move" data-td-measure="${esc(Number(p.leverage) > 1 ? `${p.indexKey}_x${Number(p.leverage)}` : p.indexKey)}" data-td-pos="${i}">${esc(tr('Gap vs its index (fees included)', 'Écart à son indice (frais compris)'))}</button>` : ''}
    ${isScpiLine(p) ? priceChangesHtml(p) : ''}
    ${stakingHtml()}
    ${isCash(p) ? pendingBlock(p, i) : ''}
    ${savingsBlock(p, i)}
    ${precautionBlock(p, i)}
    <h3>${esc(tr('Position details', 'Ligne'))}</h3>
    <div class="dfields">${DRAWER_MAIN.map(field).join('')}</div>
    <details class="d-tech"${posView.details ? ' open' : ''}><summary>${esc(tr('Technical settings', 'Réglages techniques'))}</summary>
      <div class="dfields">${DRAWER_TECH.map(field).join('')}</div>
    </details>
    <p class="muted small d-note">${esc(tracked ? tr('Quantity, name, and account come from your transaction ledger.', 'Quantité, support et enveloppe découlent du journal des mouvements.') : tr('Changes are saved automatically as you edit.', 'Les modifications sont enregistrées au fil de la saisie.'))}</p>
    ${tracked ? '' : `<button type="button" class="btn-danger-link" data-del-pos="${i}">${esc(tr('Delete position', 'Supprimer la ligne'))}</button>`}`;
  refreshPosDrawerNumbers();
}

// ------------------------------------------------------------------ prix de part d'une SCPI

/** SCPI : prix de part saisi à la main, à chaque date d'effet (historique dans la fiche). */
const isScpiLine = (p) => p?.assetClass === 'SCPI' && !isCash(p);
const todayIso = () => parisDate();

async function loadPriceChanges() {
  if (state.priceChanges) return state.priceChanges;
  const person = state.person;
  const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/price-changes`);
  if (person === state.person) state.priceChanges = r.changes || {};
  return state.priceChanges;
}

/** Changements de prix de la ligne ouverte : brouillon local, enregistré au fil de la saisie. */
function priceChangesHtml(p) {
  const key = positionKey(p);
  if (!state.priceChanges) {
    loadPriceChanges().then(() => state.posOpen !== null && renderPosDrawer()).catch(() => {});
    return `<h3>${tr('Unit price', 'Prix de part')}</h3><p class="muted small">${tr('Loading…', 'Chargement…')}</p>`;
  }
  const list = (state.pcDraft?.key === key ? state.pcDraft.list : null) || (state.priceChanges[key] || []).map((c) => ({ ...c }));
  state.pcDraft = { key, list };
  const num = (j, f, v, label) => `<input type="number" step="any" min="0" inputmode="decimal" value="${v ?? ''}" placeholder="€" data-pc="${j}" data-pc-field="${f}" aria-label="${label} (€)">`;
  const rows = list.map((c, j) => `<div class="pc-row">
      <input type="date" value="${esc(c.date || '')}" max="${todayIso()}" data-pc="${j}" data-pc-field="date" aria-label="${esc(tr('Effective date', 'Date d’effet'))}">
      ${num(j, 'buy', c.buy, tr('Subscription price', 'Prix de souscription'))}
      ${num(j, 'price', c.price, tr('Redemption price', 'Prix de retrait'))}
      <button type="button" class="icon-btn" data-pc-del="${j}" aria-label="${esc(tr('Remove this change', 'Retirer ce changement'))}" title="${esc(tr('Remove', 'Retirer'))}">✕</button>
    </div>`).join('');
  return `<h3>${tr('Unit price', 'Prix de part')}</h3>
    ${rows ? `<div class="pc-row pc-head small muted"><span>${tr('Effective date', 'Date d’effet')}</span><span>${tr('Subscription', 'Souscription')}</span><span>${tr('Redemption', 'Retrait')}</span><span></span></div>` : ''}
    <div class="pc-list">${rows || `<p class="muted small">${tr('No change entered: performance starts from your transaction prices', 'Aucun changement saisi : la performance part du prix de vos mouvements')}${numOrNull(p.price) > 0 ? ` ${tr('and the current price', 'et du prix actuel')} (${esc(euro(p.price, 2))})` : ''}.</p>`}</div>
    <button type="button" class="btn-secondary pc-add" data-pc-add>${tr('+ Add a price change', '+ Ajouter un changement de prix')}</button>
    <p class="muted small d-note" data-pc-state>${esc(tr('One line per effective date (purchase first, then each rise or fall). Your units are valued at the redemption price and your purchases count at the price paid: right after a purchase, performance is negative by the subscription fees. The subscription price pre-fills purchases and reinvested rents.', 'Une ligne par date d’effet (achat au départ, puis chaque hausse ou baisse). Vos parts sont valorisées au prix de retrait, vos achats comptent au prix payé : juste après un achat, la performance est négative des frais de souscription. Le prix de souscription pré-remplit les achats et loyers réinvestis.'))}</p>`;
}

let pcTimer = null;
/** Enregistre les changements complets (date + prix) de la ligne ouverte, puis le prix actuel. */
function savePriceChanges(delay = 600) {
  clearTimeout(pcTimer);
  const draft = state.pcDraft;
  const person = state.person;
  if (!draft) return;
  pcTimer = setTimeout(async () => {
    const changes = draft.list.filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(c.date || '') && Number(c.price) > 0).map((c) => ({ date: c.date, price: Number(c.price), buy: Number(c.buy) > 0 ? Number(c.buy) : null }));
    const note = $('#pos-drawer [data-pc-state]');
    if (new Set(changes.map((c) => c.date)).size !== changes.length) {
      if (note) note.innerHTML = `<span class="warn-text">${esc(tr('Two changes on the same date: keep only one.', 'Deux changements à la même date : gardez-en un seul.'))}</span>`;
      return;
    }
    try {
      const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/price-changes`, { key: draft.key, changes });
      if (person !== state.person) return;
      (state.priceChanges ||= {})[draft.key] = r.changes;
      perf.invalidatePrices();
      // Prix actuel : le changement le plus récent déjà en vigueur.
      const current = r.changes.filter((c) => c.date <= todayIso()).at(-1);
      const p = state.data.positions.find((x) => positionKey(x) === draft.key);
      if (current && p && Number(p.price) !== current.price) {
        p.price = current.price;
        save('positions', 0);
        renderPositions();
        refreshPosDrawerNumbers();
        const shown = $('#pos-drawer .d-stats div:nth-child(2) b');
        if (shown) shown.textContent = priceShown(p.price).toLocaleString(locale(), { maximumFractionDigits: 4 });
      }
      const missing = draft.list.length - r.changes.length;
      const pl = (n) => (n > 1 ? 's' : '');
      if (note) {
        note.textContent = tr(
          `Saved: ${r.changes.length} effective date${pl(r.changes.length)}.${missing > 0 ? ` ${missing} line${pl(missing)} without a date or redemption price, not taken into account yet.` : ''}`,
          `Enregistré : ${r.changes.length} date${pl(r.changes.length)} d’effet.${missing > 0 ? ` ${missing} ligne${pl(missing)} sans date ou sans prix de retrait, pas encore prise${pl(missing)} en compte.` : ''}`,
        );
      }
    } catch (e) {
      if (note) note.innerHTML = `<span class="warn-text">${esc(`${tr('Save failed:', 'Échec de l’enregistrement :')} ${e.message}`)}</span>`;
    }
  }, delay);
}

document.addEventListener('click', (e) => {
  if (!e.target.closest?.('#pos-drawer')) return;
  const draft = state.pcDraft;
  if (!draft) return;
  if (e.target.closest('[data-pc-add]')) {
    const last = draft.list.at(-1);
    draft.list.push({ date: todayIso(), buy: last?.buy ?? null, price: last?.price ?? numOrNull(state.data.positions[state.posOpen]?.price) ?? '' });
    renderPosDrawer();
    $(`#pos-drawer [data-pc="${draft.list.length - 1}"][data-pc-field="date"]`)?.focus();
    return savePriceChanges();
  }
  const del = e.target.closest('[data-pc-del]');
  if (del) {
    draft.list.splice(Number(del.dataset.pcDel), 1);
    renderPosDrawer();
    savePriceChanges(0);
  }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.matches?.('#pos-drawer [data-pc]') || !state.pcDraft) return;
  const c = state.pcDraft.list[Number(el.dataset.pc)];
  if (!c) return;
  c[el.dataset.pcField] = el.dataset.pcField === 'date' ? el.value : numOrNull(el.value);
  savePriceChanges();
});

/**
 * Liquidités en attente de règlement (vente à J+2, virement en route…) : comptées dans le total,
 * jamais débitées ni créditées par les achats et ventes. « Vider » retire la ligne une fois l'argent
 * arrivé sur un compte suivi ou réinvesti.
 */
/** Compte courant (compte pro…) qu'on veut compter comme épargne dans la répartition de la Synthèse. */
function savingsBlock(p, i) {
  if (!looksLikeCurrentAccount(p) && !p.asSavings) return '';
  return `<label class="d-check"><input type="checkbox" data-pos="${i}" data-field="asSavings" ${p.asSavings ? 'checked' : ''}> ${tr('Counted as savings', 'Compté comme épargne')} <small class="muted">${tr('(not as a checking account in the breakdown)', '(et non comme compte courant dans la répartition)')}</small></label>`;
}

/** Case « épargne de précaution » : le compte entre dans le matelas de sécurité. */
function precautionBlock(p, i) {
  if (!canBePrecaution(p)) return '';
  return `<label class="d-check"><input type="checkbox" data-pos="${i}" data-field="precaution" ${isPrecaution(p) ? 'checked' : ''}> ${tr('Emergency savings', 'Épargne de précaution')} <small class="muted">${tr('(counted in the safety net)', '(comptée dans le matelas de sécurité)')}</small></label>`;
}

function pendingBlock(p, i) {
  const box = `<label class="d-check"><input type="checkbox" data-pos="${i}" data-field="pending" ${p.pending ? 'checked' : ''}> ${tr('Pending settlement', 'En attente de règlement')} <small class="muted">${tr('(sale proceeds not paid yet)', '(produit d’une vente pas encore versé)')}</small></label>`;
  if (!p.pending) return box;
  return `<div class="d-pending">${box}
    <p class="muted small">${esc(tr('Counted in net worth meanwhile. Buys and sales don’t touch it: clear it once the money has reached a tracked account or been reinvested.', 'Compté dans le patrimoine en attendant. Les achats et ventes n’y touchent pas : videz-le quand l’argent est arrivé sur un compte suivi ou a été réinvesti.'))}</p>
    <button type="button" class="btn-secondary d-move" data-pending-clear="${i}">${tr('Clear', 'Vider')} (${esc(euro(positionValue(p), 2))})</button></div>`;
}

function refreshPosDrawerNumbers() {
  const i = state.posOpen;
  const p = state.data.positions[i];
  const box = $('#pos-drawer-body');
  if (!p || !box || $('#pos-drawer').hidden && !box.innerHTML) return;
  const t = totals(state.data.positions);
  const v = box.querySelector('[data-dvalue]');
  if (v) v.textContent = euro(positionValue(p), 2);
  const chips = box.querySelector('[data-dchips]');
  if (!chips) return;
  const g = perf.positionGain(p, state.book);
  const list = [];
  if (t.total) list.push(`<span class="chip">${esc(pct((positionValue(p) / t.total) * 100))} ${tr('of net worth', 'du patrimoine')}</span>`);
  if (g && g.gain !== null) list.push(`<span class="chip ${g.gain >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(g.gain))}${g.cost ? ` (${esc(signedPct((g.gain / g.cost) * 100))})` : ''} ${tr('unrealized', 'latents')}</span>`);
  if (p.assetClass) list.push(`<span class="chip">${esc(labelClass(p.assetClass))}${p.pocket ? ` · ${esc(p.pocket)}` : ''}</span>`);
  chips.innerHTML = list.join('');
}

document.addEventListener('click', (e) => {
  if (e.target.closest('#pos-drawer-close') || e.target.id === 'pos-drawer-bg') return closePosDrawer();
  if (e.target.closest('button, a, input, select')) return;
  const row = e.target.closest('[data-alloc-open]');
  if (row) {
    const [kind, ...rest] = row.dataset.allocOpen.split('|');
    return openAllocDrawer(kind, rest.join('|'));
  }
  const posRow = e.target.closest('tr[data-pos-open]');
  if (posRow) openPosDrawer(Number(posRow.dataset.posOpen));
});
document.addEventListener('keydown', (e) => {
  // Échap dans la modale de confirmation ne ferme qu'elle, pas le panneau dessous.
  if (e.key === 'Escape' && !$('#pos-drawer').hidden && !document.querySelector('.confirm-dialog[open]')) return closePosDrawer();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('tr[data-pos-open]')) {
    e.preventDefault();
    openPosDrawer(Number(e.target.dataset.posOpen));
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-alloc-open]')) {
    e.preventDefault();
    const [kind, ...rest] = e.target.dataset.allocOpen.split('|');
    openAllocDrawer(kind, rest.join('|'));
  }
});

function refreshPositionNumbers() {
  const ps = state.data.positions;
  const tot = totals(ps);
  for (const el of $$('[data-value]')) el.textContent = euro(positionValue(ps[el.dataset.value]), 2);
  for (const el of $$('[data-pct]')) el.textContent = tot.total ? pct((positionValue(ps[el.dataset.pct]) / tot.total) * 100) : '—';
  for (const g of positionGroups()) {
    const s = groupSummary(g.rows);
    const sel = (attr) => $(`[${attr}="${CSS.escape(g.key)}"]`);
    const v = sel('data-group-value');
    if (v) v.textContent = euro(s.value);
    const p = sel('data-group-pct');
    if (p) p.textContent = tot.total ? pct((s.value / tot.total) * 100) : '';
    const gain = sel('data-group-gain');
    if (gain && posView.period !== 'all') {
      // Même période que la colonne Perf des lignes du bloc.
      const r = perf.periodReturn(g.rows.map(([p]) => p), posView.period);
      gain.className = `pos-group-gain ${r ? (r.gain >= 0 ? 'pos' : 'neg') : ''}`;
      gain.textContent = r ? `${signedEuro(r.gain)} (${signedPct(r.pct, posView.period === '1d' ? 2 : 1)})` : '';
      gain.title = r ? tr('Gain over the selected period for holdings in this group', 'Gain des lignes du bloc sur la période choisie') : '';
    } else if (gain) {
      gain.className = `pos-group-gain ${s.gain === null ? '' : s.gain >= 0 ? 'pos' : 'neg'}`;
      gain.textContent = s.gain === null ? '' : `${signedEuro(s.gain)}${s.cost ? ` (${signedPct((s.gain / s.cost) * 100)})` : ''}`;
      gain.title = s.gain === null ? '' : tr('Unrealized gain/loss for holdings in this group (from ledger)', 'Plus ou moins-value latente des lignes du bloc');
    }
    const goal = sel('data-group-goal');
    if (goal) {
      const target = Number(goal.dataset.target);
      goal.textContent = `${pct(Math.min(999, (s.value / target) * 100), 0)} ${tr('of', 'de')} ${euro(target)}`;
    }
  }
  // Lignes vendues : gardées pour l'historique, ni affichées ni comptées.
  const held = ps.filter((p) => !isClosedLine(p));
  const shown = held.filter(matchesFilter);
  const sum = shown.reduce((s, p) => s + positionValue(p), 0);
  const n = shown.length;
  const total = $('#positions-grand-total');
  if (total) {
    total.innerHTML = ps.length
      ? `<span>Total · ${n} ${filterActive() ? tr(n > 1 ? 'filtered holdings' : 'filtered holding', n > 1 ? 'lignes filtrées' : 'ligne filtrée') : tr(n > 1 ? 'holdings' : 'holding', n > 1 ? 'lignes' : 'ligne')}</span><strong>${euro(sum, 2)}</strong>${filterActive() && tot.total ? `<span class="muted">${pct((sum / tot.total) * 100)} ${esc(t('ofNetWorth'))}</span>` : ''}`
      : '';
  }
  const at = state.data.pricesAt ? new Date(state.data.pricesAt) : null;
  const when = at ? ` · ${tr('quotes', 'cours')} ${at.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })} ${at.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}` : '';
  $('#positions-sub').textContent = `${held.length} ${tr(held.length > 1 ? 'holdings' : 'holding', held.length > 1 ? 'lignes' : 'ligne')} · ${euro(tot.total)}${when}`;
}

function addPosition() {
  const f = state.filters;
  const p = {
    envelope: f.envelope, label: tr('New cash account', 'Nouveau compte'), assetClass: 'Liquidités', scope: 'securite',
    pocket: f.pocket, quantity: null, price: null, value: 0, goal: f.goal && f.goal !== '-' ? f.goal : null,
  };
  state.filters = { ...f, assetClass: '', scope: '' };
  if (POS_GROUPS[posView.group]) posView.collapsed.delete(`${posView.group}:${POS_GROUPS[posView.group].of(p)}`);
  state.data.positions.push(p);
  state.filters.search = '';
  renderPositions();
  const i = state.data.positions.length - 1;
  openPosDrawer(i);
  const input = $(`#pos-drawer [data-pos="${i}"][data-field="label"]`);
  input?.focus();
  input?.select();
  return save('positions');
}

function quotesMessage(r) {
  if (!r.failed.length) return '';
  const unreachable = r.failed.filter((f) => !/^(Introuvable|Pas de cours|Not found|No quote)/.test(f.error));
  if (!r.updated && unreachable.length === r.failed.length) return `<div class="alert">${esc(tr(`Quote provider unreachable (${unreachable[0].error}): displaying last known prices.`, `Source de cours injoignable (${unreachable[0].error}) : les derniers prix restent affichés.`))}</div>`;
  return `<div class="alert">${esc(tr('Quotes not found for:', 'Cours introuvable pour :'))} ${r.failed.map((f) => esc(f.label)).join(', ')}. ${esc(tr('Set a Yahoo ticker in Quote Ticker (e.g. CW8.PA), or "manual".', 'Indiquez un symbole Yahoo dans Cotation (ex. CW8.PA), ou « manuel ».'))}</div>`;
}

function applyRefreshed(fresh) {
  mergeRefreshedPrices(state.data, fresh);
}

async function autoRefreshPrices() {
  const person = state.person;
  if (!person || pending.has('positions') || document.hidden) return;
  try {
    const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/refresh-prices`, { ifStale: true });
    if (r.skipped || state.person !== person || pending.has('positions') || document.activeElement?.matches?.('[data-pos]')) return;
    applyRefreshed(r.data);
    renderAll();
    loadToday();
    $('#quotes-state').innerHTML = quotesMessage(r);
    if (r.updated) setSaveState(tr(`Quotes updated (${r.updated})`, `Cours mis à jour (${r.updated})`), 'ok');
  } catch {}
}
setInterval(autoRefreshPrices, 10 * 60_000);

async function refreshQuotes(btn) {
  await flushSaves().catch(() => {});
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = tr('Refreshing…', 'Recherche des cours…');
  const box = $('#quotes-state');
  try {
    const r = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/refresh-prices`, {});
    applyRefreshed(r.data);
    renderAll();
    loadToday();
    box.innerHTML = quotesMessage(r) || (r.updated ? '' : `<div class="alert">${esc(tr('No quoted holdings to refresh.', 'Aucune ligne avec un cours à mettre à jour.'))}</div>`);
    setSaveState(tr(`${r.updated} quotes updated`, `${r.updated} cours mis à jour`), 'ok');
  } catch (e) {
    box.innerHTML = `<div class="alert error">${esc(tr('Failed to refresh quotes:', 'Mise à jour des cours impossible :'))} ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

export {
  addPosition, autoRefreshPrices, closePosDrawer, isCash, loadPriceChanges, openPosDrawer, posView, refreshAllocDrawer, refreshPosDrawerNumbers, refreshPositionNumbers, refreshQuotes, renderAllocDrawer, renderPosDrawer, renderPositions, savePosView,
};
