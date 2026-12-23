// Wealth Lens desktop UI: single-profile net worth, portfolio, budget, backtest, and rebalance tracker.
// Data is stored in SQLite via the Node backend; edits auto-save after a short debounce.
// Entry module: wires the sub-UIs, tab routing, privacy mask and startup; each tab lives in its own patrimoine-*.js module.
import { setupPerf } from '/patrimoine-perf.js';
import { setupBacktest } from '/patrimoine-backtest.js';
import { setupRebalances } from '/patrimoine-rebalances.js';
import { setupIndicesSettings } from '/patrimoine-indices.js';
import { setupTrackingDrawer } from '/patrimoine-tracking.js';
import { setupHistoryImport } from '/patrimoine-history-import.js';
import { initAlerts } from '/patrimoine-alerts-ui.js';
import { initBank } from '/patrimoine-bank-ui.js';
import { initBudget } from '/patrimoine-budget.js';
import { initIndicators } from '/patrimoine-indicators-ui.js';
import { initMcpUi } from '/patrimoine-mcp-ui.js';
import { initAuthUi } from '/patrimoine-auth-ui.js';
import { initDesktopUpdatesUi } from '/updates-ui.js';
import { askConfirm } from '/confirm-dialog.js';
import { adoptServerLang, applyStaticI18n, getLang, t, tr } from '/i18n-client.js';
import {
  $, $$, TODAY, api, esc, euro, flushSaves, maskText, masked, pct, pending, save, sendWithPair, setMaskedValue, setSaveState, signedEuro, signedPct, state, unitPrice,
} from '/patrimoine-core.js';
import { loadSafety, loadToday, renderKpis, renderPersonSwitch, renderProfilesCard, renderSynthese, renderWidgetCard } from '/patrimoine-overview.js';
import { autoRefreshPrices, loadPriceChanges, renderPositions } from '/patrimoine-positions.js';
import { renderAllocation } from '/patrimoine-allocation.js';
import { initTargetPlan } from '/patrimoine-target-plan.js';
import { renderConseils, renderGoals, renderTodos } from '/patrimoine-goals-ui.js';
import { renderProjection, renderProjectionNumbers, renderRente, renderRenteSliders } from '/patrimoine-projection.js';
import { renderAnalyse } from '/patrimoine-lens.js';
import { bindEvents } from '/patrimoine-events.js';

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
  positions: () => state.data?.positions || [],
  savePositions: () => save('positions', 0),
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

// « Écart à son indice » (ligne du portefeuille, fiche d'un indice) : dans le volet latéral.
setupTrackingDrawer({
  api: (path, body) => api(path, body),
  esc,
  person: () => state.person,
  backtestTd: () => state.data?.settings?.backtestTd || {},
  // Écart de suivi mesuré : repris par la stratégie « Ma cible » du backtest.
  useInBacktest: (key, td) => {
    if (!state.data) return;
    state.data.settings.backtestTd = { ...(state.data.settings.backtestTd || {}), [key]: td };
    save('settings', 0);
  },
  openDrawer: () => {
    state.posOpen = null;
    state.allocOpen = null;
    state.planDraft = null;
    if ($('#pos-drawer').hidden) state.posDrawerReturn = document.activeElement;
    $('#pos-drawer').hidden = false;
    $('#pos-drawer-bg').hidden = false;
    document.body.classList.add('drawer-open');
    for (const row of document.querySelectorAll('tr[data-pos-open]')) row.classList.remove('open');
    requestAnimationFrame(() => $('#pos-drawer').classList.add('in'));
    $('#pos-drawer-close').focus({ preventScroll: true });
  },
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

// ------------------------------------------------------------------ routing & lifecycle

const perf = setupPerf({ state, api, save, esc, euro, pct, signedPct, signedEuro, maskText, unitPrice, onPositionsChanged: () => renderKpis(), onPrices: () => {
  if (state.tab === 'projection') renderProjectionNumbers();
  if (state.tab === 'rente') renderRente();
} });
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
  projection: () => (perf.loadPrices(), renderProjection()),
  rente: () => (perf.loadPrices(), renderRenteSliders(), renderRente()),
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
  // Retour à la Synthèse : budget ou réglages ont pu changer entre-temps.
  if (tab === 'synthese' && state.tab !== tab) loadSafety();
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
  state.safety = null;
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
  loadSafety();
  alertsUi.load();
  budgetUi.preloadBadge();
  autoRefreshPrices();
}

// ------------------------------------------------------------------ événements

bindEvents();
// Réglages ou positions enregistrés : la jauge du matelas de sécurité suit.
document.addEventListener('wl:saved', (e) => ['settings', 'positions', 'journal'].includes(e.detail.collection) && loadSafety());
initTargetPlan();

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
  setMaskedValue(on);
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

export {
  alertsUi, authUi, backtestUi, historyImportUi, importFile, indicesUi, loadPerson, perf, renderAll, setMasked, showError, showGroup, showOnboarding, showTab,
};
