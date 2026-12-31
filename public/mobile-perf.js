/* global Chart */
// Onglet Performance de l'appli mobile : performance par fonds, compte, poche ou sélection
// (TWR, TRI, écart à un indice, courbe comparée) et fiscalité estimée en cas de vente.
// Mêmes calculs que le site (src/patrimoine-ledger.js).
import {
  ACCOUNT_KINDS, accountList, benchAu, benchDans, BENCHMARKS, benchmarkKey, BOND_BENCHMARKS, bondSleeveOfKey, CRYPTO_BENCHMARK, groupKeys, isBondKey, isCryptoKey, isEquityKey, isScpiKey, ledger, ledgerFor, orderGroups, PERIODS, perfMovements,
  mergeIndexQuotes, performance, positionKey, priceIndex, saleTaxes, saleTaxSummary, timeAxis,
} from '/patrimoine-ledger.js';
import { isLongTerm, positionValue, totals } from '/patrimoine-model.js';
import {
  $, api, base, bindChartTouch, chartDefaults, cls, css, dayText, esc, euro, hooks, nf, openSheet, pct, plural, pref, readoutHtml, seg, setPref,
  signedEuro, signedPct, srow, state, subtabs, timeScales, tr, ui, valueAt, hoverLine, compact, maskText, labelAccountKind,
} from '/mobile-core.js';
import { breakAt, curveNotes, perfBreaks } from '/perf-gaps.js';

const local = {
  sub: pref('pe-sub', 'perf'), by: pref('pe-by', 'fund'), period: 'all', bench: pref('pe-bench', 'msci-world'), unit: pref('pe-unit', 'eur'),
  showSold: false, selection: new Set(), touched: false, chart: null, rows: new Map(), detail: null,
  prices: null, index: new Map(), loading: false, cache: new Map(), perfMs: null, labels: null, funds: [],
};
if (local.bench && !BENCHMARKS[local.bench]) local.bench = 'msci-world';

const BOND_EN = { 'Obligations € 1-3 ans': 'Euro govt bonds 1-3y', 'Obligations € toutes maturités': 'Euro govt bonds all maturities' };
const PERIOD_EN = { all: 'Since inception', ytd: 'Year to date', '1y': '12 months', '3y': '3 years', '5y': '5 years' };
const periodName = (k) => tr(PERIOD_EN[k] || PERIODS[k], PERIODS[k]);
const PERIOD_TABS = [['ytd', 'YTD'], ['1y', tr('1Y', '1A')], ['3y', tr('3Y', '3A')], ['5y', tr('5Y', '5A')], ['all', tr('All', 'Tout')]];
const perfPct = (v) => (v === null || v === undefined ? '—' : signedPct(v));
const movements = () => state.data.movements || [];
const perfMs = () => (local.perfMs ||= perfMovements(movements(), state.data.accounts || []));
const labelOf = (key) => (local.labels ||= new Map(movements().filter((m) => m.label).map((m) => [positionKey(m), m.label]))).get(key);
const isEquity = (key) => isEquityKey(state.data.positions, key, labelOf(key));
const isCrypto = (key) => isCryptoKey(state.data.positions, key, labelOf(key));
const isScpi = (key) => isScpiKey(state.data.positions, key, labelOf(key));
const isBond = (key) => isBondKey(state.data.positions, key, labelOf(key));
const kindOf = (key) => (isEquity(key) ? 'equity' : isCrypto(key) ? 'crypto' : isScpi(key) ? 'scpi' : isBond(key) ? 'bond' : null);
const isChartable = (keys) => keys.length > 0 && kindOf(keys[0]) !== null && keys.every((k) => kindOf(k) === kindOf(keys[0]));
const KINDS = {
  equity: [tr('Equity funds', 'Fonds actions'), tr('Held funds', 'Fonds détenus')],
  crypto: ['Crypto', tr('Held crypto', 'Cryptos détenues')],
  scpi: ['SCPI', tr('Held SCPI', 'SCPI détenues')],
  bond: [tr('Bond funds', 'Fonds obligataires'), tr('Held bonds', 'Obligations détenues')],
};
const CLASS_TITLES = {
  Actions: tr('Equity funds', 'Fonds actions'),
  Crypto: 'Crypto',
  SCPI: 'SCPI',
  Obligations: tr('Bond funds', 'Fonds obligataires'),
  'Fonds euros': tr('Euro funds', 'Fonds euros'),
  Immobilier: tr('Real Estate', 'Immobilier'),
  Liquidités: tr('Cash', 'Liquidités'),
  Autre: tr('Other assets', 'Autres supports'),
};
function bondBenchOf(keys) {
  if (!keys.length || !keys.every(isBond)) return null;
  const sleeves = new Set(keys.map((k) => bondSleeveOfKey(state.data.positions, k, labelOf(k))));
  return sleeves.size === 1 ? BOND_BENCHMARKS[[...sleeves][0]] : null;
}

export function invalidatePrices() {
  local.prices = null;
}

export const loadedPrices = () => (local.prices ? local.index : null);

/** Les écrans qui dépendent des cours enregistrés ; Avenir (impôt de la rente) seulement hors saisie. */
function refreshScreen() {
  if (['performance', 'portefeuille'].includes(state.tab)) hooks.render();
  else if (state.tab === 'avenir' && !document.activeElement?.matches('input, select, textarea')) hooks.render();
}

export async function loadPrices() {
  if (local.prices || local.loading) return;
  local.loading = true;
  const set = (list) => {
    local.prices = list;
    local.index = priceIndex(list);
  };
  try {
    set((await api(`${base()}/prices`)).prices || []);
    refreshScreen();
    if (movements().length) {
      const r = await api(`${base()}/price-history`, {});
      if (r.added) {
        set((await api(`${base()}/prices`)).prices || []);
        refreshScreen();
      }
    }
  } catch {
    if (!local.prices) set([]);
  }
  local.loading = false;
}

function benchOf(keys) {
  if (!local.bench || !keys.length) return null;
  if (keys.every(isEquity)) return { label: BENCHMARKS[local.bench].label, points: local.index.get(benchmarkKey(local.bench)) || [] };
  if (keys.every(isCrypto)) return { label: CRYPTO_BENCHMARK.label, points: local.index.get(benchmarkKey(CRYPTO_BENCHMARK.id)) || [] };
  const bond = bondBenchOf(keys);
  if (bond) return { label: bond.label, points: local.index.get(benchmarkKey(bond.id)) || [] };
  return null;
}

function compute(keys, withCurve = false) {
  const bench = benchOf(keys);
  return performance({ keys, positions: state.data.positions, movements: perfMs(), prices: local.index, cache: local.cache, period: local.period, benchmark: bench?.points || null, withCurve });
}

function currentValue(keys) {
  const set = new Set(keys);
  return state.data.positions.reduce((s, p) => s + (set.has(positionKey(p)) ? positionValue(p) : 0), 0);
}

function selectableFunds(groups) {
  const funds = new Map();
  for (const g of groups) {
    for (const key of g.keys) {
      const kind = kindOf(key);
      if (!kind) continue;
      const id = `${kind}:${key.slice(key.indexOf('|') + 1)}`;
      const m = / · ([^·]+)$/.exec(g.name);
      if (!funds.has(id)) funds.set(id, { id, kind, name: m ? g.name.slice(0, m.index) : g.name, keys: [], envelopes: [], held: false });
      const f = funds.get(id);
      f.keys.push(key);
      if (m && !f.envelopes.includes(m[1])) f.envelopes.push(m[1]);
      if (currentValue([key]) > 0.005) f.held = true;
    }
  }
  for (const f of funds.values()) f.value = currentValue(f.keys);
  return [...funds.values()].sort((a, b) => b.held - a.held || b.value - a.value || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ render

export function render() {
  $('#main').innerHTML = `<section class="screen">
    ${subtabs('data-pe-sub', [['perf', 'Performance'], ['tax', tr('Tax', 'Fiscalité')]], local.sub)}
    ${local.sub === 'perf' ? perfHtml() : taxHtml()}
  </section>`;
  if (local.sub === 'perf') drawChart();
}

function row(id, name, keys, { sold = false, extra = '', part = false, chartName = name } = {}) {
  const r = compute(keys);
  if (!r) return null;
  const sameDay = r.start === r.exited; // achat et vente le même jour : rien à tracer
  const chartable = isChartable(keys) && !sameDay;
  const bench = benchOf(keys);
  local.rows.set(id, { id, name: chartName, keys, sold: sold || (part && !!r.exited), chartable, sameDay, r, benchLabel: bench?.label || null });
  const b = bench ? r.bench : null;
  return {
    r,
    html: `<button type="button" class="perf ${extra} ${local.chart?.id === id ? 'charted' : ''}" data-pe-row="${esc(id)}">
      <span class="pn">${esc(name)}<small>${sold ? `${tr('Invested', 'Investi')} ${euro(r.invested + r.startValue)} · ${tr('withdrawn', 'récupéré')} ${euro(r.withdrawn)}` : part && r.exited ? `${tr('Sold on', 'Vendu le')} ${dayText(r.exited)}` : `${tr('Value', 'Valeur')} ${euro(r.endValue)}`}</small></span>
      <span class="pv ${cls(r.gain)}">${signedEuro(r.gain)}<small><span class="${cls(r.gain)}">${perfPct(r.moneyPct)}</span> · ${r.irrShort ? `<span class="muted">${tr('IRR n/a', 'TRI n/s')}</span>` : `${tr('IRR', 'TRI')} <span class="${cls(r.irr)}">${perfPct(r.irr)}</span>/${tr('yr', 'an')}`}</small>${b ? `<small>${tr('vs bench', 'vs indice')} <span class="${cls(b.diff)}">${signedEuro(b.diff)}</span></small>` : ''}</span>
    </button>`,
  };
}

export function perfHtml() {
  loadPrices();
  local.rows = new Map();
  local.cache = new Map();
  mergeIndexQuotes(local.index, state.data.indexQuotes);
  local.perfMs = null;
  local.labels = null;
  const ms = perfMs();
  if (!ms.some((m) => m.label)) return `<div class="card empty" style="margin-top:12px">${esc(tr('No movements linked to a holding yet: add purchases or starting positions in Portfolio → Movements.', 'Aucun mouvement rattaché à une ligne : ajoutez des achats ou une position de départ dans Portefeuille → Mouvements.'))}</div>`;
  const fundGroups = groupKeys({ positions: state.data.positions, movements: ms, by: 'fund' });
  local.funds = selectableFunds(fundGroups);
  if (local.by === 'selection' && !local.selection.size && !local.touched) local.selection = new Set(local.funds.filter((f) => f.held && f.kind === 'equity').flatMap((f) => f.keys));
  const groups = local.by === 'selection'
    ? (local.selection.size ? [{ name: tr('Selection', 'Sélection'), keys: [...local.selection] }] : [])
    : orderGroups(groupKeys({ positions: state.data.positions, movements: ms, by: local.by === 'fund' ? 'support' : local.by }), state.data.positions, new Map(movements().filter((m) => m.label).map((m) => [positionKey(m), m.label])));
  const soldGroup = (g) => local.by !== 'selection' && currentValue(g.keys) <= 0.005;
  const warnings = new Set();
  const build = (g, sold) => {
    const out = [];
    const main = row(g.keys.join('\n'), g.name, g.keys, { sold });
    if (!main) return out;
    main.assetClass = g.assetClass;
    out.push(main);
    // Même fonds dans plusieurs enveloppes : une ligne pour tout le suivi, puis le détail.
    for (const x of g.parts || []) {
      const sub = row(x.key, tr(`of which ${x.name}`, `dont ${x.name}`), [x.key], { sold, extra: 'sub', part: true, chartName: `${g.name} · ${x.name}` });
      if (sub) out.push(sub);
    }
    const eq = local.by === 'envelope' || local.by === 'pocket' ? g.keys.filter(isEquity) : [];
    if (eq.length && eq.length < g.keys.length) {
      const sub = row(`${eq.join('\n')}\nsub`, `${g.name} · ${tr('equity funds only', 'dont fonds actions')}`, eq, { sold, extra: 'sub' });
      if (sub) out.push(sub);
    }
    return out;
  };
  const held = groups.filter((g) => !soldGroup(g)).flatMap((g) => build(g, false));
  const soldGroups = groups.filter(soldGroup);
  const sold = local.showSold ? soldGroups.flatMap((g) => build(g, true)) : [];
  for (const x of [...held, ...sold]) for (const w of x.r?.warnings || []) warnings.add(w);
  const allKeys = fundGroups.flatMap((g) => g.keys);
  const equityKeys = allKeys.filter(isEquity);
  const cryptoKeys = allKeys.filter(isCrypto);
  const scpiKeys = allKeys.filter(isScpi);
  const bondKeys = allKeys.filter(isBond);
  const totalsRows = local.by === 'selection' ? [] : [
    local.bench && equityKeys.length && equityKeys.length < allKeys.length ? row(equityKeys.join('\n'), tr('Equity funds', 'Fonds actions'), equityKeys, { extra: 'total' }) : null,
    local.bench && cryptoKeys.length && cryptoKeys.length < allKeys.length ? row(cryptoKeys.join('\n'), tr('Crypto', 'Cryptos'), cryptoKeys, { extra: 'total' }) : null,
    scpiKeys.length && scpiKeys.length < allKeys.length ? row(scpiKeys.join('\n'), 'SCPI', scpiKeys, { extra: 'total' }) : null,
    bondKeys.length && bondKeys.length < allKeys.length ? row(bondKeys.join('\n'), tr('Bond funds', 'Fonds obligataires'), bondKeys, { extra: 'total' }) : null,
    row(`${allKeys.join('\n')}\nall`, tr('All tracked holdings', 'Ensemble des lignes suivies'), allKeys, { extra: 'total' }),
  ].filter(Boolean);
  for (const x of totalsRows) for (const w of x.r?.warnings || []) warnings.add(w);
  // Courbe : la ligne touchée, sinon l'ensemble des fonds actions (ou la sélection, ou les cryptos).
  if (!local.chart || !local.rows.has(local.chart.id)) {
    const def = local.by === 'selection' ? (held[0] ? { id: [...local.selection].join('\n'), name: tr('Selection', 'Sélection'), keys: [...local.selection] } : null)
      : equityKeys.length ? { id: equityKeys.join('\n'), name: tr('Equity funds', 'Fonds actions'), keys: equityKeys } : cryptoKeys.length ? { id: cryptoKeys.join('\n'), name: tr('Crypto', 'Cryptos'), keys: cryptoKeys }
        : scpiKeys.length ? { id: scpiKeys.join('\n'), name: 'SCPI', keys: scpiKeys } : bondKeys.length ? { id: bondKeys.join('\n'), name: tr('Bond funds', 'Fonds obligataires'), keys: bondKeys } : null;
    local.chart = def;
  }
  const untracked = state.data.positions.filter((p) => positionValue(p) > 0 && !ledgerFor(ledger(movements()), p) && isLongTerm(p));
  const hints = [...warnings];
  if (untracked.length) hints.push(`${tr('No movements (excluded from performance):', 'Sans mouvement (hors performance) :')} ${untracked.map((p) => `${p.label}${p.envelope ? ` · ${p.envelope}` : ''}`).join(', ')}.`);
  const scpiOnly = local.by === 'selection' && local.selection.size > 0 && [...local.selection].every(isScpi);
  const bondOnly = local.by === 'selection' && local.selection.size > 0 && [...local.selection].every(isBond);
  if (local.bench && !scpiOnly && !bondOnly && !(local.index.get(benchmarkKey(local.bench)) || []).length) hints.push(local.prices ? tr(`${BENCHMARKS[local.bench].label} prices not loaded yet (fetched once a day).`, `Cours du ${BENCHMARKS[local.bench].label} pas encore chargés (récupérés une fois par jour).`) : tr('Loading historical prices…', 'Chargement des cours historiques…'));

  const chip = (f) => {
    const on = f.keys.every((k) => local.selection.has(k));
    return `<button type="button" class="fchip ${on ? 'on' : ''}" data-pe-fund="${esc(f.id)}" aria-pressed="${on}">${esc(f.name)}${f.envelopes.length ? `<small>${esc(f.envelopes.join(' · '))}</small>` : ''}</button>`;
  };
  const picker = local.by !== 'selection' ? '' : `<div class="card picker">
    ${Object.keys(KINDS).map((kind) => {
      const list = local.funds.filter((f) => f.kind === kind);
      if (!list.length) return '';
      return `<div class="pk-h"><b>${KINDS[kind][0]}</b><button type="button" class="link" data-pe-pick="${kind}">${KINDS[kind][1]}</button></div>
        <div class="fchips">${list.filter((f) => f.held).map(chip).join('')}</div>
        ${list.some((f) => !f.held) ? `<details class="sold-funds"><summary>${tr('Sold', 'Vendus')} (${list.filter((f) => !f.held).length})</summary><div class="fchips">${list.filter((f) => !f.held).map(chip).join('')}</div></details>` : ''}`;
    }).join('')}
    <p class="note">${esc(tr(
      `Equity funds, crypto, REITs/SCPI, and bonds never mix: each has its own index (Bitcoin for crypto, none for REITs/SCPI with reinvested rents counted as a gain, ${BOND_EN[BOND_BENCHMARKS['Court terme'].label] || BOND_BENCHMARKS['Court terme'].label} or ${BOND_EN[BOND_BENCHMARKS['Long terme'].label] || BOND_BENCHMARKS['Long terme'].label} depending on the bond sleeve).`,
      `Fonds actions, cryptos, SCPI et obligations ne se mélangent pas : chacun a son indice (Bitcoin pour les cryptos, aucun pour les SCPI, loyers réinvestis comptés comme un gain, ${BOND_BENCHMARKS['Court terme'].label} ou ${BOND_BENCHMARKS['Long terme'].label} selon la poche des obligations).`,
    ))}</p></div>`;

  // Par fonds : un intertitre par classe (Fonds actions, Cryptos, SCPI…), dans l'ordre des lignes.
  const listHtml = (list) => {
    if (local.by !== 'fund') return `<div class="card flush">${list.map((x) => x.html).join('')}</div>`;
    const parts = [];
    for (const x of list) {
      const last = parts.at(-1);
      if (!last || (x.assetClass && last.cls !== x.assetClass)) parts.push({ cls: x.assetClass, items: [x] });
      else last.items.push(x);
    }
    return parts.map((p) => `<div class="perf-cls">${esc(CLASS_TITLES[p.cls] || p.cls || '')} <span>${p.items.filter((x) => x.assetClass).length}</span></div><div class="card flush">${p.items.map((x) => x.html).join('')}</div>`).join('');
  };

  return `<div class="field bare">${tr('Group by', 'Regrouper par')}${seg('data-pe-by', [['fund', tr('Fund', 'Fonds')], ['envelope', tr('Account', 'Compte')], ['pocket', tr('Sleeve', 'Poche')], ['selection', tr('Selection', 'Sélection')]], local.by)}</div>
    <div class="periods pe-periods" role="group" aria-label="${esc(tr('Period', 'Période'))}">${PERIOD_TABS.map(([k, l]) => `<button type="button" data-pe-period="${k}" aria-pressed="${k === local.period}" title="${esc(periodName(k))}">${l}</button>`).join('')}</div>
    <div class="btn-row pe-filters">
      <label class="select-btn"><span>${tr('Index', 'Indice')}</span><select id="pe-bench" name="pe-bench" data-pe-bench><option value="" ${local.bench ? '' : 'selected'}>${tr('None', 'Aucun')}</option>${Object.entries(BENCHMARKS).map(([k, b]) => `<option value="${k}" ${k === local.bench ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select></label>
    </div>
    ${picker}
    <div class="card" id="pe-chart-card" ${local.chart ? '' : 'hidden'}>
      <div class="pk-h"><b id="pe-chart-title"></b></div>
      ${seg('data-pe-unit', [['eur', '€'], ['pct', tr('% funds', '% fonds')], ['money', tr('% money', '% argent')]], local.unit)}
      <div class="chart-box"><canvas id="chart-perf" aria-label="${esc(tr('Holdings value and the same money in the index: slide your finger to read', 'Valeur des lignes et même argent dans l’indice : glissez le doigt pour lire'))}"></canvas></div>
      <div class="readout" id="pe-readout"></div>
      <div id="pe-notes"></div>
    </div>
    ${held.length ? `<h2>${local.by === 'fund' || local.by === 'selection' ? tr('In portfolio', 'En portefeuille') : tr('Still held', 'Encore détenus')} <span class="muted">${held.filter((x) => !x.html.includes('perf sub')).length}</span></h2>${listHtml(held)}` : local.by === 'selection' ? `<div class="card empty" style="margin-top:12px">${tr('Tick at least one fund.', 'Cochez au moins un fonds.')}</div>` : ''}
    ${totalsRows.length ? `<h2>${tr('Totals', 'Totaux')}</h2><div class="card flush">${totalsRows.map((x) => x.html).join('')}</div>` : ''}
    ${soldGroups.length ? `<h2>${tr('Fully sold', 'Entièrement vendus')} <button type="button" class="link" data-pe-sold>${local.showSold ? tr('Hide', 'Masquer') : `${tr('Show', 'Afficher')} (${soldGroups.length})`}</button></h2>${sold.length ? listHtml(sold) : ''}` : ''}
    ${hints.length ? `<div class="alist">${hints.map((h) => `<div class="aitem"><p>${esc(maskText(h))}</p></div>`).join('')}</div>` : ''}
    <p class="note">${tr(
      '<b>%</b>: your gain divided by your stake (the most money committed at the same time). <b>IRR</b>: annual return of your money. Vs index: your gain minus the index’s with the same amounts on the same dates, only while you are invested. Tap a line for details, the return of the asset itself (TWR) and its curve.',
      '<b>%</b> : votre plus-value rapportée à votre mise (le plus d’argent engagé en même temps). <b>TRI</b> : rendement annuel de votre argent. Écart indice : votre plus-value moins celle de l’indice avec les mêmes montants aux mêmes dates, seulement quand vous êtes investi. Touchez une ligne pour le détail, le rendement du support seul (TWR) et sa courbe.',
    )}</p>`;
}

export function drawChart() {
  const card = $('#pe-chart-card');
  if (!card || !local.chart) return;
  const r = compute(local.chart.keys, true);
  if (!r?.curve || r.curve.length < 2) {
    card.hidden = true;
    return;
  }
  const bench = benchOf(local.chart.keys);
  const benchName = bench && r.bench ? bench.label : null;
  $('#pe-chart-title').textContent = `${local.chart.name}${benchName ? ` ${tr(`vs ${BOND_EN[benchName] || benchName}`, `face ${benchAu(benchName)}`)}` : ''}`;
  // Périodes où rien n'était investi : retirées de l'axe des dates, montrées par une bande étroite.
  const axis = timeAxis(r.curve, r.gaps);
  const pts = r.curve.map((p) => ({ ...p, x: axis.xOf(p.date) }));
  const unit = local.unit === 'pct' && pts.every((p) => p.pct !== null) ? 'pct' : local.unit === 'money' ? 'money' : 'eur';
  const asPct = unit !== 'eur';
  const yOf = unit === 'money' ? (p) => p.moneyPct : (p) => p.pct;
  const bOf = unit === 'money' ? (p) => p.benchMoneyPct : (p) => p.benchPct;
  const ownColor = css('--perf-own');
  const other = css('--perf-bench');
  const own = local.chart.keys.every(isScpi) ? tr('Your REITs', 'Vos SCPI') : local.chart.keys.every(isBond) ? tr('Your bonds', 'Vos obligations') : tr('Your funds', 'Vos fonds');
  const series = asPct
    ? [
      { label: unit === 'money' ? tr('Your money', 'Votre argent') : own, data: pts.map((p) => ({ x: p.x, y: yOf(p) })), borderColor: ownColor, backgroundColor: `${ownColor}1f`, fill: 'origin', borderWidth: 2.2 },
      ...(benchName ? [{ label: BOND_EN[benchName] ? tr(BOND_EN[benchName], benchName) : benchName, data: pts.map((p) => ({ x: p.x, y: bOf(p) })), borderColor: other, borderWidth: 2 }] : []),
    ]
    : [
      { label: own, data: pts.map((p) => ({ x: p.x, y: p.value })), borderColor: ownColor, backgroundColor: `${ownColor}1f`, fill: 'origin', borderWidth: 2.2 },
      ...(benchName ? [{ label: tr('Same money in the index', 'Même argent dans l’indice'), data: pts.map((p) => ({ x: p.x, y: p.bench })), borderColor: other, borderWidth: 2 }] : []),
      { label: tr('Net invested', 'Investi net'), data: pts.map((p) => ({ x: p.x, y: p.net })), borderColor: css('--text-3'), borderWidth: 1.5, borderDash: [3, 3], stepped: 'before', dash: true },
    ];
  const fmtY = asPct ? (v) => `${nf(v, 0)}\u00A0%` : (v) => (ui.masked ? '' : compact(v));
  const { min, max } = axis;
  const scales = timeScales({ min, max, yFormat: fmtY });
  const monthOf = scales.x.ticks.callback;
  scales.x.ticks.callback = (v) => monthOf(Date.parse(axis.dateAt(v)));
  chartDefaults();
  const canvas = $('#chart-perf');
  const chart = new Chart(canvas, {
    type: 'line',
    data: { datasets: series.map((s) => ({ pointRadius: 0, tension: 0, ...s })) },
    plugins: [perfBreaks, hoverLine],
    options: {
      maintainAspectRatio: false, parsing: false, animation: false, events: [],
      plugins: { legend: { display: false }, tooltip: { enabled: false }, perfBreaks: { breaks: axis.breaks, color: css('--text-3'), text: css('--text-2'), background: css('--surface'), tr } },
      scales,
    },
  });
  state.charts.push(chart);
  const fmtV = asPct ? (v) => signedPct(v) : (v) => euro(v);
  const readout = (hx) => {
    const x = hx ?? max;
    const off = breakAt(axis, x);
    if (off) {
      $('#pe-readout').innerHTML = readoutHtml(`${dayText(off.from)} → ${dayText(off.to)}`, [], ` · ${tr('nothing invested', 'rien d’investi')}`);
      return;
    }
    const vals = series.map((s) => ({ s, v: valueAt(s.data, x) })).filter((v) => v.v !== null);
    const mine = vals[0]?.v;
    const theirs = benchName ? vals.find((v) => v.s === series[1])?.v : null;
    const gap = mine !== undefined && theirs !== null && theirs !== undefined ? mine - theirs : null;
    $('#pe-readout').innerHTML = readoutHtml(dayText(axis.dateAt(x)), vals.map(({ s, v }) => ({ label: s.label, color: s.borderColor, dash: s.dash, value: fmtV(v) })),
      gap === null ? '' : ` · ${tr('gap', 'écart')} <span class="${cls(gap)}">${asPct ? `${gap > 0 ? '+' : gap < 0 ? '−' : ''}${nf(Math.abs(gap), 1)} pts` : signedEuro(gap)}</span>`);
  };
  $('#pe-notes').innerHTML = curveNotes(r, axis, { tr, day: dayText, fmtPct: signedPct, fmtEuro: euro, hasBench: !!benchName }).map((x) => `<p class="note">${esc(maskText(x))}</p>`).join('');
  readout(null);
  bindChartTouch(canvas, chart, { min, max, onRead: readout });
}

function detailSheet() {
  const x = local.rows.get(local.detail);
  if (!x) return `<p class="empty">${tr('Holding not found.', 'Ligne introuvable.')}</p>`;
  const r = x.r;
  const b = x.benchLabel ? r.bench : null;
  const net = r.invested - r.withdrawn + r.startValue;
  const ns = tr('n/a (< 90 d)', 'n/s (< 90 j)');
  return `<h3>${esc(x.name)}</h3><div class="sub">${esc(periodName(local.period))} · ${r.exited ? `${dayText(r.start)} → ${dayText(r.exited)}` : `${tr('since', 'depuis le')} ${dayText(r.start)}`}</div>
    ${x.sold ? srow(tr('Invested', 'Investi'), euro(r.invested + r.startValue)) + srow(tr('Recovered', 'Récupéré'), euro(r.withdrawn)) : srow(tr('Value', 'Valeur'), euro(r.endValue)) + srow(tr('Net invested', 'Investi net'), euro(net))}
    ${srow(tr('Gain', 'Plus-value'), signedEuro(r.gain), cls(r.gain))}
    ${r.moneyPct === null ? '' : srow(tr(`Of your stake (${euro(r.capital)})`, `Sur votre mise (${euro(r.capital)})`), signedPct(r.moneyPct), cls(r.moneyPct))}
    ${srow(tr('Return of the asset (TWR)', 'Rendement du support (TWR)'), perfPct(r.twr), cls(r.twr))}
    ${srow(tr('TWR per year', 'TWR par an'), perfPct(r.twrYearly), cls(r.twrYearly))}
    ${srow(tr('IRR per year (your money)', 'TRI par an (votre argent)'), r.irrShort ? ns : perfPct(r.irr), r.irrShort ? 'muted' : cls(r.irr))}
    ${b ? `<h2>${esc(tr(`Vs ${BOND_EN[x.benchLabel] || x.benchLabel}`, `Face au ${x.benchLabel}`))}</h2>
      ${srow(tr('Gain difference', 'Écart de plus-value'), signedEuro(b.diff), cls(b.diff))}
      ${srow(tr('Index gain', 'Plus-value de l’indice'), signedEuro(b.gain), cls(b.gain))}
      ${srow(tr('Index IRR per year', 'TRI de l’indice par an'), r.irrShort ? ns : perfPct(b.irr), r.irrShort ? 'muted' : cls(b.irr))}
      ${srow(tr('Index over the period', 'Indice sur la période'), perfPct(b.twr), cls(b.twr))}${b.asOf ? `<p class="note">${esc(tr(`Index stopped at the date of each line’s last price (${dayText(b.asOf)} for the oldest), to compare the same days.`, `Indice arrêté à la date du dernier cours de chaque ligne (${dayText(b.asOf)} pour la plus ancienne), pour comparer les mêmes jours.`))}</p>` : ''}` : ''}
    ${x.chartable ? `<button type="button" class="btn block primary" data-pe-chart>${local.chart?.id === x.id ? tr('Curve shown', 'Courbe affichée') : tr('Show its curve', 'Afficher sa courbe')}</button>` : `<p class="note">${x.sameDay ? tr('Bought and sold on the same day: no curve to show.', 'Acheté et vendu le même jour : pas de courbe à montrer.') : tr('Curve only for equity funds, crypto, and REITs/SCPI (one family at a time).', 'Courbe réservée aux fonds actions, aux cryptos et aux SCPI (une seule famille à la fois).')}</p>`}
    ${(r.warnings || []).map((w) => `<p class="note">${esc(w)}</p>`).join('')}`;
}

// ------------------------------------------------------------------ fiscalité

export function taxHtml() {
  loadPrices(); // valeur des enveloppes aux dates de retrait
  const d = state.data;
  const list = accountList({ positions: d.positions, movements: movements(), accounts: d.accounts || [] });
  const allowance = Number(d.settings?.rente?.avAllowance) || 4600;
  const results = saleTaxes({ accounts: list, positions: d.positions, movements: movements(), prices: local.index || [], avAllowance: allowance });
  const totalValue = totals(d.positions).total;
  const s = saleTaxSummary(results, totalValue);
  const notes = [...new Set(results.flatMap((r) => r.notes.map((n) => `${r.name} : ${n}`)))];
  const k = (l, v, sub) => `<div class="k"><div class="l">${esc(l)}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
  const envSub = `${s.knownCount}/${s.totalCount} ${tr('acc.', 'env.')}`;
  const active = results
    .filter((r) => r.value > 0 || r.basis)
    .sort((a, b) => (b.tax ?? -1) - (a.tax ?? -1) || (b.gain ?? -Infinity) - (a.gain ?? -Infinity) || (b.value ?? 0) - (a.value ?? 0));
  const isNoTax = (r) => r.tax === 0 && r.gain !== null && r.gain <= 0;
  const mainRows = active.filter((r) => !isNoTax(r));
  const noTaxRows = active.filter(isNoTax);
  const noTaxTotal = noTaxRows.reduce((acc, r) => acc + (r.value || 0), 0);
  const renderTaxCard = (r) => {
    const basisNote = { versements: tr('net deposits', 'versements nets'), pru: Math.abs(r.deferred) >= 0.5 ? tr('avg. cost, swaps carried forward', 'PRU, échanges reportés') : tr('avg. cost', 'PRU'), capital: 'capital' }[r.basisSource] || '';
    let adv = '—';
    if (r.unlockDate) adv = r.unlocked === false || r.kind === 'SCPI' ? `<span class="warn-t">${esc(tr('starting', 'à partir du'))} ${dayText(r.unlockDate)}</span>` : `${esc(tr('acquired since', 'acquis depuis le'))} ${dayText(r.unlockDate)}`;
    else if (r.missing.includes('date d’ouverture')) adv = `<span class="muted">${esc(tr('opening date? (Settings → Accounts)', 'date d’ouverture ? (Réglages → Enveloppes)'))}</span>`;
    return `<div class="card tax">
      <div class="tax-h"><b>${esc(r.name)}<small>${esc(labelAccountKind(r.kind))}</small></b><span>${euro(r.value)}</span></div>
      ${srow(`${tr('Cost basis', 'Base')}${basisNote ? ` (${basisNote})` : ''}`, r.basis === null ? '—' : euro(r.basis))}
      ${srow(tr('Capital gain', 'Plus-value'), r.gain === null ? '—' : signedEuro(r.gain), cls(r.gain))}
      ${srow(tr('Estimated tax', 'Impôt estimé'), `${r.tax === null ? '—' : euro(r.tax)}${r.rate ? ` <small class="muted">${pct(r.rate)} ${esc(tr('of value', 'de la valeur'))}</small>` : ''}`)}
      ${srow(tr('Net', 'Net'), r.net === null ? '—' : euro(r.net))}
      ${srow(tr('Tax advantage', 'Avantage fiscal'), adv)}
      ${r.waitSaving > 0 ? srow(tr('Saving by waiting', 'Gain à attendre'), euro(r.waitSaving), 'pos') : ''}
      ${r.missing.length ? `<p class="note">${esc(tr('Missing:', 'Manque :'))} ${r.missing.map(esc).join(', ')}</p>` : ''}
      ${r.warning ? `<div class="aitem warn"><p>${esc(maskText(r.warning))}</p></div>` : ''}
    </div>`;
  };
  return `<p class="note" style="margin-top:12px">${esc(tr('Estimated tax if you liquidated everything today, account by account (2026 French rules). Not tax advice.', 'Impôt si vous vendiez tout aujourd’hui, enveloppe par enveloppe (règles 2026). Ce n’est pas un conseil fiscal.'))}</p>
    <div class="kgrid">
      ${k(tr('Estimated tax', 'Impôt estimé'), euro(s.totalTax), s.taxPct !== null ? `${pct(s.taxPct)} ${tr('of wealth', 'du patrimoine')} · ${envSub}` : tr(`${s.knownCount} of ${s.totalCount} accounts`, `${s.knownCount} enveloppe${s.knownCount > 1 ? 's' : ''} sur ${s.totalCount}`))}
      ${k(tr('Net after tax', 'Net après impôt'), euro(s.netAfterTax), `${tr('out of', 'sur')} ${euro(totalValue)}`)}
      ${k(tr('Taxable gains', 'Plus-values imposables'), euro(s.totalGain), s.gainPct !== null ? `${pct(s.gainPct)} ${tr('of wealth', 'du patrimoine')}` : '')}
      ${k(tr('Saving by waiting', 'Gain à attendre'), euro(s.totalWait), s.totalWait ? tr('upcoming tax advantage', 'avantage fiscal à venir') : tr('none pending', 'aucun en attente'))}
    </div>
    <h2>${esc(tr('Accounts', 'Enveloppes'))}</h2>
    ${mainRows.map(renderTaxCard).join('')}
    ${noTaxRows.length ? `<details class="card details tax-zero"><summary>${plural(noTaxRows.length, tr('account', 'enveloppe'), tr('accounts', 'enveloppes'))} ${esc(tr('with no estimated tax', 'sans impôt estimé'))} · ${euro(noTaxTotal)}</summary><div class="tax-zero-list">${noTaxRows.map(renderTaxCard).join('')}</div></details>` : ''}
    ${notes.length ? `<details class="card details"><summary>${esc(tr('Assumptions & limitations', 'Hypothèses et limites'))} (${notes.length})</summary><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}
    <p class="note">${esc(tr('Opening dates, prior contributions, and fees: Settings → Accounts.', 'Dates d’ouverture, versements avant le journal et frais : Réglages → Enveloppes.'))}</p>`;
}

// ------------------------------------------------------------------ événements

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  if (el.dataset.peSub) {
    local.sub = el.dataset.peSub;
    setPref('pe-sub', local.sub);
    return hooks.render();
  }
  if (el.dataset.pePeriod) {
    local.period = el.dataset.pePeriod;
    return hooks.render();
  }
  if (el.dataset.peBy) {
    local.by = el.dataset.peBy;
    local.chart = null;
    setPref('pe-by', local.by);
    return hooks.render();
  }
  if (el.dataset.peUnit) {
    local.unit = el.dataset.peUnit;
    setPref('pe-unit', local.unit);
    return hooks.render();
  }
  if (el.hasAttribute('data-pe-sold')) {
    local.showSold = !local.showSold;
    return hooks.render();
  }
  if (el.dataset.peRow) {
    local.detail = el.dataset.peRow;
    return openSheet(detailSheet);
  }
  if (el.hasAttribute('data-pe-chart')) {
    const x = local.rows.get(local.detail);
    if (x) local.chart = { id: x.id, name: x.name, keys: x.keys };
    history.back();
    setTimeout(() => $('#pe-chart-card')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 260);
    return;
  }
  if (el.dataset.peFund) {
    local.touched = true;
    const f = local.funds.find((x) => x.id === el.dataset.peFund);
    if (!f) return;
    const on = f.keys.every((k) => local.selection.has(k));
    // Familles exclusives : une crypto cochée décoche les fonds actions et les SCPI, etc.
    if (!on) for (const o of local.funds) if (o.kind !== f.kind) for (const k of o.keys) local.selection.delete(k);
    for (const k of f.keys) on ? local.selection.delete(k) : local.selection.add(k);
    local.chart = null;
    return hooks.render();
  }
  if (el.dataset.pePick) {
    local.touched = true;
    local.selection = new Set(local.funds.filter((f) => f.held && f.kind === el.dataset.pePick).flatMap((f) => f.keys));
    local.chart = null;
    return hooks.render();
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('[data-pe-bench]')) {
    local.bench = el.value;
    setPref('pe-bench', local.bench);
    return hooks.render();
  }
});
