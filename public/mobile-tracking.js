// Appli mobile — « Écart à son indice » : écart de suivi réel des ETF d'un indice, frais compris,
// dans un panneau du bas à part. Ouvert depuis une ligne du portefeuille (cette ligne seule, la
// comparaison sur demande) ou depuis la fiche d'un indice (« ETF qui répliquent », « Comparer des
// ETF »). Ne charge pas la composition de l'indice. Rendu commun avec le site : tracking-ui.js.
import { PERSON, api, esc, onSheetRender, openSheet, refreshSheet, save, sheetNode, sheetOpen, sheetRenderFn, state, tr } from '/mobile-core.js';
import { bindTracking, drawTrackingChart, loadTracking, trackingHtml } from '/tracking-ui.js';

const st = { key: null, label: '', data: null, loading: false, error: '', busy: false, message: '', selected: null, picker: null, focusId: null, compare: true, back: null, chart: null };
let seq = 0;

function sheet() {
  const focus = st.focusId && !st.compare;
  return `${st.back ? `<button type="button" class="td-link td-back" data-m-td-back>${esc(`‹ ${st.back.label}`)}</button>` : ''}
    <h3>${esc(focus ? tr('Gap vs its index', 'Écart à son indice') : tr('ETFs tracking this index', 'ETF qui répliquent l’indice'))}</h3>
    <div class="sub">${esc(`${st.label} · ${tr('real gap, fees included', 'écart réel, frais compris')}`)}</div>
    <div class="m-td td-panel" id="m-td-panel">${trackingHtml(st.data, {
      mobile: true, loading: st.loading, error: st.error, busy: st.busy, message: st.message, picker: st.picker,
      usedTd: state.data?.settings?.backtestTd || {}, canUse: !!state.data, focusId: st.focusId, compare: st.compare,
    })}</div>`;
}

const isShown = () => sheetOpen() && !!sheetNode()?.querySelector('#m-td-panel');

onSheetRender((el) => {
  const box = el.querySelector('#m-td-panel');
  try { st.chart?.destroy(); } catch {}
  st.chart = null;
  if (!box) return;
  st.chart = drawTrackingChart(box.querySelector('#td-chart'), st.data);
  bindTracking(box, {
    api,
    st,
    render: refreshSheet,
    reload: () => load({ keep: true }),
    useInBacktest: state.data
      ? (key, td) => {
        state.data.settings.backtestTd = { ...(state.data.settings.backtestTd || {}), [key]: td };
        save('settings', 0);
      }
      : null,
  });
  el.querySelector('[data-m-td-back]')?.addEventListener('click', () => st.back?.open());
});

async function load({ keep = false } = {}) {
  const k = st.key;
  const n = ++seq;
  st.loading = true;
  if (!keep) st.data = null;
  if (isShown()) refreshSheet();
  try {
    const data = await loadTracking(api, k, PERSON, st.selected);
    if (n === seq && st.key === k) st.data = data;
  } catch (e) {
    if (n === seq && st.key === k) st.error = e.message;
  } finally {
    if (n === seq && st.key === k) {
      st.loading = false;
      if (isShown()) refreshSheet();
    }
  }
}

/**
 * Ouvre le panneau. key : indice (« msci_usa_x2 » pour une ligne ×2) ; label : son nom ; isin : la
 * ligne d'où l'on vient (vue de cette ligne seule) ; backLabel : texte du lien qui ramène au
 * panneau ouvert avant (rien : pas de lien).
 */
export function openTrackingSheet(key, { label = '', isin = null, backLabel = '' } = {}) {
  const prev = sheetOpen() ? sheetRenderFn() : null;
  Object.assign(st, {
    key, label: label || key, data: null, error: '', message: '', busy: false, picker: null,
    focusId: isin || null, compare: !isin, selected: isin ? [isin] : null,
    back: prev && backLabel ? { label: backLabel, open: () => openSheet(prev) } : null,
  });
  openSheet(sheet);
  load();
}

// Bouton « Écart à son indice » d'une ligne du portefeuille.
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-m-td-measure]');
  if (!el) return;
  openTrackingSheet(el.dataset.mTdMeasure, { label: el.dataset.mTdLabel, isin: el.dataset.mTdIsin || null, backLabel: el.dataset.mTdFrom || '' });
});
