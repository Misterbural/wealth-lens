// Onglets « Performance » (journal des mouvements, PRU, TWR et TRI) et
// « Fiscalité » (impôt estimé en cas de vente, enveloppe par enveloppe) de la
// page /patrimoine. Les calculs sont dans src/patrimoine-ledger.js.
import {
  ACCOUNT_KINDS, accountList, benchAu, benchDans, BENCHMARKS, benchmarkKey, BOND_BENCHMARKS, bondSleeveOfKey, CRYPTO_BENCHMARK, isBondKey, isCryptoKey, orderGroups, isScpiKey, isEquityKey, buyPriceAt, priceChanges, costBasis, FEE_KINDS, FEE_PERIODS, frDate, groupKeys, ledger, perfMovements, priceIndex, ledgerFor, marketPrice, MOVEMENT_TYPES, PERIODS, performance, positionKey, saleTax, saleTaxSummary, startingMovements,
} from '/patrimoine-ledger.js';
import { ASSET_CLASSES, isValueClass, isLongTerm, parisDate, positionValue, totals } from '/patrimoine-model.js';
import { envelopeLogo, INSTITUTION_LIST, logoHtml } from '/brand-logos.js';
import { labelAccountKind, t, tr } from '/i18n-client.js';
import { askConfirm, confirmDelete } from '/confirm-dialog.js';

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
  const { state, api, save, esc, euro, pct, signedPct, signedEuro, maskText } = ctx;
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const local = { prices: null, index: new Map(), cache: new Map(), pricesFor: null, by: 'fund', period: 'all', selection: new Set(), filter: '', loading: false, bench: readBench(), showSold: readFlag('patrimoine-perf-sold', false), curveUnit: readUnit(), rowKeys: new Map(), chart: null, chartObj: null };
  const num = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const perfPct = (v) => (v === null || v === undefined ? '—' : signedPct(v));
  const lineName = (p) => `${p.label}${p.envelope ? ` · ${p.envelope}` : ''}`;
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
  }

  async function loadPrices() {
    const person = state.person;
    if (local.pricesFor === person && local.prices) return;
    setPrices([]);
    local.pricesFor = person;
    const base = `/api/patrimoine/${encodeURIComponent(person)}`;
    try {
      setPrices((await api(`${base}/prices`)).prices || []);
      if (state.tab === 'performance') renderPerformance();
      // Complète l'historique (Yahoo, une fois par jour) puis recalcule.
      if (movements().length) {
        const r = await api(`${base}/price-history`, {});
        if (r.added && state.person === person) {
          setPrices((await api(`${base}/prices`)).prices || []);
          if (state.tab === 'performance') renderPerformance();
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
  const ownName = (keys) => (keys.length && keys.every(isScpi) ? 'Vos SCPI' : keys.length && keys.every(isBond) ? 'Vos obligations' : 'Vos fonds');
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

  function benchCells(r, bench) {
    if (!local.bench) return '';
    const b = bench ? r.bench : null;
    if (!b) return `<td class="num muted" title="${bench ? `Cours du ${bench.label} pas encore chargés` : 'Comparaison réservée aux fonds actions, aux cryptos et aux fonds obligataires d’une même poche (pas d’indice pour les SCPI)'}">—</td><td class="num muted">—</td>`;
    const label = bench.label;
    const title = `Mêmes montants aux mêmes dates ${benchDans(label)} : plus-value ${signedEuro(b.gain)}, ${r.endValue > 0.005 ? `valeur ${euro(b.endValue)}` : `reste ${euro(b.endValue)}`}, indice ${perfPct(b.twr)} sur la période`;
    const bIrr = r.irrShort ? '<td class="num muted" title="Durée de détention inférieure à 90 jours : annualisation non significative">n/s</td>' : `<td class="num ${cls(b.irr)}">${perfPct(b.irr)}</td>`;
    return `<td class="num ${cls(b.diff)}" title="${esc(title)}">${signedEuro(b.diff)}</td>${bIrr}`;
  }

  function perfRow(name, keys, extraCls = '', sold = false, chartName = name) {
    const bench = benchOf(keys);
    const chartable = isChartable(keys);
    const chartId = keys.join('\n');
    local.rowKeys.set(chartId, { name: chartName, keys });
    const r = performance({ keys, positions: data().positions, movements: perfMs(), prices: local.index, cache: local.cache, period: local.period, benchmark: bench?.points || null });
    if (!r) return { html: '', r };
    const net = r.invested - r.withdrawn + r.startValue;
    return {
      r,
      html: `<tr class="${extraCls}${local.chart?.id === chartId ? ' charted' : ''}"${chartable ? ` data-chart="${esc(chartId)}"` : ''}>
        <td class="w-l">${esc(name)}</td>
        ${sold
    ? `<td class="num">${euro(r.invested + r.startValue)}</td><td class="num">${euro(r.withdrawn)}</td>`
    : `<td class="num">${euro(r.endValue)}</td><td class="num">${euro(net)}</td>`}
        <td class="num ${cls(r.gain)}">${signedEuro(r.gain)}</td>
        <td class="num ${cls(r.twr)}">${perfPct(r.twr)}</td>
        <td class="num ${cls(r.twrYearly)}">${perfPct(r.twrYearly)}</td>
        ${r.irrShort ? '<td class="num muted" title="Durée de détention inférieure à 90 jours : annualisation non significative">n/s</td>' : `<td class="num ${cls(r.irr)}">${perfPct(r.irr)}</td>`}
        ${benchCells(r, bench)}
        <td class="muted small">${frDate(r.start)}</td>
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
        <span><strong>${title}</strong> <span class="muted small">${n ? `${n} sélectionné${n > 1 ? 's' : ''}` : 'aucun sélectionné'}</span></span>
        <span class="fund-picker-actions"><button type="button" class="pill-btn" data-perf-pick="${kind}">${heldLabel}</button></span>
      </div>
      ${held.length ? `<div class="fund-chips">${held.map(chip).join('')}</div>` : ''}
      ${sold.length ? `<details class="fund-sold" data-kind="${kind}"${soldOn || local.soldOpen?.[kind] ? ' open' : ''}><summary class="small muted">Vendus (${sold.length})${soldOn ? ` · ${soldOn} sélectionné${soldOn > 1 ? 's' : ''}` : ''}</summary><div class="fund-chips">${sold.map(chip).join('')}</div></details>` : ''}
      </div>`;
    };
    const any = funds.some(on);
    box.innerHTML = `<div class="fund-picker">
      <p class="muted small fund-picker-note">Une case par fonds, toutes enveloppes confondues. Fonds actions, cryptos, SCPI et obligations ne se mélangent pas : chacun a son indice (${esc(local.bench ? BENCHMARKS[local.bench].label : 'aucun indice choisi')} / ${CRYPTO_BENCHMARK.label} / aucun pour les SCPI, loyers réinvestis comptés comme un gain / ${esc(BOND_BENCHMARKS['Court terme'].label)} ou ${esc(BOND_BENCHMARKS['Long terme'].label)} selon la poche des obligations).
        <button type="button" class="pill-btn" data-perf-pick="none" ${any ? '' : 'disabled'}>Tout décocher</button></p>
      ${section('equity', 'Fonds actions', 'Fonds détenus')}
      ${section('crypto', 'Cryptos', 'Cryptos détenues')}
      ${section('scpi', 'SCPI', 'SCPI détenues')}
      ${section('bond', 'Fonds obligataires', 'Obligations détenues')}
    </div>`;
    for (const d of box.querySelectorAll('.fund-sold')) d.addEventListener('toggle', (e) => { local.soldOpen = { ...local.soldOpen, [e.target.dataset.kind]: e.target.open }; });
  }

  const selectedFunds = () => (local.funds || []).filter((f) => f.keys.some((k) => local.selection.has(k))).length || local.selection.size;

  function renderPerformance() {
    if (!data()) return;
    const period = $('#perf-period');
    period.innerHTML = Object.entries(PERIODS).map(([k, v]) => `<option value="${k}" ${k === local.period ? 'selected' : ''}>${v}</option>`).join('');
    const ncol = local.bench ? 10 : 8;
    local.rowKeys = new Map();
    // Courbes de cours par ligne : construites une fois par rendu, partagées par toutes les lignes du tableau et la courbe.
    local.cache = new Map();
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
      table.innerHTML = '<tbody><tr><td class="muted">Aucun mouvement rattaché à une ligne pour l’instant : ajoutez des achats ou une position de départ dans l’onglet Mouvements.</td></tr></tbody>';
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
    const bondNote = `${BOND_BENCHMARKS['Court terme'].label} (court terme) / ${BOND_BENCHMARKS['Long terme'].label} (long terme)`;
    // SCPI seules : pas d'indice, le choix de l'indice des fonds actions est gardé pour plus tard.
    $('#perf-bench').innerHTML = scpiOnly
      ? `<option value="${local.bench}" selected>Aucun indice (SCPI)</option>`
      : `<option value="" ${local.bench ? '' : 'selected'}>Aucun indice</option>${cryptoOnly
      ? `<option value="${keep}" ${local.bench ? 'selected' : ''}>${CRYPTO_BENCHMARK.label}</option>`
      : bondOnly
        ? `<option value="${keep}" ${local.bench ? 'selected' : ''}>${esc(bondBench ? bondBench.label : 'Indice de chaque poche (court / long terme)')}</option>`
        : `<optgroup label="Fonds actions">${Object.entries(BENCHMARKS).map(([k, b]) => `<option value="${k}" ${k === local.bench ? 'selected' : ''}>${b.label}</option>`).join('')}</optgroup><optgroup label="Cryptos"><option disabled>${CRYPTO_BENCHMARK.label} (toujours)</option></optgroup><optgroup label="Obligations (selon la poche)"><option disabled>${esc(bondNote)}</option></optgroup>`}`;
    const labels = new Map(movements().filter((m) => m.label).map((m) => [positionKey(m), m.label]));
    // Lignes triées par classe (actions, cryptos, SCPI, obligations, puis le reste), puis par valeur.
    const groups = local.by === 'selection'
      ? (sel ? [{ name: `Sélection (${selectedFunds()} ${scpiOnly ? 'SCPI' : 'fonds'})`, keys: selKeys }] : [])
      : orderGroups(groupKeys({ positions: data().positions, movements: ms, by: local.by }), data().positions, labels);
    // Deux tableaux : ce qui est encore en portefeuille, puis, en dessous, les lignes entièrement
    // vendues (masquées par défaut ; en sélection, les lignes cochées sont toujours montrées).
    const soldGroup = (g) => local.by !== 'selection' && currentValue(g.keys) <= 0.005;
    const foldSold = !local.showSold;
    // Compte ou poche qui mélange fonds actions et autres supports (fonds euros, monétaire…) :
    // une ligne « dont fonds actions » en dessous, comparable à l'indice.
    const rowOf = (g, isSold) => {
      const row = { ...perfRow(g.name, g.keys, '', isSold), keys: g.keys, assetClass: g.assetClass };
      const eq = local.by === 'envelope' || local.by === 'pocket' ? g.keys.filter(isEquity) : [];
      if (row.r && eq.length && eq.length < g.keys.length) row.html += perfRow('dont fonds actions', eq, 'equity-sub', isSold, `${g.name} · fonds actions`).html;
      return row;
    };
    const held = groups.filter((g) => !soldGroup(g)).map((g) => rowOf(g, false)).filter((x) => x.r);
    const soldGroups = groups.filter(soldGroup);
    const sold = foldSold ? [] : soldGroups.map((g) => rowOf(g, true)).filter((x) => x.r);
    const rows = [...held, ...sold];
    for (const { r } of rows) for (const w of r?.warnings || []) warnings.add(w);
    // Par fonds : un intertitre par classe (Fonds actions, Cryptos, SCPI…).
    const CLASS_TITLES = { Actions: 'Fonds actions', Crypto: 'Cryptos', SCPI: 'SCPI', Obligations: 'Fonds obligataires', 'Fonds euros': 'Fonds euros', Immobilier: 'Immobilier', Liquidités: 'Liquidités', Autre: 'Autres supports' };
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
    const benchHead = local.bench ? `<th class="num" title="Votre plus-value moins celle de l’indice avec les mêmes montants aux mêmes dates (positif : vous faites mieux). Indice : ${esc(benchName)} pour les fonds actions, ${CRYPTO_BENCHMARK.label} pour les cryptos, ${esc(bondNote)} pour les obligations.">Écart indice</th><th class="num" title="TRI qu’aurait eu le même argent placé dans l’indice (${esc(benchName)} pour les fonds actions, ${CRYPTO_BENCHMARK.label} pour les cryptos, ${esc(bondNote)} pour les obligations)">TRI indice</th>` : '';
    const head = (first, isSold) => `<thead><tr><th>${first}</th>
      ${isSold ? '<th class="num" title="Achats, frais compris (valeur de départ comprise)">Investi</th><th class="num" title="Ventes et dividendes">Récupéré</th>' : '<th class="num">Valeur</th><th class="num" title="Achats et versements − ventes, dividendes et retraits (valeur de départ comprise)">Investi net</th>'}
      <th class="num">Plus-value</th><th class="num" title="Rendement cumulé des supports sur la période">TWR</th><th class="num">TWR / an</th>
      <th class="num" title="Taux de rendement interne annuel de votre argent">TRI / an</th>
      ${benchHead}<th>Depuis</th></tr></thead>`;
    const firstCol = { fund: 'Ligne', envelope: 'Compte', pocket: 'Poche', selection: 'Sélection' }[local.by];
    const allKeys = fundGroups.flatMap((g) => g.keys);
    const total = local.by === 'selection' ? null : perfRow('Ensemble des lignes suivies', allKeys, 'total');
    for (const w of total?.r?.warnings || []) warnings.add(w);
    // Totaux par famille, dans le même ordre que les lignes : fonds actions et cryptos (avec un
    // indice : le total général mélange tout), SCPI et obligations (pour leur courbe d'un clic).
    const familyTotal = (keys, name, needBench) => (total && keys.length && keys.length < allKeys.length && (!needBench || local.bench) ? perfRow(name, keys, 'total') : null);
    const equityKeys = allKeys.filter(isEquity);
    const cryptoKeys = allKeys.filter(isCrypto);
    const scpiKeys = allKeys.filter(isScpi);
    const bondKeys = allKeys.filter(isBond);
    const familyTotals = [familyTotal(equityKeys, 'Fonds actions', true), familyTotal(cryptoKeys, 'Cryptos', true), familyTotal(scpiKeys, 'SCPI', false), familyTotal(bondKeys, 'Fonds obligataires', false)].filter(Boolean);
    const empty = local.by === 'selection' && !rows.length;
    table.innerHTML = `${head(firstCol, false)}
      <tbody>${empty ? `<tr><td colspan="${ncol}" class="muted">Cochez au moins une ligne.</td></tr>` : held.length ? bodyOf(held) : `<tr><td colspan="${ncol}" class="muted">Plus aucune ligne en portefeuille.</td></tr>`}</tbody>
      ${total ? `<tfoot>${familyTotals.map((x) => x.html).join('')}${total.html}</tfoot>` : ''}`;
    // Second tableau, sous le premier : lignes entièrement vendues, même tri.
    const soldWrap = $('#perf-sold');
    soldWrap.hidden = !soldGroups.length;
    if (soldGroups.length) {
      const soldTotal = sold.length > 1 ? perfRow('Total entièrement vendus', sold.flatMap((x) => x.keys), 'total', true).html : '';
      soldWrap.innerHTML = `<div class="perf-sold-head"><h3>Entièrement vendus <span class="muted small">(${soldGroups.length})</span></h3>
        <button type="button" class="link-btn" data-perf-sold aria-expanded="${!foldSold}">${foldSold ? 'Afficher' : 'Masquer'}</button></div>
        ${foldSold ? '' : `<div class="table-wrap"><table class="perf-table perf-sold-table">${head(firstCol, true)}<tbody>${bodyOf(sold)}</tbody>${soldTotal ? `<tfoot>${soldTotal}</tfoot>` : ''}</table></div>`}`;
    } else soldWrap.innerHTML = '';
    const untracked = data().positions.filter((p) => positionValue(p) > 0 && !ledgerFor(book(), p) && isLongTerm(p));
    const hints = [...warnings].map((w) => `<li>${esc(w)}</li>`);
    if (untracked.length) hints.push(`<li>Sans mouvement (hors performance) : ${untracked.map((p) => esc(lineName(p))).join(', ')}.</li>`);
    if (local.bench && !scpiOnly && !bondOnly && !(local.index.get(benchmarkKey(local.bench)) || []).length) hints.push(`<li>Cours du ${esc(benchName)} pas encore chargés (récupérés une fois par jour) : l’écart s’affichera au prochain chargement.</li>`);
    const bondLoading = local.bench && bondKeys.length && Object.values(BOND_BENCHMARKS).filter((b) => !(local.index.get(benchmarkKey(b.id)) || []).length);
    if (bondLoading?.length && local.prices) hints.push(`<li>Cours de l’indice ${bondLoading.map((b) => esc(b.label)).join(' et ')} pas encore chargés (récupérés une fois par jour).</li>`);
    if (local.period !== 'all') hints.push('<li>Sur une période, la valeur de départ vient des cours enregistrés (historique quotidien Yahoo ou justETF, cours de clôture et cours des mouvements, interpolés entre deux dates).</li>');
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
      const def = sel ? { keys: sel.keys, name: 'Sélection' } : equityKeys.length ? { keys: equityKeys, name: 'Fonds actions' } : cryptoKeys.length ? { keys: cryptoKeys, name: 'Cryptos' } : scpiKeys.length ? { keys: scpiKeys, name: 'SCPI' } : bondKeys.length ? { keys: bondKeys, name: 'Fonds obligataires' } : null;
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
    for (const tr of $$('#tab-performance .perf-table tr[data-chart]')) tr.classList.toggle('charted', tr.dataset.chart === chosen.id);
    const benchName = chosenBench && r.bench ? chosenBench.label : null;
    $('#perf-chart-title').textContent = `${chosen.name}${benchName ? ` face ${benchAu(benchName)}` : ''}`;
    const pts = r.curve.map((p) => ({ ...p, x: Date.parse(`${p.date}T00:00:00Z`) }));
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
        { label: unit === 'money' ? `Votre argent dans ${own.replace('Vos', 'vos')}` : `${own} (rendement cumulé)`, data: pts.map((p) => ({ x: p.x, y: yOf(p) })), borderColor: ownColor, backgroundColor: `${ownColor}1f`, fill: 'origin', borderWidth: 2.2 },
        ...(benchName ? [{ label: unit === 'money' ? `Même argent ${benchDans(benchName)}` : benchName, data: pts.map((p) => ({ x: p.x, y: bOf(p) })), borderColor: other, borderWidth: 2 }] : []),
      ]
      : [
        { label: own, data: pts.map((p) => ({ x: p.x, y: p.value })), borderColor: ownColor, backgroundColor: `${ownColor}1f`, fill: 'origin', borderWidth: 2.2 },
        ...(benchName ? [{ label: `Même argent ${benchDans(benchName)}`, data: pts.map((p) => ({ x: p.x, y: p.bench })), borderColor: other, borderWidth: 2 }] : []),
        { label: 'Investi net', data: pts.map((p) => ({ x: p.x, y: p.net })), borderColor: grey, borderWidth: 1.5, borderDash: [3, 3], stepped: 'before' },
      ]).map((d) => ({ pointRadius: 0, pointHoverRadius: 3, tension: 0, ...d }));
    const gapPts = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} pt${Math.abs(v) >= 2 ? 's' : ''}`;
    const readout = (i) => {
      const p = pts[i ?? pts.length - 1];
      if (asPct) {
        const y = yOf(p);
        const b = bOf(p);
        const gap = b === null || y === null ? null : y - b;
        const fmt = (v) => (v === null ? '—' : signedPct(v));
        $('#perf-readout').innerHTML = `<b>${esc(dayLabel(p.date))}</b> · ${unit === 'money' ? 'votre argent' : own.replace('Vos', 'vos')} <span class="${cls(y)}">${fmt(y)}</span>${b === null ? '' : ` · ${esc(benchName)} <span class="${cls(b)}">${fmt(b)}</span> · écart <span class="${cls(gap)}">${gap === null ? '—' : gapPts(gap)}</span>`}${unit === 'money' ? ` · investi ${euro(p.invested)}` : ''}`;
        return;
      }
      const gap = p.bench === null ? null : p.value - p.bench;
      $('#perf-readout').innerHTML = `<b>${esc(dayLabel(p.date))}</b> · ${own.replace('Vos', 'vos')} ${euro(p.value)}${p.bench === null ? '' : ` · ${esc(benchName)} ${euro(p.bench)} · écart <span class="${cls(gap)}">${signedEuro(gap)}</span>`} · investi net ${euro(p.net)}`;
    };
    Chart.defaults.color = css('--text-3');
    Chart.defaults.borderColor = css('--grid');
    local.chartObj?.destroy();
    local.chartObj = new Chart($('#chart-perf'), {
      type: 'line',
      data: { datasets },
      options: {
        maintainAspectRatio: false,
        parsing: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        onHover: (_e, els) => readout(els[0]?.index),
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 2 } }, tooltip: { enabled: false } },
        scales: {
          x: { type: 'linear', min: pts[0].x, max: pts.at(-1).x, grid: { display: false }, ticks: { maxTicksLimit: 7, maxRotation: 0, callback: (v) => new Date(v).toLocaleDateString('fr-FR', { month: 'short', year: 'numeric', timeZone: 'UTC' }) } },
          y: { ticks: { callback: (v) => (asPct ? `${v.toLocaleString('fr-FR', { maximumFractionDigits: 0 })} %` : maskText(`${(v / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} k€`)) } },
        },
      },
    });
    $('#chart-perf').onmouseleave = () => readout();
    readout();
  }

  // ---------------------------------------------------------------- journal

  const MV_FIELDS = {
    reprise: { quantity: 1, price: 1, amount: 1, priceLabel: 'PRU (€)', amountLabel: 'Valeur ce jour-là (€)', line: true },
    achat: { quantity: 1, price: 1, fees: 1, sync: 1, line: true },
    vente: { quantity: 1, price: 1, fees: 1, sync: 1, line: true },
    dividende: { amount: 1, line: true },
    reinvesti: { quantity: 1, price: 1, sync: 1, line: true },
    impot: { amount: 1, line: true },
    versement: { amount: 1 },
    retrait: { amount: 1 },
    frais: { quantity: 1, amount: 1, sync: 1, line: true, amountLabel: 'Montant des frais (€)' },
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
      type.innerHTML = Object.entries(MOVEMENT_TYPES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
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
    $('#mv-help').textContent = MOVEMENT_TYPES[t]?.help || '';
  }

  function fillFromLine() {
    updateFormFields();
    const p = data().positions[$('#mv-line').value];
    if (!p) return;
    $('#mv-envelope').value = p.envelope || '';
    $('#mv-label').value = p.label || '';
    $('#mv-isin').value = p.isin || '';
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
    const err = (msg) => {
      $('#mv-help').innerHTML = `<span class="neg">${esc(msg)}</span>`;
    };
    if (!m.date) return err('Date manquante.');
    if (!m.envelope) return err('Enveloppe manquante.');
    if (f.line && !m.label) return err('Choisissez une ligne ou saisissez le nom du support.');
    if (f.quantity && !(m.quantity > 0)) return err('Quantité positive attendue.');
    if (f.price && !(m.price > 0) && !(m.amount > 0)) return err(type === 'reprise' ? 'PRU attendu.' : 'Prix unitaire attendu.');
    if ((!f.quantity || type === 'frais') && !(m.amount > 0)) return err('Montant positif attendu.');
    const known = data().positions.some((p) => positionKey(p) === positionKey(m));
    movements().push(m);
    movements().sort((a, b) => a.date.localeCompare(b.date));
    save('movements', 0);
    // La quantité de la position découle du journal ; un premier achat crée la ligne dans Positions.
    const created = !known && OPENS_LINE.includes(type) && m.quantity > 0;
    alignQuantities(new Set([positionKey(m)]), created ? { ...m, assetClass: $('#mv-class').value || 'Actions' } : null);
    for (const id of ['mv-quantity', 'mv-price', 'mv-amount', 'mv-fees', 'mv-note']) $(`#${id}`).value = '';
    renderMovements();
    $('#mv-help').textContent = `${MOVEMENT_TYPES[type].label} du ${frDate(m.date)} ajouté${created ? ' : nouvelle ligne créée dans Positions' : ''}.`;
  }

  function renderJournal() {
    const ms = movements();
    const envs = [...new Set(ms.map((m) => m.envelope).filter(Boolean))].sort();
    if (local.filter && !envs.includes(local.filter)) local.filter = '';
    $('#mv-filter').innerHTML = `<option value="">Toutes</option>${envs.map((e) => `<option ${e === local.filter ? 'selected' : ''}>${esc(e)}</option>`).join('')}`;
    const shown = ms.map((m, i) => [m, i]).filter(([m]) => !local.filter || m.envelope === local.filter).reverse();
    $('#mv-count').textContent = ms.length ? `${ms.length}` : '';
    const starts = startingMovements(data().positions, ms);
    $('#mv-start').hidden = !starts.length;
    $('#mv-start').textContent = ms.length ? `Ajouter les ${starts.length} ligne${starts.length > 1 ? 's' : ''} sans mouvement` : 'Partir des positions actuelles';
    const reprises = ms.filter((m) => m.type === 'reprise' && m.quantity);
    $('#mv-start-info').innerHTML = reprises.length
      ? '<p class="muted small">Positions de départ : le PRU vaut le cours du jour de départ tant que vous ne le corrigez pas. Saisissez le PRU de votre courtier dans la colonne Prix (en gras) : il sert à la plus-value latente et à l’impôt du compte-titres, de la crypto et des SCPI. La performance, elle, part de la valeur du jour de départ.</p>'
      : '';
    const b = book();
    $('#mv-table').innerHTML = `<thead><tr><th>Date</th><th>Type</th><th>Enveloppe</th><th>Support</th><th class="num">Quantité</th><th class="num">Prix</th><th class="num">Montant</th><th class="num">Frais</th><th>Note</th><th></th></tr></thead>
      <tbody>${shown
        .map(([m, i]) => {
          const gross = num(m.amount) ?? (num(m.quantity) !== null && num(m.price) !== null ? m.quantity * m.price : null);
          return `<tr><td>${frDate(m.date)}</td><td>${esc(MOVEMENT_TYPES[m.type]?.label || m.type)}</td><td>${esc(m.envelope || '')}</td><td>${esc(m.label || '—')}</td>
          <td class="num">${m.quantity ?? ''}</td><td class="num">${m.type === 'reprise' && m.quantity ? `<input type="number" class="money pru-input" step="any" min="0" data-mv-pru="${i}" value="${m.price ?? ''}" aria-label="PRU de ${esc(m.label)}" title="PRU (prix de revient unitaire) affiché par votre courtier">` : m.price !== null && m.price !== undefined ? euro(m.price, 2) : ''}</td><td class="num">${gross !== null ? euro(gross, 2) : ''}</td>
          <td class="num">${m.fees ? euro(m.fees, 2) : ''}</td><td class="small muted">${esc(m.note || '')}</td>
          <td><button type="button" class="icon-btn" data-del-mv="${i}" aria-label="Supprimer ce mouvement">✕</button></td></tr>`;
        })
        .join('') || '<tr><td colspan="10" class="muted">Aucun mouvement.</td></tr>'}</tbody>`;
    return b;
  }

  // ---------------------------------------------------------------- fiscalité

  function renderFiscalite() {
    if (!data()) return;
    const d = data();
    const list = accountList({ positions: d.positions, movements: movements(), accounts: accounts() });
    const allowance = Number(d.settings?.rente?.avAllowance) || 4600;
    const results = list.map((a) => saleTax({
      account: a,
      positions: d.positions.filter((p) => (p.envelope || 'Sans enveloppe') === a.name),
      movements: movements(),
      avAllowance: allowance,
    }));
    const totalValue = totals(d.positions).total;
    const s = saleTaxSummary(results, totalValue);
    const envSub = `${s.knownCount} enveloppe${s.knownCount > 1 ? 's' : ''} sur ${s.totalCount}`;
    const kpis = [
      ['Impôt estimé', euro(s.totalTax), s.taxPct !== null ? `${pct(s.taxPct)} du patrimoine · ${envSub}` : envSub],
      ['Net après impôt', euro(s.netAfterTax), `sur ${euro(totalValue)} de patrimoine`],
      ['Plus-values imposables', euro(s.totalGain), s.gainPct !== null ? `${pct(s.gainPct)} du patrimoine` : ''],
      ['Gain à attendre', euro(s.totalWait), s.totalWait ? 'en attendant que l’avantage fiscal soit acquis' : 'Aucun avantage fiscal en attente'],
    ];
    $('#sale-tax-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub" title="${esc(s)}">${esc(s)}</div></div>`).join('');

    $('#sale-tax-table').innerHTML = `<thead><tr><th>Enveloppe</th><th class="num">Valeur</th><th class="num">Base</th><th class="num">Plus-value</th><th class="num">Impôt estimé</th><th class="num">Net</th><th>Avantage fiscal</th><th class="num">Gain à attendre</th></tr></thead>
      <tbody>${results
        .filter((r) => r.value > 0 || r.basis)
        .map((r) => {
          const basisNote = { versements: 'versements nets', pru: 'PRU', capital: 'capital' }[r.basisSource] || '';
          let advantage = '—';
          if (r.unlockDate) advantage = r.unlocked === false || r.kind === 'SCPI' ? `<span class="warn-text">à partir du ${frDate(r.unlockDate)}</span>` : `acquis depuis le ${frDate(r.unlockDate)}`;
          else if (r.missing.includes('date d’ouverture')) advantage = '<span class="muted">date d’ouverture ?</span>';
          const missing = r.missing.length ? `<div class="small muted">Manque : ${r.missing.map(esc).join(', ')}</div>` : '';
          const warn = r.warning ? `<tr class="tax-warning"><td colspan="8"><div class="alert small">${esc(maskText(r.warning))}</div></td></tr>` : '';
          return `<tr><td class="w-m"><strong>${esc(r.name)}</strong><div class="small muted">${esc(ACCOUNT_KINDS[r.kind] || r.kind)}</div></td>
            <td class="num">${euro(r.value)}</td>
            <td class="num">${r.basis === null ? '—' : euro(r.basis)}<div class="small muted">${basisNote}</div></td>
            <td class="num ${cls(r.gain)}">${r.gain === null ? '—' : signedEuro(r.gain)}</td>
            <td class="num">${r.tax === null ? '—' : euro(r.tax)}${r.rate ? `<div class="small muted">${pct(r.rate)} de la valeur</div>` : ''}${missing}</td>
            <td class="num">${r.net === null ? '—' : euro(r.net)}</td>
            <td>${advantage}</td>
            <td class="num ${r.waitSaving > 0 ? 'pos' : ''}">${r.waitSaving > 0 ? euro(r.waitSaving) : '—'}</td></tr>${warn}`;
        })
        .join('')}</tbody>`;
    const notes = [...new Set(results.flatMap((r) => r.notes.map((n) => `${r.name} : ${n}`)))];
    $('#sale-tax-notes').innerHTML = notes.length ? `<details class="small muted"><summary>Hypothèses et limites (${notes.length})</summary><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : '';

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
    const tr = e.target.closest?.('#tab-performance .perf-table tr[data-chart]');
    if (!tr || !local.rowKeys.has(tr.dataset.chart)) return;
    const row = local.rowKeys.get(tr.dataset.chart);
    if (!isChartable(row.keys)) return; // courbe : fonds actions, cryptos, SCPI ou obligations (une seule famille)
    local.chart = { id: tr.dataset.chart, keys: row.keys, name: row.name };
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
    if (!m || !(await confirmDelete(`${MOVEMENT_TYPES[m.type]?.label || m.type} (${frDate(m.date)})`, tr('Position quantity will be recalculated from the ledger.', 'La quantité de la position est recalculée d’après le journal.')))) return;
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
      if (!local.prices?.length) return null;
      const key = positionKey(p);
      const todayIso = parisDate();
      const shiftDays = (d) => {
        const dt = new Date(`${todayIso}T12:00:00Z`);
        dt.setUTCDate(dt.getUTCDate() - d);
        return dt.toISOString().slice(0, 10);
      };
      const fromMap = { '1d': shiftDays(1), '1w': shiftDays(7), '1m': shiftDays(30), ytd: `${todayIso.slice(0, 4)}-01-01`, '1y': shiftDays(365), '3y': shiftDays(1095) };
      const from = fromMap[period];
      if (!from) return null;
      try {
        const res = performance({ keys: [key], positions: data().positions, movements: perfMs(), prices: local.index, cache: local.cache, from, asOf: todayIso });
        if (!res || !Number.isFinite(res.twr)) return null;
        return { pct: res.twr, gain: res.gain };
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
