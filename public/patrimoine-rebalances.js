// Desktop Allocation > Rebalances subtab: self-hosted index rebalance tracking.
// Prioritizes physical ETF daily holdings (with MSCI public data as automatic fallback).
// Watched indices are persisted in SQLite (MSCI World by default) and managed directly in-app.

import { askConfirm } from '/confirm-dialog.js';
import { bindIsharesWarning, isharesWarningHtml } from '/etf-source-warning.js';
import { labelCountry, labelSector, locale, t, tr } from '/i18n-client.js';

export function setupRebalances({ api, esc }) {
  const local = {
    loaded: false,
    loading: false,
    checking: false,
    cadence: 'bimonthly',
    indices: [],
    availableCatalog: [],
    selected: null,
    detail: null,
    tab: 'entries',
    message: '',
    error: '',
    draft: { key: '', etfUrl: '', code: '', label: '' },
  };

  const nf = (v, d = 2) => Number(v || 0).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
  const pct = (v, d = 2) => `${nf(v, d)}%`;
  const pts = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf(Math.abs(v), d)} pt`;
  const fmtDate = (d, short = false) => {
    if (!d) return '—';
    return new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), {
      timeZone: 'UTC',
      day: 'numeric',
      month: short ? 'short' : 'long',
      year: 'numeric',
    });
  };
  const cadenceLabel = (c) => {
    if (c === 'monthly') return t('rebalancesCadenceMonthly');
    if (c === 'daily') return t('rebalancesCadenceDaily');
    return t('rebalancesCadenceBimonthly');
  };
  const sourceKindBadge = (kind) => {
    if (kind === 'official') return { cls: 'official', label: tr('Official', 'Officiel') };
    if (kind === 'msci') return { cls: 'msci', label: 'MSCI' };
    return { cls: 'etf', label: tr('Physical ETF', 'ETF physique') };
  };

  const container = () => document.querySelector('#tab-rebalances');

  async function load() {
    if (local.loading) return;
    local.loading = true;
    local.error = '';
    render();
    try {
      const r = await api('/api/rebalances');
      local.cadence = r.cadence || 'bimonthly';
      local.indices = r.indices || [];
      local.availableCatalog = r.availableCatalog || [];
      local.loaded = true;
      const latest = local.indices
        .flatMap((ix) => (ix.events || []).map((e) => ({ key: ix.key, date: e.after })))
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      if (latest && !local.selected) {
        await selectEvent(latest.key, latest.date, false);
      }
    } catch (e) {
      local.error = e.message;
    } finally {
      local.loading = false;
      render();
    }
  }

  async function selectEvent(key, date, redraw = true) {
    local.selected = { key, date };
    local.detail = null;
    local.error = '';
    if (redraw) render();
    try {
      const qs = new URLSearchParams({ indice: key, date });
      local.detail = await api(`/api/rebalances/detail?${qs}`);
    } catch (e) {
      local.error = e.message;
    }
    if (redraw) render();
  }

  async function checkNow(onlyKey = null) {
    local.checking = true;
    local.message = '';
    local.error = '';
    render();
    try {
      const r = await api('/api/rebalances', { op: 'check', ...(onlyKey && { key: onlyKey }) });
      local.cadence = r.watches?.cadence || local.cadence;
      local.indices = r.watches?.indices || local.indices;
      local.availableCatalog = r.watches?.availableCatalog || local.availableCatalog;
      const errs = (r.results || []).filter((x) => x.status === 'error');
      const changed = (r.results || []).filter((x) => x.status === 'changed');
      const baselines = (r.results || []).filter((x) => x.status === 'baseline' || x.status === 'rebaselined');
      if (changed.length) {
        local.message = tr(
          `${changed.length} index change(s) detected and saved.`,
          `${changed.length} changement(s) détecté(s) et enregistré(s).`,
        );
        await selectEvent(changed[0].index, changed[0].date, false);
      } else if (baselines.length) {
        local.message = tr(
          `Initial baseline recorded for ${baselines.map((b) => b.label).join(', ')}.`,
          `Relevé initial enregistré pour ${baselines.map((b) => b.label).join(', ')}.`,
        );
      } else if (!errs.length) {
        local.message = tr('All watched indices are unchanged.', 'Aucun changement détecté sur les indices suivis.');
      }
      if (errs.length) local.error = errs.map((e) => `${e.label}: ${e.error}`).join(' · ');
    } catch (e) {
      local.error = e.message;
    } finally {
      local.checking = false;
      render();
    }
  }

  async function addIndex(payload) {
    local.error = '';
    local.message = '';
    try {
      const r = await api('/api/rebalances', { op: 'add', ...payload });
      local.cadence = r.cadence || local.cadence;
      local.indices = r.indices || [];
      local.availableCatalog = r.availableCatalog || [];
      local.draft = { key: '', etfUrl: '', code: '', label: '' };
      local.message = tr(
        'Index added to watchlist. Click "Check now" to capture the baseline.',
        'Indice ajouté au suivi. Cliquez sur « Vérifier maintenant » pour enregistrer le relevé initial.',
      );
      render();
    } catch (e) {
      local.error = e.message;
      render();
    }
  }

  async function removeIndex(key, label) {
    const ok = await askConfirm({
      title: t('rebalancesRemove'),
      message: t('rebalancesRemoveConfirm', { name: label }),
      confirmLabel: t('delete'),
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api('/api/rebalances', { op: 'remove', key });
      local.cadence = r.cadence || local.cadence;
      local.indices = r.indices || [];
      local.availableCatalog = r.availableCatalog || [];
      if (local.selected?.key === key) {
        local.selected = null;
        local.detail = null;
      }
      render();
    } catch (e) {
      local.error = e.message;
      render();
    }
  }

  function eventLabel(e) {
    const moves = e.entries + e.exits
      ? tr(`${e.entries} added, ${e.exits} removed`, `${e.entries} entrée${e.entries > 1 ? 's' : ''}, ${e.exits} sortie${e.exits > 1 ? 's' : ''}`)
      : tr('weights shifted', 'poids revus');
    return `${moves} · ${t('rebalancesTurnover').toLowerCase()} ${pct(e.turnoverPct, 1)}`;
  }

  function renderDetailHtml() {
    const d = local.detail;
    if (!d) return '';
    const diffCell = (v) => `<td class="num diff ${v > 0.005 ? 'pos' : v < -0.005 ? 'neg' : ''}">${pts(v)}</td>`;
    const bar = (v, max) => `<div class="reb-bar-cell"><span>${pct(v)}</span><div class="reb-bar" style="width:${Math.max(1, (v / max) * 76)}px"></div></div>`;
    const entered = new Set(d.entries.map((r) => r.company));
    const left = new Set(d.exits.map((r) => r.company));
    const topList = (rows, field, mark, cls) =>
      rows
        .map((r) => `<li><span>${esc(r.company)}${mark.has(r.company) ? ` <span class="reb-badge ${cls}">${esc(cls === 'new' ? tr('in', 'entrée') : tr('out', 'sortie'))}</span>` : ''}</span><span class="num">${pct(r[field])}</span></li>`)
        .join('');

    const TABS = {
      entries: {
        label: t('rebalancesEntries'),
        head: [tr('Company', 'Société'), tr('Country', 'Pays'), tr('Sector', 'Secteur'), tr('Weight after', 'Poids après')],
        rows: d.entries.map((r) => [r.company, labelCountry(r.country), labelSector(r.sector), r.afterPct]),
      },
      exits: {
        label: t('rebalancesExits'),
        head: [tr('Company', 'Société'), tr('Country', 'Pays'), tr('Sector', 'Secteur'), tr('Weight before', 'Poids avant')],
        rows: d.exits.map((r) => [r.company, labelCountry(r.country), labelSector(r.sector), r.beforePct]),
      },
      changes: {
        label: t('rebalancesWeightChanges'),
        head: [tr('Company', 'Société'), tr('Country', 'Pays'), t('rebalancesBefore'), t('rebalancesAfter'), tr('Diff', 'Écart')],
        rows: d.changes.slice(0, 120).map((r) => [r.company, labelCountry(r.country), r.beforePct, r.afterPct, { diff: r.diffPct }]),
      },
      sectors: {
        label: t('rebalancesSectors'),
        head: [tr('Sector', 'Secteur'), t('rebalancesBefore'), t('rebalancesAfter'), tr('Diff', 'Écart')],
        rows: d.bySector.map((g) => [labelSector(g.label), g.beforePct, g.afterPct, { diff: g.diffPct }]),
      },
      countries: {
        label: t('rebalancesCountries'),
        head: [tr('Country', 'Pays'), t('rebalancesBefore'), t('rebalancesAfter'), tr('Diff', 'Écart')],
        rows: d.byCountry.map((g) => [labelCountry(g.label), g.beforePct, g.afterPct, { diff: g.diffPct }]),
      },
    };
    const curTab = TABS[local.tab] || TABS.entries;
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

    const subText = tr(
      `Compared ${fmtDate(d.before.date)} → ${fmtDate(d.after.date)}`,
      `Comparaison du ${fmtDate(d.before.date)} au ${fmtDate(d.after.date)}`,
    ) + (d.sourceLabel ? ` · ${d.sourceLabel}` : '');

    return `<div class="card">
      <div class="card-head">
        <div>
          <h2>${esc(d.label)} · ${esc(fmtDate(d.after.date))}</h2>
          <p class="muted small">${esc(subText)}</p>
        </div>
      </div>
      <div class="kpis compact-kpis">
        <div class="kpi"><div class="label">${esc(t('rebalancesCompanies'))}</div><div class="value">${d.before.count} → ${d.after.count}</div><div class="sub">${esc(t('rebalancesKept', { n: d.kept }))}</div></div>
        <div class="kpi"><div class="label">${esc(t('rebalancesEntries'))}</div><div class="value">${d.entries.length}</div><div class="sub">${pct(d.entriesPct, 1)}</div></div>
        <div class="kpi"><div class="label">${esc(t('rebalancesExits'))}</div><div class="value">${d.exits.length}</div><div class="sub">${pct(d.exitsPct, 1)}</div></div>
        <div class="kpi"><div class="label">${esc(t('rebalancesTurnover'))}</div><div class="value">${pct(d.turnoverPct, 1)}</div><div class="sub">${esc(tr('index weight changed', 'part de l’indice modifiée'))}</div></div>
      </div>
      <h3>${esc(t('rebalancesTop10'))}</h3>
      <div class="grid-2 reb-top-pair">
        <div><h4 class="muted small">${esc(t('rebalancesBefore'))} (${esc(fmtDate(d.before.date, true))})</h4><ol class="reb-top-list">${topList(d.topBefore, 'beforePct', left, 'gone')}</ol></div>
        <div><h4 class="muted small">${esc(t('rebalancesAfter'))} (${esc(fmtDate(d.after.date, true))})</h4><ol class="reb-top-list">${topList(d.topAfter, 'afterPct', entered, 'new')}</ol></div>
      </div>
      <div class="tabs reb-tabs" role="tablist">
        ${Object.entries(TABS).map(([k, tb]) => `<button type="button" role="tab" data-reb-tab="${k}" aria-selected="${k === local.tab}">${esc(tb.label)}</button>`).join('')}
      </div>
      <div class="table-wrap"><table>${tableHead}<tbody>${tableBody}</tbody></table></div>
    </div>`;
  }

  function render() {
    const el = container();
    if (!el) return;
    const cards = local.indices
      .map((ix) => {
        const statusText = !ix.latest
          ? t('rebalancesPending')
          : !ix.events.length
            ? t('rebalancesNoEvents', { since: fmtDate(ix.since, true), count: ix.latest.count, date: fmtDate(ix.latest.date, true) })
            : t('rebalancesEventsCount', { since: fmtDate(ix.since, true), count: ix.events.length });
        const badge = sourceKindBadge(ix.sourceKind);
        const metaParts = [];
        if (ix.sourceLabel) metaParts.push(ix.sourceLabel);
        if (ix.indexCode && !(ix.sourceLabel || '').includes(ix.indexCode)) metaParts.push(`MSCI ${ix.indexCode}`);
        const evList = (ix.events || [])
          .map((e) => {
            const active = local.selected?.key === ix.key && local.selected?.date === e.after;
            const kindText = e.kind === 'rebalancement' ? t('rebalancesKindRebal') : t('rebalancesKindMinor');
            return `<li><button type="button" class="reb-ev-btn" data-reb-ev="${esc(ix.key)}" data-reb-date="${esc(e.after)}" aria-current="${active}">
              <span><span class="reb-kind ${e.kind === 'rebalancement' ? '' : 'minor'}">${esc(kindText)}</span> · ${esc(fmtDate(e.after, true))}</span>
              <span class="muted small">${esc(eventLabel(e))}</span>
            </button></li>`;
          })
          .join('');
        return `<article class="card reb-watch-card">
          <div class="card-head">
            <div>
              <h3>${esc(ix.label)}</h3>
              <div class="reb-watch-meta muted small" title="${esc(ix.etfs || ix.sourceUrl || '')}">
                <span class="reb-src-pill ${badge.cls}">${esc(badge.label)}</span>
                <span>${esc(metaParts.join(' · ') || ix.etfs || '')}</span>
              </div>
            </div>
            <div class="reb-card-actions">
              <button type="button" class="icon-btn" data-reb-check="${esc(ix.key)}" title="${esc(t('rebalancesCheckOne'))}" aria-label="${esc(t('rebalancesCheckOne'))}" ${local.checking ? 'disabled' : ''}>↻</button>
              <button type="button" class="icon-btn" data-reb-remove="${esc(ix.key)}" data-reb-label="${esc(ix.label)}" title="${esc(t('rebalancesRemove'))}" aria-label="${esc(t('rebalancesRemove'))}">✕</button>
            </div>
          </div>
          <p class="small muted">${esc(statusText)}</p>
          ${evList ? `<ul class="reb-ev-list">${evList}</ul>` : ''}
        </article>`;
      })
      .join('');

    const catOpts = local.availableCatalog
      .map((c) => {
        const suffix = c.primarySourceLabel || (c.indexCode ? `MSCI ${c.indexCode}` : '');
        const selected = local.draft.key === c.key ? ' selected' : '';
        return `<option value="${esc(c.key)}"${selected}>${esc(c.label)}${suffix ? ` — ${esc(suffix)}` : ''}</option>`;
      })
      .join('');

    el.innerHTML = `<div class="card">
        <div class="card-head">
          <div>
            <div class="reb-title-row">
              <h2>${esc(t('rebalancesTitle'))}</h2>
              <span class="reb-cadence-pill">${esc(cadenceLabel(local.cadence))}</span>
            </div>
            <p class="muted small">${esc(t('rebalancesSub'))}</p>
          </div>
          <button type="button" class="btn-primary" id="reb-check-now" ${local.checking ? 'disabled' : ''}>${esc(local.checking ? t('rebalancesChecking') : t('rebalancesCheckNow'))}</button>
        </div>
        ${local.message ? `<div class="alert info">${esc(local.message)}</div>` : ''}
        ${local.error ? `<div class="alert error">${esc(local.error)}</div>` : ''}
        <form class="reb-add-form" id="reb-add-form">
          <label class="reb-field-cat">${esc(t('rebalancesCatalogSelect'))}
            <select id="reb-cat-key"><option value="">— ${esc(tr('Choose catalog index…', 'Choisir un indice du catalogue…'))}</option>${catOpts}</select>
          </label>
          <label class="reb-field-label">${esc(t('rebalancesCustomLabel'))}
            <input id="reb-custom-label" value="${esc(local.draft.label)}" placeholder="${esc(tr('Optional display name', 'Nom affiché (facultatif)'))}">
          </label>
          <label class="reb-field-url">${esc(t('rebalancesCustomUrl'))}
            <input id="reb-custom-url" type="url" value="${esc(local.draft.etfUrl)}" placeholder="${esc(tr('https://etf.dws.com/... or CSV/XLSX URL', 'https://etf.dws.com/... ou URL CSV/XLSX'))}">
          </label>
          <label class="reb-field-code">${esc(t('rebalancesCustomCode'))}
            <input id="reb-custom-code" value="${esc(local.draft.code)}" placeholder="${esc(tr('e.g. 703755', 'ex. 703755'))}">
          </label>
          <button type="submit" class="btn-secondary reb-field-submit">${esc(t('rebalancesAddBtn'))}</button>
        </form>
        ${isharesWarningHtml(local.draft.etfUrl, esc)}
        <p class="muted small reb-form-hint">${esc(tr(
          'Catalog indices already include a physical ETF source (Xtrackers / SPDR / Invesco / Euronext). For a custom index, paste a physical ETF holdings link (Xtrackers product pages are converted automatically; avoid iShares, which blocks servers) or an optional fallback MSCI code.',
          'Les indices du catalogue intègrent déjà un ETF physique (Xtrackers / SPDR / Invesco / Euronext). Pour un nouvel indice, collez le lien d’un ETF physique (les pages produit Xtrackers sont converties automatiquement ; évitez iShares, qui bloque les serveurs) ou un code MSCI de repli.',
        ))}</p>
      </div>
      <div class="reb-watch-grid">${cards || `<div class="card"><p class="muted small">${esc(tr('No indices watched yet. Pick a catalog index or paste a physical ETF URL above.', 'Aucun indice suivi pour l’instant. Sélectionnez un indice du catalogue ou collez l’URL d’un ETF physique ci-dessus.'))}</p></div>`}</div>
      ${renderDetailHtml()}`;

    el.querySelector('#reb-check-now')?.addEventListener('click', () => checkNow());
    bindIsharesWarning(el.querySelector('#reb-custom-url'), el.querySelector('[data-ishares-warn]'));
    el.querySelector('#reb-add-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const key = el.querySelector('#reb-cat-key')?.value || '';
      const etfUrl = el.querySelector('#reb-custom-url')?.value.trim() || '';
      const code = el.querySelector('#reb-custom-code')?.value.trim() || '';
      const label = el.querySelector('#reb-custom-label')?.value.trim() || '';
      local.draft = { key, etfUrl, code, label };
      addIndex({ ...(key && { key }), ...(etfUrl && { etfUrl }), ...(code && { code }), ...(label && { label }) });
    });
    for (const btn of el.querySelectorAll('[data-reb-check]')) {
      btn.addEventListener('click', () => checkNow(btn.dataset.rebCheck));
    }
    for (const btn of el.querySelectorAll('[data-reb-remove]')) {
      btn.addEventListener('click', () => removeIndex(btn.dataset.rebRemove, btn.dataset.rebLabel));
    }
    for (const btn of el.querySelectorAll('[data-reb-ev]')) {
      btn.addEventListener('click', () => selectEvent(btn.dataset.rebEv, btn.dataset.rebDate));
    }
    for (const btn of el.querySelectorAll('[data-reb-tab]')) {
      btn.addEventListener('click', () => {
        local.tab = btn.dataset.rebTab;
        render();
      });
    }
  }

  return {
    render() {
      if (!local.loaded && !local.loading) load();
      else render();
    },
    reload() {
      local.loaded = false;
      load();
    },
  };
}

