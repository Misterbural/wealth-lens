/* global Chart */
// Wealth Lens desktop UI: single-profile net worth, portfolio, budget, backtest, and rebalance tracker.
// Data is stored in SQLite via the Node backend; edits auto-save after a short debounce.
import {
  addMonths, adviceFor, allocation, ASSET_CLASSES, buildCurve, currentMonth, equityLines, defaultMonteCarlo, gainShareAt, isMonth, toTodayEuros, monthIndex, monthlyLogReturns,
  contributionBySupport, contributionFor, contributionPlan, DROP_SCENARIOS, dropImpact, equityExposure, monthLabel, pendingCash, positionValue, realSeries, ruleAlerts, simulateRente, status, targetEquityLines, TAX_RULES, taxGroup, thinSeries, totals,
  rebasedCurve, RENTE_DEFAULTS, renteVerdict, settingsPatch, weightedReturn, withdrawalTax, yearlyReview,
} from '/patrimoine-model.js';
import { setupPerf } from '/patrimoine-perf.js';
import { setupBacktest } from '/patrimoine-backtest.js';
import { setupRebalances } from '/patrimoine-rebalances.js';
import { setupIndicesSettings } from '/patrimoine-indices.js';
import { setupHistoryImport } from '/patrimoine-history-import.js';
import { runMonteCarlo } from '/mc-run.js';
import { mergeRefreshedPrices, positionKey } from '/patrimoine-ledger.js';
import { buildModel, exposure, shifts } from '/target.js';
import { classLogo, groupLogo, lineLogo, logoHtml, pocketLogo } from '/brand-logos.js';
import { allocDonutHtml, drawAllocDonut, drawLensDonuts, lensDonutsHtml, revealLensCard, updateLensCompanyCard } from '/lens-donut.js';
import { initAlerts } from '/patrimoine-alerts-ui.js';
import { initBank } from '/patrimoine-bank-ui.js';
import { initBudget } from '/patrimoine-budget.js';
import { initIndicators } from '/patrimoine-indicators-ui.js';
import { initMcpUi } from '/patrimoine-mcp-ui.js';
import { initAuthUi } from '/patrimoine-auth-ui.js';
import { initDesktopUpdatesUi } from '/updates-ui.js';
import { askConfirm, confirmDelete } from '/confirm-dialog.js';
import { allocLines, parisDate, EURO_FUND_RE, repartitionLabel, looksLikeCurrentAccount, isValueClass, bondSleeve, BOND_SLEEVES, isClosedLine, isLongTerm, kindBase, linkToGoal, monthsBetween, normalizeScope, SCOPES, sortPocketsByClass } from '/patrimoine-model.js';
import { activeTodos, hasTaxReminder, isUpcoming, taxPrompt, taxReminderTodo, toggleTodo } from '/patrimoine-todos.js';
import { describeRequired, goalAllocation, goalAllocationAdvice, goalsOverview, requiredReturn } from '/patrimoine-goals.js';
import {
  adoptServerLang, applyStaticI18n, getLang, labelBondSleeve, labelClass, labelCountry, labelRepartition, labelScope, labelSector, locale, setLang, t, tr,
} from '/i18n-client.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Privacy toggle: masks euro amounts while keeping percentages visible.
let masked = false;
try {
  masked = localStorage.getItem('patrimoine-masked') === '1';
} catch {}
const HIDDEN = '•••••';
const euro = (v, d = 0) => (!Number.isFinite(v) ? '—' : masked ? `${HIDDEN} €` : `${v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d })} €`);
/** Masks euro amounts inside already-formatted strings (e.g. advice messages). */
const maskText = (txt) => (masked ? String(txt).replace(/[+−-]?\d[\d\s\u202f\u00a0.,]*\s?(k€|M€|€)/g, `${HIDDEN} €`) : txt);
const signedEuro = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${euro(Math.abs(v))}`;
const pct = (v, d = 1) => (Number.isFinite(v) ? `${v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d })}%` : '—');
const signedPct = (v, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${pct(Math.abs(v), d)}`;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const compact = (v) => (masked ? `${HIDDEN} €` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toLocaleString(locale(), { maximumFractionDigits: 2 })} M€` : `${Math.round(v / 1000).toLocaleString(locale())} k€`);
const numOrNull = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const isoDay = () => parisDate();
const fmtMonth = (ym) => (isMonth(ym) ? new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }) : monthLabel(ym));

const TODAY = currentMonth();

function readSitePref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

const state = {
  people: [],
  defaultPerson: null,
  androidPackage: '',
  person: null,
  data: null,
  today: null,
  widget: null,
  widgetKey: null,
  widgetMsg: '',
  widgetBusy: false,
  catalog: [],
  tab: 'synthese',
  charts: {},
  lensOpen: {},
  lensFilter: {},
  lensSearchOpen: false,
  lensGeo: readSitePref('patrimoine-lens-geo', 'country') === 'zone' ? 'zone' : 'country',
  lens: null,
  filters: { search: '', scope: '', envelope: '', assetClass: '', pocket: '', goal: '' },
  mcSeed: 42,
  mcUnit: 'courants',
  evoZoom: null,
};

const alertsUi = initAlerts({
  person: () => state.person,
  people: () => state.people,
  settings: () => state.data.settings,
  saveSettings: () => save('settings'),
  mask: (txt) => maskText(txt),
  showTab: (tab) => showTab(tab),
});

const bankUi = initBank({
  person: () => state.person,
  positions: () => state.data.positions,
  euro: (v, d) => euro(v, d),
  reload: async () => {
    await flushSaves().catch(() => {});
    state.data = await api(`/api/patrimoine/${encodeURIComponent(state.person)}`);
    renderAll();
  },
  onBudgetChanged: () => {
    budgetUi.reset();
    budgetUi.preloadBadge();
  },
});

const budgetUi = initBudget({
  person: () => state.person,
  settings: () => state.data?.settings,
  saveSettings: async () => {
    clearTimeout(pending.get('settings')?.timer);
    pending.delete('settings');
    setSaveState(t('saving'));
    try {
      await sendWithPair(state.person, 'settings');
      if (!pending.size) setSaveState(t('saved'), 'ok');
    } catch (e) {
      setSaveState(`${t('saveFailed')}: ${e.message}`, 'err');
      throw e;
    }
  },
  euro: (v, d) => euro(v, d),
  signedEuro: (v) => signedEuro(v),
  pct: (v, d) => pct(v, d),
  esc,
  showTab: (tab) => showTab(tab),
});

const indicatorsUi = initIndicators({
  settings: () => state.data?.settings,
  saveSettings: () => save('settings', 0),
  euro: (v, d) => euro(v, d),
  esc,
});

const mcpUi = initMcpUi({ person: () => state.person });
const authUi = initAuthUi({
  gotoSecurity: () => {
    showTab('reglages');
    $('#security-section')?.scrollIntoView({ behavior: 'smooth' });
  },
});
const updatesUi = initDesktopUpdatesUi();

const backtestUi = setupBacktest({
  state,
  esc,
  euro: (v, d) => euro(v, d),
  isMasked: () => masked,
});

const rebalancesUi = setupRebalances({
  api: (path, body) => api(path, body),
  esc,
});

const indicesUi = setupIndicesSettings({
  api: (path, body) => api(path, body),
  esc,
  showTab: (tab) => showTab(tab),
  onRebalancesChanged: () => rebalancesUi.reload(),
  // Indice ajouté ou retiré : la liste proposée pour relier une position est rechargée.
  onIndicesChanged: () => api('/api/catalog').then((c) => { state.catalog = c.indices || []; }).catch(() => null),
});

const historyImportUi = setupHistoryImport({
  state,
  api: (path, body) => api(path, body),
  esc,
  euro: (v, d) => euro(v, d),
  onImported: async (res) => {
    if (res?.data) state.data = { bankSynced: state.data?.bankSynced, ...res.data };
    else state.data = { bankSynced: state.data?.bankSynced, ...(await api(`/api/patrimoine/${encodeURIComponent(state.person)}`)) };
    renderAll();
    setSaveState(tr(`Imported ${res?.importedPoints ?? 0} points`, `${res?.importedPoints ?? 0} points importés`), 'ok');
  },
});

// ------------------------------------------------------------------ serveur

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.authRequired) {
    location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
    throw Object.assign(new Error(data.error || tr('Authentication required.', 'Authentification requise.')), { status: 401, authRequired: true });
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `${tr('Error', 'Erreur')} ${res.status}`), { status: res.status });
  rememberSettings(data);
  return data;
}

// Réglages tels que reçus du serveur : seuls les réglages changés depuis repartent
// (une page restée ouverte n'écrase plus ceux modifiés ailleurs).
const settingsBase = new WeakMap();
function rememberSettings(data) {
  if (data?.settings && typeof data.settings === 'object') settingsBase.set(data.settings, structuredClone(data.settings));
}
/** Envoie une collection ; pour les réglages, seulement ce qui a changé. */
async function send(person, collection) {
  if (collection !== 'settings') {
    // rev : version des données chargées ; refusé (409) si le serveur a changé la collection entre-temps.
    const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/${collection}`, { value: payload(collection), rev: state.data.revisions?.[collection] });
    if (person === state.person && r?.revisions && state.data.revisions) state.data.revisions[collection] = r.revisions[collection];
    return r;
  }
  const current = state.data.settings;
  const base = settingsBase.get(current);
  if (!base) return api(`/api/patrimoine/${encodeURIComponent(person)}/settings`, { value: current });
  const patch = settingsPatch(base, current);
  if (!patch) return null;
  const sent = structuredClone(current);
  await api(`/api/patrimoine/${encodeURIComponent(person)}/settings-patch`, { value: patch });
  settingsBase.set(current, sent);
  return null;
}

// Un mouvement et les quantités qui en découlent partent ensemble (une seule écriture côté serveur).
const JOURNAL_PAIR = { movements: 'positions', positions: 'movements' };
async function sendJournal(person) {
  const revs = state.data.revisions || {};
  const r = await api(`/api/patrimoine/${encodeURIComponent(person)}/journal`, { movements: payload('movements'), positions: payload('positions'), revs: { movements: revs.movements, positions: revs.positions } });
  if (person === state.person && r?.revisions && state.data.revisions) Object.assign(state.data.revisions, { movements: r.revisions.movements, positions: r.revisions.positions });
  return r;
}
/** Envoie une collection, avec sa paire mouvements/positions si celle-ci attend aussi. */
async function sendWithPair(person, collection) {
  const pair = JOURNAL_PAIR[collection];
  if (pair && pending.has(pair)) {
    clearTimeout(pending.get(pair).timer);
    pending.delete(pair);
    return sendJournal(person);
  }
  return send(person, collection);
}

const pending = new Map();
function setSaveState(text, cls = '') {
  const el = $('#save-state');
  el.textContent = text;
  el.className = `save-state ${cls}`;
}
/** Saves a collection after a short debounce so rapid keystrokes are coalesced. */
function save(collection, delay = 500) {
  const person = state.person;
  clearTimeout(pending.get(collection)?.timer);
  setSaveState(t('pendingChanges'));
  const timer = setTimeout(async () => {
    pending.delete(collection);
    setSaveState(t('saving'));
    try {
      await sendWithPair(person, collection);
      if (!pending.size) setSaveState(t('saved'), 'ok');
    } catch (e) {
      if (e.status === 409) return reloadAfterConflict(e);
      setSaveState(`${t('saveFailed')}: ${e.message}`, 'err');
    }
  }, delay);
  pending.set(collection, { timer });
}
/** Collection changed elsewhere: reload instead of overwriting newer state. */
async function reloadAfterConflict(e) {
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  try {
    state.data = { bankSynced: state.data.bankSynced, ...(await api(`/api/patrimoine/${encodeURIComponent(state.person)}`)) };
    renderAll();
  } finally {
    setSaveState(e.message, 'err');
  }
}
async function flushSaves() {
  for (const [collection, p] of pending) {
    clearTimeout(p.timer);
    pending.delete(collection);
    await sendWithPair(state.person, collection);
  }
}
function payload(collection) {
  const v = state.data[collection];
  if (collection === 'notes') return v.filter((n) => n.title?.trim() || n.body?.trim());
  if (collection === 'todos') return v.filter((x) => x.text?.trim());
  if (collection === 'positions') return v.map((p) => ({ ...p, label: p.label?.trim() || t('unnamed') }));
  if (collection === 'goals') return v.map((g) => ({ ...g, name: g.name?.trim() || t('unnamed') }));
  return v;
}

// ------------------------------------------------------------------ derived

function goalMonth() {
  const g = state.data.settings.projection.goalMonth;
  return isMonth(g) ? g : addMonths(TODAY, 15 * 12);
}
function curve() {
  const d = state.data;
  const until = [goalMonth(), TODAY].sort((a, b) => monthIndex(b) - monthIndex(a))[0];
  return buildCurve(d.settings, d.targets, d.history, until);
}
function sortedHistory() {
  return [...state.data.history].sort((a, b) => monthIndex(a.month) - monthIndex(b.month));
}

// ------------------------------------------------------------------ header, profiles & KPIs

function renderPersonSwitch() {
  const sw = $('#person-switch');
  if (!sw) return;
  sw.hidden = state.people.length <= 1;
  sw.innerHTML = state.people
    .map((p) => `<label><input type="radio" name="person" value="${esc(p.id)}" ${p.id === state.person ? 'checked' : ''}> ${esc(p.name)}</label>`)
    .join('');
}

function renderProfilesCard() {
  const box = $('#profiles-card');
  if (!box) return;
  const rows = state.people
    .map((p) => {
      const isDef = p.isDefault || p.id === state.defaultPerson;
      const isActive = p.id === state.person;
      return `<div class="profile-row${isActive ? ' active' : ''}" data-profile-id="${esc(p.id)}">
        <div class="profile-main">
          <strong>${esc(p.name)}</strong>
          <span class="muted small">${esc(p.id)}</span>
          ${isActive ? `<span class="tag">${esc(tr('Active', 'Actif'))}</span>` : ''}
          ${isDef ? `<span class="tag ok">${esc(t('profileDefaultBadge'))}</span>` : ''}
        </div>
        <div class="row profile-actions">
          ${!isActive ? `<button type="button" class="btn-secondary" data-prof-switch="${esc(p.id)}">${esc(tr('Open', 'Ouvrir'))}</button>` : ''}
          ${!isDef ? `<button type="button" class="btn-secondary" data-prof-default="${esc(p.id)}">${esc(t('profileSetDefault'))}</button>` : ''}
          <button type="button" class="btn-secondary" data-prof-rename="${esc(p.id)}" data-prof-name="${esc(p.name)}">${esc(t('profileRename'))}</button>
          <button type="button" class="btn-danger-link" data-prof-delete="${esc(p.id)}" data-prof-name="${esc(p.name)}">${esc(t('profileDelete'))}</button>
        </div>
      </div>`;
    })
    .join('');
  box.innerHTML = `<div class="profiles-list">${rows}</div>
    <form class="inline-form profile-add-form" id="profile-create-form">
      <label class="grow">${esc(t('profileNameLabel'))} <input id="profile-new-name" placeholder="${esc(t('profileNamePlaceholder'))}" maxlength="80" required></label>
      <button type="submit" class="btn-primary">${esc(t('profileAddBtn'))}</button>
    </form>`;
}

function widgetPairingUrl(key) {
  return `wealth-lens-widget://link?k=${encodeURIComponent(key)}`;
}

async function loadWidgetStatus() {
  if (!state.person) return;
  try {
    state.widget = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/widget`);
  } catch (e) {
    state.widget = { error: e.message };
  }
  if (state.tab === 'reglages') renderWidgetCard();
}

function renderWidgetCard() {
  const box = $('#widget-card');
  if (!box) return;
  if (!state.widget) {
    box.innerHTML = `<p class="muted small">${esc(t('loading'))}</p>`;
    loadWidgetStatus();
    return;
  }
  const w = state.widget;
  const fmtDt = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : '');
  const statusLine = w.error
    ? `<div class="alert error">${esc(w.error)}</div>`
    : w.linked
      ? `<p class="small"><strong>${esc(t('widgetStatusLinked'))}</strong> · ${esc(fmtDt(w.createdAt))}${w.lastUsedAt ? ` · ${esc(tr('last polled', 'dernier appel'))} ${esc(fmtDt(w.lastUsedAt))}` : ''}</p>`
      : `<p class="muted small">${esc(t('widgetStatusUnlinked'))}</p>`;
  const keyBox = state.widgetKey
    ? `<div class="widget-key-box">
        <p class="small"><strong>${esc(t('widgetKeyCreated'))}</strong></p>
        <div class="row">
          <input type="text" readonly value="${esc(widgetPairingUrl(state.widgetKey))}" id="widget-link-input" class="mono grow">
          <button type="button" class="btn-secondary" id="widget-copy-link">${esc(t('widgetCopyLink'))}</button>
          <a class="btn-primary" href="${esc(widgetPairingUrl(state.widgetKey))}">${esc(tr('Open in mobile app', 'Ouvrir dans l’appli'))}</a>
        </div>
      </div>`
    : '';
  box.innerHTML = `${statusLine}
    <div class="row">
      <button type="button" class="btn-primary" id="widget-create-key" ${state.widgetBusy ? 'disabled' : ''}>${esc(w.linked ? t('widgetRegenBtn') : t('widgetLinkBtn'))}</button>
      ${w.linked ? `<button type="button" class="btn-danger-link" id="widget-revoke-key" ${state.widgetBusy ? 'disabled' : ''}>${esc(t('widgetRevokeBtn'))}</button>` : ''}
    </div>
    ${state.widgetMsg ? `<p class="small muted">${esc(state.widgetMsg)}</p>` : ''}
    ${keyBox}`;
}

function todayLabel(m) {
  if (m.lines?.some((l) => !l.crypto && l.date === isoDay())) return t('today');
  return m.lines?.some((l) => !l.crypto) ? t('lastSession') : t('last24h');
}

function renderTodayChip() {
  const btn = $('#today-chip');
  if (!btn) return;
  const m = state.today;
  if (!m || m.total === null || !m.lines?.length) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  btn.className = `today-chip ${m.total > 0 ? 'pos' : m.total < 0 ? 'neg' : ''}`;
  btn.textContent = `${todayLabel(m)} ${signedPct(m.total, 2)} · ${signedEuro(m.gain)} ›`;
}

async function loadToday() {
  const person = state.person;
  if (!person) return;
  try {
    const res = await api(`/api/patrimoine/${encodeURIComponent(person)}/today?amounts=1`);
    if (state.person !== person) return;
    state.today = res;
    renderTodayChip();
    if (state.tab === 'positions' && posView.period === '1d') renderPositions();
  } catch {
    state.today = null;
    renderTodayChip();
  }
}

function openTodayDrawer() {
  const m = state.today;
  if (!m?.lines?.length) return;
  state.posOpen = null;
  state.allocOpen = null;
  state.posDrawerReturn = document.activeElement;
  const lines = [...m.lines].sort((a, b) => a.crypto - b.crypto || b.change - a.change); // bourse puis cryptos, chacune par performance
  const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const total = totals(state.data.positions).total;
  const shortDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const clock = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const stamp = (iso) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // En-tête : bourse (clôture de la dernière séance, ou heure du dernier cours si elle est du jour)
  // et cryptos (cotées en continu : date et heure du dernier cours).
  const stamps = [];
  const mk = m.market;
  if (mk?.date) {
    stamps.push(mk.date === isoDay()
      ? (mk.at ? tr(`Stock market (ETFs, stocks): price at ${clock(mk.at)}`, `Bourse (ETF, actions) : cours de ${clock(mk.at)}`) : tr('Stock market (ETFs, stocks): today’s session', 'Bourse (ETF, actions) : séance du jour'))
      : tr(`Stock market (ETFs, stocks): close of ${shortDay(mk.date)}`, `Bourse (ETF, actions) : clôture du ${shortDay(mk.date)}`));
  }
  const cryptoAt = m.crypto ? m.crypto.at || m.pricesAt : null;
  if (m.crypto) stamps.push(cryptoAt ? tr(`Crypto (quoted 24/7): price as of ${stamp(cryptoAt)}`, `Cryptos (cotées 24 h/24) : cours du ${stamp(cryptoAt)}`) : tr('Crypto (quoted 24/7)', 'Cryptos (cotées 24 h/24)'));
  if (!stamps.length) stamps.push(tr('Live-quoted holdings', 'Lignes cotées en continu'));
  $('#pos-drawer-title').innerHTML = `<span>${esc(todayLabel(m))}${stamps.map((x) => `<small>${esc(x)}</small>`).join('')}</span>`;
  $('#pos-drawer-body').innerHTML = `
    <div class="d-hero">
      <div class="d-big ${cls(m.gain)}">${esc(signedEuro(m.gain))}</div>
      <div class="chips"><span class="chip ${cls(m.total)}">${esc(signedPct(m.total, 2))}</span><span class="chip">${esc(euro(m.value))} ${esc(tr('tracked', 'suivis'))} (${esc(pct(total > 0 ? (m.value / total) * 100 : 0, 0))})</span></div>
    </div>
    <div class="table-wrap"><table class="compact-table">
      <thead><tr><th>${esc(tr('Pocket / asset', 'Poche / support'))}</th><th class="num">${esc(tr('Gain', 'Gain'))}</th><th class="num">${esc(tr('Change', 'Var.'))}</th></tr></thead>
      <tbody>${lines.map((l) => `<tr>
        <td><strong>${esc(l.name)}</strong><div class="muted small">${esc(euro(l.value))}${l.price > 0 ? ` · ${esc(tr('price', 'cours'))} ${esc(`${l.price.toLocaleString(locale(), { minimumFractionDigits: l.price >= 1000 ? 0 : l.price >= 1 ? 2 : 4, maximumFractionDigits: l.price >= 1000 ? 0 : l.price >= 1 ? 2 : 4 })} €`)}` : ''}</div></td>
        <td class="num ${cls(l.gain)}">${esc(signedEuro(l.gain))}</td>
        <td class="num ${cls(l.change)}"><strong>${esc(signedPct(l.change, 2))}</strong></td>
      </tr>`).join('')}</tbody>
    </table></div>
    <p class="muted small d-note">${esc(tr('Change vs previous trading day close (24h for crypto). Daily-NAV funds, REITs/SCPI, euro funds, and cash are excluded.', 'Variation depuis la clôture de la veille (24 h pour les cryptos). Fonds à VL quotidienne, SCPI, fonds euros et liquidités exclus.'))}</p>`;
  $('#pos-drawer').hidden = false;
  $('#pos-drawer-bg').hidden = false;
  document.body.classList.add('drawer-open');
  requestAnimationFrame(() => $('#pos-drawer').classList.add('in'));
  $('#pos-drawer-close').focus({ preventScroll: true });
}

function renderKpis() {
  const d = state.data;
  const tot = totals(d.positions);
  const hist = sortedHistory();
  const prev = hist.filter((h) => h.month !== TODAY).at(-1);
  const delta = prev ? tot.total - prev.total : null;
  const st = status(curve(), goalMonth());
  const goalLbl = d.settings.projection.goalLabel || fmtMonth(goalMonth());
  $('#hero-total').textContent = euro(tot.total);
  renderTodayChip();
  const chips = [];
  if (delta !== null) chips.push(`<span class="chip ${delta >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(delta))} ${esc(t('sinceMonth', { month: fmtMonth(prev.month) }))}${prev.total ? ` (${esc(signedPct((delta / prev.total) * 100))})` : ''}</span>`);
  chips.push(`<span class="chip" title="${esc(tr('Long-term portfolio compared against your target allocation', 'Portefeuille long terme, comparé à la cible'))}">${esc(euro(tot.invested))} ${esc(t('longTermChip'))}</span>`);
  if (tot.savings > 0) chips.push(`<span class="chip" title="${esc(tr('Safety net (emergency fund, checking) and project buckets', 'Portefeuilles Sécurité et Projet'))}">${esc(euro(tot.savings))} ${esc(t('safetyProjectsChip'))}</span>`);
  const pend = pendingCash(d.positions);
  if (pend.total > 0) chips.push(`<button type="button" class="chip chip-pending" data-pending-open title="${esc(tr('Unsettled sale proceeds included in total net worth', 'Produit d’une vente pas encore versé, compté dans le total'))}">${esc(tr('incl.', 'dont'))} ${esc(euro(pend.total))} ${esc(t('pendingSettlementChip'))}</button>`);
  $('#hero-chips').innerHTML = chips.join('');
  const kpis = [
    [t('gapToCurve'), st ? signedEuro(st.gap) : '—', st ? `${signedPct(st.gapPct)} · ${fmtMonth(st.lastMonth)}` : t('fillProjection'), st ? (st.gap >= 0 ? 'pos' : 'neg') : ''],
    [`${t('subProjection')} · ${goalLbl}`, st?.goalProjection ? compact(st.goalProjection) : '—', st ? `${t('expectedCurveLabel')}: ${compact(st.goalTheoretical)}` : ''],
  ];
  $('#kpis').innerHTML = kpis
    .map(([label, value, sub, cls = '']) => `<div class="k"><div class="l">${esc(label)}</div><div class="v ${cls}">${esc(value)}</div><div class="s" title="${esc(sub)}">${esc(sub)}</div></div>`)
    .join('');
  const open = activeTodos(d.todos, isoDay()).length;
  $('#todo-count').textContent = open ? String(open) : '';
  renderGoalsCount();
  renderRuleAlerts();
}

function renderRuleAlerts() {
  const alerts = ruleAlerts(state.data.positions, state.data.targets);
  $('#rule-alerts').innerHTML = alerts
    .map(
      (a) => `<button type="button" class="note-alert red" data-goto="allocation"><span class="ico" aria-hidden="true">!</span>
        <span class="txt"><b>${esc(a.kind === 'class' ? labelClass(a.name) : a.name)} ${esc(tr('at', 'à'))} ${pct(a.pct)}, ${a.side === 'max' ? `${esc(tr('above', 'au-dessus de'))} ${pct(a.max, 0)}` : `${esc(tr('below', 'sous'))} ${pct(a.min, 0)}`}</b>
        <small>${a.kind === 'class' ? esc(tr('Of long-term portfolio', 'Du portefeuille')) : esc(tr('Of equity sleeve', 'De la partie actions'))}. ${esc(tr('Back to', 'Revenir à'))} ${pct(a.targetPct, 0)} (${a.gap > 0 ? esc(tr('buy', 'renforcer')) : esc(tr('trim', 'alléger'))} ~${euro(Math.abs(a.gap))}).</small></span>
        <span class="go" aria-hidden="true">›</span></button>`,
    )
    .join('');
}

// ------------------------------------------------------------------ graphiques

Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
Chart.defaults.font.size = 12;

function chartTheme() {
  Chart.defaults.color = css('--text-3');
  Chart.defaults.borderColor = css('--grid');
}
function destroy(id) {
  state.charts[id]?.destroy();
  delete state.charts[id];
}
const tooltipEuro = { callbacks: { label: (ctx) => `${ctx.dataset.label} : ${euro(ctx.parsed.y)}` } };

// Axe du temps linéaire (millisecondes) : points datés et relevés mensuels sur la même échelle.
const DAY = 86400000;
const ts = (date) => Date.parse(`${date}T00:00:00Z`);
const monthTs = (m) => ts(`${m}-01`) + 27 * DAY; // fin de mois approximative, comme un relevé
const dateLabel = (t, withDay = false) => new Date(t).toLocaleDateString(locale(), withDay ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } : { month: 'short', year: 'numeric', timeZone: 'UTC' });

// Valeur d'une courbe (points triés par x) à la date x, par interpolation linéaire ; null hors de la courbe.
function valueAt(pts, x) {
  if (!pts.length || x < pts[0].x || x > pts.at(-1).x) return null;
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  return b.x === a.x ? a.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
}
// Rééchantillonne une courbe sur une grille de dates commune (les points hors de la courbe sont omis).
const onGrid = (pts, grid) => grid.map((x) => ({ x, y: valueAt(pts, x) })).filter((p) => p.y !== null);

function renderEvolution() {
  chartTheme();
  const c = curve();
  const range = document.querySelector('input[name="range"]:checked').value;
  let real = realSeries(state.data.history, state.data.points).map((p) => ({ x: ts(p.date), y: p.total }));
  if (!real.length) real.push({ x: ts(isoDay()), y: totals(state.data.positions).total });
  const lastReal = real.at(-1).x;
  const lastRealMonth = new Date(lastReal).toISOString().slice(0, 7);
  const theoreticalMonthly = c.rows.map((r) => ({ x: monthTs(r.month), y: r.theoretical }));
  const projectionMonthly = c.rows.filter((r) => r.projection !== null && monthIndex(r.month) >= monthIndex(lastRealMonth)).map((r) => ({ x: monthTs(r.month), y: r.projection }));
  let min = Math.min(real[0].x, theoreticalMonthly[0]?.x ?? Infinity);
  let max = lastReal;
  if (range === 'goal') max = monthTs(goalMonth());
  else if (range === 'ytd') min = ts(`${new Date(lastReal).getUTCFullYear() - 1}-12-31`);
  else if (range !== 'all') min = lastReal - Number(range) * 30.44 * DAY;
  if (state.evoZoom) ({ min, max } = state.evoZoom);
  // Un point par jour de bourse : sur une longue période, un point par semaine (ou par mois)
  // suffit à l'œil ; le zoom recalcule la courbe et retrouve les points quotidiens.
  real = thinSeries(real, { min, max });
  // Grille commune : les dates du patrimoine réel, puis un point par mois après le dernier relevé.
  // Toutes les courbes ont ainsi leurs points aux mêmes dates, et le survol lit la même date partout.
  const grid = [...new Set([...theoreticalMonthly.filter((p) => p.x < real[0].x).map((p) => p.x), ...real.map((p) => p.x), ...[...theoreticalMonthly, ...projectionMonthly].map((p) => p.x).filter((x) => x > lastReal)])].sort((a, b) => a - b);
  const theoretical = onGrid(theoreticalMonthly, grid);
  const projection = onGrid(projectionMonthly, grid);
  // Sur une période qui commence après le premier relevé, la courbe attendue repart du patrimoine
  // réel au début de la période : l'écart lu est celui de la période, sans le retard ou l'avance d'avant.
  const from = min > real[0].x + DAY ? real.find((p) => p.x >= min) : null;
  const rebased = from && from.x < lastReal;
  const expected = rebased ? onGrid(rebasedCurve(state.data.settings, c.annualReturn, from.x, from.y, max, monthTs), grid.filter((x) => x >= from.x)) : theoretical;
  state.evoTheoretical = rebased ? theoretical : null;
  const inRange = (pts) => pts.filter((p) => p.x >= min - 31 * DAY && p.x <= max + 31 * DAY);
  const accent = css('--accent');
  const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
  const evoStroke = ({ chart }) => {
    const a = chart?.chartArea;
    if (!dark || !a || !Number.isFinite(a.left) || !Number.isFinite(a.right)) return accent;
    const g = chart.ctx.createLinearGradient(a.left, 0, a.right, 0);
    g.addColorStop(0, '#6584f5');
    g.addColorStop(0.48, '#c3a7bf');
    g.addColorStop(1, accent);
    return g;
  };
  const evoFill = ({ chart }) => {
    const a = chart?.chartArea;
    if (!a || !Number.isFinite(a.top) || !Number.isFinite(a.bottom)) return `${accent}22`;
    const g = chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
    g.addColorStop(0, dark ? 'rgba(125, 142, 244, 0.26)' : `${accent}28`);
    g.addColorStop(1, dark ? 'rgba(241, 192, 134, 0.01)' : `${accent}03`);
    return g;
  };
  const zoomBtn = $('#evo-zoom-reset');
  zoomBtn.hidden = !state.evoZoom;
  zoomBtn.title = state.evoZoom ? `${tr('Displayed range', 'Période affichée')}: ${dateLabel(min, true)} – ${dateLabel(max, true)}` : '';
  destroy('evo');
  state.charts.evo = new Chart($('#chart-evolution'), {
    type: 'line',
    data: {
      datasets: [
        { label: tr('Actual net worth', 'Patrimoine réel'), short: tr('Actual', 'Réel'), data: inRange(real), borderColor: evoStroke, backgroundColor: evoFill, swatch: accent, fill: 'origin', borderWidth: 2, pointRadius: 0, ...hoverPoint(accent), tension: 0.15 },
        { label: rebased ? tr('Expected over range', 'Attendue sur la période') : tr('Expected curve', 'Courbe attendue'), short: tr('Expected', 'Attendue'), data: inRange(expected), borderColor: css('--text-3'), borderWidth: 1.5, borderDash: [2, 3], pointRadius: 0, ...hoverPoint(css('--text-3')), tension: 0 },
        { label: tr('Projection from actual', 'Projection depuis le réel'), short: tr('Projection', 'Projection'), data: range === 'goal' ? inRange(projection) : [], borderColor: css('--series-3'), borderWidth: 2, borderDash: [6, 4], pointRadius: 0, ...hoverPoint(css('--series-3')), tension: 0 },
      ],
    },
    plugins: [zoomSelectPlugin, evoReadoutPlugin],
    options: {
      maintainAspectRatio: false,
      parsing: false,
      layout: { padding: { top: evoNarrow() ? EVO_STRIP : 0 } },
      interaction: { mode: 'sameX', intersect: false },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            boxWidth: 12,
            boxHeight: 2,
            usePointStyle: false,
            filter: (item, data) => data.datasets[item.datasetIndex].data.length > 0,
            generateLabels: (chart) => Chart.defaults.plugins.legend.labels.generateLabels(chart).map((item) => {
              const sw = chart.data.datasets[item.datasetIndex]?.swatch;
              return sw ? { ...item, strokeStyle: sw, fillStyle: sw } : item;
            }),
          },
        },
        tooltip: { enabled: false },
      },
      scales: {
        x: { type: 'linear', min, max, grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, callback: (v) => dateLabel(v) } },
        y: { ticks: { callback: (v) => compact(v) }, beginAtZero: false },
      },
    },
  });
  state.evoLastReal = lastReal;
  const st = status(c, goalMonth());
  const nbPoints = state.data.points?.length || 0;
  $('#evo-caption').textContent = st
    ? tr(
        `Target expected return: ${pct(c.annualReturn, 2)}/yr. Latest snapshot (${fmtMonth(st.lastMonth)}): ${euro(st.lastReal)}, ${st.gap >= 0 ? 'ahead by' : 'behind by'} ${euro(Math.abs(st.gap))}.${nbPoints ? ` ${nbPoints.toLocaleString(locale())} dated points.` : ''}`,
        `Rendement attendu de la cible : ${pct(c.annualReturn, 2)} par an. Dernier relevé (${fmtMonth(st.lastMonth)}) : ${euro(st.lastReal)}, ${st.gap >= 0 ? 'en avance' : 'en retard'} de ${euro(Math.abs(st.gap))}.${nbPoints ? ` ${nbPoints.toLocaleString(locale())} points datés.` : ''}`,
      )
    : tr(
        'Add a monthly snapshot or import history and configure your projection settings to compare against your target curve.',
        'Ajoutez un relevé et les paramètres de la courbe (onglet Projection) pour comparer le réel à la trajectoire attendue.',
      );
  if (st && rebased) $('#evo-caption').textContent += tr(` Over this range, the expected curve starts from actual net worth on ${dateLabel(from.x, true)}.`, ` Sur la période affichée, la courbe attendue part du patrimoine réel du ${dateLabel(from.x, true)}.`);
  if (st) $('#evo-caption').textContent += state.evoZoom
    ? tr(' Click "Reset zoom" (or double-click) to restore.', ' « Réinitialiser le zoom » (ou double-clic) ramène à la période.')
    : tr(' Drag on the chart to zoom.', ' Cliquez-glissez sur le graphique pour zoomer.');
}

// Survol : la date de grille la plus proche de la souris, puis le point de chaque courbe à cette même date.
Chart.Interaction.modes.sameX = (chart, e) => {
  const a = chart.chartArea;
  if (!chart.scales.x || e.x < a.left || e.x > a.right) return [];
  const metas = chart.getSortedVisibleDatasetMetas();
  let best = null;
  for (const meta of metas) {
    meta.data.forEach((el, index) => {
      if (el.skip || el.x < a.left - 1 || el.x > a.right + 1) return;
      const d = Math.abs(el.x - e.x);
      if (!best || d < best.d) best = { d, x: chart.data.datasets[meta.index].data[index].x };
    });
  }
  if (!best) return [];
  const items = [];
  for (const meta of metas) {
    const data = chart.data.datasets[meta.index].data;
    const index = data.findIndex((p) => p.x === best.x);
    if (index >= 0 && meta.data[index]) items.push({ element: meta.data[index], datasetIndex: meta.index, index });
  }
  return items;
};
const hoverPoint = (color) => ({ pointHoverRadius: 3.5, pointHoverBorderWidth: 2, pointHoverBorderColor: color, pointHoverBackgroundColor: css('--surface') });

const EVO_STRIP = 52;
const evoNarrow = () => matchMedia('(max-width: 760px)').matches;
const touchFirst = () => matchMedia('(pointer: coarse)').matches;

// Encart fixe des valeurs : à la date survolée, sinon au dernier relevé. Il se place en haut à gauche
// et passe à droite quand on survole la moitié gauche, pour ne jamais cacher la zone regardée.
const evoReadoutPlugin = {
  id: 'evoReadout',
  afterDraw(chart) {
    const box = $('#evo-readout');
    if (!box) return;
    const a = chart.chartArea;
    const sets = chart.data.datasets;
    const active = chart.getActiveElements();
    let x = active.length ? sets[active[0].datasetIndex].data[active[0].index].x : null;
    const hovering = x !== null;
    if (!hovering) {
      const real = sets[0].data;
      const last = real.filter((p) => p.x <= chart.scales.x.max).at(-1) || real.at(-1);
      x = last?.x ?? null;
    }
    if (x === null) {
      box.hidden = true;
      return;
    }
    const values = sets.map((ds) => ds.data.find((p) => p.x === x)?.y ?? null);
    const narrow = evoNarrow();
    box.classList.toggle('strip', narrow);
    if (evoSelect.start !== null && Math.abs(evoSelect.end - evoSelect.start) >= 2) {
      // Pendant la sélection d'une période : l'encart annonce la période qui sera zoomée.
      const sx = chart.scales.x;
      const [p1, p2] = [evoSelect.start, evoSelect.end].sort((u, v) => u - v).map((px) => dateLabel(sx.getValueForPixel(px), true));
      box.innerHTML = `<div class="ro-date">${tr('Zoom to period', 'Zoom sur la période')}</div><div class="ro-label">${esc(p1)} → ${esc(p2)}</div>`;
      box.hidden = false;
      if (!narrow) Object.assign(box.style, { top: `${a.top + 6}px`, left: `${a.left + 8}px`, right: '' });
      return;
    }
    const gapTxt = values[0] !== null && values[1] !== null ? values[0] - values[1] : null;
    const gapPctTxt = gapTxt !== null && values[1] ? ` (${signedPct((gapTxt / values[1]) * 100)})` : '';
    // Période recalée : écart depuis le vrai début de la courbe, en plus de celui de la période.
    const fullTheo = values[0] !== null ? state.evoTheoretical?.find((p) => p.x === x)?.y ?? null : null;
    const fullGap = fullTheo ? values[0] - fullTheo : null;
    if (narrow) {
      const items = sets.map((ds, i) => (values[i] === null ? '' : `<span class="ro-item"><span class="ro-swatch${ds.borderDash ? ' dashed' : ''}" style="--c:${ds.swatch || ds.borderColor}"></span>${esc(ds.short)} <b>${esc(euro(values[i]))}</b></span>`)).join('');
      box.innerHTML = `<div class="ro-head"><span class="ro-date">${esc(!hovering && x === state.evoLastReal ? tr('Latest snapshot · ', 'Dernier relevé · ') : '')}${esc(dateLabel(x, x <= (state.evoLastReal ?? 0)))}</span>${gapTxt === null ? '' : `<span class="ro-gap ${gapTxt >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(gapTxt) + gapPctTxt)} ${esc(tr('vs expected', 'vs attendu'))}</span>`}</div><div class="ro-items">${items}</div>`;
      box.hidden = false;
      box.style.top = '0px';
      box.style.left = '0px';
      box.style.right = '0px';
      return;
    }
    const rows = sets
      .map((ds, i) => (values[i] === null ? '' : `<div class="ro-row"><span class="ro-swatch${ds.borderDash ? ' dashed' : ''}" style="--c:${ds.swatch || ds.borderColor}"></span><span class="ro-label">${esc(ds.label)}</span><span class="ro-value">${esc(euro(values[i]))}</span></div>`))
      .join('');
    const isReal = x <= (state.evoLastReal ?? 0);
    const gapLine = gapTxt === null ? '' : `<div class="ro-gap ${gapTxt >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(gapTxt) + gapPctTxt)} ${esc(state.evoTheoretical ? tr('vs expected over period', 'vs attendu sur la période') : tr('vs expected curve', 'sur la courbe attendue'))}</div>`;
    const fullLine = fullGap === null ? '' : `<div class="ro-gap ro-gap-sub ${fullGap >= 0 ? 'pos' : 'neg'}">${esc(`${signedEuro(fullGap)} (${signedPct((fullGap / fullTheo) * 100)})`)} ${esc(tr('since start', 'depuis le début'))}</div>`;
    box.innerHTML = `<div class="ro-date">${esc(!hovering && x === state.evoLastReal ? tr('Latest snapshot · ', 'Dernier relevé · ') : '')}${esc(dateLabel(x, isReal))}</div>${rows}${gapLine}${fullLine}`;
    box.hidden = false;
    placeReadout(chart, box, hovering ? chart.scales.x.getPixelForValue(x) : null);
  },
};

// Place un encart fixe en haut du graphique, du côté qui cache le moins de points de courbe,
// jamais du côté de la date survolée (hoverPx, ou null hors survol).
function placeReadout(chart, box, hoverPx) {
  const a = chart.chartArea;
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const cost = (x0) => {
    if (hoverPx !== null && hoverPx >= x0 - 12 && hoverPx <= x0 + w + 12) return Infinity;
    let n = 0;
    for (const meta of chart.getSortedVisibleDatasetMetas()) for (const el of meta.data) if (el.x >= x0 && el.x <= x0 + w && el.y <= a.top + 6 + h + 4) n++;
    return n;
  };
  const right = cost(a.right - 8 - w) < cost(a.left + 8);
  box.style.top = `${a.top + 6}px`;
  box.style.left = right ? '' : `${a.left + 8}px`;
  box.style.right = right ? `${chart.width - a.right + 8}px` : '';
}

// Fine ligne verticale de repère sous les points survolés.
function drawHoverGuide(chart) {
  const active = chart.getActiveElements();
  if (!active.length) return;
  const { ctx, chartArea: a } = chart;
  const x = Math.round(active[0].element.x) + 0.5;
  ctx.save();
  ctx.strokeStyle = css('--border-strong') || css('--grid');
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x, a.top);
  ctx.lineTo(x, a.bottom);
  ctx.stroke();
  ctx.restore();
}
const hoverGuidePlugin = { id: 'hoverGuide', beforeDatasetsDraw: drawHoverGuide };

// Zoom par cliquer-glisser (souris, stylet, doigt) : on trace une bande sur l'axe du temps, au relâchement l'axe se resserre dessus.
const evoSelect = { start: null, end: null, pointer: null };
const zoomSelectPlugin = {
  id: 'zoomSelect',
  beforeDatasetsDraw(chart) {
    if (evoSelect.start === null) drawHoverGuide(chart);
  },
  afterDatasetsDraw(chart) {
    if (evoSelect.start === null) return;
    const { ctx, chartArea: a } = chart;
    const x1 = Math.min(evoSelect.start, evoSelect.end);
    const w = Math.abs(evoSelect.end - evoSelect.start);
    const accent = css('--accent');
    ctx.save();
    ctx.fillStyle = `${accent}26`;
    ctx.fillRect(x1, a.top, w, a.bottom - a.top);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x1 + 0.5, a.top);
    ctx.lineTo(x1 + 0.5, a.bottom);
    ctx.moveTo(x1 + w - 0.5, a.top);
    ctx.lineTo(x1 + w - 0.5, a.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function resetEvoZoom() {
  if (!state.evoZoom) return;
  state.evoZoom = null;
  renderEvolution();
}

// Souris : cliquer-glisser zoome, le survol lit les valeurs.
// Tactile : un doigt qui glisse lit les valeurs dans le temps ; deux doigts posés délimitent la période à zoomer.
function setupEvoZoom() {
  const canvas = $('#chart-evolution');
  const xOf = (e, a) => Math.min(a.right, Math.max(a.left, e.clientX - canvas.getBoundingClientRect().left));
  const touches = new Map(); // pointerId -> x
  const clear = () => {
    evoSelect.start = evoSelect.end = evoSelect.pointer = null;
    state.charts.evo?.draw();
  };
  const clearHover = (chart) => {
    chart.setActiveElements([]);
    chart.update('none');
  };
  const applySelection = (chart, minWidth) => {
    const width = Math.abs(evoSelect.end - evoSelect.start);
    if (width < minWidth) return clear();
    const x = chart.scales.x;
    let min = x.getValueForPixel(Math.min(evoSelect.start, evoSelect.end));
    let max = x.getValueForPixel(Math.max(evoSelect.start, evoSelect.end));
    if (max - min < 7 * DAY) {
      const mid = (min + max) / 2;
      min = mid - 3.5 * DAY;
      max = mid + 3.5 * DAY;
    }
    evoSelect.start = evoSelect.end = evoSelect.pointer = null;
    state.evoZoom = { min, max };
    renderEvolution();
  };
  const pinchSpan = () => {
    const [x1, x2] = [...touches.values()];
    evoSelect.start = x1;
    evoSelect.end = x2;
  };
  canvas.addEventListener('pointerdown', (e) => {
    const chart = state.charts.evo;
    if (!chart) return;
    const a = chart.chartArea;
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, xOf(e, a));
      if (touches.size === 2) {
        evoSelect.pointer = 'pinch';
        pinchSpan();
        clearHover(chart);
      }
      return;
    }
    if (e.button !== 0) return;
    const x = e.clientX - canvas.getBoundingClientRect().left;
    if (x < a.left || x > a.right) return;
    evoSelect.start = evoSelect.end = x;
    evoSelect.pointer = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const chart = state.charts.evo;
    if (!chart) return;
    if (e.pointerType === 'touch') {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, xOf(e, chart.chartArea));
      if (evoSelect.pointer === 'pinch' && touches.size === 2) {
        pinchSpan();
        chart.draw();
      }
      return;
    }
    if (e.pointerId !== evoSelect.pointer) return;
    evoSelect.end = xOf(e, chart.chartArea);
    chart.draw();
  });
  const touchEnd = (e, cancelled) => {
    const chart = state.charts.evo;
    if (!touches.delete(e.pointerId) || !chart) return;
    if (evoSelect.pointer === 'pinch') {
      if (cancelled) return clear();
      return applySelection(chart, 20);
    }
    // Doigt levé : l'encart revient au dernier relevé.
    if (!touches.size) clearHover(chart);
  };
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') return touchEnd(e, false);
    const chart = state.charts.evo;
    if (!chart || e.pointerId !== evoSelect.pointer) return;
    evoSelect.end = xOf(e, chart.chartArea);
    applySelection(chart, 8); // un simple clic ne zoome pas
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (e.pointerType === 'touch') return touchEnd(e, true);
    clear();
  });
  canvas.addEventListener('dblclick', resetEvoZoom);
  $('#evo-zoom-reset').addEventListener('click', resetEvoZoom);
}
setupEvoZoom();

const CLASS_COLOR = { Actions: '--series-1', Obligations: '--series-5', SCPI: '--series-2', Immobilier: '--series-8', Crypto: '--series-6', 'Fonds euros': '--series-7', Liquidités: '--series-3', Autre: '--series-4' };
// Liquidités détaillées : même teinte, plus ou moins claire.
const CASH_SHADE = { Épargne: 100, 'Liquidités à investir': 70, 'Comptes courants': 45 };

function renderClassesDonut() {
  chartTheme();
  const map = new Map();
  for (const p of state.data.positions) {
    const k = repartitionLabel(p);
    map.set(k, (map.get(k) || 0) + positionValue(p));
  }
  const total = [...map.values()].reduce((s, v) => s + v, 0);
  const items = [...map].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const colors = items.map(([k]) => {
    const shade = CASH_SHADE[k];
    if (shade) return `color-mix(in srgb, ${css(CLASS_COLOR.Liquidités)} ${shade}%, ${css('--surface-3')})`;
    return css(CLASS_COLOR[k] || '--series-other');
  });
  const probe = document.createElement('span');
  document.body.append(probe);
  const resolved = colors.map((c) => {
    probe.style.color = c;
    return getComputedStyle(probe).color;
  });
  probe.remove();
  destroy('classes');
  state.charts.classes = new Chart($('#chart-classes'), {
    type: 'doughnut',
    data: { labels: items.map(([k]) => labelRepartition(k)), datasets: [{ data: items.map(([, v]) => v), backgroundColor: resolved, borderColor: css('--surface'), borderWidth: 2 }] },
    options: { cutout: '68%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${euro(ctx.parsed)} (${pct((ctx.parsed / total) * 100)})` } } } },
  });
  $('#classes-center').textContent = compact(total);
  $('#classes-legend').innerHTML = items
    .map(([k, v], i) => `<li><span class="swatch" style="background:${resolved[i]}"></span><span class="name">${esc(labelRepartition(k))}</span><span class="val">${pct((v / total) * 100)} · ${euro(v)}</span></li>`)
    .join('');
}

// ------------------------------------------------------------------ overview

function renderSynthese() {
  renderEvolution();
  renderClassesDonut();
  renderExposure();
  const open = activeTodos(state.data.todos, isoDay());
  $('#next-todos').innerHTML = open.length
    ? open.slice(0, 5).map((x) => todoItem(x, state.data.todos.indexOf(x), true)).join('')
    : `<li class="todo-empty">${esc(t('nothingTodo'))}</li>`;
  const advice = adviceFor({ ...state.data, today: TODAY }).filter((a) => a.level === 'warn').slice(0, 2);
  $('#top-advice').innerHTML = advice.map(adviceCard).join('');
  renderHistory();
}

let exposureDrop = 20;
const monthsText = (n) => (n >= 24 ? `${Math.floor(n / 12)} ${tr('yrs', 'ans')}${n % 12 ? ` ${n % 12} ${tr('mo', 'mois')}` : ''}` : `${n} ${tr('mo', 'mois')}`);
function renderExposure() {
  const box = $('#exposure-card');
  const exp = equityExposure(state.data.positions);
  box.hidden = !(exp.capital > 0);
  if (box.hidden) return;
  const monthly = contributionFor(state.data.settings, currentMonth());
  const imp = dropImpact(exp, exposureDrop, monthly);
  const lev = exp.leverageExtra > 0.5;
  const crypto = exp.crypto > 0 ? (exp.crypto * 50) / 100 : 0;
  const share = (v) => (exp.total > 0 ? pct((v / exp.total) * 100) : '—');
  box.innerHTML = `<div class="card-head"><h2>${esc(t('marketExposure'))}</h2><span class="muted small">${esc(t('leverageIncludedNote'))}</span></div>
    <div class="expo-grid">
      <div>
        <div class="hero-lbl">${esc(t('effectiveEquityExposure'))}</div>
        <div class="ex-big"><span class="v">${euro(exp.exposure)}</span><span class="p ${lev ? 'lev' : ''}">${pct((exp.exposure / exp.capital) * 100, 0)} ${esc(t('ofEquityCapital'))}</span></div>
        <div class="ex-bar"><i style="flex:${exp.capital};background:var(--series-1)"></i>${lev ? `<i class="lev" style="flex:${exp.leverageExtra}"></i>` : ''}</div>
        <div class="ex-leg"><span><i style="background:var(--series-1)"></i>${esc(t('investedCapital'))} ${euro(exp.capital)}</span>${lev ? `<span><i class="lev-sw"></i>${esc(t('leverageLabel'))} +${euro(exp.leverageExtra)}</span>` : ''}</div>
        <div class="ex-lines">${exp.lines.map((l) => `<div><span>${esc(l.label)} <small class="muted">${esc(l.envelopes.join(' + '))}</small></span><span class="${l.leverage !== 1 ? 'ex-x' : 'muted'}">×${l.leverage.toLocaleString(locale())}</span><b>${euro(l.exposure)}</b></div>`).join('')}</div>
      </div>
      <div class="ex-scn">
        <div class="ex-h">${esc(t('ifEquitiesDrop'))}</div>
        <div class="segmented" role="radiogroup" aria-label="${esc(t('ifEquitiesDrop'))}">${DROP_SCENARIOS.map((d) => `<label><input type="radio" name="expo-drop" value="${d}"${d === exposureDrop ? ' checked' : ''}> −${d}%</label>`).join('')}</div>
        <div class="ex-loss"><span class="neg">−${euro(imp.loss)}</span><small>−${share(imp.loss)} ${esc(t('ofNetWorth'))}</small></div>
        <p class="muted small">${[imp.months ? `≈ ${monthsText(imp.months)} ${tr('of contributions at', 'd’apports à')} ${euro(monthly)}/${tr('mo', 'mois')}` : '', lev ? `${tr('incl.', 'dont')} −${euro(imp.fromLeverage)} ${tr('from leverage (unlevered:', 'dus au levier (sans levier :')} −${euro(imp.withoutLeverage)})` : ''].filter(Boolean).join(' · ')}</p>
        <div class="ex-mini">
          ${crypto ? `<div><span>${esc(tr('Crypto −50%', 'Cryptos −50 %'))}</span><b class="neg">−${euro(crypto)}</b><small>−${share(crypto)}</small></div>` : ''}
          <div><span>${esc(t('nonMarketAssets'))}</span><b>${euro(exp.other)}</b><small>${esc(t('nonMarketHint'))}</small></div>
        </div>
        <p class="muted small">${esc(t('dailyLeverageNote'))}</p>
      </div>
    </div>`;
}

const HISTORY_SHOWN = 12;
function renderHistory() {
  const hist = sortedHistory();
  $('#history-count').textContent = hist.length ? t('snapshotsCount', { n: hist.length }) : '';
  const rows = [...hist].reverse();
  const shown = state.historyAll ? rows : rows.slice(0, HISTORY_SHOWN);
  $('#history-table').innerHTML = rows.length
    ? `<div class="hist-row hist-head"><span>${esc(t('monthCol'))}</span><span class="num">${esc(t('netWorthCol'))}</span><span class="num">${esc(t('changeCol'))}</span><span class="num opt">${esc(t('investedCol'))}</span><span class="opt">${esc(t('noteCol'))}</span><span></span></div>${shown
        .map((h, i) => {
          const prev = rows[i + 1];
          const delta = prev ? h.total - prev.total : null;
          return `<div class="hist-row"><span class="m">${esc(fmtMonth(h.month))}</span><span class="num v">${euro(h.total)}</span>
            <span class="num ${delta === null ? 'muted' : delta >= 0 ? 'pos' : 'neg'}">${delta === null ? '—' : `${signedEuro(delta)} <small>${signedPct((delta / prev.total) * 100)}</small>`}</span>
            <span class="num opt muted">${h.invested ? euro(h.invested) : '—'}</span><span class="opt hnote">${esc(h.note || '')}</span>
            <button type="button" class="icon-btn" data-del-history="${esc(h.month)}" aria-label="${esc(t('delete'))} ${esc(fmtMonth(h.month))}" title="${esc(t('delete'))}">✕</button></div>`;
        })
        .join('')}${rows.length > HISTORY_SHOWN ? `<button type="button" class="more-btn" id="history-more">${state.historyAll ? esc(t('showLast12')) : esc(t('showAllSnapshots', { n: rows.length }))}</button>` : ''}`
    : `<p class="muted">${esc(t('noSnapshots'))}</p>`;
}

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
  ['gain', () => (posView.period === 'all' ? tr('Unrealized P&L', '+/− latente') : `${tr('Perf', 'Perf')} (${posView.period.toUpperCase()})`), 144],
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
  const wasAlloc = !!state.allocOpen;
  state.posOpen = null;
  state.allocOpen = null;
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
  if (r.gap !== null) chips.push(`<span class="chip ${near ? 'pos' : r.gap >= 0 ? 'under' : 'neg'}">${near ? esc(tr('on target', 'proche de la cible')) : r.gap >= 0 ? `${esc(pct(Math.abs(r.gapPts)))} ${esc(tr('underweight', 'en retard'))} · ${esc(euro(r.gap))} ${esc(tr('to buy', 'à renforcer'))}` : `${esc(pct(Math.abs(r.gapPts)))} ${esc(tr('overweight', 'en trop'))} · ${esc(euro(-r.gap))} ${esc(tr('to trim', 'à alléger'))}`}</span>`);
  if (breach) chips.push(`<span class="chip neg">${esc(tr('out of band', 'hors de la fourchette'))}</span>`);
  box.innerHTML = `<div class="d-big">${esc(pct(r.pct))}</div><div class="chips">${chips.join('')}</div>`;
  for (const el of $$('#pos-drawer [data-bound], #pos-drawer [data-target-meta]')) el.disabled = r.targetPct === null;
}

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
    ${isScpiLine(p) ? priceChangesHtml(p) : ''}
    ${isCash(p) ? pendingBlock(p, i) : ''}
    ${savingsBlock(p, i)}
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
    if (gain) {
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
  const shown = ps.filter(matchesFilter);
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
  $('#positions-sub').textContent = `${ps.length} ${tr(ps.length > 1 ? 'holdings' : 'holding', ps.length > 1 ? 'lignes' : 'ligne')} · ${euro(tot.total)}${when}`;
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

// ------------------------------------------------------------------ allocation

const NEAR_PTS = 1;
const ALLOC_HEAD = { class: () => tr('Class', 'Classe'), pocket: () => tr('Sleeve', 'Poche'), bond: () => tr('Duration', 'Durée') };
const ALLOC_SUB = { class: () => tr('Asset class · long-term portfolio', 'Classe d’actifs · portefeuille long terme'), pocket: () => tr('Equity sleeve', 'Poche actions'), bond: () => tr('Bond sleeve', 'Poche obligations') };
const allocLogo = (kind, name) => (kind === 'class' ? classLogo(name) : kind === 'bond' ? classLogo(name === 'Fonds euros' ? name : 'Obligations') : pocketLogo(name));
const allocDisplayName = (kind, name) => (kind === 'class' ? labelClass(name) : kind === 'bond' ? labelBondSleeve(name) : name);
const hasBonds = () => state.data.targets.some((x) => (x.kind === 'class' && x.name === 'Obligations' && Number(x.pct) > 0) || x.kind === 'bond') || allocation(state.data.positions, [], 'bond').base > 0;

function allocRows(kind) {
  const a = allocation(state.data.positions, state.data.targets, kind);
  const id = `site-alloc-${kind}`;
  const colorOf = (r, i) => (kind === 'class' ? CLASS_COLOR[r.name] || `--series-${(i % 12) + 1}` : `--series-${(i % 12) + 1}`);
  const max = Math.max(100, ...a.rows.map((r) => Math.max(r.pct, r.targetPct ?? 0)));
  const scale = (v) => `${Math.min(100, (v / max) * 100)}%`;
  const headHtml = `<div class="alloc-row head"><span>${esc(ALLOC_HEAD[kind]())}</span><span class="opt-col">${esc(tr('Actual / target', 'Actuel / cible'))}</span><span class="alloc-num">${esc(tr('Actual', 'Actuel'))}</span><span class="alloc-num">${esc(tr('Target', 'Cible'))}</span><span class="alloc-num opt-col">${esc(tr('Gap', 'Écart'))}</span><span class="opt-col" title="${esc(tr('Visual alert when weight leaves this band', 'Alerte visuelle hors de cette fourchette'))}">${esc(tr('Alert band', 'Alerte si hors de'))}</span><span></span></div>`;
  const rows = a.rows.map((r, i) => {
    const near = r.targetPct !== null && Math.abs(r.gapPts) < NEAR_PTS;
    const over = !near && r.targetPct !== null && r.pct > r.targetPct;
    const breach = a.base > 0 && ((r.max !== null && r.pct > r.max) || (r.min !== null && r.pct < r.min));
    const band = r.min !== null || r.max !== null ? `<div class="band" style="left:${scale(r.min ?? 0)};width:calc(${scale(r.max ?? max)} - ${scale(r.min ?? 0)})"></div>` : '';
    const open = state.allocOpen?.kind === kind && state.allocOpen?.name === r.name;
    const disp = allocDisplayName(kind, r.name);
    const tgtText = r.targetPct === null ? tr('Off-target', 'Hors cible') : `${tr('target', 'cible')} ${pct(r.targetPct, r.targetPct % 1 ? 1 : 0)}`;
    const logo = logoHtml(allocLogo(kind, r.name), disp);
    return {
      label: disp,
      pct: r.pct,
      amount: r.current,
      color: colorOf(r, i),
      badge: logo,
      targetText: tgtText,
      renderRow: ({ sliceAttr, dot }) => `<div class="alloc-row alloc-click ${breach ? 'breach' : ''}${open ? ' open' : ''}"${sliceAttr} data-alloc-open="${kind}|${esc(r.name)}" tabindex="0" role="button" aria-label="${esc(tr('Edit target', 'Modifier la cible'))} ${esc(disp)}">
        <div class="alloc-name"><span class="dot" style="background:${dot}" aria-hidden="true"></span>${logo}<span class="alloc-label">${esc(disp)}${breach ? `<span class="badge-breach">${r.max !== null && r.pct > r.max ? `&gt; ${pct(r.max, 0)}` : `&lt; ${pct(r.min, 0)}`}</span>` : ''}${r.comment ? `<small title="${esc(r.comment)}">${esc(r.comment)}</small>` : ''}</span></div>
        <div class="alloc-bar" title="${esc(tr('Actual', 'Actuel'))} ${pct(r.pct)}${r.targetPct !== null ? ` · ${tr('target', 'cible')} ${pct(r.targetPct)}` : ''}${r.min !== null || r.max !== null ? ` · ${tr('band', 'fourchette')} ${r.min ?? 0}–${r.max ?? 100}%` : ''}">${band}<div class="now ${breach ? 'breach' : near ? 'ok' : over ? 'over' : ''}" style="width:${scale(r.pct)}"></div>${r.targetPct !== null ? `<div class="tgt" style="left:${scale(r.targetPct)}"></div>` : ''}</div>
        <div class="alloc-num ${near && !breach ? 'pos' : ''}">${pct(r.pct)}<small>${euro(r.current)}</small></div>
        <div class="alloc-num alloc-target">${r.targetPct === null ? '<span class="muted">—</span>' : pct(r.targetPct, r.targetPct % 1 ? 1 : 0)}</div>
        <div class="alloc-num opt-col ${r.gap === null ? '' : near ? 'gap-ok' : r.gap >= 0 ? 'gap-under' : 'gap-over'}">${r.gap === null ? '—' : `${near ? '✓ ' : ''}${signedEuro(r.gap)}`}<small>${r.gapPts === null ? '' : `${r.gapPts > 0 ? '+' : ''}${r.gapPts.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} pt`}</small></div>
        <div class="opt-col bounds-ro">${r.min !== null || r.max !== null ? `${r.min ?? 0} – ${r.max ?? 100}%` : '<span class="muted">—</span>'}</div>
        <span class="row-chev" aria-hidden="true">›</span>
      </div>`,
    };
  });
  return { html: allocDonutHtml({ id, ariaLabel: `${ALLOC_SUB[kind]()}: ${t('repartition')}`, rows, fmt: { euro, pct }, layout: 'split', headHtml, listClass: 'alloc-list' }), a, id };
}

function renderAllocation() {
  const bonds = hasBonds();
  $('#bond-card').hidden = !bonds;
  for (const kind of ['class', 'pocket', 'bond']) {
    destroy(`alloc-${kind}`);
    if (kind === 'bond' && !bonds) continue;
    const { html, a, id } = allocRows(kind);
    $(`#alloc-${kind}`).innerHTML = html;
    const chart = drawAllocDonut(id);
    if (chart) state.charts[`alloc-${kind}`] = chart;
    const sumEl = $(`#${kind}-sum`);
    const ok = Math.abs(a.targetSum - 100) < 0.01;
    sumEl.className = `target-sum ${ok ? 'ok' : 'warn'}`;
    sumEl.textContent = ok
      ? `${tr('Target', 'Cible')}: 100% · ${tr('base', 'base')} ${euro(a.base)}`
      : `${tr('Target', 'Cible')}: ${pct(a.targetSum)} (${tr('adjust to 100%', 'à ramener à 100 %')})`;
  }
  const used = new Set(state.data.targets.filter((x) => x.kind === 'class').map((x) => x.name));
  $('#class-add').innerHTML = `<option value="">${esc(tr('+ Add asset class to target…', '+ Ajouter une classe à la cible…'))}</option>${ASSET_CLASSES.filter((c) => !used.has(c)).map((c) => `<option value="${esc(c)}">${esc(labelClass(c))}</option>`).join('')}`;
  const usedBond = new Set(state.data.targets.filter((x) => x.kind === 'bond').map((x) => x.name));
  const freeBond = BOND_SLEEVES.filter((c) => !usedBond.has(c));
  $('#bond-add').hidden = !freeBond.length;
  $('#bond-add').innerHTML = `<option value="">${esc(tr('+ Add to target…', '+ Ajouter à la cible…'))}</option>${freeBond.map((c) => `<option value="${esc(c)}">${esc(labelBondSleeve(c))}</option>`).join('')}`;
  renderContribution();
}

function contribSettings() {
  const st = state.data.settings;
  st.contribution = { envelope: '', mode: 'split', ...(st.contribution || {}) };
  return st.contribution;
}

function renderContribution() {
  const c = contribSettings();
  const level = document.querySelector('input[name="contrib-level"]:checked').value;
  const amountEl = $('#contrib-amount');
  if (document.activeElement !== amountEl && Number(c.amount) > 0) amountEl.value = c.amount;
  const amount = Number(amountEl.value);
  const envelopes = [...new Set(state.data.positions.filter((p) => isLongTerm(p) && p.envelope).map((p) => p.envelope))].sort((a, b) => a.localeCompare(b, 'fr'));
  if (c.envelope && !envelopes.includes(c.envelope)) envelopes.push(c.envelope);
  $('#contrib-envelope').innerHTML = `<option value="">${tr('All', 'Toutes')}</option>${envelopes.map((e) => `<option${e === c.envelope ? ' selected' : ''}>${esc(e)}</option>`).join('')}`;
  for (const r of document.querySelectorAll('input[name="contrib-mode"]')) r.checked = r.value === (c.mode === 'single' ? 'single' : 'split');
  const opts = { amount, level, envelope: c.envelope, mode: c.mode };
  const split = level === 'support' ? contributionBySupport(state.data.positions, state.data.targets, opts) : contributionPlan(state.data.positions, state.data.targets, opts);
  $('#contrib-result').innerHTML = split.length
    ? split
        .map((s) => `<li class="order"><span class="order-badge buy">${tr('Buy', 'Acheter')}</span><span class="order-main"><span class="order-label">${esc(s.name)}${s.assetClass && s.assetClass !== s.name ? ` <span class="tag">${esc(labelClass(s.assetClass))}</span>` : ''}</span><span class="order-sub">${s.lines.length ? `${esc(s.lines.join(', '))}${c.envelope ? ` · ${esc(c.envelope)}` : ''} · ` : ''}${pct((s.amount / amount) * 100)} ${tr('of the contribution', 'du versement')}</span></span><span></span><span class="order-amount buy">${euro(s.amount)}</span></li>`)
        .join('')
    : `<li class="order-empty muted">${c.envelope ? esc(tr(`No target line in “${c.envelope}”.`, `Aucune ligne de la cible dans « ${c.envelope} ».`)) : esc(tr('Enter an amount and a target.', 'Saisissez un montant et une cible.'))}</li>`;
}

// ------------------------------------------------------------------ tâches

// ------------------------------------------------------------------ objectifs

const GOAL_FIELDS = [
  ['target', tr('Target amount (€)', 'Montant cible (€)'), 'number'],
  ['due', tr('Due date', 'Échéance'), 'month'],
  ['initial', tr('Starting capital (€)', 'Capital de départ (€)'), 'number'],
  ['monthly', tr('Monthly contribution (€)', 'Apport mensuel (€)'), 'number'],
  ['start', tr('Start', 'Début'), 'month'],
];
const goalReturns = () => state.data.settings.projection.returns || {};
const newGoalKey = () => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const months = (n) => (n >= 24
  ? tr(`${Math.floor(n / 12)} years${n % 12 ? ` ${n % 12} mo` : ''}`, `${Math.floor(n / 12)} ans${n % 12 ? ` ${n % 12} mois` : ''}`)
  : tr(`${n} months`, `${n} mois`));
const rateText = (r) => (r === null ? '—' : r === Infinity ? tr('Out of reach', 'Inatteignable') : r === -Infinity || r <= 0 ? tr('None', 'Aucun') : `${pct(r)} ${tr('/ yr', '/ an')}`);
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

/**
 * Liste à cocher des positions existantes, groupées par enveloppe, pour les
 * rattacher à un objectif. checked(p) : ligne cochée ; ownKey : objectif édité
 * (null à la création). Une ligne déjà rattachée à un autre objectif le dit :
 * la cocher la déplace.
 */
function goalPickerHtml(checked, ownKey, attrs) {
  const goals = state.data.goals || [];
  const nameOf = (k) => goals.find((g) => g.key === k)?.name || tr('another goal', 'un autre objectif');
  const groups = new Map();
  state.data.positions.forEach((p, i) => {
    if (!p.label?.trim()) return;
    const env = p.envelope || tr('No account', 'Sans enveloppe');
    if (!groups.has(env)) groups.set(env, []);
    groups.get(env).push([p, i]);
  });
  if (!groups.size) return `<p class="muted small">${tr('No position entered yet.', 'Aucune position saisie pour l’instant.')}</p>`;
  return [...groups]
    .map(([env, rows]) => `<fieldset class="goal-pick-group"><legend>${esc(env)}</legend>${rows
      .map(([p, i]) => {
        const other = p.goal && p.goal !== ownKey && goals.some((g) => g.key === p.goal);
        return `<label class="goal-pick-row"><input type="checkbox" ${attrs(i)} ${checked(p) ? 'checked' : ''}>
          <span class="goal-pick-label">${esc(p.label)}${other ? `<span class="muted small"> · ${esc(tr(`already on “${nameOf(p.goal)}”`, `déjà sur « ${nameOf(p.goal)} »`))}</span>` : ''}</span>
          <span class="muted small goal-pick-class">${esc(p.assetClass ? labelClass(p.assetClass) : '')}</span><span class="num">${euro(positionValue(p))}</span></label>`;
      })
      .join('')}</fieldset>`)
    .join('');
}

// Positions cochées dans le formulaire de création.
const newGoalPicked = () => $$('[data-new-goal-pos]:checked').map((el) => state.data.positions[el.dataset.newGoalPos]).filter(Boolean);

function renderGoalFormPicker() {
  const keep = new Set(newGoalPicked());
  $('#goal-pick-list').innerHTML = goalPickerHtml((p) => keep.has(p), null, (i) => `data-new-goal-pos="${i}"`);
  updateGoalFormPickSummary();
}

function updateGoalFormPickSummary() {
  const picked = newGoalPicked();
  const value = picked.reduce((s, p) => s + positionValue(p), 0);
  $('#goal-pick-summary').textContent = picked.length ? `(${plural(picked.length, 'position')} · ${euro(value)})` : tr('(none)', '(aucune)');
}

function goalStatuses() {
  return goalsOverview(state.data.goals || [], state.data.positions, goalReturns(), TODAY);
}

function renderGoalsCount() {
  const late = state.data.goals?.length ? goalStatuses().filter((g) => g.level === 'bad').length : 0;
  $('#goals-count').textContent = late ? String(late) : '';
  $('#goals-count').title = late ? tr(`${late} goal${late > 1 ? 's' : ''} behind`, `${late} objectif${late > 1 ? 's' : ''} en retard`) : '';
}

function renderGoalPreview() {
  const target = numOrNull($('#goal-target').value);
  const due = $('#goal-due').value;
  if (!target || !isMonth(due)) return ($('#goal-preview').innerHTML = '');
  const n = monthsBetween(TODAY, due);
  const picked = newGoalPicked().reduce((s, p) => s + positionValue(p), 0);
  const cash = numOrNull($('#goal-initial').value) ?? 0;
  const req = requiredReturn(picked + cash, numOrNull($('#goal-monthly').value) ?? 0, target, n);
  const d = describeRequired(req, goalReturns(), n);
  const base = picked ? tr(` Start: ${euro(picked)} of positions${cash ? ` + ${euro(cash)} contribution` : ''}.`, ` Départ : ${euro(picked)} de positions${cash ? ` + ${euro(cash)} d’apport` : ''}.`) : '';
  $('#goal-preview').innerHTML = adviceCard({
    level: d.level,
    title: n > 0 ? tr(`Required return: ${rateText(req)} over ${months(n)}`, `Rendement nécessaire : ${rateText(req)} sur ${months(n)}`) : tr('Due date passed', 'Échéance passée'),
    text: n > 0 ? d.text + base : tr('Pick a due date after this month.', 'Choisissez une échéance après ce mois-ci.'),
  });
}

function goalResultHtml(g) {
  const ret = goalReturns();
  const kpis = [
    [tr('Current value', 'Valeur actuelle'), euro(g.current), g.linked.length ? tr(`${g.linked.length} linked position${g.linked.length > 1 ? 's' : ''}`, `${g.linked.length} position${g.linked.length > 1 ? 's' : ''} rattachée${g.linked.length > 1 ? 's' : ''}`) : tr('No linked position', 'Aucune position rattachée')],
    [tr('Required return', 'Rendement nécessaire'), rateText(g.requiredNow), g.monthsLeft ? tr(`by ${monthLabel(g.due)} (${months(g.monthsLeft)}), with ${euro(g.monthly)} / month`, `d’ici ${monthLabel(g.due)} (${months(g.monthsLeft)}), avec ${euro(g.monthly)} / mois`) : g.due ? tr('Due date reached', 'Échéance atteinte') : tr('Due date to fill in', 'Échéance à renseigner')],
    [tr('Expected return', 'Rendement attendu'), g.expected === null ? '—' : `${pct(g.expected)} ${tr('/ yr', '/ an')}`, g.byClass.length ? g.byClass.map((c) => `${labelClass(c.name)} ${pct(c.share, 0)}`).join(' · ') : tr('Based on linked positions', 'Selon les positions rattachées')],
    [`Projection · ${g.due ? monthLabel(g.due) : '—'}`, g.projection === null ? '—' : euro(g.projection), g.projection === null ? '' : `${g.projection >= g.target ? tr('target exceeded by', 'cible dépassée de') : tr('short by', 'manque')} ${euro(Math.abs(g.projection - g.target))}`, g.projection === null ? '' : g.projection >= g.target ? 'pos' : 'neg'],
  ];
  const d = describeRequired(g.requiredNow, ret, g.monthsLeft);
  const startReq = g.requiredAtStart;
  const lines = g.linked.length
    ? `<div class="table-wrap goal-lines"><table><thead><tr><th>Position</th><th>${tr('Account', 'Enveloppe')}</th><th>${tr('Class', 'Classe')}</th><th class="num">${tr('Value', 'Valeur')}</th></tr></thead><tbody>${g.linked
        .map((p) => `<tr><td>${esc(p.label)}</td><td>${esc(p.envelope || '')}</td><td>${esc(labelClass(p.assetClass))}</td><td class="num">${euro(positionValue(p))}</td></tr>`)
        .join('')}</tbody></table></div>`
    : `<p class="muted small">${esc(tr('No linked position: pick below the lines that fund this goal. Meanwhile, the calculation starts from the initial contribution.', 'Aucune position rattachée : choisissez ci-dessous les lignes qui financent cet objectif. En attendant, le calcul part de l’apport initial.'))}</p>`;
  return `<div class="goal-progress"><div class="track"><div class="fill ${g.progress >= 100 ? 'ok' : ''}" style="width:${g.progress.toFixed(1)}%"></div></div>
      <div class="legend"><span>${euro(g.current)} ${tr('of', 'sur')} ${euro(g.target)}</span><span>${pct(g.progress, 0)}</span></div></div>
    <div class="kpis compact-kpis">${kpis
      .map(([label, value, sub, cls = '']) => `<div class="kpi"><div class="label">${esc(label)}</div><div class="value ${cls}">${esc(value)}</div><div class="sub" title="${esc(sub)}">${esc(sub)}</div></div>`)
      .join('')}</div>
    ${g.requiredNow !== null && g.monthsLeft > 0 && g.current < g.target ? adviceCard({ level: d.level, title: `${tr('Needed:', 'Il faut :')} ${rateText(g.requiredNow)}`, text: d.text }) : ''}
    ${g.notes.map((t) => adviceCard({ level: g.level === 'bad' ? 'bad' : 'warn', title: tr('To watch', 'À surveiller'), text: t })).join('')}
    ${goalAllocHtml(g)}
    ${startReq !== null && startReq !== undefined && g.totalMonths > 0 ? `<p class="muted small">${tr(`At the start (${monthLabel(g.start)}), with ${euro(g.initial)} then ${euro(g.monthly)} per month, required return: ${rateText(startReq)}.`, `Au départ (${monthLabel(g.start)}), avec ${euro(g.initial)} puis ${euro(g.monthly)} par mois, rendement nécessaire : ${rateText(startReq)}.`)}</p>` : ''}
    ${lines}`;
}

/**
 * Allocation d'un objectif, comme l'onglet Allocation : part actuelle des
 * positions rattachées par classe, cible choisie et allocation conseillée
 * (rendement nécessaire, horizon, apports).
 */
function goalAllocHtml(st) {
  const goal = (state.data.goals || []).find((x) => x.key === st.key) || {};
  const a = goalAllocation(goal, state.data.positions);
  const adv = goalAllocationAdvice(st, goalReturns());
  const advPct = new Map(adv.mix.map((m) => [m.name, m.pct]));
  const names = [...new Set([...a.rows.map((r) => r.name), ...adv.mix.map((m) => m.name)])];
  const rowOf = (n) => a.rows.find((r) => r.name === n) || { name: n, current: 0, pct: 0, targetPct: null, gap: null };
  const max = 100;
  const scale = (v) => `${Math.min(100, (v / max) * 100)}%`;
  const hasTarget = a.rows.some((r) => r.targetPct !== null);
  const sumOk = !hasTarget || Math.abs(a.targetSum - 100) < 0.01;
  const rows = names
    .map((n) => {
      const r = rowOf(n);
      const tgt = r.targetPct;
      const near = tgt !== null && Math.abs(tgt - r.pct) < NEAR_PTS;
      return `<div class="galloc-row">
        <div class="alloc-name">${logoHtml(classLogo(n), n)}<span class="alloc-label">${esc(labelClass(n))}</span></div>
        <div class="alloc-bar" title="${tr('Current', 'Actuel')} ${pct(r.pct)}${tgt !== null ? ` · ${tr('target', 'cible')} ${pct(tgt)}` : ''}"><div class="now ${near ? 'ok' : tgt !== null && r.pct > tgt ? 'over' : ''}" style="width:${scale(r.pct)}"></div>${tgt !== null ? `<div class="tgt" style="left:${scale(tgt)}"></div>` : ''}</div>
        <div class="alloc-num">${pct(r.pct, 0)}<small>${euro(r.current)}</small></div>
        <label class="alloc-num"><span class="pct-input"><input type="number" min="0" max="100" step="5" value="${tgt ?? ''}" placeholder="—" data-goal-alloc="${esc(st.key)}" data-gclass="${esc(n)}" aria-label="${tr('Target', 'Cible')} ${esc(labelClass(n))} (%)"><span>%</span></span></label>
        <div class="alloc-num muted">${advPct.has(n) ? pct(advPct.get(n), 0) : '—'}</div>
      </div>`;
    })
    .join('');
  const monthlyTip = adv.monthlyNeeded !== null && adv.monthlyNeeded > st.monthly + 0.5
    ? tr(` With this mix (${pct(adv.expected)} expected), you would need to invest about ${euro(Math.ceil(adv.monthlyNeeded))} per month.`, ` Avec ce dosage (${pct(adv.expected)} attendus), il faudrait verser environ ${euro(Math.ceil(adv.monthlyNeeded))} par mois.`)
    : '';
  const same = adv.mix.length && adv.mix.every((m) => Number(goal.alloc?.[m.name]) === m.pct) && Object.keys(goal.alloc || {}).every((k) => advPct.has(k) || !Number(goal.alloc[k]));
  return `<div class="goal-alloc">
      <div class="card-head"><h3>${tr('Goal allocation', 'Allocation de l’objectif')}</h3>${hasTarget ? `<span class="target-sum ${sumOk ? 'ok' : 'warn'}">${sumOk ? `${tr('Target', 'Cible')} : 100 % · ${euro(a.base)}` : tr(`Target: ${pct(a.targetSum)} (bring back to 100%)`, `Cible : ${pct(a.targetSum)} (à ramener à 100 %)`)}</span>` : ''}</div>
      <div class="galloc-row head"><span>${tr('Class', 'Classe')}</span><span>${tr('Current / target', 'Actuel / cible')}</span><span class="alloc-num">${tr('Current', 'Actuel')}</span><span class="alloc-num">${tr('Target', 'Cible')}</span><span class="alloc-num">${tr('Advice', 'Conseil')}</span></div>
      ${rows}
      ${adviceCard({ level: adv.level, title: `${tr('Advice:', 'Conseil :')} ${adv.mix.map((m) => `${labelClass(m.name)} ${pct(m.pct, 0)}`).join(' · ')}`, text: adv.text + monthlyTip })}
      ${same ? '' : `<button type="button" class="btn-secondary" data-goal-apply="${esc(st.key)}">${tr('Use the advice as target', 'Prendre le conseil comme cible')}</button>`}
    </div>`;
}

function pickSummary(key) {
  const linked = state.data.positions.filter((p) => p.goal === key);
  return linked.length ? `${plural(linked.length, 'position')} · ${euro(linked.reduce((s, p) => s + positionValue(p), 0))}` : tr('none', 'aucune');
}

function renderGoals() {
  renderGoalFormPicker();
  renderGoalPreview();
  const goals = state.data.goals || [];
  // Les listes de positions ouvertes le restent quand la page se redessine.
  const openPicks = new Set($$('[data-goal-pick][open]').map((el) => el.dataset.goalPick));
  const byKey = new Map(goalStatuses().map((g) => [g.key, g]));
  // Affichage par échéance (l'ordre enregistré reste celui de création).
  const order = goals.map((g, i) => [g, i]).sort(([a], [b]) => (a.due || '9999-12').localeCompare(b.due || '9999-12'));
  $('#goals-list').innerHTML =
    order
      .map(([g, i]) => `<div class="card goal-card">
        <div class="goal-head">
          <input class="goal-name" data-goal="${i}" data-gfield="name" value="${esc(g.name)}" aria-label="${esc(tr('Goal name', 'Nom de l’objectif'))}">
          <span class="goal-verdict ${byKey.get(g.key).level}" data-goal-verdict="${i}">${esc(byKey.get(g.key).verdict)}</span>
          <button type="button" class="icon-btn" data-goal-del="${i}" aria-label="${esc(tr(`Delete goal ${g.name}`, `Supprimer l’objectif ${g.name}`))}">✕</button>
        </div>
        <div class="param-grid">${GOAL_FIELDS.map(([k, label, type]) => `<label>${label} <input type="${type}" ${type === 'number' ? 'class="money" step="any" min="0"' : ''} data-goal="${i}" data-gfield="${k}" value="${esc(g[k] ?? '')}"></label>`).join('')}</div>
        <div data-goal-result="${i}">${goalResultHtml(byKey.get(g.key))}</div>
        <details class="goal-pick" data-goal-pick="${esc(g.key)}" ${openPicks.has(g.key) ? 'open' : ''}>
          <summary>${tr('Choose linked positions', 'Choisir les positions rattachées')} <span class="muted">(${pickSummary(g.key)})</span></summary>
          <div class="goal-pick-list">${goalPickerHtml((p) => p.goal === g.key, g.key, (j) => `data-goal-link="${j}" data-goal-key="${esc(g.key)}"`)}</div>
        </details>
      </div>`)
      .join('') || `<div class="card"><p class="muted">${tr('No goal yet.', 'Aucun objectif pour l’instant.')}</p></div>`;
}

function refreshGoalResult(i) {
  const g = state.data.goals[i];
  const st = goalStatuses().find((x) => x.key === g.key);
  const el = $(`[data-goal-result="${i}"]`);
  if (el && st) el.innerHTML = goalResultHtml(st);
  const badge = $(`[data-goal-verdict="${i}"]`);
  if (badge && st) {
    badge.className = `goal-verdict ${st.level}`;
    badge.textContent = st.verdict;
  }
  renderGoalsCount();
}

function todoItem(t, i, mini = false) {
  const late = t.due && !t.done && t.due < isoDay();
  const upcoming = isUpcoming(t, isoDay());
  const yearly = t.repeat === 'yearly' ? `<span class="todo-repeat-badge" title="${esc(tr('Comes back every year: ticking it creates next year’s one', 'Revient chaque année : la cocher crée celle de l’an prochain'))}">↻ ${esc(tr('yearly', 'chaque année'))}</span>` : '';
  const prompt = t.kind === 'tax-ifu' && !t.done && !mini ? ` <button type="button" class="link-btn todo-prompt" data-todo-prompt="${i}">${esc(tr('Copy the AI prompt', 'Copier la consigne pour l’IA'))}</button>` : '';
  return `<li class="todo ${t.done ? 'done' : ''} ${upcoming ? 'upcoming' : ''}">
    <input type="checkbox" ${t.done ? 'checked' : ''} data-todo-done="${i}" aria-label="${tr('Done', 'Fait')}">
    <input class="todo-text" value="${esc(t.text)}" data-todo-text="${i}" aria-label="${tr('Task', 'Tâche')}" ${mini ? 'readonly' : ''}>
    ${mini ? `<span class="todo-amount">${t.amount ? euro(t.amount) : ''}</span>` : `
    <span class="todo-amount">${t.amount ? euro(t.amount) : ''}</span>
    <span class="todo-due ${late ? 'late' : ''}">${t.done && t.doneAt && t.repeat === 'yearly' ? `${tr('Done on', 'Fait le')} ${new Date(t.doneAt).toLocaleDateString(locale())}` : t.due ? `${late ? tr('Late · ', 'En retard · ') : ''}${new Date(t.due).toLocaleDateString(locale())}` : t.done && t.doneAt ? `${tr('Done on', 'Fait le')} ${new Date(t.doneAt).toLocaleDateString(locale())}` : ''}${yearly}${prompt}</span>
    <span class="todo-tools">
      <button type="button" class="icon-btn" data-todo-move="${i}|-1" aria-label="${tr('Move up', 'Monter')}">↑</button>
      <button type="button" class="icon-btn" data-todo-move="${i}|1" aria-label="${tr('Move down', 'Descendre')}">↓</button>
      <button type="button" class="icon-btn" data-todo-del="${i}" aria-label="${tr('Delete', 'Supprimer')}">✕</button>
    </span>`}
  </li>`;
}

let todoMsgTimer = null;
/** Message court sous la liste des tâches (prochaine occurrence, consigne copiée). */
function todoMsg(text) {
  const el = $('#todo-msg');
  if (!el) return;
  el.textContent = text;
  clearTimeout(todoMsgTimer);
  todoMsgTimer = setTimeout(() => { el.textContent = ''; }, 6000);
}

function renderTodos() {
  const filter = document.querySelector('input[name="todo-filter"]:checked').value;
  const todos = state.data.todos;
  const items = todos.map((t, i) => [t, i]).filter(([t]) => filter === 'all' || (filter === 'done' ? t.done : !t.done));
  $('#todo-list').innerHTML = items.length ? items.map(([t, i]) => todoItem(t, i)).join('') : `<li class="todo-empty">${filter === 'done' ? tr('No completed task.', 'Aucune tâche terminée.') : tr('No open task.', 'Aucune tâche en cours.')}</li>`;
  const open = activeTodos(todos, isoDay());
  const later = todos.filter((t) => isUpcoming(t, isoDay())).length;
  const amount = open.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const doneCount = todos.filter((t) => t.done).length;
  $('#todo-summary').textContent = tr(
    `${open.length} open${amount ? ` · ${euro(amount)} of transactions` : ''}${later ? ` · ${later} yearly later on` : ''} · ${doneCount} completed`,
    `${open.length} en cours${amount ? ` · ${euro(amount)} de mouvements` : ''}${later ? ` · ${later} annuelle${later > 1 ? 's' : ''} plus tard` : ''} · ${doneCount} terminée${doneCount > 1 ? 's' : ''}`,
  );
  $('#todo-tax').hidden = hasTaxReminder(todos);
}

// ------------------------------------------------------------------ conseils

const adviceCard = (a) => `<div class="advice-card ${a.level}"><strong>${esc(maskText(a.title))}</strong><p>${esc(maskText(a.text))}</p></div>`;

function renderConseils() {
  alertsUi.renderCard();
  const advice = adviceFor({ ...state.data, today: TODAY });
  $('#advice-auto').innerHTML = advice.length ? advice.map(adviceCard).join('') : adviceCard({ level: 'ok', title: tr('All aligned', 'Tout est aligné'), text: tr('No notable gap with the target.', 'Aucun écart notable à la cible.') });
  $('#notes').innerHTML = state.data.notes
    .map(
      (n, i) => `<div class="note">
      <div class="note-head"><input value="${esc(n.title || '')}" placeholder="${tr('Title', 'Titre')}" data-note="${i}" data-field="title" aria-label="${tr('Title', 'Titre')}">
        <button type="button" class="icon-btn" data-note-del="${i}" aria-label="${tr('Delete', 'Supprimer')}">✕</button></div>
      <textarea rows="3" data-note="${i}" data-field="body" placeholder="${tr('Rule, reminder, advice…', 'Règle, rappel, conseil…')}" aria-label="${tr('Text', 'Texte')}">${esc(n.body || '')}</textarea></div>`,
    )
    .join('') || `<p class="muted">${tr('No saved note.', 'Aucun conseil enregistré.')}</p>`;
}

// ------------------------------------------------------------------ projection

function getSetting(path) {
  return path.split('.').reduce((o, k) => o?.[k], state.data.settings);
}
function setSetting(path, value) {
  const keys = path.split('.');
  let o = state.data.settings;
  for (const k of keys.slice(0, -1)) o = o[k] ||= {};
  o[keys.at(-1)] = value;
}

function renderProjection() {
  const d = state.data;
  for (const el of $$('#tab-projection [data-setting]')) el.value = getSetting(el.dataset.setting) ?? '';
  const steps = d.settings.projection.contributions?.length ? d.settings.projection.contributions : [{ until: null, monthly: 0 }];
  $('#contrib-steps').innerHTML = steps
    .map(
      (s, i) => `<div class="step-row">
      <label>${tr('Monthly contribution (€)', 'Apport mensuel (€)')} <input type="number" step="any" value="${s.monthly ?? ''}" data-step="${i}" data-field="monthly"></label>
      <label>${i === steps.length - 1 ? tr('Until (empty = no end)', 'Jusqu’à (vide = sans fin)') : tr('Until', 'Jusqu’à')} <input type="month" value="${s.until || ''}" data-step="${i}" data-field="until"></label>
      ${steps.length > 1 ? `<button type="button" class="icon-btn" data-step-del="${i}" aria-label="${tr('Delete step', 'Supprimer le palier')}">✕</button>` : ''}</div>`,
    )
    .join('');
  const returns = d.settings.projection.returns || {};
  const used = new Set(d.targets.filter((t) => t.kind === 'class').map((t) => t.name));
  $('#returns-grid').innerHTML = ASSET_CLASSES.filter((c) => used.has(c) || c === 'Actions')
    .map((c) => `<label>${esc(labelClass(c))} (${tr('%/yr', '%/an')}) <input type="number" step="0.1" value="${returns[c] ?? ''}" data-setting="projection.returns.${c}"></label>`)
    .join('');
  renderMonteCarloParams();
  renderProjectionNumbers();
}

function renderProjectionNumbers() {
  const d = state.data;
  const c = curve();
  const st = status(c, goalMonth());
  $('#weighted-return').textContent = tr(`· target-weighted: ${pct(weightedReturn(d.settings, d.targets), 2)} per year`, `· pondéré par la cible : ${pct(weightedReturn(d.settings, d.targets), 2)} par an`);
  const goalLbl = d.settings.projection.goalLabel || monthLabel(goalMonth());
  const kpis = [
    [tr('Expected return', 'Rendement attendu'), pct(c.annualReturn, 2), tr('Weighted by the class target', 'Pondéré par la cible par classe')],
    [tr('Curve at last snapshot', 'Courbe au dernier relevé'), st ? euro(st.theoretical) : '—', st ? `${tr('Actual', 'Réel')} ${monthLabel(st.lastMonth)} : ${euro(st.lastReal)}` : ''],
    [`${tr('Curve', 'Courbe')} · ${goalLbl}`, st ? euro(st.goalTheoretical) : '—', `${tr('Goal', 'Objectif')} ${monthLabel(goalMonth())}`],
    [`Projection · ${goalLbl}`, st?.goalProjection ? euro(st.goalProjection) : '—', tr('From the last snapshot', 'Depuis le dernier relevé')],
  ];
  $('#projection-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`).join('');
  const review = yearlyReview(c);
  $('#yearly-table').innerHTML = `<thead><tr><th>${tr('Year', 'Année')}</th><th class="num">${tr('Start', 'Début')}</th><th class="num">${tr('End', 'Fin')}</th><th class="num">${tr('Actual progress', 'Progression réelle')}</th><th class="num">${tr('Expected', 'Attendue')}</th><th class="num">${tr('Gap', 'Écart')}</th><th>Verdict</th></tr></thead><tbody>${
    review
      .map(
        (r) => `<tr><td>${esc(r.label)}</td><td class="num">${euro(r.start)}</td><td class="num">${euro(r.end)} <span class="tag">${monthLabel(r.endMonth)}</span></td>
        <td class="num">${signedEuro(r.progress)}</td><td class="num">${signedEuro(r.expected)}</td>
        <td class="num ${r.gap >= 0 ? 'pos' : 'neg'}">${signedEuro(r.gap)} <span class="tag">${signedPct(r.gapPct)}</span></td>
        <td><span class="status ${r.gap >= 0 ? 'ok' : 'ko'}">${esc(r.verdict)}</span></td></tr>`,
      )
      .join('') || `<tr><td colspan="7" class="muted">${esc(tr('At least one year-end snapshot after the curve start is needed.', 'Il faut au moins un relevé de fin d’année après le départ de la courbe.'))}</td></tr>`
  }</tbody>`;
  scheduleMonteCarlo();
}

// ------------------------------------------------------------------ Monte-Carlo

const MC_CLASSES = ASSET_CLASSES;

/** Capital nécessaire pour la rente (euros d'aujourd'hui) et taux d'impôt retenu. */
function renteNeeds() {
  const d = state.data;
  const tax = renteTax();
  const sim = simulateRente(d.settings.rente, { fiMonth: goalMonth(), today: TODAY, scenarios: [], projectionRows: [], taxRate: tax.rate });
  return { needed: sim.needed, inflation: Number(d.settings.rente.inflation) || 0, tax };
}

// Historiques mensuels en euros, chargés une fois : MSCI World net depuis 12/2000 et,
// pour remonter à 1971, S&P 500 dividendes réinvestis converti en euros (1971-2000).
const histories = { msci: null, sp: null, inflight: null, triedAt: 0 };
const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
function ensureHistories() {
  if (histories.msci || histories.inflight) return;
  if (histories.triedAt && Date.now() - histories.triedAt < 15_000) return;
  histories.triedAt = Date.now();
  histories.inflight = Promise.all([
    getJson('/data/msci-world-eur-net-monthly.json'),
    histories.sp ? Promise.resolve(histories.sp) : getJson('/data/sp500-eur-tr-monthly-1971-2000.json'),
  ]).then(([msci, sp]) => {
    histories.msci = msci;
    histories.sp = sp;
    histories.inflight = null;
    if (msci && state.data && state.tab === 'projection') renderMonteCarlo();
  });
}
ensureHistories();
/** Rendements mensuels de l'historique choisi, ou null s'il n'est pas chargé. */
function equityHistoryFor(start) {
  const { msci, sp } = histories;
  if (!msci) return null;
  const tail = monthlyLogReturns(msci.levels);
  if (String(start) === '2001' || !sp || sp.end !== '2000-12' || msci.start !== '2000-12') return { returns: tail, start: msci.start, end: msci.end, long: false };
  return { returns: [...monthlyLogReturns(sp.levels), ...tail], start: sp.start, end: msci.end, long: true };
}

/** Paramètres de la simulation : calculés pour la cible, modifiables, jamais enregistrés. */
function mcParams() {
  state.mc ||= defaultMonteCarlo(state.data.targets);
  return state.mc;
}

function renderMonteCarloParams() {
  const mc = mcParams();
  const theory = mc.method === 'normale';
  for (const el of $$('input[name="mc-method"]')) el.checked = el.value === (theory ? 'normale' : 'historique');
  $('#mc-period').value = String(mc.historyStart) === '2001' ? '2001' : '1971';
  $('#mc-period').closest('label').hidden = theory;
  $('#mc-params').open = theory || $('#mc-params').open;
  $('#mc-params-help').textContent = theory
    ? tr('Annual volatility of each class (standard deviation of returns, in %) and correlation with equities, editable here. Each class’s return comes from the curve parameters below. These settings are not saved: next time, the page starts again from the values computed for your target.', 'Volatilité annuelle de chaque classe (écart type des rendements, en %) et corrélation avec les actions, modifiables ici. Le rendement de chaque classe est celui des paramètres de la courbe, plus bas. Ces réglages ne sont pas enregistrés : à la prochaine ouverture, la page repart des valeurs calculées pour votre cible.')
    : tr('Equities follow the actual history, with its own volatility. Other classes (REITs, crypto…) keep the volatilities below. These settings are not saved.', 'Les actions suivent l’historique réel, avec sa propre volatilité. Les autres classes (SCPI, crypto…) gardent les volatilités ci-dessous. Ces réglages ne sont pas enregistrés.');
  const used = new Set(state.data.targets.filter((t) => t.kind === 'class' && Number(t.pct) > 0).map((t) => t.name));
  const shown = MC_CLASSES.filter((c) => (used.has(c) || c === 'Actions') && !(c === 'Actions' && !theory));
  $('#mc-grid').innerHTML = `${shown
    .map((c) => `<label>${esc(labelClass(c))} : ${tr('volatility (%/yr)', 'volatilité (%/an)')} <input type="number" step="0.5" min="0" value="${mc.volatility?.[c] ?? ''}" data-mc="volatility.${c}"></label>`)
    .join('')}<label>${tr('Correlation with equities', 'Corrélation avec les actions')} <input type="number" step="0.05" min="-0.5" max="1" value="${mc.correlation ?? 0.4}" data-mc="correlation"></label>
    ${theory ? '' : `<label>${tr('Size of drawn blocks (months)', 'Taille des blocs tirés (mois)')} <input type="number" step="1" min="1" max="60" value="${mc.blockMonths ?? 12}" data-mc="blockMonths"></label>`}`;
  const def = defaultMonteCarlo(state.data.targets);
  $('#mc-pockets').textContent = theory && def.pockets.length
    ? tr(
      `Equities ${pct(def.volatility.Actions, 1)} by default: ${def.pockets.map((p) => `${p.name} ${pct(p.pct, 0)} (${pct(p.vol, 0)})`).join(', ')}, correlated at 0.85 with each other. For comparison, MSCI World alone: about 15%. Crypto ${pct(def.volatility.Crypto, 0)}, REITs/SCPI ${pct(def.volatility.SCPI, 0)}.`,
      `Actions ${pct(def.volatility.Actions, 1)} par défaut : ${def.pockets.map((p) => `${p.name} ${pct(p.pct, 0)} (${pct(p.vol, 0)})`).join(', ')}, corrélées à 0,85 entre elles. Pour comparaison, le MSCI World seul : environ 15 %. Crypto ${pct(def.volatility.Crypto, 0)}, SCPI ${pct(def.volatility.SCPI, 0)}.`,
    )
    : '';
}

let mcTimer = null;
function scheduleMonteCarlo() {
  clearTimeout(mcTimer);
  mcTimer = setTimeout(renderMonteCarlo, 250);
}

let mcRun = 0;
function renderMonteCarlo() {
  ensureHistories();
  chartTheme();
  const d = state.data;
  const goal = goalMonth();
  if (monthIndex(goal) <= monthIndex(TODAY)) {
    $('#mc-kpis').innerHTML = '';
    $('#mc-sub').textContent = tr('· set a goal in the future', '· objectif à renseigner dans le futur');
    mcRun++;
    return destroy('mc');
  }
  const start = totals(d.positions).total;
  const needs = renteNeeds();
  const mc = mcParams();
  const equityHistory = equityHistoryFor(mc.historyStart);
  const token = ++mcRun;
  // Calcul dans un Worker : la page reste fluide ; le graphique précédent reste affiché d'ici là.
  const busy = setTimeout(() => {
    if (token === mcRun) $('#mc-sub').textContent = tr('· computing…', '· calcul en cours…');
  }, 150);
  runMonteCarlo({
    settings: { ...d.settings, monteCarlo: mc }, targets: d.targets, startMonth: TODAY, startCapital: start, endMonth: goal,
    seed: state.mcSeed, threshold: needs.needed, thresholdGrowth: needs.inflation, equityHistory: equityHistory?.returns,
  }).then((raw) => {
    clearTimeout(busy);
    if (raw && token === mcRun) paintMonteCarlo(raw, { d, goal, needs, mc, equityHistory });
  }).catch((err) => {
    clearTimeout(busy);
    if (token === mcRun) $('#mc-sub').textContent = `· ${tr('simulation failed:', 'simulation impossible :')} ${err.message}`;
  });
}

function paintMonteCarlo(raw, { d, goal, needs, mc, equityHistory }) {
  // Tous les montants dans la même unité : euros courants (comme la courbe) ou d'aujourd'hui (comme la rente).
  const today = state.mcUnit === 'aujourdhui';
  const r = today ? toTodayEuros(raw, TODAY) : raw;
  const conv = (month, v) => (today ? r.deflate(month, v) : v);
  const range = equityHistory ? `${monthLabel(equityHistory.start)} ${tr('to', 'à')} ${monthLabel(equityHistory.end)}` : '';
  $('#mc-explain').textContent = r.method === 'historique'
    ? tr(
      `Equities replay the actual market history in euros, dividends reinvested (${range}, ${equityHistory.returns.length} months${equityHistory.long ? ': S&P 500 converted to euros until end 2000, as no public monthly MSCI World exists before, then MSCI World' : ': MSCI World'}): each path chains blocks of ${r.blockMonths} consecutive months drawn at random. Crashes (${equityHistory.long ? '1973-1974, 1987, ' : ''}2001-2002, 2008, 2020, 2022), rebounds, and month-to-month links are therefore kept. The series is re-centred on your expected equity return (${pct(Number(d.settings.projection.returns?.Actions) || 0, 1)} per year instead of ${pct(r.historicalReturn, 1)} over the period) without changing its shape: the median path roughly follows the no-randomness curve. REITs/SCPI and crypto follow a log-normal law (volatility and correlation below), without history. Monthly and annual contributions included. The dark band holds half of the paths, the light band 80%.`,
      `Les actions rejouent l'histoire réelle des marchés en euros, dividendes réinvestis (${range}, ${equityHistory.returns.length} mois${equityHistory.long ? ' : S&P 500 converti en euros jusqu’à fin 2000, faute de MSCI World mensuel public avant, puis MSCI World' : ' : MSCI World'}) : chaque trajectoire enchaîne des blocs de ${r.blockMonths} mois consécutifs tirés au hasard. Les krachs (${equityHistory.long ? '1973-1974, 1987, ' : ''}2001-2002, 2008, 2020, 2022), les rebonds et les liens d'un mois sur l'autre sont donc conservés. La série est recentrée sur votre rendement attendu des actions (${pct(Number(d.settings.projection.returns?.Actions) || 0, 1)} par an au lieu de ${pct(r.historicalReturn, 1)} sur la période), sans changer sa forme : la trajectoire médiane suit donc à peu près la courbe sans aléa. Les SCPI et la crypto suivent une loi log-normale (volatilité et corrélation ci-dessous), sans historique. Apports mensuels et annuels inclus. La zone foncée contient la moitié des trajectoires, la zone claire 80 %.`,
    )
    : tr(
      `Your assumptions: each class’s return (curve parameters) and a volatility matched to your allocation (equities ${pct(Number(mc.volatility.Actions) || 0, 1)} with Nasdaq and leverage, versus about 15% for MSCI World alone), adjustable in “Simulation assumptions”. Log-normal monthly returns, independent from one month to the next: this method underestimates extreme crashes and long downturns. Monthly and annual contributions included. The dark band holds half of the paths, the light band 80%.`,
      `Vos hypothèses : rendement de chaque classe (paramètres de la courbe) et volatilité adaptée à votre allocation (actions ${pct(Number(mc.volatility.Actions) || 0, 1)} avec Nasdaq et levier, contre environ 15 % pour un MSCI World seul), réglables dans « Hypothèses de la simulation ». Rendements mensuels log-normaux, indépendants d’un mois sur l’autre : cette méthode sous-estime les krachs extrêmes et les longues baisses. Apports mensuels et annuels inclus. La zone foncée contient la moitié des trajectoires, la zone claire 80 %.`,
    );
  const goalLbl = d.settings.projection.goalLabel || monthLabel(goal);
  $('#mc-sub').textContent = `· ${r.paths.toLocaleString(locale())} ${tr('paths, volatility', 'trajectoires, volatilité')} ${pct(r.volatility, 1)}${r.method === 'historique' ? ` (${tr('historical', 'historique')})` : ''} · ${today ? tr('today’s euros', 'euros d’aujourd’hui') : tr('nominal euros', 'euros courants')}`;
  $('#mc-explain').textContent += today
    ? tr(` Amounts in today’s euros: each amount is divided by cumulative inflation (${pct(raw.inflation, 1)} per year, retirement setting), including the total contributed and the capital needed.`, ` Montants en euros d’aujourd’hui : chaque montant est divisé par l’inflation cumulée (${pct(raw.inflation, 1)} par an, réglage de la rente), y compris le total versé et le capital nécessaire.`)
    : tr(` Amounts in nominal euros (those of the time, inflation not deducted), like the curve and the total contributed: the capital needed for retirement is therefore indexed on inflation (${pct(raw.inflation, 1)} per year).`, ` Montants en euros courants (ceux de l’époque, inflation non déduite), comme la courbe et le total versé : le capital nécessaire pour la rente est donc indexé sur l’inflation (${pct(raw.inflation, 1)} par an).`);
  for (const el of $$('input[name="mc-unit"]')) el.checked = el.value === state.mcUnit;
  $('#mc-kpis').innerHTML = mcKpis(r, raw, needs, goalLbl, goal).map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`).join('');
  const accent = css('--series-1');
  const pts = (key) => r.rows.map((row) => ({ x: monthTs(row.month), y: row[key] }));
  const c = curve();
  const proj = c.rows.filter((row) => monthIndex(row.month) >= monthIndex(TODAY) && row.projection !== null).map((row) => ({ x: monthTs(row.month), y: conv(row.month, row.projection) }));
  destroy('mc');
  state.charts.mc = new Chart($('#chart-mc'), {
    type: 'line',
    data: {
      datasets: [
        // name : libellé dans l'encart ; short : libellé court de la bande mobile (absent = pas affiché sur mobile).
        { label: MC_P10_LABEL(), name: tr('Cautious (P10)', 'Prudent (P10)'), short: tr('Cautious', 'Prudent'), data: pts('p10'), borderWidth: 0, pointRadius: 0, fill: false, ...hoverPoint(accent), swatch: `${accent}80` },
        { label: tr('80% of cases', '80 % des cas'), name: tr('Favourable (P90)', 'Favorable (P90)'), short: tr('Favourable', 'Favorable'), data: pts('p90'), borderWidth: 0, pointRadius: 0, backgroundColor: `${accent}1f`, fill: 0, ...hoverPoint(accent), swatch: `${accent}80` },
        { label: MC_P25_LABEL(), name: 'P25', data: pts('p25'), borderWidth: 0, pointRadius: 0, fill: false, ...hoverPoint(accent), swatch: `${accent}b0` },
        { label: tr('50% of cases', '50 % des cas'), name: 'P75', data: pts('p75'), borderWidth: 0, pointRadius: 0, backgroundColor: `${accent}40`, fill: 2, ...hoverPoint(accent), swatch: `${accent}b0` },
        { label: tr('Median', 'Médiane'), name: tr('Median', 'Médiane'), short: tr('Median', 'Médiane'), data: pts('p50'), borderColor: accent, borderWidth: 2.2, pointRadius: 0, ...hoverPoint(accent) },
        { label: tr('Projection without randomness', 'Projection sans aléa'), name: tr('Projection without randomness', 'Projection sans aléa'), data: proj, borderColor: css('--series-3'), borderWidth: 1.5, borderDash: [6, 4], pointRadius: 0, ...hoverPoint(css('--series-3')) },
        { label: tr('Total contributed', 'Total versé'), name: tr('Total contributed', 'Total versé'), short: tr('Contributed', 'Versé'), data: pts('contributed'), borderColor: css('--text-3'), borderWidth: 1.2, borderDash: [2, 3], pointRadius: 0, ...hoverPoint(css('--text-3')) },
        ...(r.goal === null ? [] : [{ label: tr('Capital needed (retirement)', 'Capital nécessaire (rente)'), name: tr('Capital needed (retirement)', 'Capital nécessaire (rente)'), short: tr('Retirement', 'Rente'), data: pts('needed'), borderColor: css('--warn-border'), borderWidth: 1.4, borderDash: [8, 4], pointRadius: 0, ...hoverPoint(css('--warn-border')) }]),
      ],
    },
    plugins: [hoverGuidePlugin, mcReadoutPlugin],
    options: {
      maintainAspectRatio: false,
      parsing: false,
      // Sur mobile, l'encart des valeurs occupe une bande au-dessus des courbes au lieu de les recouvrir.
      layout: { padding: { top: evoNarrow() ? MC_STRIP : 0 } },
      interaction: { mode: 'sameX', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 8, filter: (item) => ![MC_P10_LABEL(), MC_P25_LABEL()].includes(item.text) } },
        // Les valeurs survolées s'affichent dans l'encart fixe (mcReadoutPlugin), pas dans une infobulle qui masque les courbes.
        tooltip: { enabled: false },
      },
      scales: {
        x: { type: 'linear', grid: { display: false }, min: monthTs(TODAY), max: monthTs(goal), ticks: { maxTicksLimit: 8, maxRotation: 0, callback: (v) => dateLabel(v) } },
        y: { beginAtZero: true, ticks: { callback: (v) => compact(v) } },
      },
    },
  });
}

const MC_STRIP = 68;
const MC_P10_LABEL = () => tr('10% of cases', '10 % des cas');
const MC_P25_LABEL = () => tr('25% of cases', '25 % des cas');

/** Tuiles du Monte-Carlo : [libellé, valeur, détail], toutes dans l'unité de r (raw : résultat en euros courants). */
function mcKpis(r, raw, needs, goalLbl, goal) {
  const today = r.unit === 'aujourdhui';
  return [
    [`${tr('Median', 'Médiane')} · ${goalLbl}`, compact(r.final.p50), tr('One path in two does better', 'Une trajectoire sur deux fait mieux')],
    [tr('Odds of reaching retirement income', 'Chances d’atteindre la rente'), r.probability === null ? '—' : pct(r.probability * 100, 0), r.goal === null ? tr('Retirement to set up', 'Rente à paramétrer') : tr(`Paths at ${compact(r.goal)} or more`, `Trajectoires à ${compact(r.goal)} ou plus`)],
    [tr('Low scenario (P25)', 'Scénario bas (P25)'), compact(r.final.p25), tr('3 paths in 4 do better', '3 trajectoires sur 4 font mieux')],
    [tr('High scenario (P75)', 'Scénario haut (P75)'), compact(r.final.p75), tr('1 path in 4 does better', '1 trajectoire sur 4 fait mieux')],
    [tr('Cautious scenario (P10)', 'Scénario prudent (P10)'), compact(r.final.p10), tr('9 paths in 10 do better', '9 trajectoires sur 10 font mieux')],
    [tr('Favourable scenario (P90)', 'Scénario favorable (P90)'), compact(r.final.p90), tr('1 path in 10 does better', '1 trajectoire sur 10 fait mieux')],
    [tr('Capital needed (retirement)', 'Capital nécessaire (rente)'), r.goal === null ? '—' : compact(r.goal), r.goal === null ? '' : today ? tr(`i.e. ${compact(raw.goal)} in ${goal.slice(0, 4)} euros`, `Soit ${compact(raw.goal)} en euros de ${goal.slice(0, 4)}`) : tr(`${compact(needs.needed)} today + inflation`, `${compact(needs.needed)} d’aujourd’hui + inflation`)],
    [tr('Below total contributed', 'Sous le total versé'), pct(r.belowContributed * 100, 0), tr(`Paths below ${compact(r.final.contributed)} contributed`, `Trajectoires sous ${compact(r.final.contributed)} versés`)],
  ];
}

// Encart fixe des valeurs du Monte-Carlo, comme celui de « Évolution du patrimoine » :
// à la date survolée, sinon à l'objectif. Valeurs de la plus haute à la plus basse.
const mcReadoutPlugin = {
  id: 'mcReadout',
  afterDraw(chart) {
    const box = $('#mc-readout');
    if (!box) return;
    const sets = chart.data.datasets;
    const active = chart.getActiveElements();
    const hovering = active.length > 0;
    const x = hovering ? sets[active[0].datasetIndex].data[active[0].index].x : sets[4].data.at(-1)?.x ?? null;
    if (x === null) {
      box.hidden = true;
      return;
    }
    const items = sets
      .map((ds) => ({ ds, y: ds.data.find((p) => p.x === x)?.y ?? null }))
      .filter((it) => it.y !== null)
      .sort((u, v) => v.y - u.y);
    const swatch = (ds) => `<span class="ro-swatch${ds.borderDash ? ' dashed' : ''}${ds.swatch ? ' band' : ''}" style="--c:${ds.swatch || ds.borderColor}"></span>`;
    const date = `${hovering ? '' : tr('At goal · ', 'À l’objectif · ')}${dateLabel(x)}`;
    const narrow = evoNarrow();
    box.classList.toggle('strip', narrow);
    box.classList.toggle('mc-strip', narrow);
    if (narrow) {
      const inline = items.filter((it) => it.ds.short).map((it) => `<span class="ro-item">${swatch(it.ds)}${esc(it.ds.short)} <b>${esc(compact(it.y))}</b></span>`).join('');
      box.innerHTML = `<div class="ro-head"><span class="ro-date">${esc(date)}</span></div><div class="ro-items">${inline}</div>`;
      box.hidden = false;
      Object.assign(box.style, { top: '0px', left: '0px', right: '0px' });
      return;
    }
    box.innerHTML = `<div class="ro-date">${esc(date)}</div>${items.map((it) => `<div class="ro-row">${swatch(it.ds)}<span class="ro-label">${esc(it.ds.name)}</span><span class="ro-value">${esc(euro(it.y))}</span></div>`).join('')}`;
    box.hidden = false;
    placeReadout(chart, box, hovering ? chart.scales.x.getPixelForValue(x) : null);
  },
};

// Tactile : un doigt qui glisse lit les valeurs (touch-action: pan-y laisse le défilement vertical) ;
// doigt levé, l'encart revient à l'objectif.
function setupMcTouch() {
  const canvas = $('#chart-mc');
  const release = (e) => {
    const chart = state.charts.mc;
    if (e.pointerType !== 'touch' || !chart) return;
    chart.setActiveElements([]);
    chart.update('none');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
}
setupMcTouch();

// ------------------------------------------------------------------ rente

/**
 * Impôt sur les retraits. Mode « auto » : règles de chaque enveloppe, appliquées à
 * la répartition actuelle du portefeuille et à la part de gains au moment de la rente.
 */
function renteTax() {
  const r = state.data.settings.rente;
  if (r.taxMode === 'manuel') return { mode: 'manuel', rate: Number(r.tax) || 0, lines: [] };
  const mix = state.data.positions.filter((p) => isLongTerm(p)).map((p) => ({ group: taxGroup(p), value: positionValue(p) }));
  const autoShare = gainShareAt(curve(), goalMonth());
  const manual = numOrNull(r.gainShare);
  const gainShare = manual === null ? autoShare : manual / 100;
  const res = withdrawalTax({ mix, gainShare, netYearly: (Number(r.incomeMonthly) || 0) * 12, scpiTax: r.scpiTax ?? 20, avAllowance: r.avAllowance ?? 4600 });
  return { mode: 'auto', ...res, gainShare, autoShare };
}

function renderTax(tax) {
  const card = $('#tax-card');
  card.hidden = tax.mode !== 'auto';
  if (tax.mode !== 'auto') return;
  $('#tax-sub').textContent = `· ${tr('average rate', 'taux moyen')} ${pct(tax.rate, 1)}`;
  const lines = [...tax.lines].sort((a, b) => b.gross - a.gross);
  $('#tax-table').innerHTML = `<thead><tr><th>${tr('Account', 'Enveloppe')}</th><th class="num">${tr('Share', 'Part')}</th><th class="num">${tr('Gross withdrawal / yr', 'Retrait brut / an')}</th><th class="num">${tr('Tax / yr', 'Impôt / an')}</th><th class="num">${tr('Rate', 'Taux')}</th></tr></thead><tbody>${lines
    .map((l) => `<tr><td>${esc(TAX_RULES[l.group]?.label || l.group)}<small>${esc(TAX_RULES[l.group]?.rule || '')}</small></td><td class="num">${pct(l.weight * 100, 0)}</td><td class="num">${euro(l.gross)}</td><td class="num">${euro(l.tax)}</td><td class="num">${pct(l.rate, 1)}</td></tr>`)
    .join('')}</tbody><tfoot><tr><td>Total</td><td></td><td class="num">${euro(tax.gross)}</td><td class="num">${euro(tax.tax)}</td><td class="num">${pct(tax.rate, 1)}</td></tr></tfoot>`;
  const manualShare = numOrNull(state.data.settings.rente.gainShare) !== null;
  $('#tax-note').textContent = tr(
    `Gain share in each withdrawal: ${pct(tax.gainShare * 100, 0)}${manualShare ? ' (entered)' : ' (estimated: 1 − starting capital and contributions ÷ projected capital)'}. Withdrawals split like the current portfolio. Life insurance older than 8 years, deposits under €150,000. PEA older than 5 years.`,
    `Part de gains dans chaque retrait : ${pct(tax.gainShare * 100, 0)}${manualShare ? ' (saisie)' : ' (estimée : 1 − capital de départ et apports ÷ capital projeté)'}. Retraits répartis comme le portefeuille actuel. Assurance-vie de plus de 8 ans, versements sous 150 000 €. PEA de plus de 5 ans.`,
  );
}


const TAX_SLIDER = ['tax', tr('Tax rate on withdrawals', 'Taux d’impôt sur les retraits'), 0, 45, 1, (v) => pct(v, 0), tr('Applied to the whole amount withdrawn.', 'Appliqué à tout le montant retiré.')];
const sliderHtml = (r) => ([k, label, min, max, step, fmt, help]) => `<div class="slider">
      <div class="slider-top"><span>${label}</span><output data-out="${k}">${fmt(Number(r[k]))}</output></div>
      <input type="range" min="${min}" max="${max}" step="${step}" value="${r[k]}" data-rente="${k}" aria-label="${label}">
      ${help ? `<small>${help}</small>` : ''}</div>`;
const RENTE_SLIDERS = [
  ['incomeMonthly', tr('Target monthly net income', 'Revenu net mensuel visé'), 500, 8000, 50, (v) => euro(v), tr('In today’s euros.', 'En euros d’aujourd’hui.')],
  ['withdrawalRate', tr('Withdrawal rate', 'Taux de retrait'), 2, 6, 0.1, (v) => pct(v), tr('The 4% rule holds for 30 years; 3.5% is safer for a long retirement.', 'La règle des 4 % vaut pour 30 ans ; 3,5 % est plus prudent pour une rente longue.')],
  ['inflation', tr('Annual inflation', 'Inflation annuelle'), 0, 5, 0.1, (v) => pct(v), ''],
  ['returnNominal', tr('Return during retirement', 'Rendement pendant la rente'), 0, 10, 0.1, (v) => pct(v), tr('Investments outside the reserve, before inflation.', 'Placements hors réserve, avant inflation.')],
  ['endAge', tr('Simulation end age', 'Âge de fin de simulation'), 70, 105, 1, (v) => tr(`${v} yrs`, `${v} ans`), ''],
  ['reserveYears', tr('Safety reserve', 'Réserve de sécurité'), 0, 5, 0.5, (v) => tr(`${v} yr${v > 1 ? 's' : ''}`, `${String(v).replace('.', ',')} an${v > 1 ? 's' : ''}`), tr('Years of spending kept in euro funds or short-term bonds, topped up every year.', 'Années de dépenses placées en fonds euros ou obligataire court terme, reconstituées chaque année.')],
  ['reserveReturn', tr('Reserve return', 'Rendement de la réserve'), 0, 6, 0.1, (v) => pct(v), tr('Before inflation.', 'Avant inflation.')],
];

function renderRenteSliders() {
  const r = state.data.settings.rente;
  $('#rente-sliders').innerHTML = RENTE_SLIDERS.map(sliderHtml(r)).join('');
  const mode = r.taxMode === 'manuel' ? 'manuel' : 'auto';
  for (const el of $$('input[name="tax-mode"]')) el.checked = el.value === mode;
  $('#tax-auto').hidden = mode !== 'auto';
  $('#tax-manual').innerHTML = mode === 'manuel' ? sliderHtml(r)(TAX_SLIDER) : '';
  for (const el of $$('#tab-rente [data-setting]')) el.value = String(getSetting(el.dataset.setting) ?? '');
  $('#gain-share').value = numOrNull(r.gainShare) ?? '';
}

function renderRente() {
  chartTheme();
  const d = state.data;
  const fi = goalMonth();
  const c = curve();
  const atFi = c.rows.find((r) => r.month === fi);
  const scenarioKey = document.querySelector('input[name="rente-scenario"]:checked').value;
  const scenarios = [
    { key: 'theoretical', label: tr('Expected curve', 'Courbe attendue'), capital: atFi?.theoretical },
    { key: 'projection', label: tr('Projection from the last snapshot', 'Projection depuis le dernier relevé'), capital: atFi?.projection },
  ].filter((s) => Number.isFinite(s.capital));
  const tax = renteTax();
  renderTax(tax);
  if (tax.mode === 'auto') $('#gain-share').placeholder = `Auto : ${Math.round(tax.autoShare * 100)}`;
  const sim = simulateRente(d.settings.rente, { fiMonth: fi, today: TODAY, scenarios, mainKey: scenarioKey, projectionRows: c.rows, taxRate: tax.rate });
  const ageTxt = sim.startAge !== null ? ` · ${tr(`${sim.startAge} yrs`, `${sim.startAge} ans`)}` : '';
  const kpis = [
    [tr('Capital needed', 'Capital nécessaire'), euro(sim.needed), tr(`In today’s euros (${euro(sim.grossYearly)} gross/yr, tax ${pct(tax.rate, 1)})`, `En euros d’aujourd’hui (${euro(sim.grossYearly)} bruts/an, impôt ${pct(tax.rate, 1)})`)],
    [tr(`Same capital in ${fi.slice(0, 4)}`, `Même capital en ${fi.slice(0, 4)}`), euro(sim.neededNominal), `${tr('Retirement on', 'Rente le')} ${monthLabel(fi)}${ageTxt}`],
    [tr('Goal reached', 'Objectif atteint'), sim.reached ? monthLabel(sim.reached.month) : tr('Not before retirement', 'Pas avant la rente'), sim.reached?.age ? tr(`At ${sim.reached.age.toFixed(1)} yrs`, `À ${sim.reached.age.toFixed(1).replace('.', ',')} ans`) : tr('With the projection from actual', 'Avec la projection depuis le réel')],
    [tr('Capital at end of simulation', 'Capital en fin de simulation'), sim.depletedAge !== null ? tr('Depleted', 'Épuisé') : euro(sim.endCapital), sim.depletedAge !== null ? tr(`At ${sim.depletedAge} yrs`, `À ${sim.depletedAge} ans`) : tr(`${Math.round((sim.endRatio ?? 0) * 100)}% of the start, at ${d.settings.rente.endAge} (today’s euros)`, `${Math.round((sim.endRatio ?? 0) * 100)} % du départ, à ${d.settings.rente.endAge} ans (euros d’aujourd’hui)`)],
  ];
  $('#rente-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub" title="${esc(s)}">${esc(s)}</div></div>`).join('');
  $('#rente-scenarios').innerHTML = `<thead><tr><th>${tr('Scenario', 'Scénario')}</th><th class="num">${tr('Net worth at retirement', 'Patrimoine à la rente')}</th><th class="num">${tr('In today’s euros', 'En euros d’aujourd’hui')}</th><th class="num" title="${esc(tr(`Monthly net withdrawal that lasts until age ${d.settings.rente.endAge}, same assumptions as the curve`, `Retrait net mensuel qui tient jusqu’à ${d.settings.rente.endAge} ans, mêmes hypothèses que la courbe`))}">${tr('Possible net income', 'Revenu net possible')}</th><th class="num">${tr('Goal covered', 'Objectif couvert')}</th></tr></thead><tbody>${
    sim.scenarios
      .map((s) => `<tr${s.key === sim.main ? ' class="current"' : ''}><td>${esc(s.label)}${s.key === sim.main ? ` <small>${tr('curve below', 'courbe ci-dessous')}</small>` : ''}</td><td class="num">${euro(s.capital)}</td><td class="num">${euro(s.capitalToday)}</td><td class="num">${euro(s.income)} ${tr('/ month', '/ mois')}</td><td class="num"><span class="coverage ${s.coverage >= 1 ? 'ok' : 'ko'}">${pct(s.coverage * 100, 0)}</span></td></tr>`)
      .join('') || `<tr><td colspan="5" class="muted">${tr('Fill in the projection (Projection tab).', 'Renseignez la projection (onglet Projection).')}</td></tr>`
  }</tbody>`;
  const r = d.settings.rente;
  const ry = Number(r.reserveYears) || 0;
  $('#rente-reached').textContent = tr(
    `Safety reserve included in the capital: ${euro(sim.reserve)} (${ry} year${ry > 1 ? 's' : ''} of withdrawals, invested at ${pct(r.reserveReturn ?? 3, 1)}). Real return: ${pct(sim.realReturn, 2)} outside the reserve, ${pct(sim.reserveRealReturn, 2)} for the reserve, ${pct(sim.blendedRealReturn, 2)} on average. Fixed withdrawal at the start of each year, equal to the gross need: the capital stays stable with a withdrawal of at most ${pct(sim.stableRate, 2)}. Possible net income: what the capital lets you withdraw each year until age ${r.endAge} with these assumptions. The ${pct(Number(r.withdrawalRate) || 0, 1)} withdrawal rate sets the capital needed (${euro(sim.needed)})${sim.lastingCapital ? `; to last until age ${r.endAge} you need ${euro(sim.lastingCapital)}, i.e. a ${pct(sim.lastingRate, 2)} withdrawal` : ''}.`,
    `Réserve de sécurité incluse dans le capital : ${euro(sim.reserve)} (${String(ry).replace('.', ',')} an${ry > 1 ? 's' : ''} de retraits, placée à ${pct(r.reserveReturn ?? 3, 1)}). Rendement réel : ${pct(sim.realReturn, 2)} hors réserve, ${pct(sim.reserveRealReturn, 2)} pour la réserve, ${pct(sim.blendedRealReturn, 2)} en moyenne. Retrait fixe en début d’année, égal au besoin brut : le capital reste stable avec un retrait de ${pct(sim.stableRate, 2)} au plus. Revenu net possible : ce que le capital permet de retirer chaque année jusqu’à ${r.endAge} ans avec ces hypothèses. Le taux de retrait de ${pct(Number(r.withdrawalRate) || 0, 1)} fixe le capital nécessaire (${euro(sim.needed)})${sim.lastingCapital ? ` ; pour tenir jusqu’à ${r.endAge} ans il faut ${euro(sim.lastingCapital)}, soit un retrait de ${pct(sim.lastingRate, 2)}` : ''}.`,
  );
  const verdict = renteVerdict(sim);
  const vEl = $('#rente-verdict');
  vEl.className = `rente-verdict ${verdict?.level || ''}`;
  vEl.innerHTML = verdict ? `<b>${esc(verdict.title)}</b><span>${esc(verdict.text)}</span>` : '';
  const lineColor = css(verdict?.level === 'bad' ? '--error-border' : verdict?.level === 'warn' ? '--warn-border' : verdict?.level === 'ok' ? '--ok' : '--accent');
  destroy('rente');
  state.charts.rente = new Chart($('#chart-rente'), {
    type: 'line',
    data: {
      labels: sim.points.map((p) => tr(`${p.age} yrs`, `${p.age} ans`)),
      datasets: [
        { label: tr('Capital at start of year (today’s euros)', 'Capital en début d’année (euros d’aujourd’hui)'), data: sim.points.map((p) => p.capital), borderColor: lineColor, backgroundColor: `${lineColor}22`, fill: 'origin', pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.2 },
        { label: tr('Capital needed', 'Capital nécessaire'), data: sim.points.map(() => sim.needed), borderColor: css('--text-3'), borderDash: [3, 3], borderWidth: 1.5, pointRadius: 0 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 2 } }, tooltip: tooltipEuro },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0 } }, y: { beginAtZero: true, ticks: { callback: (v) => compact(v) } } },
    },
  });
  $('#rente-table').innerHTML = `<thead><tr><th>${tr('Age', 'Âge')}</th><th class="num">${tr('Starting capital', 'Capital début')}</th><th class="num">${tr('Gross withdrawal', 'Retrait brut')}</th><th class="num">${tr('Of which reserve', 'Dont réserve')}</th><th class="num">${tr('Real return', 'Rendement réel')}</th><th class="num">${tr('Ending capital', 'Capital fin')}</th></tr></thead><tbody>${sim.table
    .map((t) => `<tr><td>${t.age}</td><td class="num">${euro(t.begin)}</td><td class="num">${euro(t.draw)}</td><td class="num">${euro(t.reserve)}</td><td class="num">${euro(t.gain)}</td><td class="num">${euro(t.end)}</td></tr>`)
    .join('')}</tbody>`;
}

// ------------------------------------------------------------------ equity look-through

function renderAnalyse() {
  const { lines, unmapped } = equityLines(state.data.positions);
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const label = (k) => state.catalog.find((c) => c.key === k)?.label || k;
  const total = lines.reduce((s, l) => s + l.value, 0);
  const hasTarget = target.lines.length > 0;
  const tgtOf = new Map(target.lines.map((l) => [l.key, l.value]));
  const curOf = new Map(lines.map((l) => [l.key, l.value]));
  const keys = [...new Set([...lines.map((l) => l.key), ...target.lines.map((l) => l.key)])];
  const contributors = (k) => state.data.positions.filter((p) => p.assetClass === 'Actions' && p.indexKey === k && (positionValue(p) > 0 || tgtOf.has(k)));
  const targetPockets = (k) => state.data.targets.filter((x) => x.kind === 'pocket' && Number(x.pct) > 0 && x.indexKey === k);
  const head = `<th>${esc(tr('Tracked index', 'Indice répliqué'))}</th><th>${esc(tr('Holdings', 'Lignes'))}</th><th class="num">${esc(tr('Exposure', 'Exposition'))}</th><th class="num">${esc(tr('Weight', 'Part'))}</th>${hasTarget ? `<th class="num">${esc(tr('Target exposure', 'Exposition cible'))}</th><th class="num">${esc(tr('Target weight', 'Part cible'))}</th>` : ''}`;
  $('#equity-lines').innerHTML = `<thead><tr>${head}</tr></thead><tbody>${
    keys
      .sort((a, b) => (curOf.get(b) || 0) - (curOf.get(a) || 0) || (tgtOf.get(b) || 0) - (tgtOf.get(a) || 0))
      .map((k) => {
        const cur = curOf.get(k) || 0;
        const tgt = tgtOf.get(k) || 0;
        const heldWho = contributors(k).map((p) => `${esc(p.label)} <span class="tag">${esc(p.envelope || '')}${Number(p.leverage) > 1 ? ` · ×${p.leverage}` : ''}</span>`);
        const who = (heldWho.length ? heldWho : targetPockets(k).map((x) => `${esc(x.name)} <span class="tag">${esc(tr('target', 'cible'))}${Number(x.leverage) > 1 ? ` · ×${x.leverage}` : ''}</span>`)).join('<br>');
        const cells = hasTarget ? `<td class="num">${euro(tgt)}</td><td class="num">${pct((tgt / target.exposure) * 100)}</td>` : '';
        return `<tr><td>${esc(label(k))}</td><td class="label">${who}</td><td class="num">${cur ? euro(cur) : '—'}</td><td class="num">${pct(total ? (cur / total) * 100 : 0)}</td>${cells}</tr>`;
      })
      .join('') || `<tr><td colspan="${hasTarget ? 6 : 4}" class="muted">${esc(tr('No equity holdings mapped to an index yet (set the Index column in Positions).', 'Aucune ligne actions reliée à un indice (colonne Indice des positions).'))}</td></tr>`
  }</tbody>`;
  const missing = state.data.positions.filter((p) => p.assetClass === 'Actions' && !p.indexKey && positionValue(p) > 0);
  const alerts = [];
  if (unmapped) alerts.push(`${euro(unmapped)} ${esc(tr('of equities without a mapped index, excluded from look-through:', 'd’actions sans indice, exclus de l’analyse :'))} ${missing.map((p) => esc(p.label)).join(', ')}.`);
  if (target.unmapped.length) alerts.push(`${esc(tr('Target sleeve(s) without an index:', 'Poche(s) cible sans indice :'))} ${target.unmapped.map(esc).join(', ')}.`);
  $('#equity-alert').innerHTML = alerts.map((a) => `<div class="alert">${a}</div>`).join('');
  $('#run-lens').disabled = !lines.length || !!state.lensRunning;
  const sig = lensSignature(lines, target);
  if (state.lens?.sig === sig) return state.lens.result ? renderLens(state.lens.result) : undefined;
  $('#lens-results').hidden = true;
  if (lines.length && !state.lensRunning) runLens(false);
}

const lensSignature = (lines, target) => JSON.stringify([state.person, lines.map((l) => [l.key, Math.round(l.value / 50)]).sort(), target.lines.map((l) => l.key).sort()]);

const lensBasis = () => document.querySelector('input[name="lens-basis"]:checked')?.value || 'exposure';

function rescale(exp, factor) {
  const by = Object.fromEntries(Object.entries(exp.by).map(([dim, rows]) => [dim, rows.map((g) => ({ ...g, pct: g.pct * factor }))]));
  return { ...exp, by };
}

function lensExposureData(r) {
  const model = buildModel(r);
  const byKey = new Map(model.lines.map((l) => [l.key, l.label]));
  const amounts = (lines) => Object.fromEntries(lines.filter((l) => byKey.has(l.key)).map((l) => [byKey.get(l.key), l.value]));
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const withTarget = target.lines.some((l) => byKey.has(l.key));
  const capital = target.capital || r.total;
  const curRaw = exposure(model, amounts(equityLines(state.data.positions).lines));
  const tgtRaw = exposure(model, amounts(target.lines));
  const ratio = { cur: curRaw.total / capital, tgt: tgtRaw.total / capital };
  const onCapital = lensBasis() === 'capital';
  return {
    cur: onCapital ? rescale(curRaw, ratio.cur) : curRaw,
    tgt: onCapital ? rescale(tgtRaw, ratio.tgt) : tgtRaw,
    ratio,
    withTarget,
  };
}

function refreshLensCompany() {
  if (!state.lens?.result) return;
  const { cur, tgt, withTarget } = lensExposureData(state.lens.result);
  const chart = updateLensCompanyCard({
    cur, tgt, withTarget, expanded: state.lensOpen, filter: state.lensFilter,
    fmt: { euro, pct }, logos: state.lens.logos, prefix: 'site-lens',
  });
  state.lensCharts = (state.lensCharts || []).filter((c) => c?.canvas?.isConnected);
  if (chart) state.lensCharts.push(chart);
}

function renderLens(r) {
  $('#lens-results').hidden = false;
  const { cur, tgt, ratio, withTarget } = lensExposureData(r);
  const top10 = (e) => e.by.company.slice(0, 10).reduce((s, x) => s + x.pct, 0);
  const first = (e, dim) => e.by[dim].find((g) => g.label !== 'Non renseigné');
  const sub = (txt) => (withTarget ? `${tr('Target', 'Cible')}: ${txt}` : '');
  const fc = first(cur, 'country');
  const fs = first(cur, 'sector');
  const tc = first(tgt, 'country');
  const ts = first(tgt, 'sector');
  const kpis = [
    [tr('Exposure / capital', 'Exposition / capital'), pct(ratio.cur * 100, 0), sub(`${pct(ratio.tgt * 100, 0)}${ratio.tgt > 1.005 ? ` (${tr('levered', 'levier')})` : ''}`)],
    [tr('Top 10 companies', '10 premières sociétés'), pct(top10(cur)), sub(pct(top10(tgt)))],
    [tr('Top country', '1er pays'), fc ? labelCountry(fc.label) : '—', `${fc ? pct(fc.pct) : ''}${withTarget && tc ? ` · ${tr('target', 'cible')} ${tc.label === fc?.label ? '' : `${labelCountry(tc.label)} `}${pct(tc.pct)}` : ''}`],
    [tr('Top sector', '1er secteur'), fs ? labelSector(fs.label) : '—', `${fs ? pct(fs.pct) : ''}${withTarget && ts ? ` · ${tr('target', 'cible')} ${ts.label === fs?.label ? '' : `${labelSector(ts.label)} `}${pct(ts.pct)}` : ''}`],
  ];
  $('#lens-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub" title="${esc(s)}">${esc(s)}</div></div>`).join('');
  for (const c of state.lensCharts || []) c.destroy();
  $('#lens-donuts').innerHTML = lensDonutsHtml({ cur, tgt, withTarget, expanded: state.lensOpen, filter: state.lensFilter, searchOpen: state.lensSearchOpen, geoMode: state.lensGeo, fmt: { euro, pct }, logos: state.lens?.logos, prefix: 'site-lens' });
  state.lensCharts = drawLensDonuts();
  $('#lens-hint').textContent = tr(
    `Hover a slice or row to inspect its weight${withTarget ? ', alongside its target allocation weight' : ''}.`,
    `Survolez une tranche ou une ligne : sa part s’affiche au centre${withTarget ? ', avec sa part cible' : ''}.`,
  );
  $('#lens-basis').hidden = !withTarget;
  renderEvolutions(cur, tgt, ratio, withTarget);
}

function renderEvolutions(cur, tgt, ratio, withTarget) {
  const box = $('#lens-evolutions');
  box.hidden = !withTarget;
  if (!withTarget) return;
  const groups = [
    [tr('Countries', 'Pays'), 'country', 5, labelCountry],
    [tr('Sectors', 'Secteurs'), 'sector', 5, labelSector],
    [tr('Companies', 'Sociétés'), 'company', 5, (s) => s],
    [tr('Regions & markets', 'Régions et marchés'), 'region', 3, (s) => s],
  ];
  const item = (x, fmtLbl) => {
    const cls = x.diff > 0 ? 'up' : 'down';
    const lbl = fmtLbl(x.label);
    return `<li><span class="lbl" title="${esc(lbl)}">${esc(lbl)}</span><span class="from-to">${pct(x.before)} → ${pct(x.after)}</span><span class="diff ${cls}">${x.diff > 0 ? '+' : '−'}${Math.abs(x.diff).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} pt</span></li>`;
  };
  const market = shifts(cur, tgt, 'market', 2).filter((x) => x.label !== 'Non renseigné');
  const all = [];
  const html = groups
    .map(([title, dim, n, fmtLbl]) => {
      let list = shifts(cur, tgt, dim, n + 1).filter((x) => x.label !== 'Non renseigné' && Math.abs(x.diff) >= 0.05);
      if (dim === 'region') list = [...list, ...market].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
      list = list.slice(0, n);
      if (dim !== 'region') all.push(...list.map((x) => ({ ...x, label: fmtLbl(x.label), dim: title })));
      return list.length ? `<div><h3>${esc(title)}</h3><ul class="evol-list">${list.map((x) => item(x, fmtLbl)).join('')}</ul></div>` : '';
    })
    .join('');
  const top = all.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
  const lev = ratio.tgt - ratio.cur;
  const lead = [
    Math.abs(lev) >= 0.005 ? tr(`Equity exposure moves from ${pct(ratio.cur * 100, 0)} to ${pct(ratio.tgt * 100, 0)} of invested capital.`, `L’exposition actions passe de ${pct(ratio.cur * 100, 0)} à ${pct(ratio.tgt * 100, 0)} du capital investi.`) : '',
    top ? tr(`Largest shift: ${top.label} (${top.dim.toLowerCase()}), ${pct(top.before)} → ${pct(top.after)}.`, `Plus gros changement : ${top.label} (${top.dim.toLowerCase()}), ${pct(top.before)} → ${pct(top.after)}.`) : tr('Target leaves underlying exposure nearly unchanged.', 'La cible ne change presque rien à l’exposition.'),
  ].filter(Boolean).join(' ');
  $('#lens-evol-lead').textContent = lead;
  $('#lens-evol-body').innerHTML = html;
}

async function runLens(forceCompute = false) {
  const { lines } = equityLines(state.data.positions);
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const held = new Set(lines.map((l) => l.key));
  const sig = lensSignature(lines, target);
  const statusEl = $('#lens-status');
  const idle = statusEl.textContent;
  state.lensRunning = true;
  $('#run-lens').disabled = true;
  statusEl.textContent = tr('Loading underlying fund holdings…', 'Lecture de la composition des fonds…');
  $('#equity-alert').innerHTML = '';
  try {
    const logosP = state.lens?.logos || import('/company-logos.js').catch(() => null);
    let result = null;
    if (!forceCompute) {
      const cached = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/lens`).catch(() => null);
      if (cached?.data?.lines?.length) result = cached.data;
    }
    if (!result) {
      result = await api('/api/compute', {
        mode: 'amount',
        positions: lines.map((l) => ({ kind: 'catalog', key: l.key, value: l.value })),
        candidates: target.lines.filter((l) => !held.has(l.key)).map((l) => ({ kind: 'catalog', key: l.key })),
      });
    }
    const logos = await logosP;
    state.lens = { sig, result, logos };
  } catch (e) {
    state.lens = { sig, result: null, logos: state.lens?.logos || null, error: e.message };
  } finally {
    state.lensRunning = false;
    statusEl.textContent = idle;
  }
  if (state.tab !== 'analyse') return;
  renderAnalyse();
  if (state.lens.error) $('#equity-alert').insertAdjacentHTML('beforeend', `<div class="alert error">${esc(tr('Look-through failed:', 'Échec de l’analyse :'))} ${esc(state.lens.error)}</div>`);
  if (state.lens.result?.warning) $('#equity-alert').insertAdjacentHTML('beforeend', `<div class="alert">${esc(state.lens.result.warning)}</div>`);
}

// ------------------------------------------------------------------ routing & lifecycle

const perf = setupPerf({ state, api, save, esc, euro, pct, signedPct, signedEuro, maskText, onPositionsChanged: () => renderKpis() });
const RENDER = {
  synthese: renderSynthese,
  allocation: renderAllocation,
  analyse: renderAnalyse,
  rebalances: () => rebalancesUi.render(),
  positions: renderPositions,
  mouvements: perf.renderMovements,
  performance: perf.renderPerformance,
  fiscalite: perf.renderFiscalite,
  objectifs: renderGoals,
  projection: renderProjection,
  rente: () => (renderRenteSliders(), renderRente()),
  backtest: () => backtestUi.render(),
  todo: renderTodos,
  conseils: () => (renderTodos(), renderConseils()),
  'budget-overview': () => budgetUi.render('budget-overview'),
  'budget-flux': () => budgetUi.render('budget-flux'),
  'budget-ops': () => budgetUi.render('budget-ops'),
  'budget-abos': () => budgetUi.render('budget-abos'),
  'budget-envelopes': () => budgetUi.render('budget-envelopes'),
  'budget-rules': () => budgetUi.render('budget-rules'),
  reglages: () => (authUi.renderCard(), renderProfilesCard(), indicatorsUi.renderProfileCard(), alertsUi.renderCard(), bankUi.renderCard(), renderWidgetCard(), mcpUi.renderCard(), indicesUi.render(), updatesUi.renderCard()),
};

const GROUPS = {
  synthese: ['synthese'],
  allocation: ['allocation', 'analyse', 'rebalances'],
  portefeuille: ['positions', 'mouvements'],
  budget: ['budget-overview', 'budget-flux', 'budget-ops', 'budget-abos', 'budget-envelopes', 'budget-rules'],
  performance: ['performance', 'fiscalite'],
  avenir: ['objectifs', 'projection', 'rente', 'backtest'],
  conseils: ['conseils'],
  reglages: ['reglages'],
};
const PANELS = {
  conseils: ['todo', 'conseils'],
  'budget-overview': ['budget'],
  'budget-flux': ['budget'],
  'budget-ops': ['budget'],
  'budget-abos': ['budget'],
  'budget-envelopes': ['budget'],
  'budget-rules': ['budget'],
};
const TAB_ALIASES = { todo: 'conseils', actions: 'analyse', indicateurs: 'allocation', budget: 'budget-overview', rebalancements: 'rebalances' };
const groupOf = (tab) => Object.keys(GROUPS).find((g) => GROUPS[g].includes(tab)) || 'synthese';
const lastSub = {};

function showOnboarding() {
  state.person = null;
  state.data = null;
  $('#onboarding-screen').hidden = false;
  $('#app-main').hidden = true;
  $('#onboarding-alert').innerHTML = '';
  $('#onboarding-name')?.focus();
}

function hideOnboarding() {
  $('#onboarding-screen').hidden = true;
  $('#app-main').hidden = false;
}

function showGroup(group) {
  if (group === 'reglages' && state.tab === 'reglages' && indicesUi.activeKey()) {
    indicesUi.closeIndex();
    return;
  }
  showTab(lastSub[group] || GROUPS[group][0]);
}

function showTab(tab) {
  if (!state.data) return;
  tab = TAB_ALIASES[tab] || tab;
  if (!RENDER[tab]) tab = 'synthese';
  if (tab !== 'reglages' && indicesUi.activeKey()) {
    indicesUi.closeIndex({ push: null });
  }
  state.tab = tab;
  const group = groupOf(tab);
  lastSub[group] = tab;
  for (const b of $$('#tabs button')) b.setAttribute('aria-selected', String(b.dataset.group === group));
  $('#subtabs').hidden = GROUPS[group].length < 2;
  for (const b of $$('#subtabs button')) {
    b.hidden = b.dataset.group !== group;
    b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  }
  const shown = PANELS[tab] || [tab];
  for (const p of $$('.tab-panel')) p.hidden = !shown.includes(p.id.replace(/^tab-/, ''));
  try {
    const sp = new URL(location.href).searchParams;
    const curIdx = tab === 'reglages' ? sp.get('indice') : null;
    const curCmp = tab === 'reglages' && !curIdx ? sp.get('compare') : null;
    const idxPart = curIdx
      ? `&indice=${encodeURIComponent(curIdx)}`
      : curCmp
        ? `&compare=${curCmp.split(',').map((k) => encodeURIComponent(k)).join(',')}`
        : '';
    history.replaceState(null, '', `?p=${encodeURIComponent(state.person)}${tab === 'synthese' ? '' : `&onglet=${tab}`}${idxPart}`);
  } catch {}
  RENDER[tab]();
}
function renderAll() {
  if (!state.data) return;
  renderKpis();
  RENDER[state.tab]();
}

async function loadPerson(id) {
  if (state.person) await flushSaves().catch(() => {});
  hideOnboarding();
  state.person = id;
  state.mc = null;
  state.evoZoom = null;
  state.today = null;
  state.widget = null;
  state.widgetKey = null;
  state.widgetMsg = '';
  perf.reset();
  backtestUi.resetForProfile();
  budgetUi.reset();
  indicatorsUi.reset();
  mcpUi.reset();
  state.priceChanges = null;
  try {
    localStorage.setItem('patrimoine-person', id);
  } catch {}
  renderPersonSwitch();
  state.data = await api(`/api/patrimoine/${encodeURIComponent(id)}`);
  loadPriceChanges().catch(() => {});
  setSaveState('');
  $('#quotes-state').innerHTML = '';
  showTab(state.tab);
  renderKpis();
  loadToday();
  alertsUi.load();
  budgetUi.preloadBadge();
  autoRefreshPrices();
}

// ------------------------------------------------------------------ événements

document.addEventListener('change', async (e) => {
  if (e.target.name === 'expo-drop') {
    exposureDrop = Number(e.target.value);
    return renderExposure();
  }
  const el = e.target;
  if (el.name === 'wl-lang') return setLang(el.value);
  if (el.id === 'onboarding-import-file' && el.files[0]) return importFile(el.files[0], { fromOnboarding: true });
  if (el.name === 'person') return loadPerson(el.value).catch(showError);
  if (el.name === 'range') {
    state.evoZoom = null;
    return renderEvolution();
  }
  if (el.name === 'mc-unit') {
    state.mcUnit = el.value;
    return renderMonteCarlo();
  }
  if (el.name === 'mc-method') {
    mcParams().method = el.value;
    renderMonteCarloParams();
    return renderMonteCarlo();
  }
  if (el.name === 'tax-mode') {
    state.data.settings.rente.taxMode = el.value;
    save('settings', 0);
    renderRenteSliders();
    return renderRente();
  }
  if (el.matches('[data-new-goal-pos]')) {
    updateGoalFormPickSummary();
    return renderGoalPreview();
  }
  if (el.matches('[data-goal-alloc]')) {
    const g = state.data.goals.find((x) => x.key === el.dataset.goalAlloc);
    if (!g) return;
    const v = numOrNull(el.value);
    g.alloc = { ...(g.alloc || {}) };
    if (v === null) delete g.alloc[el.dataset.gclass];
    else g.alloc[el.dataset.gclass] = Math.max(0, Math.min(100, v));
    if (!Object.keys(g.alloc).length) g.alloc = null;
    save('goals', 0);
    refreshGoalResult(state.data.goals.indexOf(g));
    return;
  }
  if (el.matches('[data-goal-link]')) {
    const p = state.data.positions[el.dataset.goalLink];
    if (!p) return;
    linkToGoal(p, el.checked ? el.dataset.goalKey : null);
    save('positions', 0);
    const sel = `[data-goal-link="${el.dataset.goalLink}"][data-goal-key="${el.dataset.goalKey}"]`;
    renderAll();
    $(sel)?.focus();
    return;
  }
  if (el.id?.startsWith('pf-') && el.tagName === 'SELECT') {
    state.filters[{ 'pf-scope': 'scope', 'pf-envelope': 'envelope', 'pf-class': 'assetClass', 'pf-pocket': 'pocket', 'pf-goal': 'goal' }[el.id]] = el.value;
    return renderPositions();
  }
  if (el.dataset.lensFilter && el.dataset.lensFilter !== 'query' && el.closest('#lens-donuts') && state.lens?.result) {
    state.lensFilter[el.dataset.lensFilter] = el.value;
    return renderLens(state.lens.result);
  }
  if (el.name === 'lens-basis') return state.lens?.result && renderLens(state.lens.result);
  if (el.name === 'todo-filter') return renderTodos();
  if (el.name === 'contrib-level') return renderContribution();
  if (el.name === 'contrib-mode' || el.id === 'contrib-envelope') {
    const c = contribSettings();
    if (el.name === 'contrib-mode') c.mode = el.value;
    else c.envelope = el.value;
    renderContribution();
    renderConseils();
    return save('settings', 0);
  }
  if (el.name === 'rente-scenario') return renderRente();
  if (el.name === 'pos-group') {
    posView.group = el.value;
    savePosView();
    return renderPositions();
  }
  if (el.name === 'pos-period') {
    posView.period = el.value;
    savePosView();
    if (posView.period !== 'all') await perf.loadPrices().catch(() => {});
    return renderPositions();
  }
  if (el.id === 'pos-details') {
    posView.details = el.checked;
    savePosView();
    return renderPositions();
  }
  if (el.matches('[data-pos]')) {
    // Compte nommé « fonds euros » : rangé dans la classe Fonds euros, pas dans les liquidités.
    const pos = state.data.positions[el.dataset.pos];
    const reclass = el.dataset.field === 'label' && pos?.assetClass === 'Liquidités' && EURO_FUND_RE.test(pos.label || '');
    if (reclass) {
      pos.assetClass = 'Fonds euros';
      save('positions');
    }
    // Classe, portée, indice : la ligne change d'apparence ou de calcul.
    // Enveloppe ou poche modifiée en regroupant dessus : la ligne change de bloc.
    // Le tableau se redessine (bloc, classe, logo) ; le panneau garde le champ en cours.
    renderPositions();
    if (el.closest('#pos-drawer') && (reclass || el.tagName === 'SELECT' || el.type === 'checkbox' || ['quoteSymbol', 'isin'].includes(el.dataset.field))) {
      renderPosDrawer();
      $(`#pos-drawer [data-pos="${el.dataset.pos}"][data-field="${el.dataset.field}"]`)?.focus();
    }
    return;
  }
  if (el.matches('[data-todo-done]')) {
    const { next } = toggleTodo(state.data.todos, Number(el.dataset.todoDone), el.checked, { today: isoDay() });
    save('todos', 0);
    if (next) todoMsg(tr(`Done. Next one on ${new Date(next.due).toLocaleDateString(locale())}.`, `Fait. Prochaine le ${new Date(next.due).toLocaleDateString(locale())}.`));
    return renderAll();
  }
  if ((el.id === 'class-add' || el.id === 'bond-add') && el.value) {
    state.data.targets.push({ kind: el.id === 'bond-add' ? 'bond' : 'class', name: el.value, pct: 0 });
    save('targets', 0);
    return renderAllocation();
  }
  if (el.matches('[data-target-meta]')) {
    const { targetKind: kind, targetName: name, targetMeta: field } = el.dataset;
    const t = state.data.targets.find((x) => x.kind === kind && x.name === name);
    if (!t) return;
    t[field] = field === 'leverage' ? numOrNull(el.value) : el.value || null;
    save('targets', 0);
    return renderAll();
  }
  if (el.matches('[data-target-kind]')) {
    renderAll();
    if (el.closest('#pos-drawer')) {
      refreshAllocDrawer();
      // Part visée vidée ou ajoutée : le bouton « Retirer de la cible » apparaît ou disparaît.
      const { kind, name } = state.allocOpen || {};
      const inTarget = state.data.targets.some((t) => t.kind === kind && t.name === name);
      if (el.hasAttribute('data-target-main') && inTarget !== !!$('#pos-drawer [data-del-target]')) {
        const bound = document.activeElement?.dataset?.bound;
        renderAllocDrawer();
        if (bound) $(`#pos-drawer [data-bound="${bound}"]`)?.focus();
      }
    }
    return;
  }
  if (el.id === 'import-file' && el.files[0]) return importFile(el.files[0]);
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.matches('[data-pos]')) {
    const p = state.data.positions[el.dataset.pos];
    const f = el.dataset.field;
    p[f] = el.type === 'checkbox' ? el.checked : ['quantity', 'price', 'value', 'leverage'].includes(f) ? numOrNull(el.value) : el.value;
    if (f === 'pending' && p.pending) p.scope = 'invest'; // produit d'une vente : reste dans le portefeuille investi
    if (f === 'goal') linkToGoal(p, el.value);
    refreshPositionNumbers();
    refreshPosDrawerNumbers();
    renderKpis();
    return save('positions');
  }
  if (el.matches('[data-gfield]')) {
    const g = state.data.goals[el.dataset.goal];
    const f = el.dataset.gfield;
    g[f] = ['target', 'initial', 'monthly'].includes(f) ? numOrNull(el.value) : f === 'name' ? el.value : el.value || null;
    refreshGoalResult(Number(el.dataset.goal));
    return save('goals', 700);
  }
  if (el.closest?.('#goal-form')) return renderGoalPreview();
  if (el.matches('[data-target-meta]')) return;
  if (el.matches('[data-bound]')) {
    const { targetKind: kind, targetName: name, bound } = el.dataset;
    const t = state.data.targets.find((x) => x.kind === kind && x.name === name);
    if (!t) return;
    const v = numOrNull(el.value);
    t[bound] = v === null ? null : Math.max(0, Math.min(100, v));
    renderKpis();
    refreshAllocDrawer();
    return save('targets', 700);
  }
  if (el.matches('[data-target-kind]')) {
    const { targetKind: kind, targetName: name } = el.dataset;
    const v = numOrNull(el.value);
    const list = state.data.targets;
    const i = list.findIndex((t) => t.kind === kind && t.name === name);
    if (v === null) {
      if (i >= 0) list.splice(i, 1);
    } else if (i >= 0) list[i].pct = Math.max(0, Math.min(100, v));
    else list.push({ kind, name, pct: Math.max(0, Math.min(100, v)) });
    renderContribution();
    renderKpis();
    refreshAllocDrawer();
    return save('targets', 700);
  }
  if (el.id === 'contrib-amount') {
    contribSettings().amount = numOrNull(el.value);
    renderContribution();
    return save('settings', 700);
  }
  if (el.matches('[data-mc]')) {
    const mc = mcParams();
    const keys = el.dataset.mc.split('.');
    const v = el.tagName === 'SELECT' ? el.value : numOrNull(el.value);
    if (keys.length === 2) mc[keys[0]] = { ...mc[keys[0]], [keys[1]]: v ?? 0 };
    else mc[keys[0]] = v ?? mc[keys[0]];
    return scheduleMonteCarlo();
  }
  if (el.id === 'pf-search') {
    state.filters.search = el.value;
    return renderPositions();
  }
  if (el.dataset.lensFilter === 'query' && el.closest('#lens-donuts') && state.lens?.result) {
    state.lensFilter.query = el.value;
    state.lensSearchOpen = true;
    return refreshLensCompany();
  }
  if (el.id === 'gain-share') {
    const v = numOrNull(el.value);
    state.data.settings.rente.gainShare = v === null ? null : Math.max(0, Math.min(95, v));
    renderRente();
    return save('settings', 700);
  }
  if (el.matches('[data-todo-text]')) {
    if (!el.value.trim()) return;
    state.data.todos[el.dataset.todoText].text = el.value;
    return save('todos', 800);
  }
  if (el.matches('[data-note]')) {
    state.data.notes[el.dataset.note][el.dataset.field] = el.value;
    return save('notes', 800);
  }
  if (el.matches('[data-step]')) {
    const steps = state.data.settings.projection.contributions;
    steps[el.dataset.step][el.dataset.field] = el.dataset.field === 'monthly' ? numOrNull(el.value) ?? 0 : el.value || null;
    renderProjectionNumbers();
    renderKpis();
    return save('settings', 700);
  }
  if (el.matches('[data-setting]')) {
    const path = el.dataset.setting;
    const v = el.type === 'number' || el.tagName === 'SELECT' && /^\d+(\.\d+)?$/.test(el.value) ? numOrNull(el.value) : el.value || null;
    setSetting(path, v);
    for (const other of $$(`[data-setting="${path}"]`)) if (other !== el) other.value = el.value;
    renderKpis();
    if (state.tab === 'projection') renderProjectionNumbers();
    if (state.tab === 'rente') renderRente();
    if (state.tab === 'positions') renderPositions();
    return save('settings', 700);
  }
  if (el.matches('[data-rente]')) {
    const k = el.dataset.rente;
    const v = Number(el.value);
    state.data.settings.rente[k] = v;
    const def = [...RENTE_SLIDERS, TAX_SLIDER].find((s) => s[0] === k);
    $(`[data-out="${k}"]`).textContent = def[5](v);
    renderRente();
    return save('settings', 700);
  }
});

document.addEventListener('click', async (e) => {
  const el = e.target.closest('button, [data-goto]');
  if (!el) return;
  if (el.closest('#tabs')) return showGroup(el.dataset.group);
  if (el.closest('#subtabs')) return showTab(el.dataset.tab);
  if (el.dataset.goto) return showTab(el.dataset.goto);
  if (el.id === 'refresh-prices') return refreshQuotes(el);
  if (el.id === 'rente-defaults') {
    Object.assign(state.data.settings.rente, RENTE_DEFAULTS);
    renderRenteSliders();
    renderRente();
    return save('settings', 0);
  }
  if (el.id === 'privacy-toggle') return setMasked(!masked);
  if (el.dataset.goalApply) {
    const g = state.data.goals.find((x) => x.key === el.dataset.goalApply);
    const st = goalStatuses().find((x) => x.key === el.dataset.goalApply);
    if (!g || !st) return;
    g.alloc = Object.fromEntries(goalAllocationAdvice(st, goalReturns()).mix.map((m) => [m.name, m.pct]));
    save('goals', 0);
    return refreshGoalResult(state.data.goals.indexOf(g));
  }
  if (el.id === 'history-more') {
    state.historyAll = !state.historyAll;
    return renderHistory();
  }
  if (el.id === 'history-add-toggle') {
    const form = $('#history-form');
    form.hidden = !form.hidden;
    el.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) $('#history-total').focus();
    return;
  }
  if (el.id === 'mc-reset') {
    const method = mcParams().method;
    state.mc = { ...defaultMonteCarlo(state.data.targets), method };
    renderMonteCarloParams();
    return renderMonteCarlo();
  }
  if (el.id === 'mc-rerun') {
    state.mcSeed = Math.floor(Math.random() * 1e9);
    return renderMonteCarlo();
  }
  if (el.id === 'pf-reset') {
    state.filters = { search: '', scope: '', envelope: '', assetClass: '', pocket: '', goal: '' };
    return renderPositions();
  }
  if (el.id === 'add-position') return addPosition();
  if (el.id === 'add-movement') {
    showTab('mouvements');
    return perf.openMovement({ envelope: state.filters.envelope });
  }
  if (el.dataset.posMoveEnv !== undefined) {
    showTab('mouvements');
    return perf.openMovement({ envelope: el.dataset.posMoveEnv });
  }
  if (el.dataset.posMove !== undefined) {
    closePosDrawer();
    showTab('mouvements');
    return perf.openMovement({ index: Number(el.dataset.posMove) });
  }
  if (el.id === 'align-qty') {
    perf.alignQuantities();
    return renderPositions();
  }
  if (el.dataset.groupToggle) {
    const id = el.dataset.groupToggle;
    if (posView.collapsed.has(id)) posView.collapsed.delete(id);
    else posView.collapsed.add(id);
    savePosView();
    return renderPositions();
  }
  if (el.dataset.pendingClear !== undefined) {
    const p = state.data.positions[el.dataset.pendingClear];
    if (!p || !(await askConfirm({ title: `Vider « ${p.label} » ?`, message: `${euro(positionValue(p), 2)} en attente. La ligne disparaît du patrimoine.`, confirmLabel: 'Vider', danger: true }))) return;
    closePosDrawer();
    state.data.positions.splice(el.dataset.pendingClear, 1);
    save('positions', 0);
    return renderAll();
  }
  if (el.hasAttribute('data-pending-open')) {
    const i = state.data.positions.findIndex((p) => p.pending && isCash(p));
    if (i < 0) return;
    showTab('positions');
    return openPosDrawer(i);
  }
  if (el.dataset.delPos !== undefined) {
    const p = state.data.positions[el.dataset.delPos];
    if (!(await confirmDelete(`la position « ${p.label} »`))) return;
    closePosDrawer();
    state.data.positions.splice(el.dataset.delPos, 1);
    save('positions', 0);
    return renderAll();
  }
  if (el.dataset.goalDel !== undefined) {
    const g = state.data.goals[el.dataset.goalDel];
    const linked = state.data.positions.filter((p) => p.goal === g.key);
    const n = linked.length;
    if (!(await confirmDelete(`l’objectif « ${g.name} »`, n ? `${n} position${n > 1 ? 's' : ''} rattachée${n > 1 ? 's' : ''} : ${n > 1 ? 'elles restent' : 'elle reste'} dans le patrimoine, sans objectif.` : ''))) return;
    state.data.goals.splice(el.dataset.goalDel, 1);
    for (const p of linked) p.goal = null;
    if (state.filters.goal === g.key) state.filters.goal = '';
    save('goals', 0);
    if (n) save('positions', 0);
    return renderAll();
  }
  if (el.dataset.delHistory) {
    if (!(await confirmDelete(`le relevé ${monthLabel(el.dataset.delHistory)}`))) return;
    state.data.history = state.data.history.filter((h) => h.month !== el.dataset.delHistory);
    save('history', 0);
    return renderAll();
  }
  if (el.dataset.delTarget) {
    closePosDrawer();
    const [kind, name] = el.dataset.delTarget.split('|');
    state.data.targets = state.data.targets.filter((t) => !(t.kind === kind && t.name === name));
    save('targets', 0);
    return renderAll();
  }
  if (el.dataset.todoDel !== undefined) {
    state.data.todos.splice(el.dataset.todoDel, 1);
    save('todos', 0);
    return renderAll();
  }
  if (el.dataset.todoMove) {
    const [i, dir] = el.dataset.todoMove.split('|').map(Number);
    const list = state.data.todos;
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    save('todos', 300);
    renderTodos();
    return $(`[data-todo-move="${j}|${dir}"]`)?.focus();
  }
  if (el.dataset.todoPrompt !== undefined) {
    const t = state.data.todos[el.dataset.todoPrompt];
    if (!t) return;
    navigator.clipboard.writeText(taxPrompt(t.due, document.documentElement.lang))
      .then(() => todoMsg(tr('Prompt copied: paste it into your AI assistant with every IFU attached.', 'Consigne copiée : collez-la dans votre assistant IA avec tous les IFU en pièces jointes.')))
      .catch(() => todoMsg(tr('Copy failed.', 'Copie impossible.')));
    return;
  }
  if (el.id === 'todo-tax') {
    if (hasTaxReminder(state.data.todos)) return;
    state.data.todos.unshift(taxReminderTodo(isoDay(), document.documentElement.lang));
    save('todos', 0);
    return renderAll();
  }
  if (el.id === 'todo-clear') {
    const done = state.data.todos.filter((t) => t.done).length;
    if (!done || !(await confirmDelete(`${done} tâche${done > 1 ? 's' : ''} terminée${done > 1 ? 's' : ''}`))) return;
    state.data.todos = state.data.todos.filter((t) => !t.done);
    save('todos', 0);
    return renderAll();
  }
  if (el.id === 'add-note') {
    state.data.notes.unshift({ title: '', body: '' });
    renderConseils();
    $('[data-note="0"][data-field="title"]')?.focus();
    return;
  }
  if (el.dataset.noteDel !== undefined) {
    state.data.notes.splice(el.dataset.noteDel, 1);
    save('notes', 0);
    return renderConseils();
  }
  if (el.id === 'add-step') {
    const steps = state.data.settings.projection.contributions;
    const last = steps.at(-1);
    if (last && !last.until) last.until = addMonths(TODAY, 12);
    steps.push({ until: null, monthly: last?.monthly ?? 0 });
    save('settings', 0);
    return renderProjection();
  }
  if (el.dataset.stepDel !== undefined) {
    state.data.settings.projection.contributions.splice(el.dataset.stepDel, 1);
    save('settings', 0);
    return renderProjection();
  }
  if (el.id === 'run-lens') return runLens(true);
  if (el.id === 'today-chip') return openTodayDrawer();
  if (el.id === 'alloc-test-backtest') {
    backtestUi.useTarget();
    return showTab('backtest');
  }
  if (el.id === 'history-import-btn' || el.id === 'footer-import-history') {
    return historyImportUi.open();
  }
  if (el.dataset.profSwitch) {
    return loadPerson(el.dataset.profSwitch).catch(showError);
  }
  if (el.dataset.profDefault) {
    try {
      const r = await api('/api/patrimoine/people', { op: 'set-default', id: el.dataset.profDefault });
      state.people = r.people;
      state.defaultPerson = r.defaultPerson;
      renderPersonSwitch();
      renderProfilesCard();
      setSaveState(t('saved'), 'ok');
    } catch (err) {
      showError(err);
    }
    return;
  }
  if (el.dataset.profRename) {
    const id = el.dataset.profRename;
    const cur = el.dataset.profName || '';
    const next = window.prompt(t('profileRenamePrompt'), cur);
    if (!next || !next.trim() || next.trim() === cur) return;
    try {
      const r = await api('/api/patrimoine/people', { op: 'rename', id, name: next.trim() });
      state.people = r.people;
      state.defaultPerson = r.defaultPerson;
      renderPersonSwitch();
      renderProfilesCard();
      setSaveState(t('saved'), 'ok');
    } catch (err) {
      showError(err);
    }
    return;
  }
  if (el.dataset.profDelete) {
    const id = el.dataset.profDelete;
    const name = el.dataset.profName || id;
    if (!(await askConfirm({
      title: t('profileDelete'),
      message: t('profileDeleteConfirm', { name }),
      confirmLabel: t('delete'),
      danger: true,
    }))) return;
    try {
      const r = await api('/api/patrimoine/people', { op: 'delete', id });
      state.people = r.people;
      state.defaultPerson = r.defaultPerson;
      if (!state.people.length) {
        renderPersonSwitch();
        showOnboarding();
      } else if (state.person === id) {
        await loadPerson(state.defaultPerson || state.people[0].id);
      } else {
        renderPersonSwitch();
        renderProfilesCard();
      }
    } catch (err) {
      showError(err);
    }
    return;
  }
  if (el.id === 'widget-create-key') {
    state.widgetBusy = true;
    state.widgetMsg = '';
    renderWidgetCard();
    try {
      const r = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/widget`, { op: 'create' });
      state.widget = { linked: r.linked, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt };
      state.widgetKey = r.key;
      state.widgetMsg = '';
    } catch (err) {
      state.widgetMsg = err.message;
    } finally {
      state.widgetBusy = false;
      renderWidgetCard();
    }
    return;
  }
  if (el.id === 'widget-revoke-key') {
    if (!(await askConfirm({
      title: t('widgetRevokeBtn'),
      message: tr('Revoking this key stops the home-screen widget from updating until you link it again.', 'Révoquer cette clé coupe la mise à jour du widget jusqu’à une nouvelle liaison.'),
      confirmLabel: t('widgetRevokeBtn'),
      danger: true,
    }))) return;
    state.widgetBusy = true;
    renderWidgetCard();
    try {
      state.widget = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/widget`, { op: 'revoke' });
      state.widgetKey = null;
      state.widgetMsg = tr('Widget unlinked.', 'Widget délié.');
    } catch (err) {
      state.widgetMsg = err.message;
    } finally {
      state.widgetBusy = false;
      renderWidgetCard();
    }
    return;
  }
  if (el.id === 'widget-copy-link' && state.widgetKey) {
    try {
      await navigator.clipboard.writeText(widgetPairingUrl(state.widgetKey));
      el.textContent = t('copied');
      setTimeout(() => { el.textContent = t('widgetCopyLink'); }, 1500);
    } catch {}
    return;
  }
  if (el.hasAttribute('data-lens-search-toggle') && el.closest('#lens-donuts') && state.lens?.result) {
    const wrap = $('#site-lens-search-wrap');
    const input = $('#site-lens-filter-query');
    const wasOpen = state.lensSearchOpen || !!(state.lensFilter.query || '');
    state.lensSearchOpen = !wasOpen;
    if (wrap) wrap.hidden = !state.lensSearchOpen;
    el.setAttribute('aria-expanded', String(state.lensSearchOpen));
    if (state.lensSearchOpen) {
      input?.focus();
    } else if (state.lensFilter.query) {
      state.lensFilter.query = '';
      if (input) input.value = '';
      refreshLensCompany();
    }
    return;
  }
  if (el.hasAttribute('data-lens-search-clear') && el.closest('#lens-donuts') && state.lens?.result) {
    const input = $('#site-lens-filter-query');
    state.lensFilter.query = '';
    if (input) input.value = '';
    refreshLensCompany();
    input?.focus();
    return;
  }
  if (el.dataset.lensGeo && el.closest('#lens-donuts') && state.lens?.result) {
    const next = el.dataset.lensGeo === 'zone' ? 'zone' : 'country';
    if (state.lensGeo === next) return;
    state.lensGeo = next;
    try { localStorage.setItem('patrimoine-lens-geo', next); } catch {}
    return renderLens(state.lens.result);
  }
  if (el.dataset.lensMore && el.closest('#lens-donuts') && state.lens?.result) {
    const dim = el.dataset.lensMore;
    const level = Number(el.dataset.lensLevel) || 0;
    const fewer = level < (Number(state.lensOpen[dim]) || 0);
    state.lensOpen[dim] = level;
    renderLens(state.lens.result);
    if (fewer) revealLensCard(dim);
    return;
  }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'onboarding-protect') {
    const on = e.target.checked;
    const fields = $('#onboarding-auth-fields');
    if (fields) fields.hidden = !on;
    if ($('#onboarding-pw')) $('#onboarding-pw').required = on;
    if ($('#onboarding-pw-confirm')) $('#onboarding-pw-confirm').required = on;
    if (on) $('#onboarding-pw')?.focus();
  }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id === 'onboarding-create-form') {
    e.preventDefault();
    const name = $('#onboarding-name').value.trim();
    if (!name) return;
    const protect = Boolean($('#onboarding-protect')?.checked);
    const pw = $('#onboarding-pw')?.value || '';
    const pwConfirm = $('#onboarding-pw-confirm')?.value || '';
    if (protect) {
      if (pw.length < 8) {
        $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(tr('Password must be at least 8 characters.', 'Le mot de passe doit contenir au moins 8 caractères.'))}</div>`;
        return;
      }
      if (pw !== pwConfirm) {
        $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(tr('Passwords do not match.', 'Les mots de passe ne correspondent pas.'))}</div>`;
        return;
      }
    }
    try {
      if (protect) {
        await api('/api/auth/password', { newPassword: pw });
        await authUi.refresh();
      }
      const r = await api('/api/patrimoine/people', { op: 'create', name });
      state.people = r.people;
      state.defaultPerson = r.defaultPerson;
      e.target.reset();
      if ($('#onboarding-auth-fields')) $('#onboarding-auth-fields').hidden = true;
      await loadPerson(r.person.id);
    } catch (err) {
      $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
    }
    return;
  }
  if (e.target.id === 'profile-create-form') {
    e.preventDefault();
    const input = $('#profile-new-name');
    const name = input?.value.trim();
    if (!name) return;
    try {
      const r = await api('/api/patrimoine/people', { op: 'create', name });
      state.people = r.people;
      state.defaultPerson = r.defaultPerson;
      input.value = '';
      renderPersonSwitch();
      renderProfilesCard();
      setSaveState(t('saved'), 'ok');
    } catch (err) {
      showError(err);
    }
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.dataset?.lensFilter !== 'query' || !e.target.closest?.('#lens-donuts') || !state.lens?.result) return;
  if (state.lensFilter.query) {
    state.lensFilter.query = '';
    e.target.value = '';
    refreshLensCompany();
  } else {
    state.lensSearchOpen = false;
    const wrap = $('#site-lens-search-wrap');
    const btn = $('#lens-donuts [data-lens-search-toggle]');
    if (wrap) wrap.hidden = true;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.focus();
    }
  }
});

document.querySelector('#todo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#todo-text').value.trim();
  if (!text) return;
  const due = $('#todo-due').value || null;
  const repeat = $('#todo-repeat').checked ? 'yearly' : null;
  if (repeat && !due) {
    $('#todo-due').setCustomValidity(tr('A yearly task needs a due date.', 'Une tâche annuelle a besoin d’une échéance.'));
    $('#todo-due').reportValidity();
    return $('#todo-due').addEventListener('input', () => $('#todo-due').setCustomValidity(''), { once: true });
  }
  state.data.todos.unshift({ text, amount: numOrNull($('#todo-amount').value), due, repeat, done: false, createdAt: new Date().toISOString() });
  e.target.reset();
  save('todos', 0);
  renderAll();
  $('#todo-text').focus();
});

document.querySelector('#goal-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#goal-name').value.trim();
  const target = numOrNull($('#goal-target').value);
  const due = $('#goal-due').value || null;
  if (!name || !target || (due && !isMonth(due))) return;
  state.data.goals ||= [];
  const picked = newGoalPicked();
  const key = newGoalKey();
  const initial = (numOrNull($('#goal-initial').value) ?? 0) + picked.reduce((s, p) => s + positionValue(p), 0);
  state.data.goals.push({
    key, name, target, due, start: TODAY,
    initial: Math.round(initial * 100) / 100, monthly: numOrNull($('#goal-monthly').value) ?? 0, comment: null,
  });
  for (const p of picked) linkToGoal(p, key);
  e.target.reset();
  $('#goal-pick').open = false;
  save('goals', 0);
  if (picked.length) save('positions', 0);
  renderAll();
});

document.querySelector('#history-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const month = $('#history-month').value;
  const total = numOrNull($('#history-total').value);
  if (!isMonth(month) || total === null) return;
  state.data.history = state.data.history.filter((h) => h.month !== month);
  state.data.history.push({ month, total, invested: null, note: $('#history-note').value.trim() || null });
  e.target.reset();
  $('#history-month').value = TODAY;
  save('history', 0);
  renderAll();
});

document.querySelector('#pocket-add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#pocket-add').value.trim();
  if (!name || state.data.targets.some((x) => x.kind === 'pocket' && x.name === name)) return;
  state.data.targets.push({ kind: 'pocket', name, pct: 0 });
  e.target.reset();
  save('targets', 0);
  renderAllocation();
});

document.addEventListener('focusout', (e) => {
  if (!e.target.matches?.('[data-note]')) return;
  const card = e.target.closest('.note');
  setTimeout(() => {
    if (card.contains(document.activeElement)) return;
    const before = state.data.notes.length;
    state.data.notes = state.data.notes.filter((n) => n.title?.trim() || n.body?.trim());
    if (state.data.notes.length !== before) renderConseils();
  });
});

async function importFile(file, { fromOnboarding = false } = {}) {
  try {
    const data = JSON.parse(await file.text());
    const names = Object.keys(data.people || {}).join(', ');
    if (!fromOnboarding && !(await askConfirm({
      title: tr('Restore backup?', 'Remplacer les données ?'),
      message: tr(`Data for ${names || '(none)'} will be restored from this file.`, `Les données de ${names || '(personne)'} seront remplacées par celles du fichier.`),
      confirmLabel: tr('Restore', 'Remplacer'),
      danger: true,
    }))) return;
    await api('/api/patrimoine-import', data);
    const meta = await api('/api/patrimoine');
    state.people = meta.people;
    state.defaultPerson = meta.defaultPerson;
    const nextId = state.people.some((p) => p.id === state.person) ? state.person : state.defaultPerson || state.people[0]?.id;
    if (nextId) {
      await loadPerson(nextId);
      setSaveState(tr('Import complete', 'Import terminé'), 'ok');
    } else {
      showOnboarding();
    }
  } catch (e) {
    if (fromOnboarding) $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(e.message)}</div>`;
    else setSaveState(`${tr('Import failed', 'Import impossible')}: ${e.message}`, 'err');
  } finally {
    if ($('#import-file')) $('#import-file').value = '';
    if ($('#onboarding-import-file')) $('#onboarding-import-file').value = '';
  }
}

function showError(e) {
  $('#page-alert').innerHTML = `<div class="alert error">${esc(e.message)}</div>`;
}

window.addEventListener('beforeunload', (e) => {
  if (pending.size) {
    flushSaves();
    e.preventDefault();
  }
});

// ------------------------------------------------------------------ privacy mask

function setMasked(on) {
  masked = on;
  try {
    localStorage.setItem('patrimoine-masked', on ? '1' : '0');
  } catch {}
  document.documentElement.classList.toggle('masked', on);
  const btn = $('#privacy-toggle');
  if (btn) {
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? t('showAmounts') : t('hideAmounts'));
    btn.title = btn.getAttribute('aria-label');
  }
  if (state.data) {
    renderAll();
    alertsUi.render();
  }
}
setMasked(masked);

// ------------------------------------------------------------------ theme

window.addEventListener('themechange', () => {
  if (state.data) RENDER[state.tab]();
});

// ------------------------------------------------------------------ startup

(async function init() {
  try {
    applyStaticI18n();
    const lang = getLang();
    for (const r of $$('input[name="wl-lang"]')) r.checked = r.value === lang;
    updatesUi.load(false).catch(() => null);
    const [meta, catalog] = await Promise.all([
      api('/api/patrimoine'),
      api('/api/catalog').catch(() => ({ indices: [] })),
      authUi.load(true).catch(() => null),
    ]);
    if (adoptServerLang(meta.lang)) return;
    state.people = meta.people || [];
    state.defaultPerson = meta.defaultPerson || null;
    state.androidPackage = meta.androidPackage || '';
    state.catalog = catalog.indices || [];
    const params = new URLSearchParams(location.search);
    let saved = null;
    try {
      saved = localStorage.getItem('patrimoine-person');
    } catch {}
    const wanted = params.get('p') || saved;
    const tab = TAB_ALIASES[params.get('onglet')] || params.get('onglet');
    if (tab && RENDER[tab]) state.tab = tab;
    $('#history-month').value = TODAY;
    if (!state.people.length) {
      renderPersonSwitch();
      showOnboarding();
      return;
    }
    const targetId = state.people.some((p) => p.id === wanted)
      ? wanted
      : (state.defaultPerson && state.people.some((p) => p.id === state.defaultPerson) ? state.defaultPerson : state.people[0].id);
    await loadPerson(targetId);
    if (location.hash === '#updates' || location.hash === '#updates-section') {
      showTab('reglages');
      $('#updates-section')?.scrollIntoView({ behavior: 'smooth' });
    }
  } catch (e) {
    showError(e);
  }
})();
