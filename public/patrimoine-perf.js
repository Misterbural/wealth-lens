// Onglets « Performance » (journal des mouvements, PRU, TWR et TRI) et
// « Fiscalité » (impôt estimé en cas de vente, enveloppe par enveloppe) de la
// page /patrimoine. Les calculs sont dans src/patrimoine-ledger.js.
import {
  ACCOUNT_KINDS, accountList, benchAu, benchDans, BENCHMARKS, benchmarkKey, BOND_BENCHMARKS, bondSleeveOfKey, CRYPTO_BENCHMARK, isBondKey, isCryptoKey, orderGroups, isScpiKey, isEquityKey, buyPriceAt, canSwap, priceChanges, costBasis, FEE_KINDS, FEE_PERIODS, frDate, gainStart, groupKeys, ledger, perfMovements, mergeIndexQuotes, priceIndex, ledgerFor, marketPrice, MOVEMENT_TYPES, PERIODS, performance, positionKey, saleTaxes, saleTaxSummary, sessionPerformance, startingMovements, swapLinks, timeAxis,
} from '/patrimoine-ledger.js';
import { ASSET_CLASSES, isValueClass, isLongTerm, parisDate, positionValue, totals } from '/patrimoine-model.js';
import { envelopeLogo, INSTITUTION_LIST, logoHtml } from '/brand-logos.js';
import { labelAccountKind, labelMovement, labelMovementHelp, labelMovementType, locale, swapHelp, t, tr } from '/i18n-client.js';
import { askConfirm, confirmDelete } from '/confirm-dialog.js';
import { curveNotes, perfBreaks } from '/perf-gaps.js';
import { swapTitle } from '/swap-view.js';

/**
 * ctx : { state, api, save, esc, euro, pct, signedPct, signedEuro, maskText, onPositionsChanged }.
 * Renvoie { renderPerformance, renderMovements, renderFiscalite, book, positionGain, tracksQuantity, quantityMismatches,
 * alignQuantities, openMovement, reset }.
 */
function readFlag(name, fallback) {
  try {
    const v = localStorage.getItem(name);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function writeFlag(name, value) {
  try {
    localStorage.setItem(name, value ? '1' : '0');
  } catch {
    // Préférence non retenue (navigation privée) : sans conséquence.
  }
}

function readUnit() {
  try {
    const v = localStorage.getItem('patrimoine-perf-unit');
    if (['eur', 'pct', 'money'].includes(v)) return v;
    return localStorage.getItem('patrimoine-perf-pct') === '1' ? 'pct' : 'eur';
  } catch {
    return 'eur';
  }
}

function readBench() {
  try {
    const v = localStorage.getItem('patrimoine-perf-bench');
    return v === '' || Object.hasOwn(BENCHMARKS, v) ? v : 'msci-world';
  } catch {
    return 'msci-world';
  }
}

export function setupPerf(ctx) {
  const { state, api, save, esc, euro, pct, signedPct, signedEuro, maskText, unitPrice, onPrices } = ctx;
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const local = { prices: null, index: new Map(), cache: new Map(), pricesFor: null, by: 'fund', period: 'all', selection: new Set(), filter: '', loading: false, bench: readBench(), showSold: readFlag('patrimoine-perf-sold', false), curveUnit: readUnit(), rowKeys: new Map(), chart: null, chartObj: null };
  const num = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const perfPct = (v) => (v === null || v === undefined ? '—' : signedPct(v));
  const lineName = (p) => `${p.label}${p.envelope ? ` · ${p.envelope}` : ''}`;
  // Index names (bond index labels are French in the shared ledger module) and phrasing around them.
  const BENCH_EN = { 'Obligations € 1-3 ans': 'Euro govt bonds 1-3y', 'Obligations € toutes maturités': 'Euro govt bonds all maturities' };
  const benchLabel = (label) => tr(BENCH_EN[label] || label, label);
  const inBench = (label) => tr(`in ${benchLabel(label)}`, benchDans(label));
  const vsBench = (label) => tr(`vs ${benchLabel(label)}`, `face ${benchAu(label)}`);
  const data = () => state.data;
  const movements = () => (data().movements ||= []);
  const accounts = () => (data().accounts ||= []);

  /** Journal vu par la performance : enveloppes limitées à leurs supports actuels (Fiscalité → Enveloppes). Calculé une fois par rendu. */
  const perfMs = () => (local.perfMs ||= perfMovements(movements(), accounts()));

  /** Journal par ligne (PRU…), recalculé à chaque appel : quelques centaines de mouvements au plus. */
  const book = () => ledger(movements());

  // ---------------------------------------------------------------- cours historiques

  /** Cours groupés par ligne une fois pour toutes (et non à chaque calcul). */
  function setPrices(list) {
    local.prices = list;
    local.index = priceIndex(list);
    state.priceIndex = local.index; // impôt de la rente : versements restants après un retrait
  }

  async function loadPrices() {
    const person = state.person;
    // Performance et Fiscalité (valeur des enveloppes aux dates de retrait) dépendent de ces cours.
    const rerender = () => {
      if (state.tab === 'performance') renderPerformance();
      // Pas pendant une saisie (type ou date d'ouverture d'une enveloppe) : elle serait perdue.
      else if (state.tab === 'fiscalite' && !document.activeElement?.matches('input, select, textarea')) renderFiscalite();
      else onPrices?.();
    };
    if (local.pricesFor === person && local.prices) return;
    setPrices([]);
    local.pricesFor = person;
    const base = `/api/patrimoine/${encodeURIComponent(person)}`;
    try {
      setPrices((await api(`${base}/prices`)).prices || []);
      rerender();
      // Complète l'historique (Yahoo, une fois par jour) puis recalcule.
      if (movements().length) {
        const r = await api(`${base}/price-history`, {});
        if (r.added && state.person === person) {
          setPrices((await api(`${base}/prices`)).prices || []);
          rerender();
        }
      }
    } catch {
      // Sans historique, la performance s'appuie sur les cours des mouvements.
    }
  }

  // ---------------------------------------------------------------- performance

  /** sold : ligne entièrement vendue, on montre ce qui a été investi puis récupéré (plutôt qu'une valeur nulle et un investi net négatif). */
  // Nom de la ligne (journal) : une ligne vendue sans position se reconnaît à son nom (fonds euros, monétaire…).
  const labelOf = (key) => (local.labels ||= new Map(movements().filter((m) => m.label).map((m) => [positionKey(m), m.label]))).get(key);
  const isEquity = (key) => isEquityKey(data().positions, key, labelOf(key));
  const isCrypto = (key) => isCryptoKey(data().positions, key, labelOf(key));
  const isScpi = (key) => isScpiKey(data().positions, key, labelOf(key));
  const isBond = (key) => isBondKey(data().positions, key, labelOf(key));
  const sleeveOf = (key) => bondSleeveOfKey(data().positions, key, labelOf(key));
  /** Famille d'une ligne pour la sélection et la courbe : fonds actions, crypto, SCPI (sans indice) ou fonds obligataire. */
  const kindOf = (key) => (isEquity(key) ? 'equity' : isCrypto(key) ? 'crypto' : isScpi(key) ? 'scpi' : isBond(key) ? 'bond' : null);
  const isChartable = (keys) => keys.length > 0 && keys.every((k) => kindOf(k) === kindOf(keys[0])) && kindOf(keys[0]) !== null;
  /** Nom des lignes sur la courbe (« Vos SCPI », « Vos obligations », « Vos fonds »). */
  const ownName = (keys) => (keys.length && keys.every(isScpi) ? tr('Your REITs', 'Vos SCPI') : keys.length && keys.every(isBond) ? tr('Your bonds', 'Vos obligations') : tr('Your funds', 'Vos fonds'));
  const ownLower = (keys) => (keys.length && keys.every(isScpi) ? tr('your REITs', 'vos SCPI') : keys.length && keys.every(isBond) ? tr('your bonds', 'vos obligations') : tr('your funds', 'vos fonds'));
  /** Indice obligataire d'un groupe de fonds obligataires : celui de leur poche, aucun si court et long terme se mélangent. */
  const bondBenchOf = (keys) => {
    if (!keys.length || !keys.every(isBond)) return null;
    const sleeves = new Set(keys.map(sleeveOf));
    return sleeves.size === 1 ? BOND_BENCHMARKS[[...sleeves][0]] : null;
  };
  /**
   * Indice d'un groupe de lignes : celui choisi pour des fonds actions, le Bitcoin pour des
   * cryptos, celui de la poche pour des fonds obligataires, aucun pour un mélange.
   * Renvoie { kind, label, points } ou null.
   */
  const benchOf = (keys) => {
    if (!local.bench || !keys.length) return null;
    if (keys.every(isEquity)) return { kind: 'equity', label: BENCHMARKS[local.bench].label, points: local.index.get(benchmarkKey(local.bench)) || [] };
    if (keys.every(isCrypto)) return { kind: 'crypto', label: CRYPTO_BENCHMARK.label, points: local.index.get(benchmarkKey(CRYPTO_BENCHMARK.id)) || [] };
    const bond = bondBenchOf(keys);
    if (bond) return { kind: 'bond', label: bond.label, points: local.index.get(benchmarkKey(bond.id)) || [] };
    return null;
  };

  const SHORT_HOLD = () => tr('Held for less than 90 days: annualizing is not meaningful', 'Durée de détention inférieure à 90 jours : annualisation non significative');

  function benchCells(r, bench) {
    if (!local.bench) return '';
    const b = bench ? r.bench : null;
    if (!b) return `<td class="num muted" title="${esc(bench ? tr(`${benchLabel(bench.label)} prices not loaded yet`, `Cours du ${bench.label} pas encore chargés`) : tr('Comparison only for equity funds, crypto, and bond funds of the same sleeve (no index for REITs/SCPI)', 'Comparaison réservée aux fonds actions, aux cryptos et aux fonds obligataires d’une même poche (pas d’indice pour les SCPI)'))}">—</td><td class="num muted">—</td>`;
    const label = bench.label;
    const title = tr(
      `Same amounts on the same dates ${inBench(label)}: gain ${signedEuro(b.gain)}, ${r.exited ? '' : `value ${euro(b.endValue)}, `}index ${perfPct(b.twr)} over the period`,
      `Mêmes montants aux mêmes dates ${benchDans(label)} : plus-value ${signedEuro(b.gain)}, ${r.exited ? '' : `valeur ${euro(b.endValue)}, `}indice ${perfPct(b.twr)} sur la période`,
    ) + (b.asOf ? tr(` (index stopped at each line’s last price date, ${frDate(b.asOf)} for the oldest)`, ` (indice arrêté à la date du dernier cours de chaque ligne, ${frDate(b.asOf)} pour la plus ancienne)`) : '');
    const bIrr = r.irrShort ? `<td class="num muted" title="${esc(SHORT_HOLD())}">n/s</td>` : `<td class="num ${cls(b.irr)}">${perfPct(b.irr)}</td>`;
    return `<td class="num ${cls(b.diff)}" title="${esc(title)}">${signedEuro(b.diff)}</td>${bIrr}`;
  }

  /** part : ligne « dont » d'un fonds suivi dans plusieurs enveloppes ; vendue, elle n'a ni valeur ni investi net. */
  function perfRow(name, keys, extraCls = '', sold = false, chartName = name, part = false) {
    const bench = benchOf(keys);
    const chartId = keys.join('\n');
    local.rowKeys.set(chartId, { name: chartName, keys });
    const r = performance({ keys, positions: data().positions, movements: perfMs(), prices: local.index, cache: local.cache, period: local.period, benchmark: bench?.points || null });
    if (!r) return { html: '', r };
    const chartable = isChartable(keys) && r.start !== r.exited; // achat et vente le même jour : rien à tracer
    const net = r.invested - r.withdrawn + r.startValue;
    return {
      r,
      html: `<tr class="${extraCls}${local.chart?.id === chartId ? ' charted' : ''}"${chartable ? ` data-chart="${esc(chartId)}"` : ''}>
        <td class="w-l">${esc(name)}</td>
        ${sold
    ? `<td class="num">${euro(r.invested + r.startValue)}</td><td class="num">${euro(r.withdrawn)}</td>`
    : part && r.exited ? `<td class="num muted">${tr('sold', 'vendu')}</td><td class="num muted">—</td>`
      : `<td class="num">${euro(r.endValue)}</td><td class="num">${euro(net)}</td>`}
        <td class="num ${cls(r.gain)}">${signedEuro(r.gain)}${r.moneyPct === null ? '' : `<small class="gain-pct" title="${esc(tr(`Gain divided by your stake: the most money committed at the same time (${euro(r.capital)})`, `Plus-value rapportée à votre mise : le plus d’argent engagé en même temps (${euro(r.capital)})`))}">${signedPct(r.moneyPct)}</small>`}</td>
        <td class="num ${cls(r.twr)}">${perfPct(r.twr)}</td>
        <td class="num ${cls(r.twrYearly)}">${perfPct(r.twrYearly)}</td>
        ${r.irrShort ? `<td class="num muted" title="${esc(SHORT_HOLD())}">n/s</td>` : `<td class="num ${cls(r.irr)}">${perfPct(r.irr)}</td>`}
        ${benchCells(r, bench)}
        <td class="muted small">${frDate(r.start)}${r.exited ? `<br>→ ${frDate(r.exited)}` : ''}</td>
      </tr>`,
    };
  }

  /** Valeur actuelle d'un groupe de lignes (0 : lignes entièrement vendues). */
  function currentValue(keys) {
    const set = new Set(keys);
    return data().positions.reduce((sum, p) => sum + (set.has(positionKey(p)) ? positionValue(p) : 0), 0);
  }

  /**
   * Fonds actions, cryptos et SCPI proposés à la sélection : une case par fonds (crypto, SCPI),
   * même s'il est (ou a été) détenu dans plusieurs enveloppes (même ISIN, sinon même nom).
   * Renvoie [{ id, kind: 'equity' | 'crypto' | 'scpi', name, keys, envelopes, held }].
   */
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
    // Détenus d'abord, du plus gros au plus petit ; puis les vendus par nom.
    for (const f of funds.values()) f.value = currentValue(f.keys);
    return [...funds.values()].sort((a, b) => b.held - a.held || b.value - a.value || a.name.localeCompare(b.name, 'fr'));
  }

  function renderSelection(groups) {
    const box = $('#perf-selection');
    box.hidden = local.by !== 'selection';
    if (box.hidden) return;
    const funds = selectableFunds(groups);
    local.funds = funds;
    // Première ouverture : fonds actions détenus cochés d'office.
    if (!local.selection.size && !local.selectionTouched) local.selection = new Set(funds.filter((f) => f.held && f.kind === 'equity').flatMap((f) => f.keys));
    const on = (f) => f.keys.every((k) => local.selection.has(k));
    const chip = (f) => `<label class="fund-chip${on(f) ? ' on' : ''}"><input type="checkbox" data-perf-fund="${esc(f.id)}" ${on(f) ? 'checked' : ''}>
      <span class="fund-chip-name">${esc(f.name)}</span>${f.envelopes.length ? `<span class="fund-chip-env">${f.envelopes.map(esc).join(' · ')}</span>` : ''}</label>`;
    // Familles exclusives : cocher une crypto décoche les fonds actions et les SCPI, etc.
    const section = (kind, title, heldLabel) => {
      const list = funds.filter((f) => f.kind === kind);
      if (!list.length) return '';
      const held = list.filter((f) => f.held);
      const sold = list.filter((f) => !f.held);
      const n = list.filter(on).length;
      const soldOn = sold.filter(on).length;
      return `<div class="fund-picker-section">
      <div class="fund-picker-head">
        <span><strong>${title}</strong> <span class="muted small">${n ? tr(`${n} selected`, `${n} sélectionné${n > 1 ? 's' : ''}`) : tr('none selected', 'aucun sélectionné')}</span></span>
        <span class="fund-picker-actions"><button type="button" class="pill-btn" data-perf-pick="${kind}">${heldLabel}</button></span>
      </div>
      ${held.length ? `<div class="fund-chips">${held.map(chip).join('')}</div>` : ''}
      ${sold.length ? `<details class="fund-sold" data-kind="${kind}"${soldOn || local.soldOpen?.[kind] ? ' open' : ''}><summary class="small muted">${tr('Sold', 'Vendus')} (${sold.length})${soldOn ? ` · ${tr(`${soldOn} selected`, `${soldOn} sélectionné${soldOn > 1 ? 's' : ''}`)}` : ''}</summary><div class="fund-chips">${sold.map(chip).join('')}</div></details>` : ''}
      </div>`;
    };
    const any = funds.some(on);
    box.innerHTML = `<div class="fund-picker">
      <p class="muted small fund-picker-note">${tr(
    `One box per fund, across all accounts. Equity funds, crypto, REITs/SCPI, and bonds never mix: each has its own index (${esc(local.bench ? BENCHMARKS[local.bench].label : 'no index chosen')} / ${CRYPTO_BENCHMARK.label} / none for REITs/SCPI, reinvested rents counted as a gain / ${esc(benchLabel(BOND_BENCHMARKS['Court terme'].label))} or ${esc(benchLabel(BOND_BENCHMARKS['Long terme'].label))} depending on the bond sleeve).`,
    `Une case par fonds, toutes enveloppes confondues. Fonds actions, cryptos, SCPI et obligations ne se mélangent pas : chacun a son indice (${esc(local.bench ? BENCHMARKS[local.bench].label : 'aucun indice choisi')} / ${CRYPTO_BENCHMARK.label} / aucun pour les SCPI, loyers réinvestis comptés comme un gain / ${esc(BOND_BENCHMARKS['Court terme'].label)} ou ${esc(BOND_BENCHMARKS['Long terme'].label)} selon la poche des obligations).`,
  )}
        <button type="button" class="pill-btn" data-perf-pick="none" ${any ? '' : 'disabled'}>${tr('Untick all', 'Tout décocher')}</button></p>
      ${section('equity', tr('Equity funds', 'Fonds actions'), tr('Funds held', 'Fonds détenus'))}
      ${section('crypto', tr('Crypto', 'Cryptos'), tr('Crypto held', 'Cryptos détenues'))}
      ${section('scpi', tr('REITs / SCPI', 'SCPI'), tr('REITs held', 'SCPI détenues'))}
      ${section('bond', tr('Bond funds', 'Fonds obligataires'), tr('Bonds held', 'Obligations détenues'))}
    </div>`;
    for (const d of box.querySelectorAll('.fund-sold')) d.addEventListener('toggle', (e) => { local.soldOpen = { ...local.soldOpen, [e.target.dataset.kind]: e.target.open }; });
  }

  const selectedFunds = () => (local.funds || []).filter((f) => f.keys.some((k) => local.selection.has(k))).length || local.selection.size;

  function renderPerformance() {
    if (!data()) return;
    const period = $('#perf-period');
    const PERIOD_EN = { all: 'Since inception', ytd: 'Year to date', '1y': '12 months', '3y': '3 years', '5y': '5 years' };
    period.innerHTML = Object.entries(PERIODS).map(([k, v]) => `<option value="${k}" ${k === local.period ? 'selected' : ''}>${esc(tr(PERIOD_EN[k] || v, v))}</option>`).join('');
    const ncol = local.bench ? 10 : 8;
    local.rowKeys = new Map();
    // Courbes de cours par ligne : construites une fois par rendu, partagées par toutes les lignes du tableau et la courbe.
    local.cache = new Map();
    mergeIndexQuotes(local.index, data().indexQuotes);
    local.perfMs = null;
    local.labels = null;
    for (const el of $$('input[name="perf-by"]')) el.checked = el.value === local.by;
    if (local.pricesFor !== state.person) loadPrices();

    const ms = perfMs();
    const table = $('#perf-table');
    const warnings = new Set();
    if (!ms.some((m) => m.label)) {
      $('#perf-selection').hidden = true;
      $('#perf-sold').hidden = true;
      table.innerHTML = `<tbody><tr><td class="muted">${esc(tr('No transaction linked to a line yet: add buys or an opening position in the Transactions tab.', 'Aucun mouvement rattaché à une ligne pour l’instant : ajoutez des achats ou une position de départ dans l’onglet Mouvements.'))}</td></tr></tbody>`;
      $('#perf-warnings').innerHTML = '';
      return;
    }
    const fundGroups = groupKeys({ positions: data().positions, movements: ms, by: 'fund' });
    renderSelection(fundGroups);
    // Indice : au choix pour les fonds actions ; toujours le Bitcoin pour les cryptos, celui de la poche pour les obligations.
    const selKeys = [...local.selection];
    const sel = local.by === 'selection' && selKeys.length > 0;
    const cryptoOnly = sel && selKeys.every(isCrypto);
    const scpiOnly = sel && selKeys.every(isScpi);
    const bondOnly = sel && selKeys.every(isBond);
    const keep = local.bench || Object.keys(BENCHMARKS)[0];
    const bondBench = bondOnly ? bondBenchOf(selKeys) : null;
    const bondNote = tr(
      `${benchLabel(BOND_BENCHMARKS['Court terme'].label)} (short-term) / ${benchLabel(BOND_BENCHMARKS['Long terme'].label)} (long-term)`,
      `${BOND_BENCHMARKS['Court terme'].label} (court terme) / ${BOND_BENCHMARKS['Long terme'].label} (long terme)`,
    );
    // SCPI seules : pas d'indice, le choix de l'indice des fonds actions est gardé pour plus tard.
    $('#perf-bench').innerHTML = scpiOnly
      ? `<option value="${local.bench}" selected>${tr('No index (REITs/SCPI)', 'Aucun indice (SCPI)')}</option>`
      : `<option value="" ${local.bench ? '' : 'selected'}>${tr('No index', 'Aucun indice')}</option>${cryptoOnly
      ? `<option value="${keep}" ${local.bench ? 'selected' : ''}>${CRYPTO_BENCHMARK.label}</option>`
      : bondOnly
        ? `<option value="${keep}" ${local.bench ? 'selected' : ''}>${esc(bondBench ? benchLabel(bondBench.label) : tr('Index of each sleeve (short / long term)', 'Indice de chaque poche (court / long terme)'))}</option>`
        : `<optgroup label="${tr('Equity funds', 'Fonds actions')}">${Object.entries(BENCHMARKS).map(([k, b]) => `<option value="${k}" ${k === local.bench ? 'selected' : ''}>${b.label}</option>`).join('')}</optgroup><optgroup label="${tr('Crypto', 'Cryptos')}"><option disabled>${CRYPTO_BENCHMARK.label} (${tr('always', 'toujours')})</option></optgroup><optgroup label="${tr('Bonds (by sleeve)', 'Obligations (selon la poche)')}"><option disabled>${esc(bondNote)}</option></optgroup>`}`;
    const labels = new Map(movements().filter((m) => m.label).map((m) => [positionKey(m), m.label]));
    // Lignes triées par classe (actions, cryptos, SCPI, obligations, puis le reste), puis par valeur.
    const groups = local.by === 'selection'
      ? (sel ? [{ name: `${tr('Selection', 'Sélection')} (${selectedFunds()} ${scpiOnly ? tr('REITs', 'SCPI') : tr('funds', 'fonds')})`, keys: selKeys }] : [])
      : orderGroups(groupKeys({ positions: data().positions, movements: ms, by: local.by === 'fund' ? 'support' : local.by }), data().positions, labels);
    // Deux tableaux : ce qui est encore en portefeuille, puis, en dessous, les lignes entièrement
    // vendues (masquées par défaut ; en sélection, les lignes cochées sont toujours montrées).
    const soldGroup = (g) => local.by !== 'selection' && currentValue(g.keys) <= 0.005;
    const foldSold = !local.showSold;
    // Compte ou poche qui mélange fonds actions et autres supports (fonds euros, monétaire…) :
    // une ligne « dont fonds actions » en dessous, comparable à l'indice.
    const rowOf = (g, isSold) => {
      const row = { ...perfRow(g.name, g.keys, '', isSold), keys: g.keys, assetClass: g.assetClass };
      // Même fonds dans plusieurs enveloppes : une ligne pour tout le suivi, puis le détail.
      if (row.r) for (const x of g.parts || []) row.html += perfRow(tr(`of which ${x.name}`, `dont ${x.name}`), [x.key], 'equity-sub', isSold, `${g.name} · ${x.name}`, true).html;
      const eq = local.by === 'envelope' || local.by === 'pocket' ? g.keys.filter(isEquity) : [];
      if (row.r && eq.length && eq.length < g.keys.length) row.html += perfRow(tr('of which equity funds', 'dont fonds actions'), eq, 'equity-sub', isSold, `${g.name} · ${tr('equity funds', 'fonds actions')}`).html;
      return row;
    };
    const held = groups.filter((g) => !soldGroup(g)).map((g) => rowOf(g, false)).filter((x) => x.r);
    const soldGroups = groups.filter(soldGroup);
    const sold = foldSold ? [] : soldGroups.map((g) => rowOf(g, true)).filter((x) => x.r);
    const rows = [...held, ...sold];
    for (const { r } of rows) for (const w of r?.warnings || []) warnings.add(w);
    // Par fonds : un intertitre par classe (Fonds actions, Cryptos, SCPI…).
    const CLASS_TITLES = { Actions: tr('Equity funds', 'Fonds actions'), Crypto: tr('Crypto', 'Cryptos'), SCPI: tr('REITs / SCPI', 'SCPI'), Obligations: tr('Bond funds', 'Fonds obligataires'), 'Fonds euros': tr('Euro funds', 'Fonds euros'), Immobilier: tr('Real estate', 'Immobilier'), Liquidités: tr('Cash', 'Liquidités'), Autre: tr('Other assets', 'Autres supports') };
    const bodyOf = (list) => {
      if (local.by !== 'fund') return list.map((x) => x.html).join('');
      let last = null;
      return list.map((x) => {
        const head = x.assetClass !== last ? `<tr class="perf-class-head"><th colspan="${ncol}" scope="rowgroup">${esc(CLASS_TITLES[x.assetClass] || x.assetClass)} <span class="muted small">(${list.filter((y) => y.assetClass === x.assetClass).length})</span></th></tr>` : '';
        last = x.assetClass;
        return head + x.html;
      }).join('');
    };
    const benchName = local.bench ? BENCHMARKS[local.bench].label : '';
    const benchHead = local.bench ? `<th class="num" title="${esc(tr(
      `Your gain minus the index’s with the same amounts on the same dates (positive: you beat it). Index: ${benchName} for equity funds, ${CRYPTO_BENCHMARK.label} for crypto, ${bondNote} for bonds.`,
      `Votre plus-value moins celle de l’indice avec les mêmes montants aux mêmes dates (positif : vous faites mieux). Indice : ${benchName} pour les fonds actions, ${CRYPTO_BENCHMARK.label} pour les cryptos, ${bondNote} pour les obligations.`,
    ))}">${tr('Vs index', 'Écart indice')}</th><th class="num" title="${esc(tr(
      `IRR the same money would have earned in the index (${benchName} for equity funds, ${CRYPTO_BENCHMARK.label} for crypto, ${bondNote} for bonds)`,
      `TRI qu’aurait eu le même argent placé dans l’indice (${benchName} pour les fonds actions, ${CRYPTO_BENCHMARK.label} pour les cryptos, ${bondNote} pour les obligations)`,
    ))}">${tr('Index IRR', 'TRI indice')}</th>` : '';
    const head = (first, isSold) => `<thead><tr><th>${first}</th>
      ${isSold ? `<th class="num" title="${esc(tr('Buys, fees included (opening value included)', 'Achats, frais compris (valeur de départ comprise)'))}">${tr('Invested', 'Investi')}</th><th class="num" title="${esc(tr('Sales and dividends', 'Ventes et dividendes'))}">${tr('Recovered', 'Récupéré')}</th>` : `<th class="num">${tr('Value', 'Valeur')}</th><th class="num" title="${esc(tr('Buys and deposits − sales, dividends, and withdrawals (opening value included)', 'Achats et versements − ventes, dividendes et retraits (valeur de départ comprise)'))}">${tr('Net invested', 'Investi net')}</th>`}
      <th class="num">${tr('Gain', 'Plus-value')}</th><th class="num" title="${esc(tr('Cumulative return of the assets over the period, whatever the amounts and dates of your purchases', 'Rendement cumulé des supports sur la période, quels que soient les montants et les dates de vos achats'))}">TWR</th><th class="num">${tr('TWR / yr', 'TWR / an')}</th>
      <th class="num" title="${esc(tr('Annual internal rate of return of your money', 'Taux de rendement interne annuel de votre argent'))}">${tr('IRR / yr', 'TRI / an')}</th>
      ${benchHead}<th>${tr('Since', 'Depuis')}</th></tr></thead>`;
    const firstCol = { fund: tr('Line', 'Ligne'), envelope: tr('Account', 'Compte'), pocket: tr('Sleeve', 'Poche'), selection: tr('Selection', 'Sélection') }[local.by];
    const allKeys = fundGroups.flatMap((g) => g.keys);
    const total = local.by === 'selection' ? null : perfRow(tr('All tracked lines', 'Ensemble des lignes suivies'), allKeys, 'total');
    for (const w of total?.r?.warnings || []) warnings.add(w);
    // Totaux par famille, dans le même ordre que les lignes : fonds actions et cryptos (avec un
    // indice : le total général mélange tout), SCPI et obligations (pour leur courbe d'un clic).
    const familyTotal = (keys, name, needBench) => (total && keys.length && keys.length < allKeys.length && (!needBench || local.bench) ? perfRow(name, keys, 'total') : null);
    const equityKeys = allKeys.filter(isEquity);
    const cryptoKeys = allKeys.filter(isCrypto);
    const scpiKeys = allKeys.filter(isScpi);
    const bondKeys = allKeys.filter(isBond);
    const familyTotals = [familyTotal(equityKeys, tr('Equity funds', 'Fonds actions'), true), familyTotal(cryptoKeys, tr('Crypto', 'Cryptos'), true), familyTotal(scpiKeys, tr('REITs / SCPI', 'SCPI'), false), familyTotal(bondKeys, tr('Bond funds', 'Fonds obligataires'), false)].filter(Boolean);
    const empty = local.by === 'selection' && !rows.length;
    table.innerHTML = `${head(firstCol, false)}
      <tbody>${empty ? `<tr><td colspan="${ncol}" class="muted">${tr('Tick at least one line.', 'Cochez au moins une ligne.')}</td></tr>` : held.length ? bodyOf(held) : `<tr><td colspan="${ncol}" class="muted">${tr('No line left in the portfolio.', 'Plus aucune ligne en portefeuille.')}</td></tr>`}</tbody>
      ${total ? `<tfoot>${familyTotals.map((x) => x.html).join('')}${total.html}</tfoot>` : ''}`;
    // Second tableau, sous le premier : lignes entièrement vendues, même tri.
    const soldWrap = $('#perf-sold');
    soldWrap.hidden = !soldGroups.length;
    if (soldGroups.length) {
      const soldTotal = sold.length > 1 ? perfRow(tr('Total fully sold', 'Total entièrement vendus'), sold.flatMap((x) => x.keys), 'total', true).html : '';
      soldWrap.innerHTML = `<div class="perf-sold-head"><h3>${tr('Fully sold', 'Entièrement vendus')} <span class="muted small">(${soldGroups.length})</span></h3>
        <button type="button" class="link-btn" data-perf-sold aria-expanded="${!foldSold}">${foldSold ? tr('Show', 'Afficher') : tr('Hide', 'Masquer')}</button></div>
        ${foldSold ? '' : `<div class="table-wrap"><table class="perf-table perf-sold-table">${head(firstCol, true)}<tbody>${bodyOf(sold)}</tbody>${soldTotal ? `<tfoot>${soldTotal}</tfoot>` : ''}</table></div>`}`;
    } else soldWrap.innerHTML = '';
    const untracked = data().positions.filter((p) => positionValue(p) > 0 && !ledgerFor(book(), p) && isLongTerm(p));
    const hints = [...warnings].map((w) => `<li>${esc(w)}</li>`);
    if (untracked.length) hints.push(`<li>${tr('No transactions (excluded from performance):', 'Sans mouvement (hors performance) :')} ${untracked.map((p) => esc(lineName(p))).join(', ')}.</li>`);
    if (local.bench && !scpiOnly && !bondOnly && !(local.index.get(benchmarkKey(local.bench)) || []).length) hints.push(`<li>${esc(tr(`${benchName} prices not loaded yet (fetched once a day): the gap will show on the next load.`, `Cours du ${benchName} pas encore chargés (récupérés une fois par jour) : l’écart s’affichera au prochain chargement.`))}</li>`);
    const bondLoading = local.bench && bondKeys.length && Object.values(BOND_BENCHMARKS).filter((b) => !(local.index.get(benchmarkKey(b.id)) || []).length);
    if (bondLoading?.length && local.prices) hints.push(`<li>${esc(tr(`${bondLoading.map((b) => benchLabel(b.label)).join(' and ')} index prices not loaded yet (fetched once a day).`, `Cours de l’indice ${bondLoading.map((b) => b.label).join(' et ')} pas encore chargés (récupérés une fois par jour).`))}</li>`);
    if (local.period !== 'all') hints.push(`<li>${esc(tr('Over a period, the starting value comes from stored prices (Yahoo or justETF daily history, closing prices and transaction prices, interpolated between two dates).', 'Sur une période, la valeur de départ vient des cours enregistrés (historique quotidien Yahoo ou justETF, cours de clôture et cours des mouvements, interpolés entre deux dates).'))}</li>`);
    renderChart({ rows, equityKeys, cryptoKeys, scpiKeys, bondKeys });
    $('#perf-warnings').innerHTML = hints.length ? `<div class="alert small"><ul>${hints.join('')}</ul></div>` : '';
  }

  // ---------------------------------------------------------------- courbe de comparaison

  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const dayLabel = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

  /**
   * Courbe sous le tableau : la ligne cliquée, sinon l'ensemble des fonds actions (ou la sélection).
   * Valeur des lignes, même argent placé dans l'indice, argent investi net.
   */
  function renderChart({ rows, equityKeys, cryptoKeys = [], scpiKeys = [], bondKeys = [] }) {
    const wrap = $('#perf-chart-wrap');
    let chosen = local.chart && local.rowKeys.has(local.chart.id) ? local.chart : null;
    if (!chosen) {
      // Par défaut : l'ensemble des fonds actions, sinon la sélection ou l'ensemble des lignes.
      // Fonds actions seulement : leur ensemble par défaut (ou la sélection si elle n'a que des actions).
      // En sélection, la courbe suit toujours la sélection (jamais l'ensemble des fonds actions à sa place).
      if (local.by === 'selection' && !rows[0]) {
        wrap.hidden = true;
        return;
      }
      const sel = local.by === 'selection' ? rows[0] : null;
      const def = sel ? { keys: sel.keys, name: tr('Selection', 'Sélection') } : equityKeys.length ? { keys: equityKeys, name: tr('Equity funds', 'Fonds actions') } : cryptoKeys.length ? { keys: cryptoKeys, name: tr('Crypto', 'Cryptos') } : scpiKeys.length ? { keys: scpiKeys, name: tr('REITs / SCPI', 'SCPI') } : bondKeys.length ? { keys: bondKeys, name: tr('Bond funds', 'Fonds obligataires') } : null;
      chosen = def ? { id: def.keys.join('\n'), ...def } : null;
    }
    if (!chosen) {
      wrap.hidden = true;
      return;
    }
    const chosenBench = benchOf(chosen.keys);
    const r = performance({ keys: chosen.keys, positions: data().positions, movements: perfMs(), prices: local.index, cache: local.cache, period: local.period, benchmark: chosenBench?.points || null, withCurve: true });
    if (!r?.curve || r.curve.length < 2) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    for (const row of $$('#tab-performance .perf-table tr[data-chart]')) row.classList.toggle('charted', row.dataset.chart === chosen.id);
    const benchName = chosenBench && r.bench ? chosenBench.label : null;
    $('#perf-chart-title').textContent = `${chosen.name}${benchName ? ` ${vsBench(benchName)}` : ''}`;
    // Périodes où rien n'était investi : retirées de l'axe des dates, montrées par une bande étroite.
    const axis = timeAxis(r.curve, r.gaps);
    const pts = r.curve.map((p) => ({ ...p, x: axis.xOf(p.date) }));
    // % fonds : rendement cumulé des fonds (TWR, sans l'effet des versements) face à celui de l'indice.
    // % argent : plus-value / sommes investies, pour vos fonds et le même argent dans l'indice.
    const unit = local.curveUnit === 'pct' && pts.every((p) => p.pct !== null) ? 'pct' : local.curveUnit === 'money' ? 'money' : 'eur';
    const asPct = unit !== 'eur';
    const yOf = unit === 'money' ? (p) => p.moneyPct : (p) => p.pct;
    const bOf = unit === 'money' ? (p) => p.benchMoneyPct : (p) => p.benchPct;
    for (const el of $$('input[name="perf-unit"]')) el.checked = el.value === unit;
    const ownColor = css('--perf-own');
    const other = css('--perf-bench');
    const grey = css('--text-3');
    const own = ownName(chosen.keys);
    const datasets = (asPct
      ? [
        { label: unit === 'money' ? tr(`Your money in ${ownLower(chosen.keys)}`, `Votre argent dans ${ownLower(chosen.keys)}`) : `${own} (${tr('cumulative return', 'rendement cumulé')})`, data: pts.map((p) => ({ x: p.x, y: yOf(p) })), borderColor: ownColor, backgroundColor: `${ownColor}1f`, fill: 'origin', borderWidth: 2.2 },
        ...(benchName ? [{ label: unit === 'money' ? `${tr('Same money', 'Même argent')} ${inBench(benchName)}` : benchLabel(benchName), data: pts.map((p) => ({ x: p.x, y: bOf(p) })), borderColor: other, borderWidth: 2 }] : []),
      ]
      : [
        { label: own, data: pts.map((p) => ({ x: p.x, y: p.value })), borderColor: ownColor, backgroundColor: `${ownColor}1f`, fill: 'origin', borderWidth: 2.2 },
        ...(benchName ? [{ label: `${tr('Same money', 'Même argent')} ${inBench(benchName)}`, data: pts.map((p) => ({ x: p.x, y: p.bench })), borderColor: other, borderWidth: 2 }] : []),
        { label: tr('Net invested', 'Investi net'), data: pts.map((p) => ({ x: p.x, y: p.net })), borderColor: grey, borderWidth: 1.5, borderDash: [3, 3], stepped: 'before' },
      ]).map((d) => ({ pointRadius: 0, pointHoverRadius: 3, tension: 0, ...d }));
    const gapPts = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString(locale(), { maximumFractionDigits: 1 })} pt${Math.abs(v) >= 2 ? 's' : ''}`;
    const readout = (i) => {
      const p = pts[i ?? pts.length - 1];
      if (p.gap) {
        const b = axis.breaks.find((k) => p.x >= k.x0 && p.x <= k.x1);
        $('#perf-readout').innerHTML = b ? `<b>${esc(dayLabel(b.from))} → ${esc(dayLabel(b.to))}</b> · ${tr('nothing invested', 'rien d’investi')}` : '';
        return;
      }
      if (asPct) {
        const y = yOf(p);
        const b = bOf(p);
        const gap = b === null || y === null ? null : y - b;
        const fmt = (v) => (v === null ? '—' : signedPct(v));
        $('#perf-readout').innerHTML = `<b>${esc(dayLabel(p.date))}</b> · ${unit === 'money' ? tr('your money', 'votre argent') : ownLower(chosen.keys)} <span class="${cls(y)}">${fmt(y)}</span>${b === null ? '' : ` · ${esc(benchLabel(benchName))} <span class="${cls(b)}">${fmt(b)}</span> · ${tr('gap', 'écart')} <span class="${cls(gap)}">${gap === null ? '—' : gapPts(gap)}</span>`}${unit === 'money' ? ` · ${tr('invested', 'investi')} ${euro(p.invested)}` : ''}`;
        return;
      }
      const gap = p.bench === null ? null : p.value - p.bench;
      $('#perf-readout').innerHTML = `<b>${esc(dayLabel(p.date))}</b> · ${ownLower(chosen.keys)} ${euro(p.value)}${p.bench === null ? '' : ` · ${esc(benchLabel(benchName))} ${euro(p.bench)} · ${tr('gap', 'écart')} <span class="${cls(gap)}">${signedEuro(gap)}</span>`} · ${tr('net invested', 'investi net')} ${euro(p.net)}`;
    };
    Chart.defaults.color = css('--text-3');
    Chart.defaults.borderColor = css('--grid');
    local.chartObj?.destroy();
    local.chartObj = new Chart($('#chart-perf'), {
      type: 'line',
      data: { datasets },
      plugins: [perfBreaks],
      options: {
        maintainAspectRatio: false,
        parsing: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        onHover: (_e, els) => readout(els[0]?.index),
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 2 } }, tooltip: { enabled: false }, perfBreaks: { breaks: axis.breaks, color: grey, text: css('--text-2'), background: css('--surface'), tr } },
        scales: {
          x: { type: 'linear', min: axis.min, max: axis.max, grid: { display: false }, ticks: { maxTicksLimit: 7, maxRotation: 0, callback: (v) => new Date(axis.dateAt(v)).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }) } },
          y: { ticks: { callback: (v) => (asPct ? `${v.toLocaleString(locale(), { maximumFractionDigits: 0 })} %` : maskText(`${(v / 1000).toLocaleString(locale(), { maximumFractionDigits: 1 })} k€`)) } },
        },
      },
    });
    $('#perf-chart-notes').innerHTML = curveNotes(r, axis, { tr, day: dayLabel, fmtPct: signedPct, fmtEuro: euro, hasBench: !!benchName }).map((x) => `<p class="muted small">${esc(maskText(x))}</p>`).join('');
    $('#chart-perf').onmouseleave = () => readout();
    readout();
  }

  // ---------------------------------------------------------------- journal

  const MV_FIELDS = {
    reprise: { quantity: 1, price: 1, amount: 1, priceLabel: tr('Avg. cost (€)', 'PRU (€)'), amountLabel: tr('Value on that day (€)', 'Valeur ce jour-là (€)'), line: true },
    achat: { quantity: 1, price: 1, fees: 1, sync: 1, line: true },
    vente: { quantity: 1, price: 1, fees: 1, sync: 1, line: true },
    dividende: { amount: 1, line: true },
    reinvesti: { quantity: 1, price: 1, sync: 1, line: true },
    impot: { amount: 1, line: true },
    versement: { amount: 1 },
    retrait: { amount: 1 },
    frais: { quantity: 1, amount: 1, sync: 1, line: true, amountLabel: tr('Fee amount (€)', 'Montant des frais (€)') },
  };

  /** Types de mouvement qui peuvent ouvrir une nouvelle ligne dans Positions. */
  const OPENS_LINE = ['reprise', 'achat', 'reinvesti'];

  /** Onglet Mouvements : formulaire et journal. */
  function renderMovements() {
    if (!data()) return;
    renderJournalForm();
    renderJournal();
  }

  // ---------------------------------------------------------------- quantités des positions

  /** Clés des lignes dont le journal compte des parts (achats, ventes, positions de départ en quantité…). */
  const quantityKeys = () => new Set(movements().filter((m) => m.label && num(m.quantity) > 0).map(positionKey));
  const round6 = (v) => Math.round(v * 1e6) / 1e6;

  /** La quantité de cette position découle du journal. */
  function tracksQuantity(p, keys = quantityKeys()) {
    return keys.has(positionKey(p));
  }

  /** Positions dont la quantité enregistrée diffère de celle du journal : [{ index, position, quantity }]. */
  function quantityMismatches() {
    const keys = quantityKeys();
    const b = book();
    const out = [];
    data().positions.forEach((p, index) => {
      if (!keys.has(positionKey(p))) return;
      const q = round6(Math.max(0, ledgerFor(b, p)?.quantity ?? 0));
      const cur = num(p.quantity);
      if (cur === null || Math.abs(cur - q) > Math.max(1e-6, Math.abs(q) * 1e-9)) out.push({ index, position: p, quantity: q });
    });
    return out;
  }

  /**
   * Aligne la quantité des positions sur le journal (toutes, ou celles des clés données) et crée la ligne
   * d'un support acheté pour la première fois. Renvoie true si les positions ont changé.
   */
  function alignQuantities(onlyKeys = null, newLine = null) {
    const b = book();
    let changed = false;
    for (const { position, quantity } of quantityMismatches()) {
      if (onlyKeys && !onlyKeys.has(positionKey(position))) continue;
      position.quantity = quantity;
      // Ligne préparée à l'avance sans cours (quantité 0, valeur 0) : le prix du dernier achat sert
      // en attendant le cours automatique, sinon la ligne vaudrait 0 € malgré ses parts.
      if (!(num(position.price) > 0) && quantity > 0) {
        const last = movements().filter((m) => positionKey(m) === positionKey(position) && marketPrice(m)).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
        if (last) position.price = round6(marketPrice(last));
      }
      changed = true;
    }
    if (newLine) {
      const key = positionKey(newLine);
      const line = b.get(key);
      if (line && line.quantity > 0 && !data().positions.some((p) => positionKey(p) === key)) {
        data().positions.push({
          envelope: newLine.envelope, label: newLine.label, isin: newLine.isin || null, assetClass: newLine.assetClass, pocket: '',
          scope: isValueClass(newLine.assetClass) ? 'securite' : 'invest', quantity: round6(line.quantity), price: num(newLine.price), value: null, goal: null,
        });
        changed = true;
      }
    }
    if (changed) {
      save('positions', 0);
      ctx.onPositionsChanged?.();
    }
    return changed;
  }

  /** Ouvre le formulaire de mouvement, prérempli avec une enveloppe ou une ligne de Positions. */
  function openMovement({ envelope = '', index = null } = {}) {
    renderMovements();
    $('#mv-line').value = index === null ? '' : String(index);
    if (index !== null) fillFromLine();
    else {
      for (const id of ['mv-label', 'mv-isin']) $(`#${id}`).value = '';
      $('#mv-envelope').value = envelope;
    }
    updateFormFields();
    $('#mv-form').scrollIntoView({ block: 'start', behavior: 'smooth' });
    $(index === null ? (envelope ? '#mv-label' : '#mv-envelope') : '#mv-quantity')?.focus({ preventScroll: true });
  }

  function renderJournalForm() {
    const form = $('#mv-form');
    const type = $('#mv-type');
    if (!type.options.length) {
      type.innerHTML = Object.keys(MOVEMENT_TYPES).map((k) => `<option value="${k}">${esc(labelMovementType(k))}</option>`).join('');
      type.value = 'achat';
      $('#mv-date').value = parisDate();
      $('#mv-class').innerHTML = ASSET_CLASSES.filter((c) => !isValueClass(c)).map((c) => `<option>${esc(c)}</option>`).join('');
    }
    const ps = data().positions;
    const current = $('#mv-line').value;
    $('#mv-line').innerHTML = `<option value="">— Nouveau support (saisie libre) —</option>${ps
      .map((p, i) => `<option value="${i}">${esc(lineName(p))}</option>`)
      .join('')}`;
    if (current && ps[current]) $('#mv-line').value = current;
    const envs = [...new Set([...ps.map((p) => p.envelope), ...movements().map((m) => m.envelope)].filter(Boolean))].sort();
    $('#mv-envelopes').innerHTML = envs.map((e) => `<option value="${esc(e)}">`).join('');
    const labels = [...new Set([...ps.map((p) => p.label), ...movements().map((m) => m.label)].filter(Boolean))].sort();
    $('#mv-labels').innerHTML = labels.map((e) => `<option value="${esc(e)}">`).join('');
    updateFormFields();
    form.dataset.ready = '1';
  }

  function updateFormFields() {
    const t = $('#mv-type').value;
    const f = MV_FIELDS[t] || {};
    for (const el of $$('[data-mv-field]')) el.hidden = !f[el.dataset.mvField];
    $('#mv-price-label').textContent = f.priceLabel || 'Prix unitaire (€)';
    $('#mv-amount-label').textContent = f.amountLabel || 'Montant (€)';
    $('#mv-label').placeholder = f.line ? '' : 'Facultatif : support sans cours (fonds euros…)';
    // Nouveau support (saisie libre) : sa classe, pour la ligne créée dans Positions.
    $('#mv-class-wrap').hidden = !(OPENS_LINE.includes(t) && $('#mv-line').value === '');
    $('#mv-help').textContent = labelMovementHelp(t, MOVEMENT_TYPES[t]?.help);
    updateSwapField();
  }

  const swappable = (m) => canSwap(m, { positions: data().positions, accounts: accounts() });
  const formMovement = () => ({ type: $('#mv-type').value, envelope: $('#mv-envelope').value.trim(), label: $('#mv-label').value.trim(), isin: $('#mv-isin').value.trim() });

  /** Case « échange » du formulaire : seulement pour la vente d'une crypto. */
  function updateSwapField() {
    const shown = swappable(formMovement());
    $('#mv-swap-wrap').hidden = !shown;
    $('#mv-swap-wrap').title = swapHelp();
    $('#mv-swap-label').textContent = tr('Swap to stablecoin or other crypto (not taxable)', 'Échange en stablecoin ou autre crypto (non imposable)');
    if (!shown) $('#mv-swap').checked = false;
  }

  function fillFromLine() {
    updateFormFields();
    const p = data().positions[$('#mv-line').value];
    if (!p) return;
    $('#mv-envelope').value = p.envelope || '';
    $('#mv-label').value = p.label || '';
    $('#mv-isin').value = p.isin || '';
    updateSwapField();
    const type = $('#mv-type').value;
    // SCPI : achat et loyer réinvesti au prix de souscription du jour, vente au prix de retrait.
    const buy = ['achat', 'reinvesti'].includes(type) ? buyPriceAt(state.priceChanges?.[positionKey(p)] || priceChanges(local.index, positionKey(p)), $('#mv-date').value || parisDate()) : null;
    if (!$('#mv-price').value && (buy || num(p.price)) && ['achat', 'vente', 'reinvesti'].includes(type)) $('#mv-price').value = buy || p.price;
  }

  function addMovement(e) {
    e.preventDefault();
    const type = $('#mv-type').value;
    const f = MV_FIELDS[type];
    const m = {
      date: $('#mv-date').value,
      type,
      envelope: $('#mv-envelope').value.trim(),
      label: $('#mv-label').value.trim() || null,
      isin: $('#mv-isin').value.trim().toUpperCase() || null,
      quantity: f.quantity ? num($('#mv-quantity').value) : null,
      price: f.price ? num($('#mv-price').value) : null,
      amount: f.amount ? num($('#mv-amount').value) : null,
      fees: f.fees ? num($('#mv-fees').value) : null,
      note: $('#mv-note').value.trim() || null,
    };
    if ($('#mv-swap').checked && swappable(m)) m.swap = true;
    const err = (msg) => {
      $('#mv-help').innerHTML = `<span class="neg">${esc(msg)}</span>`;
    };
    if (!m.date) return err(tr('Date missing.', 'Date manquante.'));
    if (!m.envelope) return err(tr('Account missing.', 'Enveloppe manquante.'));
    if (f.line && !m.label) return err(tr('Pick a line or type the asset name.', 'Choisissez une ligne ou saisissez le nom du support.'));
    if (f.quantity && !(m.quantity > 0)) return err(tr('A positive quantity is expected.', 'Quantité positive attendue.'));
    if (f.price && !(m.price > 0) && !(m.amount > 0) && !(type === 'reinvesti' && m.price === 0)) return err(type === 'reprise' ? tr('Average cost expected.', 'PRU attendu.') : tr('Unit price expected.', 'Prix unitaire attendu.'));
    if ((!f.quantity || type === 'frais') && !(m.amount > 0)) return err(tr('A positive amount is expected.', 'Montant positif attendu.'));
    const known = data().positions.some((p) => positionKey(p) === positionKey(m));
    movements().push(m);
    movements().sort((a, b) => a.date.localeCompare(b.date));
    save('movements', 0);
    // La quantité de la position découle du journal ; un premier achat crée la ligne dans Positions.
    const created = !known && OPENS_LINE.includes(type) && m.quantity > 0;
    alignQuantities(new Set([positionKey(m)]), created ? { ...m, assetClass: $('#mv-class').value || 'Actions' } : null);
    for (const id of ['mv-quantity', 'mv-price', 'mv-amount', 'mv-fees', 'mv-note']) $(`#${id}`).value = '';
    $('#mv-swap').checked = false;
    renderMovements();
    $('#mv-help').textContent = tr(
      `${labelMovement(m)} on ${frDate(m.date)} added${created ? ': new line created in Positions' : ''}.`,
      `${m.swap ? labelMovement(m) : MOVEMENT_TYPES[type].label} du ${frDate(m.date)} ajouté${created ? ' : nouvelle ligne créée dans Positions' : ''}.`,
    );
  }

  function renderJournal() {
    const ms = movements();
    const envs = [...new Set(ms.map((m) => m.envelope).filter(Boolean))].sort();
    if (local.filter && !envs.includes(local.filter)) local.filter = '';
    $('#mv-filter').innerHTML = `<option value="">${tr('All', 'Toutes')}</option>${envs.map((e) => `<option ${e === local.filter ? 'selected' : ''}>${esc(e)}</option>`).join('')}`;
    const shown = ms.map((m, i) => [m, i]).filter(([m]) => !local.filter || m.envelope === local.filter).reverse();
    $('#mv-count').textContent = ms.length ? `${ms.length}` : '';
    const starts = startingMovements(data().positions, ms);
    $('#mv-start').hidden = !starts.length;
    $('#mv-start').textContent = ms.length
      ? tr(`Add the ${starts.length} line${starts.length > 1 ? 's' : ''} without transactions`, `Ajouter les ${starts.length} ligne${starts.length > 1 ? 's' : ''} sans mouvement`)
      : tr('Start from current positions', 'Partir des positions actuelles');
    const reprises = ms.filter((m) => m.type === 'reprise' && m.quantity);
    $('#mv-start-info').innerHTML = reprises.length
      ? `<p class="muted small">${esc(tr('Opening positions: the average cost equals the price on the opening day until you correct it. Enter your broker’s average cost in the Price column (in bold): it drives the unrealized gain and the tax on brokerage, crypto, and REIT/SCPI accounts. Performance starts from the value on the opening day.', 'Positions de départ : le PRU vaut le cours du jour de départ tant que vous ne le corrigez pas. Saisissez le PRU de votre courtier dans la colonne Prix (en gras) : il sert à la plus-value latente et à l’impôt du compte-titres, de la crypto et des SCPI. La performance, elle, part de la valeur du jour de départ.'))}</p>`
      : '';
    const b = book();
    const links = swapLinks(ms, { positions: data().positions, accounts: accounts() });
    const typeOf = (m, i) => (links.has(i) ? (m.type === 'vente' ? tr('Crypto swap · sold', 'Échange crypto · vendu') : tr('Crypto swap · received', 'Échange crypto · reçu')) : labelMovement(m));
    $('#mv-table').innerHTML = `<thead><tr><th>Date</th><th>Type</th><th>${tr('Account', 'Enveloppe')}</th><th>${tr('Asset', 'Support')}</th><th class="num">${tr('Quantity', 'Quantité')}</th><th class="num">${tr('Price', 'Prix')}</th><th class="num">${tr('Amount', 'Montant')}</th><th class="num">${tr('Fees', 'Frais')}</th><th>Note</th><th></th></tr></thead>
      <tbody>${shown
        .map(([m, i]) => {
          const gross = num(m.amount) ?? (num(m.quantity) !== null && num(m.price) !== null ? m.quantity * m.price : null);
          return `<tr><td>${frDate(m.date)}</td><td>${esc(typeOf(m, i))}${swappable(m) ? `<label class="check mv-swap" title="${esc(swapHelp())}"><input type="checkbox" data-mv-swap="${i}" ${m.swap ? 'checked' : ''} aria-label="${esc(tr(`Swap, not taxable: ${m.label}, ${frDate(m.date)}`, `Échange non imposable : ${m.label}, ${frDate(m.date)}`))}"> ${tr('Swap, not taxable', 'Échange, non imposable')}</label>` : ''}</td><td>${esc(m.envelope || '')}</td><td class="mv-label">${links.has(i) ? swapTitle(ms, links.get(i), i, esc) : esc(m.label || '—')}</td>
          <td class="num">${num(m.quantity) === null ? '' : esc(Number(m.quantity).toLocaleString(locale(), { maximumFractionDigits: 8 }))}</td><td class="num">${m.type === 'reprise' && m.quantity ? `<input type="number" class="money pru-input" step="any" min="0" data-mv-pru="${i}" value="${m.price ?? ''}" aria-label="${esc(tr(`Average cost of ${m.label}`, `PRU de ${m.label}`))}" title="${esc(tr('Average cost per unit shown by your broker', 'PRU (prix de revient unitaire) affiché par votre courtier'))}">` : m.price !== null && m.price !== undefined ? unitPrice(m.price) : ''}</td><td class="num">${gross !== null ? euro(gross, 2) : ''}</td>
          <td class="num">${m.fees ? euro(m.fees, 2) : ''}</td><td class="small muted mv-note">${esc(maskText(m.note || ''))}</td>
          <td><button type="button" class="icon-btn" data-del-mv="${i}" aria-label="${esc(tr('Delete this transaction', 'Supprimer ce mouvement'))}">✕</button></td></tr>`;
        })
        .join('') || `<tr><td colspan="10" class="muted">${tr('No transactions.', 'Aucun mouvement.')}</td></tr>`}</tbody>`;
    return b;
  }

  // ---------------------------------------------------------------- fiscalité

  function renderFiscalite() {
    if (!data()) return;
    if (local.pricesFor !== state.person) loadPrices();
    const d = data();
    const list = accountList({ positions: d.positions, movements: movements(), accounts: accounts() });
    const allowance = Number(d.settings?.rente?.avAllowance) || 4600;
    const results = saleTaxes({ accounts: list, positions: d.positions, movements: movements(), prices: local.index || [], avAllowance: allowance });
    const totalValue = totals(d.positions).total;
    const s = saleTaxSummary(results, totalValue);
    const envSub = tr(`${s.knownCount} of ${s.totalCount} account${s.totalCount > 1 ? 's' : ''}`, `${s.knownCount} enveloppe${s.knownCount > 1 ? 's' : ''} sur ${s.totalCount}`);
    const ofWealth = tr('of net worth', 'du patrimoine');
    const kpis = [
      [tr('Estimated tax', 'Impôt estimé'), euro(s.totalTax), s.taxPct !== null ? `${pct(s.taxPct)} ${ofWealth} · ${envSub}` : envSub],
      [tr('Net after tax', 'Net après impôt'), euro(s.netAfterTax), tr(`out of ${euro(totalValue)} net worth`, `sur ${euro(totalValue)} de patrimoine`)],
      [tr('Taxable gains', 'Plus-values imposables'), euro(s.totalGain), s.gainPct !== null ? `${pct(s.gainPct)} ${ofWealth}` : ''],
      [tr('Gain from waiting', 'Gain à attendre'), euro(s.totalWait), s.totalWait ? tr('by waiting until the tax advantage is acquired', 'en attendant que l’avantage fiscal soit acquis') : tr('No pending tax advantage', 'Aucun avantage fiscal en attente')],
    ];
    $('#sale-tax-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub" title="${esc(s)}">${esc(s)}</div></div>`).join('');

    $('#sale-tax-table').innerHTML = `<thead><tr><th>${tr('Account', 'Enveloppe')}</th><th class="num">${tr('Value', 'Valeur')}</th><th class="num">${tr('Basis', 'Base')}</th><th class="num">${tr('Gain', 'Plus-value')}</th><th class="num">${tr('Estimated tax', 'Impôt estimé')}</th><th class="num">Net</th><th>${tr('Tax advantage', 'Avantage fiscal')}</th><th class="num">${tr('Gain from waiting', 'Gain à attendre')}</th></tr></thead>
      <tbody>${results
        .filter((r) => r.value > 0 || r.basis)
        .map((r) => {
          const basisNote = { versements: tr('net deposits', 'versements nets'), pru: Math.abs(r.deferred) >= 0.5 ? tr('avg. cost, swaps carried forward', 'PRU, échanges reportés') : tr('avg. cost', 'PRU'), capital: 'capital' }[r.basisSource] || '';
          let advantage = '—';
          if (r.unlockDate) advantage = r.unlocked === false || r.kind === 'SCPI' ? `<span class="warn-text">${tr('from', 'à partir du')} ${frDate(r.unlockDate)}</span>` : `${tr('acquired since', 'acquis depuis le')} ${frDate(r.unlockDate)}`;
          else if (r.missing.includes('date d’ouverture')) advantage = `<span class="muted">${tr('opening date?', 'date d’ouverture ?')}</span>`;
          const missing = r.missing.length ? `<div class="small muted">${tr('Missing:', 'Manque :')} ${r.missing.map(esc).join(', ')}</div>` : '';
          const warn = r.warning ? `<tr class="tax-warning"><td colspan="8"><div class="alert small">${esc(maskText(r.warning))}</div></td></tr>` : '';
          return `<tr><td class="w-m"><strong>${esc(r.name)}</strong><div class="small muted">${esc(labelAccountKind(r.kind))}</div></td>
            <td class="num">${euro(r.value)}</td>
            <td class="num">${r.basis === null ? '—' : euro(r.basis)}<div class="small muted">${basisNote}</div></td>
            <td class="num ${cls(r.gain)}">${r.gain === null ? '—' : signedEuro(r.gain)}</td>
            <td class="num">${r.tax === null ? '—' : euro(r.tax)}${r.rate ? `<div class="small muted">${pct(r.rate)} ${tr('of value', 'de la valeur')}</div>` : ''}${missing}</td>
            <td class="num">${r.net === null ? '—' : euro(r.net)}</td>
            <td>${advantage}</td>
            <td class="num ${r.waitSaving > 0 ? 'pos' : ''}">${r.waitSaving > 0 ? euro(r.waitSaving) : '—'}</td></tr>${warn}`;
        })
        .join('')}</tbody>`;
    const notes = [...new Set(results.flatMap((r) => r.notes.map((n) => `${r.name} : ${n}`)))];
    $('#sale-tax-notes').innerHTML = notes.length ? `<details class="small muted"><summary>${tr('Assumptions and limits', 'Hypothèses et limites')} (${notes.length})</summary><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : '';

    const customLogos = local.customLogos || [];
    const logoOptions = (selected) => {
      const builtIn = INSTITUTION_LIST.map((b) => `<option value="${esc(b.id)}"${selected === b.id ? ' selected' : ''}>${esc(b.label)}</option>`).join('');
      const uploaded = customLogos.map((c) => `<option value="${esc(c.id)}"${selected === c.id ? ' selected' : ''}>★ ${esc(c.label)}</option>`).join('');
      return `<option value="">${esc(t('customLogoNone'))}</option>${uploaded ? `<optgroup label="${esc(tr('Custom logos', 'Logos personnalisés'))}">${uploaded}</optgroup>` : ''}<optgroup label="${esc(tr('Built-in institutions', 'Établissements intégrés'))}">${builtIn}</optgroup>`;
    };
    $('#accounts-table').innerHTML = `<thead><tr><th>${esc(tr('Account', 'Enveloppe'))}</th><th>${esc(tr('Wrapper', 'Type'))}</th><th>${esc(t('brokerLabel'))}</th><th>${esc(t('customLogoLabel'))}</th><th>${esc(tr('Opened', 'Date d’ouverture'))}</th><th class="num">${esc(tr('Prior contributions (€)', 'Versements avant journal (€)'))}</th><th class="num">${esc(tr('Mgmt fee (%/yr)', 'Frais de gestion (%/an)'))}</th><th>${esc(tr('Performance', 'Performance'))}</th></tr></thead>
      <tbody>${list
        .map((a, i) => `<tr><td class="w-m"><span class="with-logo">${logoHtml(envelopeLogo(a.name, list), a.name)}${esc(a.name)}</span></td>
          <td><select data-account="${i}" data-field="kind" aria-label="${esc(a.name)}">${Object.entries(ACCOUNT_KINDS).map(([k]) => `<option value="${k}" ${k === a.kind ? 'selected' : ''}>${esc(labelAccountKind(k))}</option>`).join('')}</select></td>
          <td><input type="text" data-account="${i}" data-field="broker" value="${esc(a.broker || '')}" placeholder="${esc(t('brokerPlaceholder'))}" list="broker-suggestions" style="min-width:120px"></td>
          <td><select data-account="${i}" data-field="logo" aria-label="Logo">${logoOptions(a.logo || '')}</select></td>
          <td><input type="date" data-account="${i}" data-field="opened" value="${a.opened || ''}" aria-label="${esc(a.name)}"></td>
          <td class="num">${['PEA', 'PEA-PME', 'AV', 'PEE', 'PER'].includes(a.kind) ? `<input type="number" class="money" step="any" min="0" data-account="${i}" data-field="contributions" value="${a.contributions ?? ''}">` : `<span class="muted small">${esc(tr('Position cost basis', 'PRU des lignes'))}</span>`}</td>
          <td class="num">${FEE_KINDS.includes(a.kind) ? `<input type="number" class="money" step="0.01" min="0" max="10" data-account="${i}" data-field="fee" value="${a.fee ?? ''}"> <select data-account="${i}" data-field="feePeriod">${Object.entries(FEE_PERIODS).map(([k, v]) => `<option value="${k}" ${k === (a.feePeriod || 'mois') ? 'selected' : ''}>${v}</option>`).join('')}</select>` : '<span class="muted small">—</span>'}</td>
          <td><label class="check small"><input type="checkbox" data-account="${i}" data-field="perfHeldOnly" ${a.perfHeldOnly ? 'checked' : ''}> ${esc(tr('Held assets only', 'Supports actuels seulement'))}</label></td></tr>`)
        .join('')}</tbody>` + `<datalist id="broker-suggestions">${INSTITUTION_LIST.map((b) => `<option value="${esc(b.label)}">`).join('')}</datalist>`;
    local.accountList = list;
    if (!local.customLogosLoaded) {
      local.customLogosLoaded = true;
      api('/api/logos/custom').then((r) => {
        local.customLogos = r.logos || [];
        if (state.tab === 'fiscalite') renderFiscalite();
      }).catch(() => {});
    }
  }

  function updateAccount(el) {
    const list = local.accountList || [];
    const a = list[el.dataset.account];
    if (!a) return;
    const f = el.dataset.field;
    a[f] = f === 'perfHeldOnly' ? el.checked : f === 'contributions' || f === 'fee' ? num(el.value) : el.value || null;
    a.saved = true;
    data().accounts = list.filter((x) => x.saved).map(({ name, kind, opened, contributions, fee, feePeriod, perfHeldOnly, broker, logo }) => ({ name, kind, opened, contributions, fee, feePeriod, perfHeldOnly, broker: broker || null, logo: logo || null }));
    save('accounts', f === 'kind' || f === 'logo' ? 0 : 700);
  }

  // ---------------------------------------------------------------- événements

  document.addEventListener('click', (e) => {
    const pick = e.target.closest?.('#perf-selection [data-perf-pick]');
    if (pick) {
      // Fonds détenus aujourd'hui, toutes leurs enveloppes (y compris celles où ils ont été vendus).
      local.selectionTouched = true;
      const kind = pick.dataset.perfPick;
      local.selection = new Set(kind === 'none' ? [] : (local.funds || []).filter((f) => f.held && f.kind === kind).flatMap((f) => f.keys));
      return renderPerformance();
    }
    if (e.target.closest?.('#perf-sold [data-perf-sold]')) {
      local.showSold = !local.showSold;
      writeFlag('patrimoine-perf-sold', local.showSold);
      return renderPerformance();
    }
    const rowEl = e.target.closest?.('#tab-performance .perf-table tr[data-chart]');
    if (!rowEl || !local.rowKeys.has(rowEl.dataset.chart)) return;
    const row = local.rowKeys.get(rowEl.dataset.chart);
    if (!isChartable(row.keys)) return; // courbe : fonds actions, cryptos, SCPI ou obligations (une seule famille)
    local.chart = { id: rowEl.dataset.chart, keys: row.keys, name: row.name };
    renderPerformance();
    $('#perf-chart-wrap').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.name === 'perf-by') {
      local.by = el.value;
      return renderPerformance();
    }
    if (el.id === 'perf-bench') {
      local.bench = el.value;
      try {
        localStorage.setItem('patrimoine-perf-bench', el.value);
      } catch {
        // Préférence non retenue (navigation privée) : sans conséquence.
      }
      return renderPerformance();
    }
    if (el.name === 'perf-unit') {
      local.curveUnit = el.value;
      try {
        localStorage.setItem('patrimoine-perf-unit', el.value);
      } catch {
        // Préférence non retenue (navigation privée) : sans conséquence.
      }
      return renderPerformance();
    }
    if (el.id === 'perf-period') {
      local.period = el.value;
      return renderPerformance();
    }
    if (el.matches('[data-perf-fund]')) {
      local.selectionTouched = true;
      const f = (local.funds || []).find((x) => x.id === el.dataset.perfFund);
      // Familles exclusives : une crypto cochée décoche les fonds actions et les SCPI, etc.
      if (f && el.checked) for (const o of local.funds) if (o.kind !== f.kind) for (const k of o.keys) local.selection.delete(k);
      for (const k of f?.keys || []) {
        if (el.checked) local.selection.add(k);
        else local.selection.delete(k);
      }
      return renderPerformance();
    }
    if (el.id === 'mv-type') return updateFormFields();
    if (el.id === 'mv-line') return fillFromLine();
    if (el.id === 'mv-envelope' || el.id === 'mv-label') return updateSwapField();
    if (el.matches('[data-mv-swap]')) {
      const i = el.dataset.mvSwap;
      const m = movements()[i];
      if (!m) return;
      if (el.checked) m.swap = true;
      else delete m.swap;
      save('movements', 0);
      renderJournal();
      return $(`[data-mv-swap="${i}"]`)?.focus({ preventScroll: true });
    }
    if (el.id === 'mv-filter') {
      local.filter = el.value;
      return renderJournal();
    }
    if (el.matches('[data-account]')) {
      updateAccount(el);
      return renderFiscalite();
    }
    if (el.id === 'upload-custom-logo') {
      const f = el.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const status = $('#custom-logo-status');
        try {
          const baseName = f.name.replace(/\.[^.]+$/, '');
          const r = await api('/api/logos/custom', { op: 'upload', name: baseName, dataUrl: reader.result });
          local.customLogos = r.logos || [];
          if (status) status.innerHTML = `<span class="pos">${esc(t('customLogoUploaded', { name: r.logo.label }))}</span>`;
          renderFiscalite();
        } catch (err) {
          if (status) status.innerHTML = `<span class="neg">${esc(err.message)}</span>`;
        } finally {
          el.value = '';
        }
      };
      reader.readAsDataURL(f);
    }
  });
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.matches('[data-mv-pru]')) {
      const m = movements()[el.dataset.mvPru];
      const v = num(el.value);
      if (m && v > 0) {
        m.price = v;
        save('movements', 800);
      }
      return;
    }
    if (el.matches('[data-account][data-field="contributions"], [data-account][data-field="fee"], [data-account][data-field="broker"]')) updateAccount(el);
  });
  document.addEventListener('submit', (e) => {
    if (e.target.id === 'mv-form') addMovement(e);
  });
  document.addEventListener('click', async (e) => {
    if (e.target.closest('#mv-start')) {
      const starts = startingMovements(data().positions, movements());
      if (!starts.length || !(await askConfirm({ title: tr(`Create ${starts.length} opening position(s)?`, `Créer ${starts.length} position${starts.length > 1 ? 's' : ''} de départ ?`), message: tr('Dated today at current market prices. You can adjust cost basis afterwards.', 'Datées d’aujourd’hui, au cours du jour. Vous pourrez ensuite corriger le PRU de chaque ligne.'), confirmLabel: t('create') }))) return;
      movements().push(...starts);
      movements().sort((a, b) => a.date.localeCompare(b.date));
      save('movements', 0);
      return renderMovements();
    }
    const el = e.target.closest('[data-del-mv]');
    if (!el) return;
    const m = movements()[el.dataset.delMv];
    if (!m || !(await confirmDelete(`${labelMovement(m)} (${frDate(m.date)})`, tr('Position quantity will be recalculated from the ledger.', 'La quantité de la position est recalculée d’après le journal.')))) return;
    const p = data().positions.find((x) => positionKey(x) === positionKey(m));
    const wasTracked = p && tracksQuantity(p);
    movements().splice(Number(el.dataset.delMv), 1);
    save('movements', 0);
    if (wasTracked) {
      if (tracksQuantity(p)) alignQuantities(new Set([positionKey(m)]));
      else if (num(m.quantity) > 0) {
        p.quantity = 0;
        save('positions', 0);
        ctx.onPositionsChanged?.();
      }
    }
    renderMovements();
  });

  return {
    renderPerformance,
    renderMovements,
    renderFiscalite,
    book,
    tracksQuantity,
    quantityMismatches,
    alignQuantities,
    openMovement,
    loadPrices,
    positionGain(p, b = book()) {
      const line = ledgerFor(b, p);
      if (!line) return null;
      const cost = costBasis(line, p);
      return { pru: line.pru, cost, gain: cost === null ? null : positionValue(p) - cost };
    },
    /** Returns { pct, gain } for a single position over period ('1d'|'1w'|'1m'|'ytd'|'1y'|'3y'|'all') when historical prices exist. */
    positionPeriodReturn(p, period) {
      if (period === 'all') {
        const g = this.positionGain(p);
        if (!g || !(g.cost > 0)) return null;
        return { pct: (g.gain / g.cost) * 100, gain: g.gain };
      }
      return this.periodReturn([p], period);
    },
    /** Same { pct, gain } for a group of positions over a period; positions without a known return are left out. */
    periodReturn(list, period) {
      if (!local.prices?.length) return null;
      const todayIso = parisDate();
      const from = gainStart(period, todayIso);
      if (!from && period !== '1d') return null;
      const of = (keys) => {
        const args = { keys, positions: data().positions, movements: perfMs(), prices: local.index, cache: local.cache, asOf: todayIso };
        const res = period === '1d' ? sessionPerformance({ ...args, day: state.today }) : performance({ ...args, from });
        return res && Number.isFinite(res.twr) ? { pct: res.twr, gain: res.gain } : null;
      };
      try {
        const keys = [...new Set(list.map(positionKey))];
        if (keys.length === 1) return of(keys);
        const known = keys.filter((k) => of([k]));
        return known.length ? of(known) : null;
      } catch {
        return null;
      }
    },
    invalidatePrices() {
      local.prices = null;
      local.pricesFor = null;
    },
    reset() {
      local.prices = null;
      local.index = new Map();
      local.pricesFor = null;
      local.selection.clear();
      local.selectionTouched = false;
      local.filter = '';
    },
  };
}
