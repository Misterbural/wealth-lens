/* global Chart */
// Desktop Future > Backtest subtab integrated inside Wealth Lens.
// - Strategy A syncs dynamically with the active profile's equity target allocation.
// - On app launch & profile switch, starting capital defaults dynamically to the profile's
//   long-term equity sleeve (Allocation > Equities base, fallback €10,000), and monthly
//   contribution defaults to the profile's Projection monthly contribution (fallback €1,500).

import { cleanFees, CRISES, LEVERAGE_DEFAULTS, lineDrag, runBacktest, strategyFromTargets } from '/backtest-engine.js';
import { contributionFor, currentMonth, equityPocketCapital } from '/patrimoine-model.js';
import { labelCrisis, locale, t, tr } from '/i18n-client.js';

const LETTERS = ['A', 'B'];
const line = (index, leverage, weight, band = 0, extra = {}) => ({
  index,
  leverage,
  weight,
  band,
  ...LEVERAGE_DEFAULTS[leverage],
  ...extra,
});

const PRESETS = [
  { id: 'world', name: '100% MSCI World', lines: [line('msci_world', 1, 100)], dca: 'laggard', rebalance: { band: false, minGapMonths: 0, calendar: 'none' } },
  { id: 'acwi', name: '100% MSCI ACWI', lines: [line('msci_acwi', 1, 100)], dca: 'laggard', rebalance: { band: false, minGapMonths: 0, calendar: 'none' } },
  { id: 'world-x2', name: 'World + World 2x (80/20)', lines: [line('msci_world', 1, 80, 4), line('msci_world', 2, 20, 4)], dca: 'laggard', rebalance: { band: true, minGapMonths: 3, calendar: 'none' } },
  { id: 'acwi-usa2', name: 'ACWI + USA 2x (80/20)', lines: [line('msci_acwi', 1, 80, 4), line('msci_usa', 2, 20, 4)], dca: 'laggard', rebalance: { band: true, minGapMonths: 3, calendar: 'none' } },
  { id: 'world-ndx', name: 'World + Nasdaq-100 (85/15)', lines: [line('msci_world', 1, 85, 3), line('nasdaq100', 1, 15, 3)], dca: 'laggard', rebalance: { band: true, minGapMonths: 0, calendar: 'none' } },
];
const presetCopy = (id) => structuredClone(PRESETS.find((p) => p.id === id) || PRESETS[0]);

export function setupBacktest({ state, esc, euro, isMasked }) {
  const local = {
    personId: null,
    manifest: null,
    series: {},
    rate: null,
    usdRate: null,
    loading: false,
    error: null,
    result: null,
    key: '',
    unit: 'eur',
    log: false,
    roll: 5,
    charts: {},
    substitutes: [],
    cfg: {
      start: '2000-01',
      end: '',
      initial: 10000,
      monthly: 1500,
      initialCustom: false,
      monthlyCustom: false,
      fees: { commissionPct: 0.08, commissionMin: 2, spreadPct: 0.05 },
      fromTarget: true,
      strategies: [null, presetCopy('world')],
    },
  };

  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const colors = () => [css('--series-1') || '#6885f6', css('--series-2') || '#e09145'];
  const nf = (v, d = 1) => (!Number.isFinite(v) ? '—' : v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }));
  const pct = (v, d = 1) => (!Number.isFinite(v) ? '—' : `${nf(v, d)}%`);
  const spct = (v, d = 1) => (!Number.isFinite(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf(Math.abs(v), d)}%`);
  const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const keuro = (v) => (isMasked?.() ? '••••• €' : !Number.isFinite(v) ? '—' : Math.abs(v) >= 1e6 ? `${nf(v / 1e6, 2)} M€` : `${nf(Math.round(v / 1000), 0)} k€`);
  const monthShort = (iso) => new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const dur = (days) => {
    if (days === null || days === undefined) return '—';
    const m = Math.round(days / 30.44);
    if (m < 1) return `${days}${tr('d', ' j')}`;
    if (m < 24) return `${m} ${tr('mo', 'mois')}`;
    const y = Math.floor(m / 12);
    const r = m % 12;
    return r ? `${y}${tr('y', ' ans')} ${r}${tr('m', ' m')}` : `${y} ${tr('yrs', 'ans')}`;
  };

  const equityBase = () => equityPocketCapital(state.data?.positions, state.data?.targets, 10000);
  const rawEquityBase = () => equityPocketCapital(state.data?.positions, state.data?.targets, 0);
  const defaultMonthly = () => {
    const m = state.data?.settings ? contributionFor(state.data.settings, currentMonth()) : 0;
    return m > 0 ? Math.round(m) : 1500;
  };

  function syncProfileDefaults(force = false) {
    if (!state.data) return;
    const pid = state.person;
    if (!force && local.personId === pid) {
      if (!local.cfg.initialCustom) local.cfg.initial = equityBase();
      if (!local.cfg.monthlyCustom) local.cfg.monthly = defaultMonthly();
      return;
    }
    local.personId = pid;
    local.cfg.initial = equityBase();
    local.cfg.monthly = defaultMonthly();
    local.cfg.initialCustom = false;
    local.cfg.monthlyCustom = false;
    local.cfg.fromTarget = true;
    local.cfg.strategies[0] = null;
    local.key = '';
  }

  const indexLabel = (id) => local.manifest?.series.find((s) => s.id === id)?.label || id;
  const availableIds = () => (local.manifest?.series || []).filter((s) => s.kind !== 'rate').map((s) => s.id);

  function strategies() {
    const c = local.cfg;
    let a = c.strategies[0];
    local.substitutes = [];
    if (c.fromTarget || !a) {
      const r = strategyFromTargets(state.data?.targets || [], state.data?.positions || [], availableIds(), { name: tr('My target', 'Ma cible'), measuredTd: state.data?.settings?.backtestTd || {} });
      local.substitutes = r.substitutes;
      a = r.strategy.lines.length ? r.strategy : presetCopy('world-x2');
    }
    return [a, c.strategies[1] || presetCopy('world')];
  }

  function ownA() {
    if (local.cfg.fromTarget || !local.cfg.strategies[0]) {
      local.cfg.strategies[0] = structuredClone(strategies()[0]);
      local.cfg.fromTarget = false;
    }
    return local.cfg.strategies[0];
  }

  async function getJson(url) {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) {
      const err = new Error(`Backtest data unavailable (${r.status})`);
      err.status = r.status;
      throw err;
    }
    return r.json();
  }

  function stopPoll() {
    if (local.pollTimer) {
      clearTimeout(local.pollTimer);
      local.pollTimer = null;
    }
  }

  function schedulePoll() {
    stopPoll();
    local.pollTimer = setTimeout(async () => {
      local.pollTimer = null;
      try {
        const r = await fetch('/api/backtest/status', { credentials: 'same-origin' });
        if (!r.ok) return;
        const st = await r.json();
        local.hydrateStatus = st;
        if (st.ready) {
          local.hydrating = false;
          local.error = null;
          local.manifest = null;
          local.rate = null;
          local.usdRate = null;
          local.series = {};
          await loadData();
          return;
        }
        if (st.loading) {
          local.hydrating = true;
          if (state.tab === 'backtest') {
            render();
            schedulePoll();
          }
        } else {
          local.hydrating = false;
          local.error = st.error || '__not_imported__';
          if (state.tab === 'backtest') render();
        }
      } catch {
        if (state.tab === 'backtest' && local.hydrating) schedulePoll();
      }
    }, 2000);
  }

  async function triggerImport() {
    local.hydrating = true;
    local.error = null;
    render();
    try {
      const r = await fetch('/api/backtest/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const st = await r.json();
      local.hydrateStatus = st;
      if (st.ready) {
        local.hydrating = false;
        local.manifest = null;
        local.rate = null;
        local.usdRate = null;
        local.series = {};
        await loadData();
        return;
      }
      schedulePoll();
    } catch (e) {
      local.hydrating = false;
      local.error = e.message;
      render();
    }
  }

  async function loadData(needed = null) {
    if (local.loading) return;
    local.loading = true;
    try {
      local.manifest ||= await getJson('/data/backtest/index.json');
      local.rate ||= await getJson('/data/backtest/eur_rate.json');
      // Taux en dollars (indices à levier en dollars) : absent avant la première mise à jour des séries.
      if (!local.usdRate && local.manifest.series?.some((s) => s.id === 'usd_rate')) local.usdRate = await getJson('/data/backtest/usd_rate.json').catch(() => null);
      const list = needed || strategies().flatMap((s) => s.lines.map((l) => l.index));
      await Promise.all(
        [...new Set(list)]
          .filter((id) => !local.series[id])
          .map(async (id) => {
            local.series[id] = await getJson(`/data/backtest/${id}.json`);
          }),
      );
      local.hydrating = false;
      local.error = null;
      stopPoll();
    } catch (e) {
      if (e.status === 404) {
        try {
          const r = await fetch('/api/backtest/status', { credentials: 'same-origin' });
          const st = r.ok ? await r.json() : null;
          local.hydrateStatus = st;
          if (st?.loading) {
            local.hydrating = true;
            local.error = null;
            schedulePoll();
          } else {
            local.hydrating = false;
            local.error = st?.error || '__not_imported__';
          }
        } catch {
          local.error = '__not_imported__';
        }
      } else {
        local.error = e.message;
      }
    } finally {
      local.loading = false;
    }
    if (state.tab === 'backtest') render();
  }

  function compute() {
    if (!local.manifest || !local.rate) return null;
    const strats = strategies().map((s) => ({ ...s, lines: s.lines.filter((l) => Number(l.weight) > 0) }));
    const needed = [...new Set(strats.flatMap((s) => s.lines.map((l) => l.index)))];
    if (needed.some((id) => !local.series[id])) {
      loadData(needed);
      return null;
    }
    const c = local.cfg;
    const key = JSON.stringify([strats, c.start, c.end, c.initial, c.monthly, c.fees]);
    if (key === local.key && local.result) return local.result;
    if (strats.some((s) => !s.lines.length)) throw new Error(tr('Each strategy needs at least one line with positive weight.', 'Chaque stratégie doit contenir au moins une ligne avec un poids positif.'));
    local.result = runBacktest(
      {
        start: `${c.start}-01`,
        ...(c.end && { end: `${c.end}-31` }),
        initial: Number(c.initial) || 0,
        monthly: Number(c.monthly) || 0,
        fees: cleanFees(c.fees),
        strategies: strats,
      },
      { series: local.series, rate: local.rate, usdRate: local.usdRate },
    );
    local.key = key;
    return local.result;
  }

  function destroyCharts() {
    for (const ch of Object.values(local.charts)) ch?.destroy();
    local.charts = {};
  }

  function shiftMonth(iso, delta) {
    if (!iso) return '';
    const y = Number(iso.slice(0, 4));
    const m = Number(iso.slice(5, 7)) - 1 + delta;
    return `${y + Math.floor(m / 12)}-${String(((m % 12) + 12) % 12 + 1).padStart(2, '0')}`;
  }

  function sampleWeekly(dates) {
    const out = [];
    for (let i = 0; i < dates.length; i++) {
      const next = dates[i + 1];
      if (!next || new Date(`${dates[i]}T00:00:00Z`).getUTCDay() === 5 || Date.parse(next) - Date.parse(dates[i]) >= 3 * 86400000) out.push(i);
    }
    return out;
  }

  function indexOptions(sel) {
    return (local.manifest?.series || [])
      .filter((s) => s.kind !== 'rate')
      .map((s) => `<option value="${esc(s.id)}"${s.id === sel ? ' selected' : ''}>${esc(s.label)}</option>`)
      .join('');
  }

  function renderStrategyCard(s, si) {
    const tot = s.lines.reduce((a, l) => a + (Number(l.weight) || 0), 0);
    const col = colors()[si];
    const lineRows = s.lines
      .map(
        (l, li) => `<div class="bt-line-row" data-bt-line="${li}">
          <select data-bt-lf="index" aria-label="${esc(tr('Index', 'Indice'))}">${indexOptions(l.index)}</select>
          <select data-bt-lf="leverage" aria-label="${esc(tr('Leverage', 'Levier'))}">
            <option value="1"${Number(l.leverage) === 1 ? ' selected' : ''}>1×</option>
            <option value="2"${Number(l.leverage) === 2 ? ' selected' : ''}>2×</option>
            <option value="3"${Number(l.leverage) === 3 ? ' selected' : ''}>3×</option>
          </select>
          <label class="bt-inline-num"><span>%</span><input type="number" data-bt-lf="weight" min="0" max="100" step="1" value="${esc(l.weight)}"></label>
          <label class="bt-inline-num" title="${esc(tr('Rebalancing band (± pts)', 'Fourchette (± pts)'))}"><span>±</span><input type="number" data-bt-lf="band" min="0" max="50" step="0.5" value="${esc(l.band ?? 0)}"></label>
          <label class="bt-inline-num" title="${esc(tr('Tracking difference (%/yr): the fund’s actual yearly lag behind its index, TER included', 'Écart de suivi (%/an) : retard annuel réel du fonds sur son indice, frais inclus'))}"><span>${esc(tr('TD', 'Éc.'))}</span><input type="number" data-bt-lf="td" min="0" max="10" step="0.05" value="${esc(lineDrag(l))}"></label>
          ${s.lines.length > 1 ? `<button type="button" class="icon-btn" data-bt-del-line="${li}" aria-label="${esc(t('delete'))}">✕</button>` : '<span></span>'}
        </div>`,
      )
      .join('');
    return `<section class="card bt-strat-card" data-bt-s="${si}" style="--c:${col}">
      <div class="bt-strat-head">
        <span class="bt-badge">${LETTERS[si]}</span>
        <input class="bt-name" data-bt-sf="name" value="${esc(s.name)}" maxlength="60">
        <select class="bt-preset" data-bt-preset aria-label="${esc(tr('Preset', 'Modèle'))}"><option value="">${esc(t('btPresetPlaceholder'))}</option>${PRESETS.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>
      </div>
      ${si === 0 && local.cfg.fromTarget ? `<div class="bt-target-pill">${esc(t('btFromTargetTag'))}</div>` : si === 0 ? `<div class="bt-target-pill"><button type="button" class="link-btn" id="bt-sync-target">${esc(t('btSyncTargetBtn'))}</button></div>` : ''}
      <div class="bt-lines-wrap">${lineRows}</div>
      <div class="bt-lines-foot">
        <button type="button" class="link-btn" data-bt-add-line="${si}">${esc(t('btAddLine'))}</button>
        <span class="small ${Math.abs(tot - 100) > 0.01 ? 'warn-text' : 'muted'}">Total ${nf(tot, 0)}%</span>
      </div>
      <div class="bt-rules-grid">
        <label>${esc(t('btDcaMode'))}
          <select data-bt-sf="dca">
            <option value="laggard"${s.dca !== 'prorata' ? ' selected' : ''}>${esc(t('btDcaLaggard'))}</option>
            <option value="prorata"${s.dca === 'prorata' ? ' selected' : ''}>${esc(t('btDcaProrata'))}</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" data-bt-sf="band"${s.rebalance?.band ? ' checked' : ''}> ${esc(t('btRebalBand'))}</label>
        <label>${esc(t('btMinGap'))}
          <span class="bt-unit-row"><input type="number" data-bt-sf="minGapMonths" min="0" max="60" step="1" value="${esc(s.rebalance?.minGapMonths || 0)}"> ${esc(t('btMonthsUnit'))}</span>
        </label>
        <label>${esc(t('btRebalCal'))}
          <select data-bt-sf="calendar">
            <option value="none"${(s.rebalance?.calendar || 'none') === 'none' ? ' selected' : ''}>${esc(t('btCalNone'))}</option>
            <option value="monthly"${s.rebalance?.calendar === 'monthly' ? ' selected' : ''}>${esc(t('btCalMonthly'))}</option>
            <option value="quarterly"${s.rebalance?.calendar === 'quarterly' ? ' selected' : ''}>${esc(t('btCalQuarterly'))}</option>
            <option value="yearly"${s.rebalance?.calendar === 'yearly' ? ' selected' : ''}>${esc(t('btCalYearly'))}</option>
          </select>
        </label>
      </div>
    </section>`;
  }

  function best2(vals, higher = true) {
    if (vals.some((v) => !Number.isFinite(v)) || Math.abs(vals[0] - vals[1]) < 1e-9) return -1;
    return (vals[0] > vals[1]) === higher ? 0 : 1;
  }

  function renderTable(names, rows) {
    const cols = colors();
    return `<div class="table-wrap"><table class="bt-table"><thead><tr><th></th>${names.map((n, i) => `<th class="num" style="color:${cols[i]}">${esc(n)}</th>`).join('')}</tr></thead><tbody>${rows
      .map(([lbl, cells, best]) => `<tr><th>${esc(lbl)}</th>${cells.map((c, i) => `<td class="num${best === i ? ' bt-best' : ''}">${c}</td>`).join('')}</tr>`)
      .join('')}</tbody></table></div>`;
  }

  function drawCharts(res) {
    destroyCharts();
    if (typeof Chart === 'undefined' || !res?.market?.dates?.length) return;
    const cols = colors();
    const gridColor = css('--border') || 'rgba(255,255,255,0.08)';
    const textColor = css('--text-2') || '#a1a6c2';
    const rs = res.results;
    const dates = res.market.dates;
    const idx = sampleWeekly(dates);
    const labels = idx.map((i) => dates[i]);

    const commonOpts = (yFmt, logScale = false, xLabels = labels) => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: textColor, boxWidth: 12 } } },
      scales: {
        x: { ticks: { color: textColor, maxTicksLimit: 9, callback: (_, i) => xLabels[i]?.slice(0, 7) || '' }, grid: { display: false } },
        y: { type: logScale ? 'logarithmic' : 'linear', ticks: { color: textColor, callback: yFmt }, grid: { color: gridColor } },
      },
    });

    const valCanvas = document.querySelector('#bt-chart-value');
    if (valCanvas) {
      const series = rs.map((r, si) => ({
        label: r.strategy.name || `${t('btStrategy')} ${LETTERS[si]}`,
        data: idx.map((i) => (local.unit === 'twr' ? r.metrics.idx[i] : r.sim.value[i])),
        borderColor: cols[si],
        borderWidth: 2,
        pointRadius: 0,
        tension: 0.1,
      }));
      if (local.unit === 'eur') {
        series.push({
          label: tr('Invested', 'Versé'),
          data: idx.map((i) => rs[0].sim.invested[i]),
          borderColor: textColor,
          borderDash: [4, 4],
          borderWidth: 1.3,
          pointRadius: 0,
        });
      }
      local.charts.value = new Chart(valCanvas, {
        type: 'line',
        data: { labels, datasets: series },
        options: commonOpts((v) => (local.unit === 'twr' ? nf(v, 0) : keuro(v)), local.log && local.unit === 'eur'),
      });
    }

    const ddCanvas = document.querySelector('#bt-chart-dd');
    if (ddCanvas) {
      const weeklyLow = (dd) => {
        let from = 0;
        return idx.map((k) => {
          let m = 0;
          for (let j = from; j <= k; j++) if (dd[j] < m) m = dd[j];
          from = k + 1;
          return m;
        });
      };
      local.charts.dd = new Chart(ddCanvas, {
        type: 'line',
        data: {
          labels,
          datasets: rs.map((r, si) => ({
            label: r.strategy.name || `${t('btStrategy')} ${LETTERS[si]}`,
            data: weeklyLow(r.metrics.dd),
            borderColor: cols[si],
            backgroundColor: `${cols[si]}22`,
            fill: 'origin',
            borderWidth: 1.6,
            pointRadius: 0,
          })),
        },
        options: commonOpts((v) => `${nf(v, 0)}%`),
      });
    }

    const yrCanvas = document.querySelector('#bt-chart-years');
    if (yrCanvas && rs[0]?.metrics?.annual?.length) {
      const years = rs[0].metrics.annual.map((y) => y.year);
      local.charts.years = new Chart(yrCanvas, {
        type: 'bar',
        data: {
          labels: years,
          datasets: rs.map((r, si) => ({
            label: r.strategy.name || `${t('btStrategy')} ${LETTERS[si]}`,
            data: years.map((yr) => r.metrics.annual.find((x) => x.year === yr)?.ret ?? 0),
            backgroundColor: cols[si],
            borderRadius: 3,
          })),
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          plugins: { legend: { labels: { color: textColor, boxWidth: 12 } } },
          scales: {
            x: { ticks: { color: textColor }, grid: { display: false } },
            y: { ticks: { color: textColor, callback: (v) => `${nf(v, 0)}%` }, grid: { color: gridColor } },
          },
        },
      });
    }

    const rollCanvas = document.querySelector('#bt-chart-roll');
    if (rollCanvas) {
      const years = Number(local.roll) || 5;
      const rollOf = (twrIdx) => {
        const out = [];
        for (let i = 0; i < dates.length; i++) {
          if (dates[i + 1] && dates[i + 1].slice(0, 7) === dates[i].slice(0, 7)) continue;
          const s = `${Number(dates[i].slice(0, 4)) - years}${dates[i].slice(4)}`;
          if (s < dates[0]) continue;
          let lo = 0;
          let hi = i;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (dates[mid] <= s) lo = mid;
            else hi = mid - 1;
          }
          out.push({ date: dates[i], cagr: ((twrIdx[i] / twrIdx[lo]) ** (1 / years) - 1) * 100 });
        }
        return out;
      };
      const r0 = rollOf(rs[0].metrics.idx);
      const r1 = rollOf(rs[1].metrics.idx);
      if (r0.length >= 2) {
        const rLabels = r0.map((p) => p.date);
        local.charts.roll = new Chart(rollCanvas, {
          type: 'line',
          data: {
            labels: rLabels,
            datasets: [
              { label: rs[0].strategy.name || 'A', data: r0.map((p) => p.cagr), borderColor: cols[0], borderWidth: 1.8, pointRadius: 0 },
              { label: rs[1].strategy.name || 'B', data: r1.map((p) => p.cagr), borderColor: cols[1], borderWidth: 1.8, pointRadius: 0 },
            ],
          },
          options: commonOpts((v) => `${nf(v, 0)}%`, false, rLabels),
        });
      }
    }
  }

  function render() {
    const el = document.querySelector('#tab-backtest');
    if (!el || !state.data) return;
    syncProfileDefaults(false);
    if (!local.manifest && !local.error && !local.hydrating) loadData();

    let res = null;
    let err = local.error;
    try {
      res = err ? null : compute();
    } catch (e) {
      err = e.message;
    }

    const strats = local.manifest ? strategies() : [presetCopy('world-x2'), presetCopy('world')];
    const lastDate = local.manifest?.series.find((s) => s.id === 'msci_world')?.last || '';
    const periods = [
      ['1999', '1999-01', ''],
      ['2000', '2000-01', ''],
      [tr('Mar 2000', 'Mars 2000'), '2000-03', ''],
      ['2007', '2007-10', ''],
      ['2009', '2009-03', ''],
      [tr('15Y', '15 ans'), shiftMonth(lastDate, -180), ''],
      [tr('10Y', '10 ans'), shiftMonth(lastDate, -120), ''],
      [tr('5Y', '5 ans'), shiftMonth(lastDate, -60), ''],
    ];
    const eqAmt = rawEquityBase();

    let resultsHtml = '';
    if (local.hydrating) {
      resultsHtml = `<div class="card" aria-busy="true">
        <p style="margin:0 0 6px;font-weight:600">${esc(tr('Importing historical market series…', 'Import des séries historiques en cours…'))}</p>
        <p class="muted small" style="margin:0">${esc(tr('First launch downloads daily index series (~20–30 s) into your local data directory. This view updates automatically once ready.', 'Le premier démarrage télécharge les séries quotidiennes d’indices (~20–30 s) dans votre dossier local. Cette vue s’actualisera automatiquement.'))}</p>
      </div>`;
    } else if (err === '__not_imported__' || (err && !local.manifest)) {
      const detail = err && err !== '__not_imported__' ? `<p class="muted small" style="margin:6px 0 0">${esc(err)}</p>` : '';
      resultsHtml = `<div class="card">
        <p style="margin:0 0 6px;font-weight:600">${esc(tr('Historical backtest series not imported yet', 'Séries historiques du backtest non importées'))}</p>
        <p class="muted small" style="margin:0 0 12px">${esc(tr('Wealth Lens fetches historical index series directly onto your server on first launch instead of bundling third-party datasets.', 'Wealth Lens télécharge les séries historiques directement sur votre serveur au démarrage plutôt que d’embarquer des données tierces.'))}</p>
        <button type="button" class="primary" data-bt-import>${esc(tr('Import historical series', 'Importer les séries historiques'))}</button>
        ${detail}
      </div>`;
    } else if (err) {
      resultsHtml = `<div class="card"><div class="alert error">${esc(err)}</div></div>`;
    } else if (!res) {
      resultsHtml = `<div class="card"><p class="muted">${esc(t('loading'))}</p></div>`;
    } else {
      const rs = res.results;
      const ms = rs.map((r) => r.metrics);
      const names = rs.map((r, i) => r.strategy.name || `${t('btStrategy')} ${LETTERS[i]}`);
      const cols = colors();
      const diff = ms[0].finalValue - ms[1].finalValue;
      const best = diff >= 0 ? 0 : 1;
      const colored = (v, d = 1) => `<span class="${cls(v)}">${spct(v, d)}</span>`;

      const perfRows = [
        [tr('Total return', 'Total'), ms.map((m) => colored(m.total, 0)), best2(ms.map((m) => m.total))],
        [tr('Annualized (CAGR)', 'Par an (CAGR)'), ms.map((m) => colored(m.cagr)), best2(ms.map((m) => m.cagr))],
        ...[1, 3, 5, 10, 15, 20].map((y) => [tr(`${y}Y annualized`, y === 1 ? '1 an' : `${y} ans / an`), ms.map((m) => colored(m.trailing[y])), best2(ms.map((m) => m.trailing[y]))]),
        [tr('IRR (money-weighted)', 'TRI des versements'), ms.map((m) => colored(m.irr)), best2(ms.map((m) => m.irr))],
        [tr('Final value', 'Valeur finale'), ms.map((m) => euro(m.finalValue)), best2(ms.map((m) => m.finalValue))],
        [tr('Best year', 'Meilleure année'), ms.map((m) => colored(m.bestYear?.ret ?? NaN)), best2(ms.map((m) => m.bestYear?.ret ?? NaN))],
        [tr('Worst year', 'Pire année'), ms.map((m) => colored(m.worstYear?.ret ?? NaN)), best2(ms.map((m) => m.worstYear?.ret ?? NaN))],
        [tr('Positive months', 'Mois positifs'), ms.map((m) => pct(m.positiveMonths, 0)), best2(ms.map((m) => m.positiveMonths))],
      ];
      const riskRows = [
        [tr('Max drawdown', 'Pire baisse'), ms.map((m) => `<span class="neg">${spct(m.mdd.depth, 1)}</span>`), best2(ms.map((m) => m.mdd.depth))],
        [tr('Drawdown period', 'Période'), ms.map((m) => `${monthShort(m.mdd.peakDate)} → ${monthShort(m.mdd.troughDate)}`), -1],
        [tr('Recovery time', 'Retour au plus haut'), ms.map((m) => (m.mdd.recoveryDays == null ? tr('not yet', 'pas encore') : dur(m.mdd.recoveryDays))), best2(ms.map((m) => m.mdd.recoveryDays ?? Infinity), false)],
        [tr('Longest underwater', 'Plus long sous l’eau'), ms.map((m) => dur(m.mdd.longest.days)), best2(ms.map((m) => m.mdd.longest.days), false)],
        [tr('Volatility', 'Volatilité'), ms.map((m) => pct(m.vol, 1)), best2(ms.map((m) => m.vol), false)],
        ['Sharpe', ms.map((m) => nf(m.sharpe, 2)), best2(ms.map((m) => m.sharpe))],
        ['Sortino', ms.map((m) => nf(m.sortino, 2)), best2(ms.map((m) => m.sortino))],
        ['Calmar', ms.map((m) => nf(m.calmar, 2)), best2(ms.map((m) => m.calmar))],
        ['Ulcer index', ms.map((m) => nf(m.ulcer, 2)), best2(ms.map((m) => m.ulcer), false)],
      ];
      const costRows = [
        [tr('Rebalances', 'Rééquilibrages'), ms.map((m) => nf(m.rebalances, 0)), -1],
        [tr('Brokerage & spread fees', 'Frais de transaction'), ms.map((m) => euro(m.feesPaid)), best2(ms.map((m) => m.feesPaid), false)],
        [tr('Leverage financing cost', 'Coût du levier'), ms.map((m) => euro(m.financing)), -1],
        [tr('Average leverage', 'Levier moyen'), ms.map((m) => `${nf(m.levAvg, 2)}×`), -1],
      ];
      const crisisList = CRISES.filter((c) => ms[0].crises.some((x) => x.name === c.name));
      const crisisRows = crisisList.map((c) => {
        const xs = ms.map((m) => m.crises.find((x) => x.name === c.name));
        return [
          `${labelCrisis(c.name)} (${monthShort(c.from)} → ${monthShort(c.to)})`,
          xs.map((x) => `<span class="neg">${spct(x.ret, 0)}</span> <span class="muted small">(${x.recoveryDate ? dur(x.recoveryMonths * 30.44) : tr('unrecovered', 'non revenu')})</span>`),
          best2(xs.map((x) => x.ret)),
        ];
      });

      const subsNote = local.substitutes.length
        ? `<p class="muted small">${esc(tr('No daily history for', 'Sans historique quotidien pour'))} ${local.substitutes.map((s) => `${esc(s.pocket)} → ${esc(indexLabel(s.index))}`).join(', ')}.</p>`
        : '';

      resultsHtml = `
        <div class="kpis bt-summary-kpis">
          ${ms
            .map(
              (m, i) => `<div class="kpi" style="border-left:3px solid ${cols[i]}">
                <div class="label"><span class="bt-badge sm" style="background:${cols[i]}">${LETTERS[i]}</span> ${esc(names[i])}</div>
                <div class="value">${esc(euro(m.finalValue))}</div>
                <div class="sub">${spct(m.cagr, 1)}/${tr('yr', 'an')} · ${tr('MDD', 'pire')} ${spct(m.mdd.depth, 0)} · Sharpe ${nf(m.sharpe, 2)} · ${tr('IRR', 'TRI')} ${spct(m.irr, 1)}</div>
              </div>`,
            )
            .join('')}
        </div>
        <p class="small bt-verdict-line">${esc(tr('Since', 'Depuis'))} ${esc(monthShort(ms[0].start))}, <strong style="color:${cols[best]}">${esc(names[best])}</strong> ${esc(tr('finishes ahead by', 'finit devant de'))} <strong>${esc(isMasked?.() ? '•••••' : euro(Math.abs(diff)))}</strong> (${spct((Math.abs(diff) / Math.max(1, Math.min(ms[0].finalValue, ms[1].finalValue))) * 100, 0)}), ${esc(tr('on', 'pour'))} ${esc(euro(ms[0].invested))} ${esc(tr('invested', 'versés'))}.</p>
        ${subsNote}
        <div class="card">
          <div class="card-head">
            <h2>${esc(t('btEvolution'))}</h2>
            <div class="row">
              <label class="check small"><input type="checkbox" id="bt-log"${local.log ? ' checked' : ''}> ${esc(t('btLogScale'))}</label>
              <div class="segmented" role="radiogroup">
                <label><input type="radio" name="bt-unit" value="eur"${local.unit === 'eur' ? ' checked' : ''}> ${esc(t('btUnitEur'))}</label>
                <label><input type="radio" name="bt-unit" value="twr"${local.unit === 'twr' ? ' checked' : ''}> ${esc(t('btUnitTwr'))}</label>
              </div>
            </div>
          </div>
          <div class="chart-box evo-box"><canvas id="bt-chart-value"></canvas></div>
        </div>
        <div class="grid-2">
          <div class="card"><h2>${esc(t('btDrawdowns'))}</h2><div class="chart-box"><canvas id="bt-chart-dd"></canvas></div></div>
          <div class="card"><h2>${esc(t('btYearly'))}</h2><div class="chart-box"><canvas id="bt-chart-years"></canvas></div></div>
        </div>
        <div class="grid-2">
          <div class="card"><h2>${esc(t('btPerfTable'))}</h2>${renderTable(names, perfRows)}</div>
          <div class="card"><h2>${esc(t('btRiskTable'))}</h2>${renderTable(names, riskRows)}</div>
        </div>
        <div class="card">
          <div class="card-head">
            <h2>${esc(t('btRolling'))}</h2>
            <div class="segmented" role="radiogroup">
              ${[3, 5, 10].map((y) => `<label><input type="radio" name="bt-roll" value="${y}"${local.roll === y ? ' checked' : ''}> ${y} ${tr('yrs', 'ans')}</label>`).join('')}
            </div>
          </div>
          <div class="chart-box"><canvas id="bt-chart-roll"></canvas></div>
        </div>
        <div class="grid-2">
          <div class="card"><h2>${esc(t('btCrises'))}</h2>${crisisRows.length ? renderTable(names, crisisRows) : `<p class="muted small">${esc(t('none'))}</p>`}</div>
          <div class="card"><h2>${esc(t('btCosts'))}</h2>${renderTable(names, costRows)}</div>
        </div>
        <p class="muted small">${esc(t('btMethodNote'))}</p>`;
    }

    el.innerHTML = `<div class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('btTitle'))}</h2>
            <p class="muted small">${esc(t('btSub'))}</p>
          </div>
        </div>
        <div class="bt-period-chips">${periods.map(([lbl, s, e]) => `<button type="button" class="btn-secondary bt-chip${local.cfg.start === s && local.cfg.end === e ? ' active' : ''}" data-bt-period-s="${esc(s)}" data-bt-period-e="${esc(e)}">${esc(lbl)}</button>`).join('')}</div>
        <div class="param-grid bt-params-grid">
          <label>${esc(t('btStartMonth'))} <input type="month" id="bt-start" value="${esc(local.cfg.start)}"></label>
          <label>${esc(t('btEndMonth'))} <input type="month" id="bt-end" value="${esc(local.cfg.end)}"></label>
          <label>${esc(t('btInitialCapital'))}
            <input type="number" class="money" id="bt-initial" min="0" step="100" value="${esc(local.cfg.initial)}">
            ${eqAmt > 0 ? `<span class="small muted">${local.cfg.initialCustom ? `<button type="button" class="link-btn" id="bt-reset-eq">${esc(t('btResetEquityCapital', { amount: euro(eqAmt) }))}</button>` : esc(t('btInitialEquityHint', { amount: euro(eqAmt) }))}</span>` : ''}
          </label>
          <label>${esc(t('btMonthlyContrib'))} <input type="number" class="money" id="bt-monthly" min="0" step="50" value="${esc(local.cfg.monthly)}"></label>
        </div>
        <details class="extra bt-fees-box">
          <summary>${esc(t('btFees'))} · ${nf(local.cfg.fees.commissionPct, 2)}% (min ${nf(local.cfg.fees.commissionMin, 2)} €) + ${nf(local.cfg.fees.spreadPct, 2)}%</summary>
          <div class="param-grid">
            <label>${esc(t('btCommPct'))} <input type="number" id="bt-comm" min="0" max="5" step="0.01" value="${esc(local.cfg.fees.commissionPct)}"></label>
            <label>${esc(t('btCommMin'))} <input type="number" id="bt-min" min="0" max="100" step="0.5" value="${esc(local.cfg.fees.commissionMin)}"></label>
            <label>${esc(t('btSpreadPct'))} <input type="number" id="bt-spread" min="0" max="5" step="0.01" value="${esc(local.cfg.fees.spreadPct)}"></label>
          </div>
        </details>
      </div>
      <div class="grid-2 bt-strats-grid">
        ${renderStrategyCard(strats[0], 0)}
        ${renderStrategyCard(strats[1], 1)}
      </div>
      ${resultsHtml}`;

    bindEvents(el);
    if (res) drawCharts(res);
  }

  function bindEvents(el) {
    const getS = (si) => (si === 0 ? ownA() : (local.cfg.strategies[1] ||= presetCopy('world')));

    for (const btn of el.querySelectorAll('[data-bt-period-s]')) {
      btn.addEventListener('click', () => {
        local.cfg.start = btn.dataset.btPeriodS;
        local.cfg.end = btn.dataset.btPeriodE || '';
        render();
      });
    }
    el.querySelector('#bt-start')?.addEventListener('change', (e) => { local.cfg.start = e.target.value || '2000-01'; render(); });
    el.querySelector('#bt-end')?.addEventListener('change', (e) => { local.cfg.end = e.target.value || ''; render(); });
    el.querySelector('#bt-initial')?.addEventListener('change', (e) => {
      local.cfg.initial = Math.max(0, Number(e.target.value) || 0);
      local.cfg.initialCustom = true;
      render();
    });
    el.querySelector('#bt-reset-eq')?.addEventListener('click', () => {
      local.cfg.initial = equityBase();
      local.cfg.initialCustom = false;
      render();
    });
    el.querySelector('#bt-monthly')?.addEventListener('change', (e) => {
      local.cfg.monthly = Math.max(0, Number(e.target.value) || 0);
      local.cfg.monthlyCustom = true;
      render();
    });
    el.querySelector('#bt-comm')?.addEventListener('change', (e) => { local.cfg.fees.commissionPct = Number(e.target.value) || 0; render(); });
    el.querySelector('#bt-min')?.addEventListener('change', (e) => { local.cfg.fees.commissionMin = Number(e.target.value) || 0; render(); });
    el.querySelector('#bt-spread')?.addEventListener('change', (e) => { local.cfg.fees.spreadPct = Number(e.target.value) || 0; render(); });
    el.querySelector('#bt-log')?.addEventListener('change', (e) => { local.log = e.target.checked; render(); });
    for (const r of el.querySelectorAll('input[name="bt-unit"]')) r.addEventListener('change', () => { local.unit = r.value; render(); });
    for (const r of el.querySelectorAll('input[name="bt-roll"]')) r.addEventListener('change', () => { local.roll = Number(r.value); render(); });
    el.querySelector('[data-bt-import]')?.addEventListener('click', () => {
      triggerImport();
    });
    el.querySelector('#bt-sync-target')?.addEventListener('click', () => {
      local.cfg.fromTarget = true;
      local.cfg.strategies[0] = null;
      local.key = '';
      render();
    });

    for (const sec of el.querySelectorAll('[data-bt-s]')) {
      const si = Number(sec.dataset.btS);
      sec.querySelector('[data-bt-preset]')?.addEventListener('change', (e) => {
        if (!e.target.value) return;
        local.cfg.strategies[si] = presetCopy(e.target.value);
        if (si === 0) local.cfg.fromTarget = false;
        render();
      });
      sec.querySelector('[data-bt-add-line]')?.addEventListener('click', () => {
        const s = getS(si);
        s.lines.push(line('msci_world', 1, 10, 0));
        render();
      });
      for (const del of sec.querySelectorAll('[data-bt-del-line]')) {
        del.addEventListener('click', () => {
          const s = getS(si);
          s.lines.splice(Number(del.dataset.btDelLine), 1);
          render();
        });
      }
      for (const inp of sec.querySelectorAll('[data-bt-sf]')) {
        inp.addEventListener('change', () => {
          const s = getS(si);
          const f = inp.dataset.btSf;
          if (f === 'name') s.name = inp.value;
          else if (f === 'dca') s.dca = inp.value;
          else if (f === 'band') s.rebalance = { ...(s.rebalance || {}), band: inp.checked };
          else if (f === 'minGapMonths') s.rebalance = { ...(s.rebalance || {}), minGapMonths: Math.max(0, Number(inp.value) || 0) };
          else if (f === 'calendar') s.rebalance = { ...(s.rebalance || {}), calendar: inp.value };
          render();
        });
      }
      for (const row of sec.querySelectorAll('[data-bt-line]')) {
        const li = Number(row.dataset.btLine);
        for (const inp of row.querySelectorAll('[data-bt-lf]')) {
          inp.addEventListener('change', () => {
            const s = getS(si);
            const l = s.lines[li];
            const f = inp.dataset.btLf;
            if (f === 'index') l.index = inp.value;
            else if (f === 'leverage') {
              const lv = Number(inp.value) || 1;
              Object.assign(l, { leverage: lv, ...LEVERAGE_DEFAULTS[lv] });
            } else if (f === 'weight') l.weight = Math.max(0, Number(inp.value) || 0);
            else if (f === 'band') l.band = Math.max(0, Number(inp.value) || 0);
            else if (f === 'td') l.td = Number(inp.value) || 0;
            render();
          });
        }
      }
    }
  }

  return {
    render,
    useTarget() {
      syncProfileDefaults(true);
      local.cfg.fromTarget = true;
      local.cfg.strategies[0] = null;
      local.key = '';
    },
    resetForProfile() {
      local.personId = null;
      local.key = '';
      destroyCharts();
    },
  };
}
