// Site — « Écart à son indice » : écart de suivi réel des ETF d'un indice, frais compris, dans le
// volet latéral. Ouvert depuis une ligne du portefeuille (cette ligne seule, la comparaison sur
// demande) ou depuis la fiche d'un indice (« ETF qui répliquent », « Comparer des ETF »). Ne charge
// pas la composition de l'indice. Rendu commun avec l'appli : tracking-ui.js.
import { tr } from '/i18n-client.js';
import { bindTracking, drawTrackingChart, loadTracking, trackingHtml } from '/tracking-ui.js';

const $ = (sel) => document.querySelector(sel);
let deps = null;
let seq = 0;
const st = { key: null, label: '', data: null, loading: false, error: '', busy: false, message: '', selected: null, picker: null, focusId: null, compare: true, back: null, chart: null };

/**
 * deps : { api, esc, person(), backtestTd(), useInBacktest(key, td), openDrawer(), closeDrawer() }.
 */
export function setupTrackingDrawer(d) {
  deps = d;
}

const isOpen = () => !$('#pos-drawer').hidden && $('#pos-drawer-body')?.querySelector('#td-panel');

function render() {
  const body = $('#pos-drawer-body');
  if (!body || !st.key) return;
  try { st.chart?.destroy(); } catch {}
  st.chart = null;
  const { esc } = deps;
  const focus = st.focusId && !st.compare;
  $('#pos-drawer-title').innerHTML = `<span>${esc(focus ? tr('Gap vs its index', 'Écart à son indice') : tr('ETFs tracking this index', 'ETF qui répliquent l’indice'))}<small>${esc(`${st.label} · ${tr('real gap, fees included', 'écart réel, frais compris')}`)}</small></span>`;
  body.innerHTML = `${st.back ? `<button type="button" class="td-link td-back" data-td-drawer-back>${esc(`‹ ${st.back.label}`)}</button>` : ''}
    <div class="td-panel td-narrow" id="td-panel">${trackingHtml(st.data, {
      loading: st.loading, error: st.error, busy: st.busy, message: st.message, picker: st.picker,
      usedTd: deps.backtestTd() || {}, canUse: !!deps.useInBacktest, focusId: st.focusId, compare: st.compare,
    })}</div>`;
  const box = body.querySelector('#td-panel');
  st.chart = drawTrackingChart(box.querySelector('#td-chart'), st.data);
  bindTracking(box, { api: deps.api, st, render, reload: () => load({ keep: true }), useInBacktest: deps.useInBacktest });
  body.querySelector('[data-td-drawer-back]')?.addEventListener('click', () => st.back?.open());
}

async function load({ keep = false } = {}) {
  const k = st.key;
  const n = ++seq;
  st.loading = true;
  if (!keep) st.data = null;
  render();
  try {
    const data = await loadTracking(deps.api, k, deps.person(), st.selected);
    if (n === seq && st.key === k) st.data = data;
  } catch (e) {
    if (n === seq && st.key === k) st.error = e.message;
  } finally {
    if (n === seq && st.key === k) {
      st.loading = false;
      if (isOpen()) render();
    }
  }
}

/**
 * Ouvre le volet. key : indice (« msci_usa_x2 » pour une ligne ×2) ; label : son nom ; isin : la
 * ligne d'où l'on vient (vue de cette ligne seule) ; back : { label, open() } pour y revenir.
 */
export function openTrackingDrawer(key, { label = '', isin = null, back = null } = {}) {
  if (!deps) return;
  Object.assign(st, {
    key, label: label || key, data: null, error: '', message: '', busy: false, picker: null,
    focusId: isin || null, compare: !isin, selected: isin ? [isin] : null, back,
  });
  deps.openDrawer();
  render();
  load();
}
