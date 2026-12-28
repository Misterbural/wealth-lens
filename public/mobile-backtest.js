/* global Chart */
// Mobile Future > Backtest: daily replay of two strategies since 1999 (/backtest-engine.js).
// - Strategy A syncs with the profile's equity target allocation by default.
// - On launch, starting capital dynamically defaults to the profile's long-term equity sleeve
//   (Allocation > Equities base, fallback €10,000), and monthly contribution defaults to the
//   profile's Projection monthly contribution (fallback €1,500).
import { cleanFees, CRISES, FEE_LIMITS, LEVERAGE_DEFAULTS, migrateLine, runBacktest, strategyFromTargets } from '/backtest-engine.js';
import { contributionFor, currentMonth, equityPocketCapital } from '/patrimoine-model.js';
import {
  $, bindChartTouch, chartDefaults, cls, compact, css, esc, euro, hooks, hoverLine, locale, nf, num, openSheet, pct, pref, readoutHtml, refreshSheet,
  seg, setPref, sheetOpen, signedPct, state, timeScales, toast, tr, ui, valueAt,
} from '/mobile-core.js';
import { labelCrisis, t } from '/i18n-client.js';

const LETTERS = ['A', 'B'];
const color = (i) => css(i ? '--series-2' : '--series-1');
const line = (index, leverage, weight, band = 0) => ({ index, leverage, weight, band, ...LEVERAGE_DEFAULTS[leverage] });
const PRESETS = [
  { id: 'acwi', name: 'MSCI ACWI', lines: [line('msci_acwi', 1, 100)] },
  { id: 'world', name: 'MSCI World', lines: [line('msci_world', 1, 100)] },
  { id: 'acwi-usa2', name: 'ACWI + USA x2 (80/20)', lines: [line('msci_acwi', 1, 80, 4), line('msci_usa', 2, 20, 4)] },
  { id: 'world-x2', name: 'World + World x2 (80/20)', lines: [line('msci_world', 1, 80, 4), line('msci_world', 2, 20, 4)] },
  { id: 'world-ndx', name: 'World + Nasdaq-100 (85/15)', lines: [line('msci_world', 1, 85, 3), line('nasdaq100', 1, 15, 3)] },
];
const preset = (id) => {
  const p = structuredClone(PRESETS.find((x) => x.id === id));
  return { name: p.name, lines: p.lines, dca: 'laggard', rebalance: { band: p.lines.some((l) => l.band > 0), minGapMonths: 3, calendar: 'none' } };
};
const PERIODS = () => [['1999-01', '1999'], ['2000-01', '2000'], ['2007-10', '2007'], ['2009-03', '2009'], ['2016-01', tr('10Y', '10 ans')], ['2021-01', tr('5Y', '5 ans')]];
const DEFAULTS = { start: '2000-01', initial: 10000, monthly: 1500, fees: { commissionPct: 0.08, commissionMin: 2, spreadPct: 0.05 }, fromTarget: true, strategies: [null, preset('world')] };

const local = {
  cfg: (() => {
    const c = pref('bt-config', null);
    const merged = c?.strategies?.length === 2
      ? { ...structuredClone(DEFAULTS), ...c, fees: cleanFees({ ...DEFAULTS.fees, ...c.fees }) }
      : structuredClone(DEFAULTS);
    delete merged.seed;
    // Réglages enregistrés avant l'écart de suivi unique : frais + surcoût → td.
    merged.strategies = merged.strategies.map((st) => (st?.lines ? { ...st, lines: st.lines.map(migrateLine) } : st));
    // Starting capital & monthly contribution always initialize fresh from the active profile on launch.
    merged.initial = DEFAULTS.initial;
    merged.monthly = DEFAULTS.monthly;
    return merged;
  })(),
  initialCustom: false,
  monthlyCustom: false,
  manifest: null, series: {}, rate: null, usdRate: null, loading: false, error: null, result: null, key: '', unit: 'eur', roll: 5, edit: 0, substitutes: [],
};
const saveCfg = () => {
  const { start, fees, fromTarget, strategies: strats } = local.cfg;
  setPref('bt-config', { start, fees, fromTarget, strategies: strats });
};
const visible = () => state.tab === 'avenir' && document.querySelector('#bt-screen') && !sheetOpen();

const equityBase = () => equityPocketCapital(state.data?.positions, state.data?.targets, 10000);
const rawEquityBase = () => equityPocketCapital(state.data?.positions, state.data?.targets, 0);
const defaultMonthly = () => {
  const m = state.data?.settings ? contributionFor(state.data.settings, currentMonth()) : 0;
  return m > 0 ? Math.round(m) : 1500;
};
function syncProfileDefaults() {
  if (!state.data) return;
  if (!local.initialCustom) local.cfg.initial = equityBase();
  if (!local.monthlyCustom) local.cfg.monthly = defaultMonthly();
}

const indexLabel = (id) => local.manifest?.series.find((s) => s.id === id)?.label || id;
const lineLabel = (l) => `${indexLabel(l.index)}${Number(l.leverage) > 1 ? ` x${l.leverage}` : ''}`;
const ids = () => (local.manifest?.series || []).filter((s) => s.kind !== 'rate').map((s) => s.id);

function strategies() {
  const c = local.cfg;
  let a = c.strategies[0];
  local.substitutes = [];
  if (c.fromTarget || !a) {
    const r = strategyFromTargets(state.data.targets, state.data.positions, ids(), { name: tr('My target', 'Ma cible'), measuredTd: state.data.settings?.backtestTd || {} });
    local.substitutes = r.substitutes;
    a = r.strategy.lines.length ? r.strategy : preset('world-x2');
  }
  return [a, c.strategies[1] || preset('world')];
}
function ownA() {
  if (local.cfg.fromTarget || !local.cfg.strategies[0]) {
    local.cfg.strategies[0] = structuredClone(strategies()[0]);
    local.cfg.fromTarget = false;
  }
  return local.cfg.strategies[0];
}
export function useTarget() {
  local.cfg.fromTarget = true;
  local.cfg.strategies[0] = null;
  local.initialCustom = false;
  local.monthlyCustom = false;
  local.key = '';
  saveCfg();
}

// ------------------------------------------------------------------ data & computation

async function getJson(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) {
    const err = new Error(tr(`History unavailable (${r.status})`, `Historique indisponible (${r.status})`));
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
        await load();
        return;
      }
      if (st.loading) {
        local.hydrating = true;
        if (visible()) {
          hooks.render();
          schedulePoll();
        }
      } else {
        local.hydrating = false;
        local.error = st.error || '__not_imported__';
        if (visible()) hooks.render();
      }
    } catch {
      if (visible() && local.hydrating) schedulePoll();
    }
  }, 2000);
}
async function triggerImport() {
  local.hydrating = true;
  local.error = null;
  hooks.render();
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
      await load();
      return;
    }
    schedulePoll();
  } catch (e) {
    local.hydrating = false;
    local.error = e.message;
    hooks.render();
  }
}
async function load(needed) {
  if (local.loading) return;
  local.loading = true;
  try {
    local.manifest ||= await getJson('/data/backtest/index.json');
    local.rate ||= await getJson('/data/backtest/eur_rate.json');
    // Taux en dollars (indices à levier en dollars) : absent avant la première mise à jour des séries.
    if (!local.usdRate && local.manifest.series?.some((s) => s.id === 'usd_rate')) local.usdRate = await getJson('/data/backtest/usd_rate.json').catch(() => null);
    const list = needed || strategies().flatMap((s) => s.lines.map((l) => l.index));
    await Promise.all([...new Set(list)].filter((id) => !local.series[id]).map(async (id) => {
      local.series[id] = await getJson(`/data/backtest/${id}.json`);
    }));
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
  if (visible()) hooks.render();
}

function compute() {
  if (!local.manifest || !local.rate) return null;
  syncProfileDefaults();
  const strats = strategies().map((s) => ({ ...s, lines: s.lines.filter((l) => Number(l.weight) > 0) }));
  const needed = [...new Set(strats.flatMap((s) => s.lines.map((l) => l.index)))];
  if (needed.some((id) => !local.series[id])) {
    load(needed);
    return null;
  }
  const c = local.cfg;
  const key = JSON.stringify([strats, c.start, c.initial, c.monthly, c.fees]);
  if (key === local.key && local.result) return local.result;
  if (strats.some((s) => !s.lines.length)) throw new Error(tr('Each strategy needs at least one line with positive weight.', 'Chaque stratégie doit avoir au moins une ligne avec un poids.'));
  local.result = runBacktest({ start: `${c.start}-01`, initial: c.initial, monthly: c.monthly, fees: c.fees, strategies: strats }, { series: local.series, rate: local.rate, usdRate: local.usdRate });
  local.key = key;
  return local.result;
}

// ------------------------------------------------------------------ screen

const R = () => local.result.results;
const nameOf = (i) => R()[i].strategy.name || `${t('btStrategy')} ${LETTERS[i]}`;
const dur = (days) => {
  if (days === null || days === undefined) return '—';
  const m = Math.round(days / 30.44);
  return m < 24 ? `${m} ${tr('mo', 'mois')}` : `${Math.floor(m / 12)} ${tr('yrs', 'ans')}${m % 12 ? ` ${m % 12} m` : ''}`;
};
const monthShort = (iso) => new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function html() {
  syncProfileDefaults();
  if (!local.manifest && !local.error && !local.hydrating) load();
  let res = null;
  let err = local.error;
  try {
    res = err ? null : compute();
  } catch (e) {
    err = e.message;
  }
  const strats = local.manifest ? strategies() : [];
  const head = `<div id="bt-screen">
    <div class="bt-strats">${strats.map((s, i) => `<button type="button" class="card bt-strat" data-bt-strat="${i}" style="--c:${color(i)}">
      <div class="bt-sh"><span class="bt-l">${LETTERS[i]}</span><b>${esc(s.name)}</b><span class="chev" aria-hidden="true">›</span></div>
      <div class="bt-lines">${s.lines.filter((l) => Number(l.weight) > 0).map((l) => `<span><em>${esc(lineLabel(l))}</em><b>${nf(Number(l.weight), 0)}%</b></span>`).join('')}</div>
      ${i === 0 && local.cfg.fromTarget ? `<div class="bt-tag">${esc(t('btFromTargetTag'))}</div>` : ''}
    </button>`).join('')}</div>
    <div class="bt-periods">${seg('data-bt-start', PERIODS(), local.cfg.start)}</div>
    <button type="button" class="bt-params" data-bt-params><span>${euro(local.cfg.initial)} ${esc(tr('start', 'au départ'))} · ${euro(local.cfg.monthly)}/${esc(tr('mo', 'mois'))} · ${esc(tr('fees', 'frais'))} ${nf(local.cfg.fees.commissionPct, 2)}% (min ${nf(local.cfg.fees.commissionMin, 2)} €) + ${nf(local.cfg.fees.spreadPct, 2)}%</span><span class="chev" aria-hidden="true">›</span></button>`;
  if (local.hydrating) {
    return `${head}<div class="card empty" aria-busy="true"><b>${esc(tr('Importing historical market series…', 'Import des séries historiques en cours…'))}</b><p class="note" style="margin-top:6px">${esc(tr('First launch downloads daily index series (~20–30 s) onto your server. Refreshing automatically.', 'Le premier démarrage télécharge les séries quotidiennes (~20–30 s) sur votre serveur. Actualisation automatique.'))}</p></div></div>`;
  }
  if (err === '__not_imported__' || (err && !local.manifest)) {
    const detail = err && err !== '__not_imported__' ? `<p class="note" style="margin-top:8px">${esc(err)}</p>` : '';
    return `${head}<div class="card empty"><b>${esc(tr('Historical series not imported yet', 'Séries historiques non importées'))}</b><p class="note" style="margin:6px 0 12px">${esc(tr('Download daily market series directly onto your server to run backtests.', 'Téléchargez les séries quotidiennes directement sur votre serveur pour lancer les backtests.'))}</p><button type="button" class="btn primary block" data-bt-import>${esc(tr('Import historical series', 'Importer les séries historiques'))}</button>${detail}</div></div>`;
  }
  if (err) return `${head}<div class="card empty">${esc(err)}</div></div>`;
  if (!res) return `${head}<div class="card empty" aria-busy="true">${esc(tr('Loading market history…', 'Chargement de l’historique des marchés…'))}</div></div>`;
  const [a, b] = R().map((r) => r.metrics);
  const diff = a.finalValue - b.finalValue;
  const best = diff >= 0 ? 0 : 1;
  const card = (m, i) => `<div class="k bt-k" style="--c:${color(i)}"><div class="l"><span class="bt-l sm">${LETTERS[i]}</span>${esc(nameOf(i))}</div>
    <div class="v">${compact(m.finalValue)}</div>
    <div class="s">${signedPct(m.cagr, 1)}/${tr('yr', 'an')} · ${tr('MDD', 'pire')} ${signedPct(m.mdd.depth, 0)}</div>
    <div class="s">Sharpe ${nf(m.sharpe ?? 0, 2)} · ${tr('IRR', 'TRI')} ${signedPct(m.irr, 1)}</div></div>`;
  const subs = local.substitutes.length ? `<p class="note">${esc(tr('No daily history for', 'Sans historique pour'))} ${local.substitutes.map((s) => `${esc(s.pocket)} → ${esc(indexLabel(s.index))}`).join(', ')}.</p>` : '';
  return `${head}
    <div class="kgrid">${card(a, 0)}${card(b, 1)}</div>
    <p class="bt-verdict">${esc(tr('Since', 'Depuis'))} ${monthShort(a.start)}, <b style="color:${color(best)}">${esc(nameOf(best))}</b> ${esc(tr('leads by', 'finit devant de'))} ${ui.masked ? '' : `<b>${compact(Math.abs(diff))}</b>`} (${signedPct((Math.abs(diff) / Math.min(a.finalValue, b.finalValue)) * 100, 0)}), ${esc(tr('on', 'pour'))} ${euro(a.invested)} ${esc(tr('invested', 'versés'))}.</p>
    ${subs}
    <h2>${esc(t('btEvolution'))}</h2>
    <div class="card">${seg('data-bt-unit', [['eur', t('btUnitEur')], ['twr', t('btUnitTwr')]], local.unit)}
      <div class="chart-box tall"><canvas id="bt-value"></canvas></div><div class="readout" id="bt-ro-value"></div></div>
    <h2>${esc(t('btDrawdowns'))}</h2>
    <div class="card"><div class="chart-box"><canvas id="bt-dd"></canvas></div><div class="readout" id="bt-ro-dd"></div></div>
    <h2>${esc(t('btYearly'))}</h2>
    <div class="card"><div class="chart-box"><canvas id="bt-years"></canvas></div><div class="readout" id="bt-ro-years"></div></div>
    <h2>${esc(t('btPerfTable'))}</h2>
    <div class="card flush">${table(perfRows())}</div>
    <h2>${esc(t('btRiskTable'))}</h2>
    <div class="card flush">${table(riskRows())}</div>
    <h2>${esc(t('btRolling'))}</h2>
    <div class="card">${seg('data-bt-roll', [['3', tr('3Y', '3 ans')], ['5', tr('5Y', '5 ans')], ['10', tr('10Y', '10 ans')]], String(local.roll))}
      <div class="chart-box"><canvas id="bt-roll"></canvas></div><div class="readout" id="bt-ro-roll"></div>
      <p class="note flush" id="bt-roll-sum"></p></div>
    <h2>${esc(t('btCrises'))}</h2>
    ${crisesHtml()}
    <h2>${esc(t('btCosts'))}</h2>
    <div class="card flush">${table([
    [tr('Rebalances', 'Rééquilibrages'), R().map((r) => nf(r.metrics.rebalances, 0)), -1],
    [tr('Brokerage & spread fees', 'Frais de transaction'), R().map((r) => euro(r.metrics.feesPaid)), best2(R().map((r) => r.metrics.feesPaid), false)],
    [tr('Leverage financing cost', 'Coût du levier'), R().map((r) => euro(r.metrics.financing)), -1],
    [tr('Average leverage', 'Levier moyen'), R().map((r) => `${nf(r.metrics.levAvg, 2)}x`), -1],
  ])}</div>
    <p class="note">${esc(t('btMethodNote'))}</p>
  </div>`;
}

const best2 = (vals, higher = true) => (vals.some((v) => !Number.isFinite(v)) || Math.abs(vals[0] - vals[1]) < 1e-9 ? -1 : (vals[0] > vals[1]) === higher ? 0 : 1);
function table(rows) {
  return `<table class="bt-t"><thead><tr><th></th>${[0, 1].map((i) => `<th style="color:${color(i)}">${esc(nameOf(i))}</th>`).join('')}</tr></thead><tbody>${rows.map(([label, cells, best]) => `<tr><th>${esc(label)}</th>${cells.map((c, i) => `<td class="${best === i ? 'best' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
const colored = (v, d = 1) => `<span class="${cls(v)}">${signedPct(v, d)}</span>`;
function perfRows() {
  const ms = R().map((r) => r.metrics);
  const row = (label, f, fmt = colored, higher = true) => [label, ms.map((m) => fmt(f(m))), best2(ms.map(f), higher)];
  return [
    row(tr('Total return', 'Total'), (m) => m.total, (v) => colored(v, 0)),
    row(tr('Annualized (CAGR)', 'Par an, depuis le début'), (m) => m.cagr),
    ...[1, 3, 5, 10, 20].map((y) => row(tr(`${y}Y annualized`, y === 1 ? '1 an' : `${y} ans, par an`), (m) => m.trailing[y])),
    row(tr('IRR (money-weighted)', 'TRI des versements'), (m) => m.irr),
    row(tr('Final value', 'Valeur finale'), (m) => m.finalValue, (v) => euro(v)),
    row(tr('Best year', 'Meilleure année'), (m) => m.bestYear?.ret ?? NaN),
    row(tr('Worst year', 'Pire année'), (m) => m.worstYear?.ret ?? NaN),
    row(tr('Positive months', 'Mois positifs'), (m) => m.positiveMonths, (v) => pct(v, 0)),
  ];
}
function riskRows() {
  const ms = R().map((r) => r.metrics);
  const row = (label, f, fmt, higher = true) => [label, ms.map((m) => fmt(f(m))), best2(ms.map(f), higher)];
  return [
    row(tr('Max drawdown', 'Pire baisse'), (m) => m.mdd.depth, (v) => `<span class="neg">${signedPct(v, 1)}</span>`),
    [tr('… period', '… de'), ms.map((m) => `${monthShort(m.mdd.peakDate)} → ${monthShort(m.mdd.troughDate)}`), -1],
    row(tr('… recovery time', '… retour au plus haut'), (m) => m.mdd.recoveryDays ?? Infinity, (v) => (v === Infinity ? tr('not yet', 'pas encore') : dur(v)), false),
    row(tr('Longest underwater', 'Plus long sous l’eau'), (m) => m.mdd.longest.days, dur, false),
    row(tr('Volatility', 'Volatilité'), (m) => m.vol, (v) => pct(v, 1), false),
    row('Sharpe', (m) => m.sharpe, (v) => nf(v ?? 0, 2)),
    row('Sortino', (m) => m.sortino, (v) => nf(v ?? 0, 2)),
    row('Calmar', (m) => m.calmar, (v) => nf(v ?? 0, 2)),
    row(tr('Worst month', 'Pire mois'), (m) => m.worstMonth?.ret ?? NaN, (v) => colored(v)),
    row(tr('Worst 12 months', 'Pires 12 mois'), (m) => m.worst12m?.ret ?? NaN, (v) => colored(v)),
  ];
}
function crisesHtml() {
  const ms = R().map((r) => r.metrics);
  const list = CRISES.filter((c) => ms[0].crises.some((x) => x.name === c.name));
  if (!list.length) return `<div class="card empty">${esc(tr('No major crisis in this period.', 'Aucune grande crise dans la période.'))}</div>`;
  return `<div class="card flush">${list.map((c) => {
    const xs = ms.map((m) => m.crises.find((x) => x.name === c.name));
    return `<div class="srow bt-crisis"><span>${esc(labelCrisis(c.name))}<small>${monthShort(c.from)} → ${monthShort(c.to)}</small></span>
      <span class="bt-cv">${xs.map((x, i) => `<b style="--c:${color(i)}"><i></i><span class="neg">${signedPct(x.ret, 0)}</span><small>${x.recoveryDate ? `${tr('recovered in', 'revenu en')} ${dur(x.recoveryMonths * 30.44)}` : tr('unrecovered', 'pas revenu')}</small></b>`).join('')}</span></div>`;
  }).join('')}</div>`;
}

// ------------------------------------------------------------------ charts

function weekly(dates) {
  const out = [];
  for (let i = 0; i < dates.length; i++) {
    const next = dates[i + 1];
    if (!next || new Date(`${dates[i]}T00:00:00Z`).getUTCDay() === 5 || Date.parse(next) - Date.parse(dates[i]) >= 3 * 86400000) out.push(i);
  }
  return out;
}
const pctAxis = (v) => `${nf(v, 0)}%`;

function lineChart(id, roId, series, { yFormat, fmt, yMax, dateOf }) {
  const canvas = $(`#${id}`);
  if (!canvas) return;
  const min = series[0].data[0].x;
  const max = series[0].data.at(-1).x;
  const chart = new Chart(canvas, {
    type: 'line',
    data: { datasets: series.map((s) => ({ pointRadius: 0, tension: 0, borderWidth: 1.8, ...s })) },
    plugins: [hoverLine],
    options: { maintainAspectRatio: false, parsing: false, animation: false, events: [], plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: timeScales({ min, max, yMax, yFormat }) },
  });
  state.charts.push(chart);
  const read = (hx) => {
    const x = hx ?? max;
    $(`#${roId}`).innerHTML = readoutHtml(dateOf(x), series.filter((s) => s.label).map((s) => ({ label: s.label, color: s.borderColor, dash: !!s.borderDash, value: fmt(valueAt(s.data, x)) })));
  };
  read(null);
  bindChartTouch(canvas, chart, { min, max, onRead: read });
}

export function draw() {
  if (!local.result || !$('#bt-value')) return;
  chartDefaults();
  const { market } = local.result;
  const res = R();
  const wk = weekly(market.dates);
  const x = (i) => market.times[i];
  const dayOf = (tVal) => new Date(tVal).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const twr = local.unit === 'twr';
  lineChart('bt-value', 'bt-ro-value', [
    ...res.map((r, i) => ({ label: nameOf(i), borderColor: color(i), data: wk.map((k) => ({ x: x(k), y: twr ? r.metrics.idx[k] : r.sim.value[k] })) })),
    ...(twr ? [] : [{ label: tr('Invested', 'Versé'), borderColor: css('--text-3'), borderDash: [3, 3], borderWidth: 1.2, data: wk.map((k) => ({ x: x(k), y: res[0].sim.invested[k] })) }]),
  ], { yFormat: twr ? (v) => nf(v, 0) : undefined, fmt: (v) => (v === null ? '—' : twr ? nf(v, 0) : compact(v)), dateOf: dayOf });
  const low = (dd) => {
    let from = 0;
    return wk.map((k) => {
      let m = 0;
      for (let j = from; j <= k; j++) if (dd[j] < m) m = dd[j];
      from = k + 1;
      return { x: x(k), y: m };
    });
  };
  lineChart('bt-dd', 'bt-ro-dd', res.map((r, i) => ({ label: nameOf(i), borderColor: color(i), backgroundColor: `${color(i)}30`, fill: 'origin', borderWidth: 1.4, data: low(r.metrics.dd) })), { yFormat: pctAxis, yMax: 0, fmt: (v) => signedPct(v, 1), dateOf: dayOf });
  drawYears(res);
  drawRolling();
}

function drawYears(res) {
  const canvas = $('#bt-years');
  if (!canvas) return;
  const years = res[0].metrics.annual.map((a) => a.year);
  const by = res.map((r) => new Map(r.metrics.annual.map((a) => [a.year, a.ret])));
  const chart = new Chart(canvas, {
    type: 'bar',
    data: { labels: years.map((y) => `${y}`.slice(2)), datasets: res.map((r, i) => ({ label: nameOf(i), data: years.map((y) => by[i].get(y) ?? null), backgroundColor: color(i), borderRadius: 2, barPercentage: 0.9, categoryPercentage: 0.8 })) },
    options: {
      maintainAspectRatio: false, animation: false, events: ['pointerdown', 'pointermove'], plugins: { legend: { display: false }, tooltip: { enabled: false } },
      onHover: (_e, els) => read(els[0]?.index),
      onClick: (_e, els) => read(els[0]?.index),
      interaction: { mode: 'index', intersect: false },
      scales: { x: { grid: { display: false }, border: { display: false }, ticks: { font: { size: 9.5 }, maxRotation: 0, autoSkip: true, autoSkipPadding: 4 } }, y: { position: 'right', grid: { color: css('--border') }, border: { display: false }, ticks: { maxTicksLimit: 5, font: { size: 10.5 }, callback: pctAxis } } },
    },
  });
  state.charts.push(chart);
  const read = (k) => {
    k ??= years.length - 1;
    const vals = by.map((m) => m.get(years[k]) ?? null);
    $('#bt-ro-years').innerHTML = readoutHtml(`${years[k]}`, vals.map((v, i) => ({ label: nameOf(i), color: color(i), value: signedPct(v, 1) })), vals.every(Number.isFinite) ? ` · ${tr('gap', 'écart')} ${signedPct(vals[0] - vals[1], 1).replace('%', ' pts')}` : '');
  };
  read();
}

function drawRolling() {
  const canvas = $('#bt-roll');
  if (!canvas || !local.result) return;
  const { market } = local.result;
  const d = market.dates;
  const years = local.roll;
  const roll = (idx) => {
    const out = [];
    for (let i = 0; i < d.length; i++) {
      if (d[i + 1] && d[i + 1].slice(0, 7) === d[i].slice(0, 7)) continue;
      const s = `${Number(d[i].slice(0, 4)) - years}${d[i].slice(4)}`;
      if (s < d[0]) continue;
      let lo = 0;
      let hi = i;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (d[mid] <= s) lo = mid;
        else hi = mid - 1;
      }
      out.push({ x: market.times[i], y: ((idx[i] / idx[lo]) ** (1 / years) - 1) * 100 });
    }
    return out;
  };
  const series = R().map((r, i) => ({ label: nameOf(i), borderColor: color(i), data: roll(r.metrics.idx) }));
  if (series[0].data.length < 2) {
    $('#bt-ro-roll').textContent = tr('Period too short for this rolling window.', 'Période trop courte pour cette durée.');
    $('#bt-roll-sum').textContent = '';
    return;
  }
  lineChart('bt-roll', 'bt-ro-roll', series, { yFormat: pctAxis, fmt: (v) => `${signedPct(v, 1)}/${tr('yr', 'an')}`, dateOf: (tVal) => `${years}${tr('Y ending', ' ans jusqu’à')} ${new Date(tVal).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' })}` });
  const st = series.map((s) => {
    const ys = s.data.map((p) => p.y).sort((p, q) => p - q);
    return { min: ys[0], med: ys[Math.floor(ys.length / 2)], neg: (ys.filter((y) => y < 0).length / ys.length) * 100 };
  });
  const wins = series[0].data.filter((p, k) => p.y > series[1].data[k].y).length;
  $('#bt-roll-sum').innerHTML = `${st.map((s, i) => `<b style="color:${color(i)}">${esc(nameOf(i))}</b>: ${tr('worst', 'pire')} ${signedPct(s.min, 1)}/${tr('yr', 'an')}, ${tr('median', 'médiane')} ${signedPct(s.med, 1)}/${tr('yr', 'an')}, ${tr('negative', 'perte')} ${nf(s.neg, 0)}%`).join(' · ')}. ${esc(nameOf(0))} ${tr('ahead', 'devant')} ${nf((wins / series[0].data.length) * 100, 0)}%.`;
}

// ------------------------------------------------------------------ sheets

function stratSheet() {
  const i = local.edit;
  const s = i === 0 && local.cfg.fromTarget ? strategies()[0] : local.cfg.strategies[i] || strategies()[i];
  const tot = s.lines.reduce((acc, l) => acc + (Number(l.weight) || 0), 0);
  const opts = (sel) => (local.manifest?.series || []).filter((x) => x.kind !== 'rate').map((x) => `<option value="${x.id}"${x.id === sel ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
  return `<h3><span class="bt-l" style="--c:${color(i)}">${LETTERS[i]}</span> ${esc(s.name)}</h3>
    <div class="sub">${esc(i === 0 && local.cfg.fromTarget ? tr('Synced with your equity target allocation: editing detaches it.', 'Calquée sur votre cible actions : une modification la détache.') : tr('Target weights, rebalancing bands, and ETF fees.', 'Poids cibles, fourchettes et frais de chaque ligne.'))}</div>
    <label class="field first">${esc(tr('Name', 'Nom'))}<input id="bt-name" name="bt-name" data-bt-f="name" value="${esc(s.name)}" maxlength="60"></label>
    <div class="field">${esc(tr('Preset', 'Modèle'))}<div class="chips">${i === 0 ? `<button type="button" class="chip pending" data-bt-target>${esc(tr('My target', 'Ma cible'))}</button>` : ''}${PRESETS.map((p) => `<button type="button" class="chip" data-bt-preset="${p.id}">${esc(p.name)}</button>`).join('')}</div></div>
    ${s.lines.map((l, j) => `<div class="bt-line" style="--c:${color(i)}">
      <div class="bt-lh"><select id="bt-l-${j}-index" name="bt-l-${j}-index" data-bt-l="${j}" data-k="index" aria-label="${esc(tr('Index', 'Indice'))}">${opts(l.index)}</select>
        ${seg(`data-bt-lev="${j}" data-v`, [['1', 'x1'], ['2', 'x2'], ['3', 'x3']], String(l.leverage || 1))}
        ${s.lines.length > 1 ? `<button type="button" class="ibtn sm" data-bt-del="${j}" aria-label="${esc(t('delete'))}">✕</button>` : ''}</div>
      <div class="bt-gauge"><input id="bt-l-${j}-weight" name="bt-l-${j}-weight" type="range" min="0" max="100" step="1" value="${Number(l.weight) || 0}" data-bt-l="${j}" data-k="weight" aria-label="${esc(tr('Target weight', 'Poids cible'))}"
        style="--p:${Number(l.weight) || 0}%;--lo:${Math.max(0, l.weight - (l.band || 0))}%;--hi:${Math.min(100, Number(l.weight) + Number(l.band || 0))}%"${Number(l.band) > 0 ? ' data-band' : ''}>
        <output data-bt-out="${j}">${nf(Number(l.weight) || 0, 0)}%</output></div>
      <div class="bt-params4">
        ${[['band', tr('Band', 'Fourchette'), '± pts', 0.5], ['td', tr('Tracking diff.', 'Écart de suivi'), '%/yr', 0.05]].map(([k, lb, u, st]) => `<label><span>${esc(lb)} <small>${u}</small></span><input id="bt-l-${j}-${k}" name="bt-l-${j}-${k}" type="number" inputmode="decimal" step="${st}" value="${l[k] ?? 0}" data-bt-l="${j}" data-k="${k}"></label>`).join('')}
      </div></div>`).join('')}
    <p class="note flush">${esc(tr('Tracking difference: the fund’s actual yearly lag behind its index (or behind L × index minus borrowing for a leveraged ETF), as shown on its factsheet. It already includes the TER, swap spread and securities lending.', 'Écart de suivi : retard annuel réel du fonds sur son indice (ou sur L × l’indice moins l’emprunt pour un levier), tel qu’affiché sur sa fiche. Il inclut déjà les frais courants, le spread du swap et le prêt de titres.'))}</p>
    <div class="sum"><button type="button" class="link" data-bt-add>${esc(t('btAddLine'))}</button><span>Total <b class="${Math.abs(tot - 100) > 0.01 ? 'warn' : ''}">${nf(tot, 0)}%</b></span></div>
    <h3 class="sub-h">${esc(tr('Rules', 'Règles'))}</h3>
    <div class="field first">${esc(t('btDcaMode'))}${seg('data-bt-dca', [['laggard', t('btDcaLaggard')], ['prorata', t('btDcaProrata')]], s.dca === 'prorata' ? 'prorata' : 'laggard')}</div>
    <label class="switch-row"><span>${esc(t('btRebalBand'))}<small>${esc(tr('back to target weights, incl. fees', 'retour aux poids cibles, frais compris'))}</small></span><input id="bt-band" name="bt-band" type="checkbox" class="switch" data-bt-band ${s.rebalance?.band ? 'checked' : ''}></label>
    <label class="srow"><span>${esc(t('btMinGap'))} (${esc(t('btMonthsUnit'))})</span><input id="bt-gap" name="bt-gap" class="inline-num" type="number" inputmode="numeric" min="0" step="1" value="${s.rebalance?.minGapMonths || 0}" data-bt-gap></label>
    <div class="field">${esc(t('btRebalCal'))}${seg('data-bt-cal', [['none', t('btCalNone')], ['quarterly', t('btCalQuarterly')], ['yearly', t('btCalYearly')]], s.rebalance?.calendar || 'none')}</div>`;
}

function paramsSheet() {
  syncProfileDefaults();
  const c = local.cfg;
  const eqAmt = rawEquityBase();
  const fld = (k, label, step, v) => `<label class="srow"><span>${esc(label)}${FEE_LIMITS[k] ? `<small>${tr('max', 'max.')} ${nf(FEE_LIMITS[k], 0)}</small>` : ''}</span><input id="bt-p-${k}" name="bt-p-${k}" class="inline-num" type="number" inputmode="decimal" step="${step}" min="0"${FEE_LIMITS[k] ? ` max="${FEE_LIMITS[k]}"` : ''} value="${v}" data-bt-p="${k}"></label>`;
  return `<h3>${esc(tr('Period & contributions', 'Période et apports'))}</h3><div class="sub">${esc(tr('Replayed daily from the first trading day of the selected month.', 'Rejoué jour par jour depuis le premier jour de bourse du mois choisi.'))}</div>
    <label class="field first">${esc(t('btStartMonth'))}<input id="bt-p-start" name="bt-p-start" type="month" min="1999-01" value="${c.start}" data-bt-p="start"></label>
    ${fld('initial', t('btInitialCapital'), 1000, c.initial)}
    ${eqAmt > 0 ? `<p class="note flush">${local.initialCustom ? `<button type="button" class="link" data-bt-reset-eq>${esc(t('btResetEquityCapital', { amount: euro(eqAmt) }))}</button>` : esc(t('btInitialEquityHint', { amount: euro(eqAmt) }))}</p>` : ''}
    ${fld('monthly', t('btMonthlyContrib'), 100, c.monthly)}
    <h3 class="sub-h">${esc(t('btFees'))}</h3>
    ${fld('commissionPct', t('btCommPct'), 0.01, c.fees.commissionPct)}
    ${fld('commissionMin', t('btCommMin'), 0.01, c.fees.commissionMin)}
    ${fld('spreadPct', t('btSpreadPct'), 0.01, c.fees.spreadPct)}
    <p class="note flush">${esc(tr('Default brokerage fee assumptions: 0.08% commission (€2 minimum per order) plus 0.05% bid-ask spread.', 'Hypothèses de courtage par défaut : 0,08 % de commission (min. 2 € par ordre) + 0,05 % d’écart achat-vente.'))}</p>
    <button type="button" class="btn block" data-bt-reset>${esc(tr('Reset to defaults', 'Revenir aux réglages par défaut'))}</button>`;
}

// ------------------------------------------------------------------ events

let timer = null;
function changed(sheet = true) {
  local.key = '';
  saveCfg();
  clearTimeout(timer);
  if (sheet) timer = setTimeout(refreshSheet, 0);
}
const editing = () => (local.edit === 0 ? ownA() : (local.cfg.strategies[1] ||= preset('world')));

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el || !el.closest('#bt-screen, .sheet')) return;
  if (el.hasAttribute('data-bt-import')) return triggerImport();
  if (el.dataset.btStrat !== undefined) {
    local.edit = Number(el.dataset.btStrat);
    return openSheet(stratSheet);
  }
  if (el.hasAttribute('data-bt-params')) return openSheet(paramsSheet);
  if (el.dataset.btStart) {
    local.cfg.start = el.dataset.btStart;
    changed(false);
    return hooks.render();
  }
  if (el.dataset.btUnit) {
    local.unit = el.dataset.btUnit;
    return hooks.render();
  }
  if (el.dataset.btRoll) {
    local.roll = Number(el.dataset.btRoll);
    return hooks.render();
  }
  if (!el.closest('.sheet')) return;
  if (el.hasAttribute('data-bt-target')) {
    useTarget();
    toast(tr('Strategy A synced with your equity target', 'Stratégie A calquée sur votre cible'));
    return refreshSheet();
  }
  if (el.hasAttribute('data-bt-reset-eq')) {
    local.initialCustom = false;
    local.cfg.initial = equityBase();
    return changed();
  }
  if (el.dataset.btPreset) {
    if (local.edit === 0) local.cfg.fromTarget = false;
    local.cfg.strategies[local.edit] = preset(el.dataset.btPreset);
    return changed();
  }
  if (el.dataset.btLev !== undefined) {
    const l = editing().lines[Number(el.dataset.btLev)];
    l.leverage = Number(el.dataset.v ?? el.getAttribute('data-v'));
    Object.assign(l, LEVERAGE_DEFAULTS[l.leverage]);
    return changed();
  }
  if (el.dataset.btDel !== undefined) {
    editing().lines.splice(Number(el.dataset.btDel), 1);
    return changed();
  }
  if (el.hasAttribute('data-bt-add')) {
    const s = editing();
    s.lines.push(line('msci_world', 1, 0, s.lines[0]?.band || 0));
    return changed();
  }
  if (el.dataset.btDca) {
    editing().dca = el.dataset.btDca;
    return changed();
  }
  if (el.dataset.btCal) {
    editing().rebalance.calendar = el.dataset.btCal;
    return changed();
  }
  if (el.hasAttribute('data-bt-reset')) {
    local.cfg = structuredClone(DEFAULTS);
    local.initialCustom = false;
    local.monthlyCustom = false;
    syncProfileDefaults();
    return changed();
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.closest?.('.sheet')) return;
  if (el.matches('[data-bt-l][data-k="weight"]')) {
    const l = editing().lines[Number(el.dataset.btL)];
    l.weight = Number(el.value);
    el.style.setProperty('--p', `${l.weight}%`);
    el.style.setProperty('--lo', `${Math.max(0, l.weight - (l.band || 0))}%`);
    el.style.setProperty('--hi', `${Math.min(100, l.weight + Number(l.band || 0))}%`);
    const out = $(`[data-bt-out="${el.dataset.btL}"]`);
    if (out) out.textContent = `${l.weight}%`;
    return changed(false);
  }
  if (el.matches('[data-bt-f="name"]')) {
    editing().name = el.value;
    return changed(false);
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (!el.closest?.('.sheet')) return;
  if (el.matches('[data-bt-l]')) {
    const l = editing().lines[Number(el.dataset.btL)];
    const k = el.dataset.k;
    l[k] = k === 'index' ? el.value : num(el.value) ?? 0;
    return changed();
  }
  if (el.matches('[data-bt-band]')) {
    editing().rebalance.band = el.checked;
    return changed();
  }
  if (el.matches('[data-bt-gap]')) {
    editing().rebalance.minGapMonths = Math.max(0, num(el.value) ?? 0);
    return changed(false);
  }
  if (el.matches('[data-bt-p]')) {
    const k = el.dataset.btP;
    const c = local.cfg;
    if (k === 'start') c.start = el.value || '2000-01';
    else if (k in c.fees) c.fees = cleanFees({ ...c.fees, [k]: num(el.value) ?? 0 });
    else {
      c[k] = Math.max(0, num(el.value) ?? 0);
      if (k === 'initial') local.initialCustom = true;
      if (k === 'monthly') local.monthlyCustom = true;
    }
    return changed();
  }
});
