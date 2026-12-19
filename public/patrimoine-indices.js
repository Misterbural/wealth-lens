// Desktop Settings > Index Data card + dedicated openable per-index page:
// source used & fallback chain, last sync date, interactive composition donuts
// (Companies / Countries & Zones / Sectors via lens-donut.js), and rebalance history.

import { askConfirm } from '/confirm-dialog.js';
import { bindIsharesWarning, isharesWarningHtml } from '/etf-source-warning.js';
import { labelCountry, labelSector, locale, t, tr } from '/i18n-client.js';
import { drawLensDonuts, lensDonutsHtml, revealLensCard, updateLensCompanyCard } from '/lens-donut.js';
import { bindTracking, drawTrackingChart, loadTracking, trackingHtml } from '/tracking-ui.js';

const UNKNOWN = 'Non renseigné';
const DONUT_GROUP = 'idx-detail';
const DONUT_PREFIX = 'idx-lens';

export function setupIndicesSettings({ api, esc, showTab, onRebalancesChanged = () => {}, onIndicesChanged = () => {}, person = () => null, backtestTd = () => ({}), useInBacktest = null }) {
  const local = {
    listLoaded: false,
    listLoading: false,
    cadence: 'daily',
    indices: [],
    listError: '',
    activeKey: null,
    detail: null,
    detailLoading: false,
    syncing: false,
    watchBusy: false,
    detailError: '',
    detailMessage: '',
    logos: null,
    charts: [],
    lensOpen: {},
    lensFilter: {},
    lensSearchOpen: false,
    lensGeo: 'country',
    rebDate: null,
    rebDetail: null,
    rebLoading: false,
    rebTab: 'entries',
    fundDate: null,
    fundDetail: null,
    fundLoading: false,
    fundTab: 'entries',
    cmpOpen: false,
    cmpA: 'msci_world',
    cmpB: 'sp500',
    cmpData: null,
    cmpLoading: false,
    cmpError: '',
    cmpTab: 'companies',
    cmpSort: 'diff',
    cmpQuery: '',
    available: [],
    addOpen: false,
    addBusy: false,
    addError: '',
    addDraft: { key: '', label: '', url: '', code: '', etfs: '' },
    removeBusy: false,
    tdPickOpen: false,
    td: { key: null, data: null, loading: false, error: '', busy: false, message: '', chart: null, scroll: false, open: false, selected: null, picker: null },
  };

  const nf = (v, d = 2) => Number(v || 0).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
  const pct = (v, d = 2) => `${nf(v, d)}%`;
  const pts = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf(Math.abs(v), d)} pt`;
  const fmtDate = (d, short = false) => {
    if (!d) return '—';
    const iso = String(d).length <= 10 ? `${d}T12:00:00Z` : d;
    return new Date(iso).toLocaleDateString(locale(), {
      timeZone: 'UTC',
      day: 'numeric',
      month: short ? 'short' : 'long',
      year: 'numeric',
    });
  };
  const fmtDateTime = (iso) => {
    if (!iso) return tr('Not synced yet', 'Non synchronisé');
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return String(iso);
    // Date-only midnight UTC (e.g. monthly active fund report) -> show date cleanly.
    if (/T00:00:00(\.000)?Z$/.test(String(iso))) return fmtDate(String(iso).slice(0, 10), true);
    return dt.toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const cadenceLabel = (c) => {
    if (c === 'monthly') return t('rebalancesCadenceMonthly');
    if (c === 'daily') return t('rebalancesCadenceDaily');
    return t('rebalancesCadenceBimonthly');
  };
  const sourceBadge = (kind) => {
    if (kind === 'report') return { cls: 'report', label: tr('Active fund', 'Fonds actif') };
    if (kind === 'official') return { cls: 'official', label: tr('Official', 'Officiel') };
    if (kind === 'msci') return { cls: 'msci', label: 'MSCI' };
    return { cls: 'etf', label: tr('Physical ETF', 'ETF physique') };
  };
  const originLabel = (origin) => {
    if (origin === 'live' || origin === 'live-cache') return tr('Live fetch', 'Direct');
    if (origin === 'cache') return tr('Cached in SQLite', 'Cache SQLite');
    if (origin === 'snapshot') return tr('Rebalance snapshot', 'Instantané rebalancement');
    if (origin === 'report') return tr('Monthly fund report', 'Rapport mensuel');
    return tr('Not synced', 'Non synchronisé');
  };

  const listBox = () => document.querySelector('#indices-card');
  const detailBox = () => document.querySelector('#index-detail-page');
  const settingsPanel = () => document.querySelector('#tab-reglages');

  function indexHref(key) {
    const u = new URL(location.href);
    u.searchParams.set('onglet', 'reglages');
    u.searchParams.set('indice', key);
    u.searchParams.delete('compare');
    u.hash = '';
    return `${u.pathname}${u.search}`;
  }

  function syncUrl({ indice = null, compare = null } = {}, { push = true } = {}) {
    try {
      const u = new URL(location.href);
      u.searchParams.set('onglet', 'reglages');
      if (indice) u.searchParams.set('indice', indice);
      else u.searchParams.delete('indice');
      if (compare) u.searchParams.set('compare', compare);
      else u.searchParams.delete('compare');
      u.hash = '';
      const target = `${u.pathname}${u.search}`;
      if (push) history.pushState({ indice, compare }, '', target);
      else history.replaceState({ indice, compare }, '', target);
    } catch {}
  }

  function destroyCharts() {
    for (const c of local.charts) {
      try { c.destroy(); } catch {}
    }
    local.charts = [];
  }

  function buildLensCur(comp) {
    if (!comp?.companies?.length) return null;
    return {
      total: 100,
      companies: comp.companies.map((c) => ({
        company: c.company,
        pct: c.pct,
        amount: c.pct,
        country: c.country || UNKNOWN,
        sector: c.sector || UNKNOWN,
      })),
      by: {
        company: comp.companies.map((c) => ({ label: c.company, pct: c.pct, amount: c.pct })),
        country: (comp.byCountry || []).map((g) => ({ label: g.label, pct: g.pct, amount: g.pct })),
        sector: (comp.bySector || []).map((g) => ({ label: g.label, pct: g.pct, amount: g.pct })),
      },
    };
  }

  async function loadList({ force = false } = {}) {
    if (local.listLoading && !force) return;
    local.listLoading = true;
    local.listError = '';
    renderListHtml();
    try {
      const r = await api('/api/indices');
      local.cadence = r.cadence || 'daily';
      local.indices = r.indices || [];
      local.available = r.available || [];
      local.listLoaded = true;
    } catch (e) {
      local.listError = e.message;
    } finally {
      local.listLoading = false;
      renderListHtml();
    }
  }

  function renderListHtml() {
    const box = listBox();
    if (!box) return;
    if (local.listLoading && !local.listLoaded) {
      box.innerHTML = `<p class="muted small">${esc(t('loading'))}</p>`;
      return;
    }
    if (local.listError) {
      box.innerHTML = `<div class="alert error">${esc(local.listError)}</div>`;
      return;
    }
    const items = local.indices || [];
    const cards = items
      .map((ix) => {
        const badge = sourceBadge(ix.activeSource?.kind);
        const rebBadge = ix.rebalance?.watched
          ? `<span class="idx-watch-pill on">${esc(
              ix.rebalance.eventsCount > 0
                ? tr(`Watched · ${ix.rebalance.eventsCount} evt`, `Suivi · ${ix.rebalance.eventsCount} chang.`)
                : tr('Watched', 'Suivi'),
            )}</span>`
          : ix.kind === 'active'
            ? `<span class="idx-watch-pill muted">${esc(
                ix.reportsCount > 0
                  ? tr(`${ix.reportsCount} report${ix.reportsCount > 1 ? 's' : ''}`, `${ix.reportsCount} rapport${ix.reportsCount > 1 ? 's' : ''}`)
                  : tr('Monthly report', 'Rapport mensuel'),
              )}</span>`
            : '';
        const countTxt = ix.count ? `${Number(ix.count).toLocaleString(locale())} ${tr('companies', 'sociétés')}` : tr('Click to sync', 'Cliquer pour charger');
        const syncTxt = ix.syncedAt
          ? `${tr('Synced', 'Synchro')} ${fmtDateTime(ix.syncedAt)}`
          : tr('Not synced yet', 'Non synchronisé');
        return `<a class="idx-card" href="${esc(indexHref(ix.key))}" data-idx-open="${esc(ix.key)}">
          <div class="idx-card-top">
            <strong class="idx-card-name">${esc(ix.label)}</strong>
            <span class="idx-card-right">${rebBadge}<span class="idx-arrow" aria-hidden="true">→</span></span>
          </div>
          <div class="idx-card-src muted small">
            <span class="reb-src-pill ${badge.cls}">${esc(badge.label)}</span>
            <span class="idx-src-label">${esc(ix.activeSource?.label || ix.etfs || '—')}</span>
          </div>
          <div class="idx-card-foot muted small">
            <span>${esc(syncTxt)}</span>
            <span>${esc(countTxt)}</span>
          </div>
        </a>`;
      })
      .join('');

    box.innerHTML = `<div class="idx-list-head">
        <div class="idx-list-meta">
          <span class="muted small">${esc(tr(`${items.length} indices & funds available — click any entry to open its dedicated page.`, `${items.length} indices et fonds disponibles — cliquez sur un indice pour ouvrir sa fiche complète.`))}</span>
          <span class="reb-cadence-pill">${esc(cadenceLabel(local.cadence))}</span>
        </div>
        <div class="idx-page-actions">
          <button type="button" class="btn-secondary" id="idx-add-toggle" aria-expanded="${local.addOpen}">＋ ${esc(tr('Add an index', 'Ajouter un indice'))}</button>
          <button type="button" class="btn-secondary" id="idx-open-compare">⇄ ${esc(tr('Compare two indices', 'Comparer deux indices'))}</button>
          <button type="button" class="btn-secondary" id="idx-td-pick" aria-expanded="${local.tdPickOpen}">⇄ ${esc(tr('Compare ETFs', 'Comparer des ETF'))}</button>
          <button type="button" class="btn-secondary" id="idx-list-refresh">${esc(t('refresh'))}</button>
        </div>
      </div>
      ${local.addOpen ? renderAddFormHtml() : ''}
      ${local.tdPickOpen ? `<div class="td-pick"><span class="muted small">${esc(tr('Which index do the ETFs track?', 'Quel indice répliquent les ETF ?'))}</span> ${items.map((x) => `<button type="button" class="chip" data-idx-td-open="${esc(x.key)}">${esc(x.label)}</button>`).join(' ')}</div>` : ''}
      <div class="idx-grid">${cards || `<p class="muted small">${esc(t('none'))}</p>`}</div>`;

    box.querySelector('#idx-add-toggle')?.addEventListener('click', () => {
      local.addOpen = !local.addOpen;
      local.addError = '';
      renderListHtml();
    });
    bindIsharesWarning(box.querySelector('#idx-add-url'), box.querySelector('.idx-add-panel [data-ishares-warn]'));
    box.querySelector('#idx-add-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = (id) => box.querySelector(id)?.value.trim() || '';
      local.addDraft = { key: val('#idx-add-key'), label: val('#idx-add-label'), url: val('#idx-add-url'), code: val('#idx-add-code'), etfs: val('#idx-add-etfs') };
      addIndex();
    });

    box.querySelector('#idx-open-compare')?.addEventListener('click', () => {
      const defA = items.some((x) => x.key === 'msci_world') ? 'msci_world' : items[0]?.key || '';
      const defB = items.some((x) => x.key === 'sp500' && x.key !== defA) ? 'sp500' : items.find((x) => x.key !== defA)?.key || '';
      openCompare(defA, defB);
    });
    box.querySelector('#idx-list-refresh')?.addEventListener('click', () => loadList({ force: true }));
    box.querySelector('#idx-td-pick')?.addEventListener('click', () => {
      local.tdPickOpen = !local.tdPickOpen;
      renderListHtml();
    });
    for (const b of box.querySelectorAll('[data-idx-td-open]')) b.addEventListener('click', () => openIndex(b.dataset.idxTdOpen, { tracking: true }));
    for (const a of box.querySelectorAll('[data-idx-open]')) {
      a.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        openIndex(a.dataset.idxOpen);
      });
    }
  }

  // ------------------------------------------------------------------ Add / remove indices

  function renderAddFormHtml() {
    const d = local.addDraft;
    const catOpts = (local.available || [])
      .map((c) => `<option value="${esc(c.key)}"${d.key === c.key ? ' selected' : ''}>${esc(c.label)}${c.etfs ? ` — ${esc(c.etfs)}` : ''}</option>`)
      .join('');
    const busy = local.addBusy ? 'disabled' : '';
    return `<div class="idx-add-panel">
        ${local.addError ? `<div class="alert error">${esc(local.addError)}</div>` : ''}
        <form class="reb-add-form" id="idx-add-form">
          ${catOpts ? `<label class="reb-field-cat">${esc(tr('Hidden default index', 'Indice par défaut masqué'))}
            <select id="idx-add-key" ${busy}><option value="">— ${esc(tr('Or create your own below…', 'Ou créez le vôtre ci-dessous…'))}</option>${catOpts}</select>
          </label>` : ''}
          <label class="reb-field-label">${esc(tr('Name', 'Nom'))}
            <input id="idx-add-label" value="${esc(d.label)}" maxlength="120" placeholder="${esc(tr('e.g. MSCI Europe Small Cap', 'ex. MSCI Europe Small Cap'))}" ${busy}>
          </label>
          <label class="reb-field-url">${esc(tr('Data source: physical ETF holdings link', 'Source des données : lien des positions d’un ETF physique'))}
            <input id="idx-add-url" type="url" value="${esc(d.url)}" placeholder="https://etf.dws.com/… · https://www.ssga.com/… · CSV / XLSX" ${busy}>
          </label>
          <label class="reb-field-code">${esc(tr('MSCI code (MSCI index)', 'Code MSCI (indice MSCI)'))}
            <input id="idx-add-code" value="${esc(d.code)}" inputmode="numeric" placeholder="${esc(tr('e.g. 990100', 'ex. 990100'))}" ${busy}>
          </label>
          <label class="reb-field-url">${esc(tr('Replicating ETFs (optional)', 'ETF qui le répliquent (facultatif)'))}
            <input id="idx-add-etfs" value="${esc(d.etfs)}" maxlength="200" ${busy}>
          </label>
          <button type="submit" class="btn-primary reb-field-submit" ${busy}>${esc(local.addBusy ? tr('Adding…', 'Ajout…') : tr('Add', 'Ajouter'))}</button>
        </form>
        ${isharesWarningHtml(d.url, esc)}
        <p class="muted small reb-form-hint">${esc(tr(
          'Name the index and give its data source: the daily holdings of a physical ETF replicating it (CSV, XLSX or JSON link, or an Xtrackers product page, converted automatically), plus its MSCI code for an MSCI index (fallback source, and MSCI classification for countries and sectors). Use Xtrackers, SPDR or Amundi (physical) files: iShares refuses requests coming from a server.',
          'Nommez l’indice et indiquez sa source : les positions du jour d’un ETF physique qui le réplique (lien CSV, XLSX ou JSON, ou page produit Xtrackers, convertie automatiquement), et son code MSCI s’il s’agit d’un indice MSCI (source de secours, et classification MSCI des pays et secteurs). Utilisez les fichiers Xtrackers, SPDR ou Amundi (physique) : iShares refuse les requêtes venant d’un serveur.',
        ))}</p>
      </div>`;
  }

  async function addIndex() {
    if (local.addBusy) return;
    const d = local.addDraft;
    local.addBusy = true;
    local.addError = '';
    renderListHtml();
    try {
      const body = d.key ? { op: 'add', key: d.key } : { op: 'add', label: d.label, url: d.url, code: d.code, etfs: d.etfs };
      const r = await api('/api/indices', body);
      local.addDraft = { key: '', label: '', url: '', code: '', etfs: '' };
      local.addOpen = false;
      local.indices = r.list?.indices || local.indices;
      local.available = r.list?.available || local.available;
      onIndicesChanged();
      if (r.key) {
        local.addBusy = false;
        openIndex(r.key);
        return;
      }
    } catch (e) {
      local.addError = e.message;
    } finally {
      local.addBusy = false;
      if (!local.activeKey) renderListHtml();
    }
  }

  async function removeCurrentIndex() {
    const d = local.detail;
    if (!d || local.removeBusy) return;
    const ok = await askConfirm({
      title: tr('Remove from the list', 'Retirer de la liste'),
      message: d.userDefined
        ? tr(`Delete the custom index “${d.label}” and its cached composition?`, `Supprimer l’indice personnalisé « ${d.label} » et sa composition en cache ?`)
        : tr(`Hide “${d.label}” from the list? You can add it back at any time from “Add an index”.`, `Masquer « ${d.label} » de la liste ? Vous pourrez le rajouter à tout moment via « Ajouter un indice ».`),
      confirmLabel: d.userDefined ? t('delete') : tr('Remove', 'Retirer'),
      danger: Boolean(d.userDefined),
    });
    if (!ok) return;
    local.removeBusy = true;
    renderDetail();
    try {
      await api('/api/indices', { op: 'remove', key: d.key });
      onIndicesChanged();
      local.removeBusy = false;
      closeIndex();
    } catch (e) {
      local.removeBusy = false;
      local.detailError = e.message;
      renderDetail();
    }
  }

  async function selectRebalanceEvent(key, date, redraw = true) {
    local.rebDate = date;
    local.rebDetail = null;
    local.rebLoading = true;
    if (redraw === true) renderDetail();
    let detail = null;
    try {
      const qs = new URLSearchParams({ indice: key, date });
      detail = await api(`/api/rebalances/detail?${qs}`);
    } catch {
      detail = null;
    }
    // Une autre fiche ou un autre événement a été ouvert entre-temps : on ne touche à rien.
    if (local.activeKey !== key || local.rebDate !== date) return;
    local.rebDetail = detail;
    local.rebLoading = false;
    if (redraw) renderDetail();
  }

  async function selectFundReport(key, date, redraw = true) {
    local.fundDate = date;
    local.fundDetail = null;
    local.fundLoading = true;
    if (redraw === true) renderDetail();
    let detail = null;
    try {
      const qs = date ? `?${new URLSearchParams({ date })}` : '';
      detail = await api(`/api/indices/${encodeURIComponent(key)}/history${qs}`);
    } catch {
      detail = null;
    }
    if (local.activeKey !== key || local.fundDate !== date) return;
    local.fundDetail = detail;
    local.fundLoading = false;
    if (redraw) renderDetail();
  }

  async function openIndex(key, { push = true, tracking = false } = {}) {
    const k = String(key || '').trim();
    if (!k) return closeIndex({ push });
    // La carte des ETF reste fermée (et non chargée) tant qu'on ne l'ouvre pas : la fiche s'affiche plus vite.
    resetTd(tracking);
    if (tracking) loadTd(k);
    local.cmpOpen = false;
    local.activeKey = k;
    local.detail = null;
    local.detailLoading = true;
    local.detailError = '';
    local.detailMessage = '';
    local.lensOpen = {};
    local.lensFilter = {};
    local.lensSearchOpen = false;
    local.rebDate = null;
    local.rebDetail = null;
    local.rebTab = 'entries';
    local.fundDate = null;
    local.fundDetail = null;
    local.fundTab = 'entries';

    const panel = settingsPanel();
    if (panel) panel.classList.add('idx-detail-open');
    const dBox = detailBox();
    if (dBox) dBox.hidden = false;
    syncUrl({ indice: k }, { push });
    renderDetail();

    try {
      const [detail, logos] = await Promise.all([
        api(`/api/indices/${encodeURIComponent(k)}`),
        local.logos || import('/company-logos.js').catch(() => null),
      ]);
      if (local.activeKey !== k || local.cmpOpen) return;
      local.detail = detail;
      local.logos = logos;
      // Le détail du dernier rebalancement arrive après : la fiche s'affiche sans l'attendre.
      const latestEv = detail.rebalance?.events?.[0];
      if (latestEv) {
        local.rebDate = latestEv.after;
        local.rebLoading = true;
        selectRebalanceEvent(k, latestEv.after, 'end');
      }
      const latestFundRep = detail.kind === 'active' ? (detail.fundHistory?.reports || []).find((r) => !r.first) : null;
      if (latestFundRep) {
        local.fundDate = latestFundRep.asOf;
        local.fundLoading = true;
        selectFundReport(k, latestFundRep.asOf, 'end');
      }
    } catch (e) {
      if (local.activeKey !== k || local.cmpOpen) return;
      local.detailError = e.message;
    } finally {
      if (local.activeKey === k && !local.cmpOpen) {
        local.detailLoading = false;
        renderDetail();
        window.scrollTo?.({ top: 0, behavior: 'instant' });
      }
    }
  }

  function closeIndex({ push = true } = {}) {
    destroyCharts();
    local.activeKey = null;
    local.cmpOpen = false;
    local.detail = null;
    local.cmpData = null;
    local.fundDetail = null;
    local.detailError = '';
    local.detailMessage = '';
    local.cmpError = '';
    const panel = settingsPanel();
    if (panel) panel.classList.remove('idx-detail-open');
    const dBox = detailBox();
    if (dBox) {
      dBox.hidden = true;
      dBox.innerHTML = '';
    }
    if (push !== null) syncUrl({}, { push: Boolean(push) });
    loadList({ force: true });
  }

  async function syncCurrentIndex() {
    if (!local.activeKey || local.syncing) return;
    const k = local.activeKey;
    local.syncing = true;
    local.detailError = '';
    local.detailMessage = '';
    renderDetail();
    try {
      const updated = await api(`/api/indices/${encodeURIComponent(k)}/sync`, {});
      if (local.activeKey !== k) return;
      local.detail = updated;
      if (updated.syncError) {
        local.detailError = updated.syncError;
      } else {
        local.detailMessage = tr(
          `Synchronized from ${updated.source?.usedLabel || 'source'}.`,
          `Synchronisé depuis ${updated.source?.usedLabel || 'la source'}.`,
        );
      }
      const latestEv = updated.rebalance?.events?.[0];
      if (latestEv) await selectRebalanceEvent(k, latestEv.after, false);
      const latestFundRep = updated.kind === 'active' ? (updated.fundHistory?.reports || []).find((r) => !r.first) : null;
      if (latestFundRep) await selectFundReport(k, latestFundRep.asOf, false);
      onRebalancesChanged();
    } catch (e) {
      local.detailError = e.message;
    } finally {
      if (local.activeKey === k) {
        local.syncing = false;
        renderDetail();
      }
    }
  }

  async function toggleWatch() {
    const d = local.detail;
    if (!d || local.watchBusy) return;
    if (d.rebalance?.watched) {
      const ok = await askConfirm({
        title: t('rebalancesRemove'),
        message: t('rebalancesRemoveConfirm', { name: d.label }),
        confirmLabel: t('delete'),
        danger: true,
      });
      if (!ok) return;
    }
    local.watchBusy = true;
    local.detailError = '';
    local.detailMessage = '';
    renderDetail();
    try {
      if (d.rebalance?.watched) {
        await api('/api/rebalances', { op: 'remove', key: d.key });
        local.detailMessage = tr('Rebalance tracking disabled for this index.', 'Suivi des rebalancements désactivé pour cet indice.');
      } else {
        await api('/api/rebalances', { op: 'add', key: d.key });
        local.detailMessage = tr('Rebalance tracking enabled (2×/month). Click "Synchronize" to capture the baseline.', 'Suivi des rebalancements activé (2×/mois). Cliquez sur « Synchroniser » pour enregistrer le relevé initial.');
      }
      const refreshed = await api(`/api/indices/${encodeURIComponent(d.key)}?cached=1`);
      local.detail = refreshed;
      local.rebDate = null;
      local.rebDetail = null;
      onRebalancesChanged();
    } catch (e) {
      local.detailError = e.message;
    } finally {
      local.watchBusy = false;
      renderDetail();
    }
  }

  function refreshCompanyDonutOnly() {
    const cur = buildLensCur(local.detail?.composition);
    if (!cur) return;
    const chart = updateLensCompanyCard({
      cur,
      tgt: null,
      withTarget: false,
      expanded: local.lensOpen,
      filter: local.lensFilter,
      fmt: { pct },
      logos: local.logos,
      prefix: DONUT_PREFIX,
      group: DONUT_GROUP,
      shareLabel: tr('of index', 'de l’indice'),
    });
    local.charts = local.charts.filter((c) => c?.canvas?.isConnected);
    if (chart) local.charts.push(chart);
  }

  function renderRebalanceDiffHtml() {
    const rd = local.rebDetail;
    if (local.rebLoading) return `<p class="muted small" style="margin-top:12px">${esc(t('loading'))}</p>`;
    if (!rd) return '';
    const diffCell = (v) => `<td class="num diff ${v > 0.005 ? 'pos' : v < -0.005 ? 'neg' : ''}">${pts(v)}</td>`;
    const bar = (v, max) => `<div class="reb-bar-cell"><span>${pct(v)}</span><div class="reb-bar" style="width:${Math.max(1, (v / max) * 76)}px"></div></div>`;
    const entered = new Set(rd.entries.map((r) => r.company));
    const left = new Set(rd.exits.map((r) => r.company));
    const topList = (rows, field, mark, cls) =>
      rows
        .map((r) => `<li><span>${esc(r.company)}${mark.has(r.company) ? ` <span class="reb-badge ${cls}">${esc(cls === 'new' ? tr('in', 'entrée') : tr('out', 'sortie'))}</span>` : ''}</span><span class="num">${pct(r[field])}</span></li>`)
        .join('');

    const TABS = {
      entries: {
        label: t('rebalancesEntries'),
        head: [tr('Company', 'Société'), tr('Country', 'Pays'), tr('Sector', 'Secteur'), tr('Weight after', 'Poids après')],
        rows: rd.entries.map((r) => [r.company, labelCountry(r.country), labelSector(r.sector), r.afterPct]),
      },
      exits: {
        label: t('rebalancesExits'),
        head: [tr('Company', 'Société'), tr('Country', 'Pays'), tr('Sector', 'Secteur'), tr('Weight before', 'Poids avant')],
        rows: rd.exits.map((r) => [r.company, labelCountry(r.country), labelSector(r.sector), r.beforePct]),
      },
      changes: {
        label: t('rebalancesWeightChanges'),
        head: [tr('Company', 'Société'), tr('Country', 'Pays'), t('rebalancesBefore'), t('rebalancesAfter'), tr('Diff', 'Écart')],
        rows: rd.changes.slice(0, 80).map((r) => [r.company, labelCountry(r.country), r.beforePct, r.afterPct, { diff: r.diffPct }]),
      },
      sectors: {
        label: t('rebalancesSectors'),
        head: [tr('Sector', 'Secteur'), t('rebalancesBefore'), t('rebalancesAfter'), tr('Diff', 'Écart')],
        rows: rd.bySector.map((g) => [labelSector(g.label), g.beforePct, g.afterPct, { diff: g.diffPct }]),
      },
      countries: {
        label: t('rebalancesCountries'),
        head: [tr('Country', 'Pays'), t('rebalancesBefore'), t('rebalancesAfter'), tr('Diff', 'Écart')],
        rows: rd.byCountry.map((g) => [labelCountry(g.label), g.beforePct, g.afterPct, { diff: g.diffPct }]),
      },
    };
    const curTab = TABS[local.rebTab] || TABS.entries;
    const max = Math.max(1e-9, ...curTab.rows.flatMap((r) => r.filter((c) => typeof c === 'number')));
    const tableHead = `<thead><tr>${curTab.head.map((h, i) => `<th class="${i && (typeof curTab.rows[0]?.[i] === 'number' || curTab.rows[0]?.[i]?.diff != null) ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead>`;
    const tableBody = curTab.rows.length
      ? curTab.rows
          .map(
            (r) =>
              `<tr>${r
                .map((c) => {
                  if (c && typeof c === 'object') return diffCell(c.diff);
                  if (typeof c === 'number') return `<td class="num">${bar(c, max)}</td>`;
                  return `<td>${esc(c || '—')}</td>`;
                })
                .join('')}</tr>`,
          )
          .join('')
      : `<tr><td colspan="${curTab.head.length}" class="muted">${esc(t('none'))}</td></tr>`;

    return `<div class="idx-reb-detail">
      <div class="idx-reb-detail-head">
        <h3>${esc(tr(`Rebalance detail · ${fmtDate(rd.after.date)}`, `Détail du rebalancement · ${fmtDate(rd.after.date)}`))}</h3>
        <span class="muted small">${esc(tr(`Compared ${fmtDate(rd.before.date, true)} → ${fmtDate(rd.after.date, true)}`, `Comparaison du ${fmtDate(rd.before.date, true)} au ${fmtDate(rd.after.date, true)}`))}${rd.sourceLabel ? ` · ${esc(rd.sourceLabel)}` : ''}</span>
      </div>
      <div class="kpis compact-kpis">
        <div class="kpi"><div class="label">${esc(t('rebalancesCompanies'))}</div><div class="value">${rd.before.count} → ${rd.after.count}</div><div class="sub">${esc(t('rebalancesKept', { n: rd.kept }))}</div></div>
        <div class="kpi"><div class="label">${esc(t('rebalancesEntries'))}</div><div class="value">${rd.entries.length}</div><div class="sub">${pct(rd.entriesPct, 1)}</div></div>
        <div class="kpi"><div class="label">${esc(t('rebalancesExits'))}</div><div class="value">${rd.exits.length}</div><div class="sub">${pct(rd.exitsPct, 1)}</div></div>
        <div class="kpi"><div class="label">${esc(t('rebalancesTurnover'))}</div><div class="value">${pct(rd.turnoverPct, 1)}</div><div class="sub">${esc(tr('index weight changed', 'part de l’indice modifiée'))}</div></div>
      </div>
      <div class="grid-2 reb-top-pair">
        <div><h4 class="muted small">${esc(t('rebalancesBefore'))} (${esc(fmtDate(rd.before.date, true))})</h4><ol class="reb-top-list">${topList(rd.topBefore, 'beforePct', left, 'gone')}</ol></div>
        <div><h4 class="muted small">${esc(t('rebalancesAfter'))} (${esc(fmtDate(rd.after.date, true))})</h4><ol class="reb-top-list">${topList(rd.topAfter, 'afterPct', entered, 'new')}</ol></div>
      </div>
      <div class="tabs reb-tabs" role="tablist">
        ${Object.entries(TABS).map(([k, tb]) => `<button type="button" role="tab" data-idx-rebtab="${k}" aria-selected="${k === local.rebTab}">${esc(tb.label)}</button>`).join('')}
      </div>
      <div class="table-wrap"><table>${tableHead}<tbody>${tableBody}</tbody></table></div>
    </div>`;
  }

  // ------------------------------------------------------------------ ETF tracking difference card

  // Ouverte par le bouton « ETF qui répliquent » (ou « Comparer des ETF », « Mesurer l'écart ») : juste sous l'en-tête.
  const tdCardOrder = (comp, bottom) => (local.td.open ? `<div class="card" id="idx-td-card"></div>${comp}${bottom}` : `${comp}${bottom}`);

  function resetTd(open = false) {
    tdSeq++;
    try { local.td.chart?.destroy(); } catch {}
    local.td = { ...local.td, key: null, data: null, error: '', message: '', selected: null, picker: null, loading: false, chart: null, open, scroll: open };
  }

  function toggleTd() {
    const k = local.activeKey;
    if (!k) return;
    local.td.open = !local.td.open;
    local.td.scroll = local.td.open;
    renderDetail();
    if (local.td.open && (local.td.key !== k || (!local.td.data && !local.td.loading))) loadTd(k);
  }

  // Un seul chargement à la fois : une coche rapide après une autre ne garde que la dernière réponse.
  let tdSeq = 0;
  async function loadTd(k, { keep = false } = {}) {
    if (!keep || local.td.key !== k) local.td = { ...local.td, key: k, data: keep ? local.td.data : null, error: '', message: keep ? local.td.message : '', selected: keep ? local.td.selected : null, picker: keep ? local.td.picker : null };
    local.td.loading = true;
    const seq = ++tdSeq;
    renderTd();
    try {
      const data = await loadTracking(api, k, person(), local.td.selected);
      if (local.td.key !== k || seq !== tdSeq) return;
      local.td.data = data;
    } catch (e) {
      if (local.td.key === k && seq === tdSeq) local.td.error = e.message;
    } finally {
      if (local.td.key === k && seq === tdSeq) {
        local.td.loading = false;
        renderTd();
      }
    }
  }

  function renderTd() {
    const box = document.querySelector('#idx-td-card');
    if (!box || local.td.key !== local.activeKey) return;
    try { local.td.chart?.destroy(); } catch {}
    local.td.chart = null;
    const { data, loading, error, busy, message, picker } = local.td;
    box.innerHTML = trackingHtml(data, { loading, error, busy, message, picker, usedTd: backtestTd() || {}, canUse: !!useInBacktest });
    local.td.chart = drawTrackingChart(box.querySelector('#td-chart'), data);
    if (local.td.scroll && data) {
      local.td.scroll = false;
      box.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
    bindTracking(box, { api, st: local.td, render: renderTd, reload: () => loadTd(local.td.key, { keep: true }), useInBacktest });
  }

  function renderDetail() {
    const box = detailBox();
    if (!box || !local.activeKey) return;
    destroyCharts();

    if (local.detailLoading && !local.detail) {
      box.innerHTML = `<div class="card">
        <div class="idx-page-bar">
          <button type="button" class="btn-secondary" id="idx-back">← ${esc(tr('Back to Settings', 'Retour aux paramètres'))}</button>
        </div>
        <p class="muted" style="margin-top:14px">${esc(tr('Loading index data & composition…', 'Chargement des données et de la composition de l’indice…'))}</p>
      </div>`;
      box.querySelector('#idx-back')?.addEventListener('click', () => closeIndex());
      return;
    }

    const d = local.detail;
    if (!d) {
      box.innerHTML = `<div class="card">
        <div class="idx-page-bar">
          <button type="button" class="btn-secondary" id="idx-back">← ${esc(tr('Back to Settings', 'Retour aux paramètres'))}</button>
        </div>
        <div class="alert error" style="margin-top:12px">${esc(local.detailError || tr('Index not found.', 'Indice introuvable.'))}</div>
      </div>`;
      box.querySelector('#idx-back')?.addEventListener('click', () => closeIndex());
      return;
    }

    const src = d.source || {};
    const badge = sourceBadge(src.usedKind);
    const reb = d.rebalance || {};
    const cur = buildLensCur(d.composition);

    // Composition KPIs
    let compSectionHtml = '';
    if (cur) {
      const top10 = cur.by.company.slice(0, 10).reduce((s, x) => s + x.pct, 0);
      const fc = cur.by.country.find((g) => g.label !== UNKNOWN);
      const fs = cur.by.sector.find((g) => g.label !== UNKNOWN);
      const compKpis = [
        [tr('Companies', 'Sociétés'), Number(d.composition.count).toLocaleString(locale()), d.composition.estimated ? tr('Reconstructed from monthly report', 'Reconstituée depuis le rapport mensuel') : tr('Unique companies', 'Sociétés uniques')],
        [tr('Top 10 weight', 'Top 10 sociétés'), pct(top10, 1), tr('Concentration', 'Concentration')],
        [tr('Top country', '1er pays'), fc ? labelCountry(fc.label) : '—', fc ? pct(fc.pct, 1) : ''],
        [tr('Top sector', '1er secteur'), fs ? labelSector(fs.label) : '—', fs ? pct(fs.pct, 1) : ''],
      ];
      compSectionHtml = `<div class="card">
          <div class="card-head">
            <div>
              <h2>${esc(tr('Index Composition', 'Composition de l’indice'))}</h2>
              <p class="muted small">${esc(tr('Hover or click any slice or row to inspect its exact weight in the index.', 'Survolez ou cliquez sur une tranche ou une ligne pour voir son poids exact dans l’indice.'))}</p>
            </div>
          </div>
          <div class="kpis compact-kpis">${compKpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`).join('')}</div>
          <div class="lens-donuts" id="idx-lens-donuts">${lensDonutsHtml({
            cur,
            tgt: null,
            withTarget: false,
            expanded: local.lensOpen,
            filter: local.lensFilter,
            searchOpen: local.lensSearchOpen,
            geoMode: local.lensGeo,
            fmt: { pct },
            logos: local.logos,
            prefix: DONUT_PREFIX,
            group: DONUT_GROUP,
            shareLabel: tr('of index', 'de l’indice'),
          })}</div>
        </div>`;
    } else {
      compSectionHtml = `<div class="card">
          <h2>${esc(tr('Index Composition', 'Composition de l’indice'))}</h2>
          <p class="muted small">${esc(tr('No composition data cached yet for this index. Click "Synchronize" above to fetch holdings from the configured physical ETF or source.', 'Aucune composition en cache pour cet indice pour l’instant. Cliquez sur « Synchroniser » ci-dessus pour récupérer les positions depuis la source configurée.'))}</p>
        </div>`;
    }

    // Configured source chain
    const chainHtml = (src.configuredSources || [])
      .map((s, i) => {
        const sb = sourceBadge(s.kind);
        const urlPart = s.url
          ? `<a class="idx-src-link" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a>`
          : s.indexCode
            ? `<span class="muted small">MSCI ${esc(s.indexCode)}</span>`
            : '';
        return `<li class="idx-chain-item${s.active ? ' active' : ''}">
          <span class="idx-chain-num">${i + 1}</span>
          <span class="reb-src-pill ${sb.cls}">${esc(sb.label)}</span>
          <div class="idx-chain-body">
            <div><strong>${esc(s.label)}</strong>${s.active ? ` <span class="idx-active-pill">${esc(tr('Active', 'Utilisée'))}</span>` : ''}</div>
            ${urlPart}
          </div>
        </li>`;
      })
      .join('');

    function renderFundHistoryDiffHtml() {
      if (local.fundLoading) return `<p class="muted small" style="margin-top:12px">${esc(t('loading'))}</p>`;
      const fd = local.fundDetail;
      if (!fd) return '';
      const tab = local.fundTab;
      const tabs = [
        ['entries', `${t('rebalancesEntries')} (${(fd.entries || []).length})`],
        ['exits', `${t('rebalancesExits')} (${(fd.exits || []).length})`],
        ['top', `Top 10 (${(fd.topChanges || []).length})`],
        ['country', `${tr('Countries', 'Pays')} (${(fd.byCountry || []).length})`],
        ['sector', `${tr('Sectors', 'Secteurs')} (${(fd.bySector || []).length})`],
      ];

      let bodyHtml = '';
      if (tab === 'entries' || tab === 'exits') {
        const list = tab === 'entries' ? fd.entries || [] : fd.exits || [];
        bodyHtml = !list.length
          ? `<p class="muted small">${esc(t('none'))}</p>`
          : `<div class="table-wrap"><table class="idx-cmp-table">
              <thead><tr>
                <th>${esc(tr('Company', 'Société'))}</th>
                <th>${esc(tr('Country', 'Pays'))}</th>
                <th>${esc(tr('Sector', 'Secteur'))}</th>
                <th class="num">${esc(tr('Published weight', 'Poids publié'))}</th>
              </tr></thead>
              <tbody>${list.map((x) => `<tr>
                <td class="idx-cmp-name">${esc(x.company)}</td>
                <td class="muted small">${esc(x.country ? labelCountry(x.country) : '—')}</td>
                <td class="muted small">${esc(x.sector ? labelSector(x.sector) : '—')}</td>
                <td class="num">${x.weight != null ? esc(pct(x.weight, 2)) : `<span class="muted small">${esc(tr('Outside Top 10', 'Hors top 10'))}</span>`}</td>
              </tr>`).join('')}</tbody>
            </table></div>`;
      } else if (tab === 'top') {
        const list = fd.topChanges || [];
        bodyHtml = !list.length
          ? `<p class="muted small">${esc(t('none'))}</p>`
          : `<div class="table-wrap"><table class="idx-cmp-table">
              <thead><tr>
                <th>${esc(tr('Company', 'Société'))}</th>
                <th class="num">${esc(fmtDate(fd.before.asOf, true))}</th>
                <th class="num">${esc(fmtDate(fd.after.asOf, true))}</th>
                <th class="num">${esc(tr('Change', 'Écart'))}</th>
              </tr></thead>
              <tbody>${list.map((x) => {
                const badgeTxt = x.beforePct == null
                  ? (x.inBefore ? tr('Entered Top 10', 'Entre top 10') : tr('New position', 'Nouvelle ligne'))
                  : x.afterPct == null
                    ? (x.inAfter ? tr('Left Top 10', 'Sort top 10') : tr('Exited fund', 'Sortie fonds'))
                    : null;
                const dCls = x.diffPct == null ? 'muted' : x.diffPct > 0.005 ? 'pos' : x.diffPct < -0.005 ? 'neg' : 'muted';
                return `<tr>
                  <td><div class="idx-cmp-name">${esc(x.company)}</div>${x.country || x.sector ? `<div class="muted small">${esc([x.country ? labelCountry(x.country) : '', x.sector ? labelSector(x.sector) : ''].filter(Boolean).join(' · '))}</div>` : ''}</td>
                  <td class="num">${x.beforePct != null ? esc(pct(x.beforePct, 2)) : '—'}</td>
                  <td class="num">${x.afterPct != null ? esc(pct(x.afterPct, 2)) : '—'}</td>
                  <td class="num ${dCls}">${badgeTxt ? `<span class="reb-badge ${x.afterPct != null ? 'new' : 'gone'}">${esc(badgeTxt)}</span>` : esc(pts(x.diffPct, 2))}</td>
                </tr>`;
              }).join('')}</tbody>
            </table></div>`;
      } else {
        const list = tab === 'country' ? fd.byCountry || [] : fd.bySector || [];
        bodyHtml = !list.length
          ? `<p class="muted small">${esc(t('none'))}</p>`
          : `<div class="table-wrap"><table class="idx-cmp-table">
              <thead><tr>
                <th>${esc(tab === 'country' ? tr('Country (published)', 'Pays (publié)') : tr('Sector (estimated)', 'Secteur (estimé)'))}</th>
                <th class="num">${esc(fmtDate(fd.before.asOf, true))}</th>
                <th class="num">${esc(fmtDate(fd.after.asOf, true))}</th>
                <th class="num">${esc(tr('Change', 'Écart'))}</th>
              </tr></thead>
              <tbody>${list.map((x) => {
                const dCls = x.diffPct > 0.05 ? 'pos' : x.diffPct < -0.05 ? 'neg' : 'muted';
                return `<tr>
                  <td class="idx-cmp-name">${esc(tab === 'country' ? labelCountry(x.label) : labelSector(x.label))}</td>
                  <td class="num">${esc(pct(x.beforePct, 1))}</td>
                  <td class="num">${esc(pct(x.afterPct, 1))}</td>
                  <td class="num ${dCls}">${esc(pts(x.diffPct, 1))}</td>
                </tr>`;
              }).join('')}</tbody>
            </table></div>`;
      }

      const invBefore = fd.before.investedPct != null ? pct(fd.before.investedPct, 1) : '—';
      const invAfter = fd.after.investedPct != null ? pct(fd.after.investedPct, 1) : '—';
      const invDiff = fd.before.investedPct != null && fd.after.investedPct != null ? pts(fd.after.investedPct - fd.before.investedPct, 1) : '';

      return `<div class="idx-reb-detail">
        <div class="idx-reb-detail-head">
          <h3>${esc(`${fmtDate(fd.before.asOf, true)} → ${fmtDate(fd.after.asOf, true)}`)}</h3>
          ${fd.after.url ? `<a class="idx-src-link" href="${esc(fd.after.url)}" target="_blank" rel="noopener noreferrer">${esc(tr('Open official monthly PDF ↗', 'Ouvrir le PDF mensuel officiel ↗'))}</a>` : ''}
        </div>
        <div class="kpis compact-kpis">
          <div class="kpi"><div class="label">${esc(t('rebalancesCompanies'))}</div><div class="value">${fd.before.count} → ${fd.after.count}</div><div class="sub">${esc(tr(`${fd.kept} kept`, `${fd.kept} conservées`))}</div></div>
          <div class="kpi"><div class="label">${esc(t('rebalancesEntries'))}</div><div class="value pos">+${(fd.entries || []).length}</div></div>
          <div class="kpi"><div class="label">${esc(t('rebalancesExits'))}</div><div class="value neg">−${(fd.exits || []).length}</div></div>
          <div class="kpi"><div class="label">${esc(tr('Invested equity', 'Taux investi'))}</div><div class="value idx-kpi-sm">${esc(`${invBefore} → ${invAfter}`)}</div>${invDiff ? `<div class="sub">${esc(invDiff)}</div>` : ''}</div>
        </div>
        <div class="reb-tabs tabs">
          ${tabs.map(([id, lbl]) => `<button type="button" data-idx-fundtab="${id}" aria-selected="${tab === id}">${esc(lbl)}</button>`).join('')}
        </div>
        ${bodyHtml}
      </div>`;
    }

    // Rebalance vs Active Fund monthly history section
    const fh = d.fundHistory || null;
    const fhReports = fh?.reports || [];
    const isActiveFund = d.kind === 'active';

    const levNote = d.leveragedOf ? tr(`Daily ×${d.leverage} version of ${d.label.replace(/\s*×\d+$/, '')}: same companies, so its composition and rebalances are those of the base index.`, `Version ×${d.leverage} quotidienne du ${d.label.replace(/\s*×\d+$/, '')} : mêmes sociétés, donc même composition et mêmes rebalancements que l’indice de base.`) : '';
    const rebStatusText = levNote || (!reb.canWatch
      ? tr('Active funds are updated from monthly manager reports rather than index rebalance snapshots.', 'Les fonds actifs sont mis à jour depuis les rapports mensuels du gérant.')
      : !reb.watched
        ? tr('Rebalance tracking is not enabled for this index yet. Enable it above to track entries, exits, and turnover automatically.', 'Le suivi des rebalancements n’est pas encore activé pour cet indice. Activez-le ci-dessus pour enregistrer automatiquement les entrées, sorties et rotations.')
        : !reb.latest
          ? t('rebalancesPending')
          : !(reb.events || []).length
            ? t('rebalancesNoEvents', { since: fmtDate(reb.since, true), count: reb.latest.count, date: fmtDate(reb.latest.date, true) })
            : t('rebalancesEventsCount', { since: fmtDate(reb.since, true), count: reb.events.length }));

    const evListHtml = (reb.events || [])
      .map((e) => {
        const active = local.rebDate === e.after;
        const kindText = e.kind === 'rebalancement' ? t('rebalancesKindRebal') : t('rebalancesKindMinor');
        const moves = e.entries + e.exits
          ? tr(`${e.entries} added, ${e.exits} removed`, `${e.entries} entrée${e.entries > 1 ? 's' : ''}, ${e.exits} sortie${e.exits > 1 ? 's' : ''}`)
          : tr('weights shifted', 'poids revus');
        return `<li><button type="button" class="reb-ev-btn" data-idx-reb-date="${esc(e.after)}" aria-current="${active}">
          <span><span class="reb-kind ${e.kind === 'rebalancement' ? '' : 'minor'}">${esc(kindText)}</span> · ${esc(fmtDate(e.after, true))}</span>
          <span class="muted small">${esc(`${moves} · ${t('rebalancesTurnover').toLowerCase()} ${pct(e.turnoverPct, 1)}`)}</span>
        </button></li>`;
      })
      .join('');

    const fundReportsListHtml = fhReports
      .map((r) => {
        const inv = r.investedPct != null ? ` · ${tr('invested', 'investi')} ${pct(r.investedPct, 1)}` : '';
        if (r.first) {
          return `<li class="reb-ev-btn" aria-current="false" style="cursor:default;opacity:0.8">
            <span><span class="reb-kind minor">${esc(tr('Initial report', 'Premier rapport'))}</span> · ${esc(fmtDate(r.asOf, true))}</span>
            <span class="muted small">${esc(`${r.count} ${tr('companies', 'sociétés')}${inv}`)}</span>
          </li>`;
        }
        const active = local.fundDate === r.asOf;
        const mv = tr(`${r.entries} added, ${r.exits} removed`, `${r.entries} entrée${r.entries > 1 ? 's' : ''}, ${r.exits} sortie${r.exits > 1 ? 's' : ''}`);
        return `<li><button type="button" class="reb-ev-btn" data-idx-fund-date="${esc(r.asOf)}" aria-current="${active}">
          <span><span class="reb-kind">${esc(tr('Monthly report', 'Rapport mensuel'))}</span> · ${esc(fmtDate(r.asOf, true))}</span>
          <span class="muted small">${esc(`${mv} · ${r.count} ${tr('companies', 'sociétés')}${inv}`)}</span>
        </button></li>`;
      })
      .join('');

    const bottomCardHtml = isActiveFund
      ? `<div class="card" id="idx-fund-history-card">
          <div class="card-head">
            <div>
              <div class="reb-title-row">
                <h2>${esc(tr('Monthly manager reports & movements', 'Historique des rapports mensuels du gérant'))}</h2>
                <span class="reb-src-pill report">${esc(tr(`${fhReports.length} report${fhReports.length > 1 ? 's' : ''}`, `${fhReports.length} rapport${fhReports.length > 1 ? 's' : ''}`))}</span>
              </div>
              <p class="muted small" style="margin:6px 0 0">${esc(
                fhReports.length >= 2
                  ? tr(`Month-over-month entries, exits, Top 10 weights, and country/sector shifts since ${fmtDate(fh.since, true)}.`, `Entrées, sorties, variations du Top 10 et allocations pays/secteurs mois par mois depuis le ${fmtDate(fh.since, true)}.`)
                  : fhReports.length === 1
                    ? tr('One monthly report stored so far — month-over-month movements will appear as soon as a second report is synced.', 'Un seul rapport mensuel enregistré pour l’instant — les mouvements mois par mois apparaîtront dès le rapport suivant.')
                    : tr('No monthly report stored yet. Click "Synchronize now" above to download the latest manager PDFs.', 'Aucun rapport mensuel enregistré. Cliquez sur « Synchroniser » ci-dessus pour importer les derniers rapports PDF.'),
              )}</p>
            </div>
          </div>
          ${fundReportsListHtml ? `<ul class="reb-ev-list">${fundReportsListHtml}</ul>` : ''}
          ${renderFundHistoryDiffHtml()}
        </div>`
      : `<div class="card">
          <div class="card-head">
            <div>
              <div class="reb-title-row">
                <h2>${esc(tr('Rebalance tracking & history', 'Suivi des rebalancements'))}</h2>
                ${reb.watched ? `<span class="reb-cadence-pill">${esc(cadenceLabel(reb.cadence))}</span>` : ''}
              </div>
              <p class="muted small" style="margin:6px 0 0">${esc(rebStatusText)}</p>
            </div>
            <button type="button" class="link-btn" id="idx-goto-rebalances">${esc(tr('Manage all rebalances →', 'Gérer tous les rebalancements →'))}</button>
          </div>
          ${evListHtml ? `<ul class="reb-ev-list">${evListHtml}</ul>` : ''}
          ${renderRebalanceDiffHtml()}
        </div>`;

    const alertErr = local.detailError || d.syncError;

    box.innerHTML = `<div class="card idx-hero-card">
        <div class="idx-page-bar">
          <button type="button" class="btn-secondary" id="idx-back">← ${esc(tr('Back to Settings', 'Retour aux paramètres'))}</button>
          <div class="idx-page-actions">
            <button type="button" class="btn-secondary" id="idx-compare-from">⇄ ${esc(tr('Compare', 'Comparer'))}</button>
            ${isActiveFund ? '' : `<button type="button" class="btn-secondary${local.td.open ? ' active' : ''}" id="idx-td-toggle" aria-expanded="${local.td.open}">${esc(tr('Tracking ETFs', 'ETF qui répliquent'))}</button>`}
            ${reb.canWatch ? `<button type="button" class="btn-secondary" id="idx-watch-toggle" ${local.watchBusy ? 'disabled' : ''}>${esc(reb.watched ? t('rebalancesRemove') : t('rebalancesAddBtn'))}</button>` : ''}
            ${d.removable && !reb.watched ? `<button type="button" class="btn-secondary" id="idx-remove-btn" ${local.removeBusy ? 'disabled' : ''}>${esc(tr('Remove from the list', 'Retirer de la liste'))}</button>` : ''}
            <button type="button" class="btn-primary" id="idx-sync-btn" ${local.syncing ? 'disabled' : ''}>${esc(local.syncing ? tr('Synchronizing…', 'Synchronisation…') : tr('↻ Synchronize now', '↻ Synchroniser'))}</button>
          </div>
        </div>
        <div class="idx-hero-head">
          <div class="reb-title-row">
            <h2>${esc(d.label)}</h2>
            <span class="reb-src-pill ${badge.cls}">${esc(badge.label)}</span>
            ${reb.watched ? `<span class="reb-cadence-pill">${esc(cadenceLabel(reb.cadence))}</span>` : ''}
          </div>
          ${d.etfs ? `<p class="muted small" style="margin:6px 0 0">${esc(d.etfs)}</p>` : ''}
        </div>
        ${local.detailMessage ? `<div class="alert info">${esc(local.detailMessage)}</div>` : ''}
        ${alertErr ? `<div class="alert error">${esc(alertErr)}</div>` : ''}
        <div class="kpis compact-kpis idx-meta-kpis">
          <div class="kpi">
            <div class="label">${esc(tr('Source used', 'Source utilisée'))}</div>
            <div class="value idx-kpi-sm" title="${esc(src.usedLabel || '')}">${esc(src.usedLabel || '—')}</div>
            <div class="sub">${src.usedUrl ? `<a href="${esc(src.usedUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('Open source file ↗', 'Ouvrir la source ↗'))}</a>` : esc(d.indexCode ? `MSCI ${d.indexCode}` : badge.label)}</div>
          </div>
          <div class="kpi">
            <div class="label">${esc(tr('Last sync', 'Dernière synchro'))}</div>
            <div class="value idx-kpi-sm">${esc(fmtDateTime(src.syncedAt))}</div>
            <div class="sub">${esc(originLabel(src.origin))}</div>
          </div>
          <div class="kpi">
            <div class="label">${esc(tr('Holdings', 'Lignes'))}</div>
            <div class="value">${d.composition?.count ? Number(d.composition.count).toLocaleString(locale()) : '—'}</div>
            <div class="sub">${esc(src.estimated ? tr('Estimated (report)', 'Estimé (rapport)') : tr('Physical / official weights', 'Poids physiques / officiels'))}</div>
          </div>
          ${isActiveFund
            ? `<div class="kpi">
                <div class="label">${esc(tr('Monthly reports', 'Rapports mensuels'))}</div>
                <div class="value">${esc(String(fhReports.length))}</div>
                <div class="sub">${esc(fh?.since ? tr(`Since ${fmtDate(fh.since, true)}`, `Depuis le ${fmtDate(fh.since, true)}`) : tr('Not downloaded yet', 'Aucun rapport'))}</div>
              </div>`
            : `<div class="kpi">
                <div class="label">${esc(tr('Rebalances', 'Rebalancements'))}</div>
                <div class="value">${reb.watched ? esc(String((reb.events || []).length)) : '—'}</div>
                <div class="sub">${esc(reb.watched ? (reb.since ? tr(`Watched since ${fmtDate(reb.since, true)}`, `Suivi depuis le ${fmtDate(reb.since, true)}`) : tr('Baseline pending', 'Relevé initial en attente')) : tr('Not watched', 'Non suivi'))}</div>
              </div>`}
        </div>
        ${chainHtml ? `<details class="extra idx-sources-details">
          <summary>${esc(tr(`Configured source priority (${(src.configuredSources || []).length})`, `Ordre de priorité des sources (${(src.configuredSources || []).length})`))}</summary>
          <ol class="idx-chain">${chainHtml}</ol>
        </details>` : ''}
      </div>
      ${tdCardOrder(compSectionHtml, bottomCardHtml)}`;

    if (cur) {
      local.charts = drawLensDonuts(DONUT_GROUP);
    }
    renderTd();

    // Bind page actions
    box.querySelector('#idx-back')?.addEventListener('click', () => closeIndex());
    box.querySelector('#idx-compare-from')?.addEventListener('click', () => openCompare(d.key, defaultCompareOther(d.key)));
    box.querySelector('#idx-td-toggle')?.addEventListener('click', () => toggleTd());
    box.querySelector('#idx-sync-btn')?.addEventListener('click', () => syncCurrentIndex());
    box.querySelector('#idx-watch-toggle')?.addEventListener('click', () => toggleWatch());
    box.querySelector('#idx-remove-btn')?.addEventListener('click', () => removeCurrentIndex());
    box.querySelector('#idx-goto-rebalances')?.addEventListener('click', () => {
      closeIndex({ push: false });
      showTab('rebalances');
    });
    for (const btn of box.querySelectorAll('[data-idx-reb-date]')) {
      btn.addEventListener('click', () => selectRebalanceEvent(d.key, btn.dataset.idxRebDate));
    }
    for (const btn of box.querySelectorAll('[data-idx-rebtab]')) {
      btn.addEventListener('click', () => {
        local.rebTab = btn.dataset.idxRebtab;
        renderDetail();
      });
    }
    for (const btn of box.querySelectorAll('[data-idx-fund-date]')) {
      btn.addEventListener('click', () => selectFundReport(d.key, btn.dataset.idxFundDate));
    }
    for (const btn of box.querySelectorAll('[data-idx-fundtab]')) {
      btn.addEventListener('click', () => {
        local.fundTab = btn.dataset.idxFundtab;
        renderDetail();
      });
    }

    // Bind scoped interactive donut controls (Companies search, filters, Countries/Zones toggle, Show more)
    const donutsWrap = box.querySelector('#idx-lens-donuts');
    if (donutsWrap && cur) {
      donutsWrap.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.hasAttribute('data-lens-search-toggle')) {
          const wrap = donutsWrap.querySelector(`#${DONUT_PREFIX}-search-wrap`);
          const input = donutsWrap.querySelector(`#${DONUT_PREFIX}-filter-query`);
          const wasOpen = local.lensSearchOpen || !!(local.lensFilter.query || '');
          local.lensSearchOpen = !wasOpen;
          if (wrap) wrap.hidden = !local.lensSearchOpen;
          btn.setAttribute('aria-expanded', String(local.lensSearchOpen));
          if (local.lensSearchOpen) {
            input?.focus();
          } else if (local.lensFilter.query) {
            local.lensFilter.query = '';
            if (input) input.value = '';
            refreshCompanyDonutOnly();
          }
          return;
        }
        if (btn.hasAttribute('data-lens-search-clear')) {
          const input = donutsWrap.querySelector(`#${DONUT_PREFIX}-filter-query`);
          local.lensFilter.query = '';
          if (input) input.value = '';
          refreshCompanyDonutOnly();
          input?.focus();
          return;
        }
        if (btn.dataset.lensGeo) {
          const next = btn.dataset.lensGeo === 'zone' ? 'zone' : 'country';
          if (local.lensGeo === next) return;
          local.lensGeo = next;
          renderDetail();
          return;
        }
        if (btn.dataset.lensMore) {
          const dim = btn.dataset.lensMore;
          const level = Number(btn.dataset.lensLevel) || 0;
          const fewer = level < (Number(local.lensOpen[dim]) || 0);
          local.lensOpen[dim] = level;
          renderDetail();
          if (fewer) revealLensCard(dim);
        }
      });
      donutsWrap.addEventListener('change', (e) => {
        const dim = e.target.dataset?.lensFilter;
        if (!dim || dim === 'query') return;
        local.lensFilter[dim] = e.target.value;
        renderDetail();
      });
      donutsWrap.addEventListener('input', (e) => {
        if (e.target.dataset?.lensFilter !== 'query') return;
        local.lensFilter.query = e.target.value;
        local.lensSearchOpen = true;
        refreshCompanyDonutOnly();
      });
      donutsWrap.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.target.dataset?.lensFilter !== 'query') return;
        if (local.lensFilter.query) {
          local.lensFilter.query = '';
          e.target.value = '';
          refreshCompanyDonutOnly();
        } else {
          local.lensSearchOpen = false;
          const wrap = donutsWrap.querySelector(`#${DONUT_PREFIX}-search-wrap`);
          if (wrap) wrap.hidden = true;
          const btn = donutsWrap.querySelector('[data-lens-search-toggle]');
          btn?.setAttribute('aria-expanded', 'false');
          btn?.focus();
        }
      });
    }
  }

  // ------------------------------------------------------------------ Two-index comparison view

  let cmpReqId = 0;

  function defaultCompareOther(aKey) {
    const list = local.indices || [];
    const pref = aKey === 'sp500' ? ['msci_world', 'msci_acwi', 'nasdaq100'] : ['sp500', 'msci_world', 'msci_acwi'];
    for (const k of pref) {
      if (k !== aKey && (!list.length || list.some((x) => x.key === k))) return k;
    }
    return list.find((x) => x.key !== aKey)?.key || (aKey === 'sp500' ? 'msci_world' : 'sp500');
  }

  function parseCompareParam(raw) {
    if (!raw) return null;
    const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2 || parts[0] === parts[1]) return null;
    return [parts[0], parts[1]];
  }

  async function openCompare(keyA, keyB, { push = true } = {}) {
    let kA = String(keyA || '').trim();
    let kB = String(keyB || '').trim();
    if (!kA && local.indices.length) kA = local.indices[0].key;
    if (!kA) kA = 'msci_world';
    if (!kB || kB === kA) kB = defaultCompareOther(kA);

    destroyCharts();
    const reqId = ++cmpReqId;
    local.activeKey = null;
    local.cmpOpen = true;
    local.cmpA = kA;
    local.cmpB = kB;
    local.cmpData = null;
    local.cmpLoading = true;
    local.cmpError = '';
    local.cmpQuery = '';

    const panel = settingsPanel();
    if (panel) panel.classList.add('idx-detail-open');
    const dBox = detailBox();
    if (dBox) dBox.hidden = false;
    syncUrl({ compare: `${kA},${kB}` }, { push });
    renderCompare();

    try {
      const qs = new URLSearchParams({ a: kA, b: kB });
      const [cmpRes, listRes, logos] = await Promise.all([
        api(`/api/indices/compare?${qs}`),
        local.indices.length ? Promise.resolve(null) : api('/api/indices').catch(() => null),
        local.logos || import('/company-logos.js').catch(() => null),
      ]);
      if (reqId !== cmpReqId || !local.cmpOpen) return;
      if (listRes?.indices) {
        local.indices = listRes.indices;
        local.cadence = listRes.cadence || local.cadence;
        local.listLoaded = true;
      }
      local.logos = logos;
      local.cmpData = cmpRes;
    } catch (e) {
      if (reqId !== cmpReqId || !local.cmpOpen) return;
      local.cmpError = e.message;
    } finally {
      if (reqId === cmpReqId && local.cmpOpen) {
        local.cmpLoading = false;
        renderCompare();
      }
    }
  }

  function cmpDiffKindLabel(kind) {
    if (kind === 'country') return tr('Country', 'Pays');
    if (kind === 'sector') return tr('Sector', 'Secteur');
    return tr('Company', 'Société');
  }

  function cmpDiffItemLabel(item) {
    if (item.kind === 'country') return labelCountry(item.label);
    if (item.kind === 'sector') return labelSector(item.label);
    return item.label;
  }

  function cmpSelectOptions(selectedKey, fallbackLabel) {
    const items = local.indices || [];
    const hasSelected = items.some((x) => x.key === selectedKey);
    const list = hasSelected || !selectedKey
      ? items
      : [{ key: selectedKey, label: fallbackLabel || selectedKey }, ...items];
    return list
      .map((ix) => `<option value="${esc(ix.key)}"${ix.key === selectedKey ? ' selected' : ''}>${esc(ix.label)}</option>`)
      .join('');
  }

  function getCompareRows(c) {
    const tab = local.cmpTab;
    const isCompany = tab === 'companies' || tab === 'onlyA' || tab === 'onlyB';
    const raw = tab === 'onlyA'
      ? c.onlyACompanies || []
      : tab === 'onlyB'
        ? c.onlyBCompanies || []
        : tab === 'country'
          ? c.byCountry || []
          : tab === 'zone'
            ? c.byZone || []
            : tab === 'sector'
              ? c.bySector || []
              : c.companies || [];

    const q = (local.cmpQuery || '').trim().toLowerCase();
    const mapped = raw.map((r) => {
      const display = isCompany
        ? r.company
        : tab === 'sector'
          ? labelSector(r.label)
          : labelCountry(r.label);
      const tks = Array.isArray(r.tickers)
        ? r.tickers
        : typeof r.tickers === 'string'
          ? r.tickers.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      const sub = isCompany
        ? [tks[0], r.country && r.country !== UNKNOWN ? labelCountry(r.country) : '', r.sector && r.sector !== UNKNOWN ? labelSector(r.sector) : '']
            .filter(Boolean)
            .join(' · ')
        : '';
      return {
        display,
        sub,
        aPct: Number(r.aPct) || 0,
        bPct: Number(r.bPct) || 0,
        diffPct: Number(r.diffPct) || 0,
        searchText: `${display} ${sub} ${tks.join(' ')}`.toLowerCase(),
      };
    });

    const filtered = q ? mapped.filter((r) => r.searchText.includes(q)) : mapped;
    const sorted = filtered.slice().sort((x, y) => {
      if (local.cmpSort === 'weight') {
        if (tab === 'onlyA') return y.aPct - x.aPct;
        if (tab === 'onlyB') return y.bPct - x.bPct;
        return y.aPct + y.bPct - (x.aPct + x.bPct);
      }
      const d = Math.abs(y.diffPct) - Math.abs(x.diffPct);
      if (Math.abs(d) > 1e-6) return d;
      return Math.max(y.aPct, y.bPct) - Math.max(x.aPct, x.bPct);
    });
    return { rows: sorted, total: mapped.length, filteredCount: sorted.length };
  }

  function renderCompareRowsHtml(c) {
    const { rows, total, filteredCount } = getCompareRows(c);
    const MAX_ROWS = 120;
    const shown = rows.slice(0, MAX_ROWS);
    const maxPct = Math.max(1, ...shown.map((r) => Math.max(r.aPct, r.bPct)));

    const tbodyHtml = shown.length
      ? shown
          .map((r) => {
            const wA = Math.min(64, (r.aPct / maxPct) * 64);
            const wB = Math.min(64, (r.bPct / maxPct) * 64);
            const diffCls = r.diffPct > 0.005 ? 'pos' : r.diffPct < -0.005 ? 'neg' : 'muted';
            return `<tr>
              <td>
                <div class="idx-cmp-name">${esc(r.display)}</div>
                ${r.sub ? `<div class="muted small">${esc(r.sub)}</div>` : ''}
              </td>
              <td class="num">
                <div class="reb-bar-cell">
                  <span class="idx-cmp-bar-a" style="width:${wA.toFixed(1)}px"></span>
                  <span>${r.aPct > 0 ? esc(pct(r.aPct, 2)) : '—'}</span>
                </div>
              </td>
              <td class="num">
                <div class="reb-bar-cell">
                  <span class="idx-cmp-bar-b" style="width:${wB.toFixed(1)}px"></span>
                  <span>${r.bPct > 0 ? esc(pct(r.bPct, 2)) : '—'}</span>
                </div>
              </td>
              <td class="num ${diffCls}">${esc(pts(r.diffPct, 2))}</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="4" class="muted small">${esc(tr('No matching rows.', 'Aucun résultat correspondant.'))}</td></tr>`;

    const countText = filteredCount > MAX_ROWS
      ? tr(`Showing top ${MAX_ROWS} of ${filteredCount.toLocaleString(locale())} rows (use search to filter)`, `${MAX_ROWS} premières lignes sur ${filteredCount.toLocaleString(locale())} (filtrez via la recherche)`)
      : local.cmpQuery
        ? tr(`${filteredCount.toLocaleString(locale())} of ${total.toLocaleString(locale())} rows`, `${filteredCount.toLocaleString(locale())} sur ${total.toLocaleString(locale())} lignes`)
        : tr(`${total.toLocaleString(locale())} rows`, `${total.toLocaleString(locale())} lignes`);

    return { tbodyHtml, countText };
  }

  function updateCompareRowsInPlace() {
    const box = detailBox();
    if (!box || !local.cmpData) return;
    const tbody = box.querySelector('#idx-cmp-tbody');
    const cnt = box.querySelector('#idx-cmp-count');
    if (!tbody) return;
    const { tbodyHtml, countText } = renderCompareRowsHtml(local.cmpData);
    tbody.innerHTML = tbodyHtml;
    if (cnt) cnt.textContent = countText;
  }

  function renderCompare() {
    const box = detailBox();
    if (!box || !local.cmpOpen) return;
    destroyCharts();

    const c = local.cmpData;
    const labelA = c?.a?.label || local.indices.find((x) => x.key === local.cmpA)?.label || local.cmpA;
    const labelB = c?.b?.label || local.indices.find((x) => x.key === local.cmpB)?.label || local.cmpB;

    const headerHtml = `<div class="card idx-hero-card">
      <div class="idx-page-bar">
        <button type="button" class="btn-secondary" id="idx-back">← ${esc(tr('Back to Settings', 'Retour aux paramètres'))}</button>
        <span class="muted small">${esc(tr('Index Comparator', 'Comparateur d’indices'))}</span>
      </div>
      <div class="idx-cmp-bar">
        <label class="idx-cmp-field">
          <span class="idx-cmp-tag a">A</span>
          <select id="idx-cmp-a" aria-label="${esc(tr('Index A', 'Indice A'))}">${cmpSelectOptions(local.cmpA, labelA)}</select>
        </label>
        <button type="button" class="btn-secondary idx-cmp-swap" id="idx-cmp-swap" title="${esc(tr('Swap A and B', 'Inverser A et B'))}" aria-label="${esc(tr('Swap A and B', 'Inverser A et B'))}">⇄</button>
        <label class="idx-cmp-field">
          <span class="idx-cmp-tag b">B</span>
          <select id="idx-cmp-b" aria-label="${esc(tr('Index B', 'Indice B'))}">${cmpSelectOptions(local.cmpB, labelB)}</select>
        </label>
      </div>
      ${local.cmpError ? `<div class="alert error">${esc(local.cmpError)}</div>` : ''}
      ${local.cmpLoading ? `<p class="muted small" style="margin:12px 0 0">${esc(tr('Loading & comparing index compositions…', 'Chargement et comparaison des compositions…'))}</p>` : ''}
      ${c ? (() => {
        const badgeA = sourceBadge(c.a.source?.usedKind);
        const badgeB = sourceBadge(c.b.source?.usedKind);
        const ovWidth = Math.min(100, Math.max(0, Number(c.overlapPct) || 0));
        const chipsHtml = (c.topDifferences || [])
          .slice(0, 8)
          .map((d) => {
            const cls = d.diffPct > 0 ? 'pos' : 'neg';
            return `<span class="idx-diff-chip">
              <span class="idx-diff-kind">${esc(cmpDiffKindLabel(d.kind))}</span>
              <strong>${esc(cmpDiffItemLabel(d))}</strong>
              <span class="${cls}">${esc(pts(d.diffPct, 1))}</span>
            </span>`;
          })
          .join('');
        return `
          <div class="idx-cmp-sources">
            <div class="idx-cmp-src-card a">
              <div class="idx-cmp-src-top">
                <span class="idx-cmp-tag a">A</span>
                <strong>${esc(c.a.label)}</strong>
                <span class="reb-src-pill ${badgeA.cls}">${esc(badgeA.label)}</span>
              </div>
              <div class="muted small idx-cmp-src-meta">${esc(c.a.source?.usedLabel || '—')} · ${esc(fmtDateTime(c.a.source?.syncedAt))} · ${esc(`${Number(c.a.count || 0).toLocaleString(locale())} ${tr('companies', 'sociétés')}`)}</div>
              <button type="button" class="link-btn small" data-idx-open-from-cmp="${esc(c.a.key)}">${esc(tr('Open index page →', 'Ouvrir la fiche →'))}</button>
            </div>
            <div class="idx-cmp-src-card b">
              <div class="idx-cmp-src-top">
                <span class="idx-cmp-tag b">B</span>
                <strong>${esc(c.b.label)}</strong>
                <span class="reb-src-pill ${badgeB.cls}">${esc(badgeB.label)}</span>
              </div>
              <div class="muted small idx-cmp-src-meta">${esc(c.b.source?.usedLabel || '—')} · ${esc(fmtDateTime(c.b.source?.syncedAt))} · ${esc(`${Number(c.b.count || 0).toLocaleString(locale())} ${tr('companies', 'sociétés')}`)}</div>
              <button type="button" class="link-btn small" data-idx-open-from-cmp="${esc(c.b.key)}">${esc(tr('Open index page →', 'Ouvrir la fiche →'))}</button>
            </div>
          </div>
          <div class="idx-overlap-wrap">
            <div class="idx-overlap-labels">
              <span><strong>${esc(tr('Overlap', 'Chevauchement'))} : ${esc(pct(c.overlapPct, 1))}</strong></span>
              <span class="muted small">${esc(tr('Divergence (active share)', 'Divergence'))} : ${esc(pct(c.activeSharePct, 1))}</span>
            </div>
            <div class="idx-overlap-bar" role="img" aria-label="${esc(`${tr('Overlap', 'Chevauchement')} ${pct(c.overlapPct, 1)}`)}">
              <div class="idx-overlap-fill" style="width:${ovWidth.toFixed(2)}%"></div>
            </div>
          </div>
          <div class="kpis compact-kpis idx-meta-kpis">
            <div class="kpi">
              <div class="label">${esc(tr('Weight overlap', 'Chevauchement'))}</div>
              <div class="value">${esc(pct(c.overlapPct, 1))}</div>
              <div class="sub">${esc(tr('Active share', 'Part active'))} ${esc(pct(c.activeSharePct, 1))}</div>
            </div>
            <div class="kpi">
              <div class="label">${esc(tr('Common companies', 'Sociétés communes'))}</div>
              <div class="value">${Number(c.common || 0).toLocaleString(locale())}</div>
              <div class="sub">${esc(`${pct(c.aInB, 1)} A · ${pct(c.bInA, 1)} B`)}</div>
            </div>
            <div class="kpi">
              <div class="label">${esc(tr('Only in A', 'Uniquement dans A'))}</div>
              <div class="value">${Number(c.onlyA?.count || 0).toLocaleString(locale())}</div>
              <div class="sub">${esc(`${pct(c.onlyA?.pct || 0, 1)} ${tr('of', 'de')} ${c.a.label}`)}</div>
            </div>
            <div class="kpi">
              <div class="label">${esc(tr('Only in B', 'Uniquement dans B'))}</div>
              <div class="value">${Number(c.onlyB?.count || 0).toLocaleString(locale())}</div>
              <div class="sub">${esc(`${pct(c.onlyB?.pct || 0, 1)} ${tr('of', 'de')} ${c.b.label}`)}</div>
            </div>
          </div>
          ${chipsHtml ? `<div class="idx-diff-section">
            <div class="muted small" style="margin-bottom:6px">${esc(tr('Top differences (A − B)', 'Principales différences (A − B)'))}</div>
            <div class="idx-diff-chips">${chipsHtml}</div>
          </div>` : ''}`;
      })() : ''}
    </div>`;

    let tableCardHtml = '';
    if (c) {
      const { tbodyHtml, countText } = renderCompareRowsHtml(c);
      const tabs = [
        ['companies', `${tr('Companies', 'Sociétés')} (${(c.companies || []).length})`],
        ['onlyA', `${tr('Only A', 'Uniquement A')} (${c.onlyA?.count || 0})`],
        ['onlyB', `${tr('Only B', 'Uniquement B')} (${c.onlyB?.count || 0})`],
        ['country', `${tr('Countries', 'Pays')} (${(c.byCountry || []).length})`],
        ['zone', `${tr('Zones', 'Zones')} (${(c.byZone || []).length})`],
        ['sector', `${tr('Sectors', 'Secteurs')} (${(c.bySector || []).length})`],
      ];
      tableCardHtml = `<div class="card">
        <div class="reb-tabs tabs idx-cmp-tabs">
          ${tabs.map(([id, lbl]) => `<button type="button" data-idx-cmptab="${id}" aria-selected="${local.cmpTab === id}">${esc(lbl)}</button>`).join('')}
        </div>
        <div class="idx-cmp-tools">
          <input type="search" id="idx-cmp-search" value="${esc(local.cmpQuery)}" placeholder="${esc(tr('Filter by name, ticker, country, sector…', 'Filtrer par nom, ticker, pays, secteur…'))}" autocomplete="off">
          <div class="idx-cmp-sort" role="group" aria-label="${esc(tr('Sort', 'Tri'))}">
            <button type="button" class="btn-secondary btn-sm${local.cmpSort === 'diff' ? ' active' : ''}" data-idx-cmpsort="diff">${esc(tr('Gap |A−B|', 'Écart |A−B|'))}</button>
            <button type="button" class="btn-secondary btn-sm${local.cmpSort === 'weight' ? ' active' : ''}" data-idx-cmpsort="weight">${esc(tr('Combined weight', 'Poids cumulé'))}</button>
          </div>
          <span class="muted small" id="idx-cmp-count">${esc(countText)}</span>
        </div>
        <div class="table-wrap">
          <table class="idx-cmp-table">
            <thead>
              <tr>
                <th>${esc(local.cmpTab === 'country' ? tr('Country', 'Pays') : local.cmpTab === 'zone' ? tr('Economic zone', 'Zone économique') : local.cmpTab === 'sector' ? tr('Sector', 'Secteur') : tr('Company', 'Société'))}</th>
                <th class="num">${esc(c.a.label)} (A)</th>
                <th class="num">${esc(c.b.label)} (B)</th>
                <th class="num">${esc(tr('A − B', 'A − B'))}</th>
              </tr>
            </thead>
            <tbody id="idx-cmp-tbody">${tbodyHtml}</tbody>
          </table>
        </div>
      </div>`;
    }

    box.innerHTML = `${headerHtml}${tableCardHtml}`;

    box.querySelector('#idx-back')?.addEventListener('click', () => closeIndex());
    box.querySelector('#idx-cmp-swap')?.addEventListener('click', () => openCompare(local.cmpB, local.cmpA));
    box.querySelector('#idx-cmp-a')?.addEventListener('change', (e) => {
      const nextA = e.target.value;
      const nextB = nextA === local.cmpB ? local.cmpA : local.cmpB;
      openCompare(nextA, nextB);
    });
    box.querySelector('#idx-cmp-b')?.addEventListener('change', (e) => {
      const nextB = e.target.value;
      const nextA = nextB === local.cmpA ? local.cmpB : local.cmpA;
      openCompare(nextA, nextB);
    });
    for (const btn of box.querySelectorAll('[data-idx-open-from-cmp]')) {
      btn.addEventListener('click', () => openIndex(btn.dataset.idxOpenFromCmp));
    }
    for (const btn of box.querySelectorAll('[data-idx-cmptab]')) {
      btn.addEventListener('click', () => {
        local.cmpTab = btn.dataset.idxCmptab;
        renderCompare();
      });
    }
    for (const btn of box.querySelectorAll('[data-idx-cmpsort]')) {
      btn.addEventListener('click', () => {
        if (local.cmpSort === btn.dataset.idxCmpsort) return;
        local.cmpSort = btn.dataset.idxCmpsort;
        renderCompare();
      });
    }
    box.querySelector('#idx-cmp-search')?.addEventListener('input', (e) => {
      local.cmpQuery = e.target.value;
      updateCompareRowsInPlace();
    });
  }

  // Handle Browser Back / Forward navigation between Settings, Index detail page, and Index comparator.
  window.addEventListener('popstate', () => {
    const u = new URL(location.href);
    const idx = u.searchParams.get('indice');
    const cmp = parseCompareParam(u.searchParams.get('compare'));
    const onglet = u.searchParams.get('onglet');
    if (onglet === 'reglages' && idx) {
      showTab('reglages');
      if (local.activeKey !== idx || local.cmpOpen) openIndex(idx, { push: false });
    } else if (onglet === 'reglages' && cmp) {
      showTab('reglages');
      if (!local.cmpOpen || local.cmpA !== cmp[0] || local.cmpB !== cmp[1]) {
        openCompare(cmp[0], cmp[1], { push: false });
      }
    } else if (local.activeKey || local.cmpOpen) {
      closeIndex({ push: null });
    }
  });

  return {
    render() {
      const sp = new URL(location.href).searchParams;
      const urlIdx = sp.get('indice');
      const urlCmp = parseCompareParam(sp.get('compare'));
      if (urlIdx && local.activeKey !== urlIdx) {
        openIndex(urlIdx, { push: false });
        return;
      }
      if (!urlIdx && urlCmp && (!local.cmpOpen || local.cmpA !== urlCmp[0] || local.cmpB !== urlCmp[1])) {
        openCompare(urlCmp[0], urlCmp[1], { push: false });
        return;
      }
      if (local.cmpOpen) {
        renderCompare();
        return;
      }
      if (local.activeKey) {
        renderDetail();
        return;
      }
      if (!local.listLoaded && !local.listLoading) loadList();
      else renderListHtml();
    },
    openIndex,
    openCompare,
    closeIndex,
    activeKey: () => local.activeKey || (local.cmpOpen ? '__compare__' : null),
    reload() {
      local.listLoaded = false;
      if (local.cmpOpen) openCompare(local.cmpA, local.cmpB, { push: false });
      else if (local.activeKey) openIndex(local.activeKey, { push: false });
      else loadList({ force: true });
    },
  };
}
