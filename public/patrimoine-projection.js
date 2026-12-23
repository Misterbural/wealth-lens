/* global Chart */
// Wealth Lens desktop UI — Projection, Monte Carlo simulation and retirement income (rente) with withdrawal tax.
import {
  ASSET_CLASSES, TAX_RULES, defaultMonteCarlo, monthIndex, monthLabel, monthlyLogReturns, pocketLeverages, renteVerdict, simulateRente, status, toTodayEuros, totals, weightedReturn, withdrawalTax, yearlyReview,
} from '/patrimoine-model.js';
import { renteProfile } from '/patrimoine-ledger.js';
import { runMonteCarlo } from '/mc-run.js';
import { labelClass, locale, tr } from '/i18n-client.js';
import { $, $$, TODAY, compact, css, curve, esc, euro, goalMonth, numOrNull, pct, signedEuro, signedPct, state } from '/patrimoine-core.js';
import { chartTheme, dateLabel, destroy, evoNarrow, hoverGuidePlugin, hoverPoint, monthTs, placeReadout, tooltipEuro } from '/patrimoine-charts.js';

// ------------------------------------------------------------------ projection

function getSetting(path) {
  return path.split('.').reduce((o, k) => o?.[k], state.data.settings);
}
function setSetting(path, value) {
  const keys = path.split('.');
  let o = state.data.settings;
  for (const k of keys.slice(0, -1)) o = o[k] ||= {};
  o[keys.at(-1)] = value;
}

function renderProjection() {
  const d = state.data;
  for (const el of $$('#tab-projection [data-setting]')) el.value = getSetting(el.dataset.setting) ?? '';
  const steps = d.settings.projection.contributions?.length ? d.settings.projection.contributions : [{ until: null, monthly: 0 }];
  $('#contrib-steps').innerHTML = steps
    .map(
      (s, i) => `<div class="step-row">
      <label>${tr('Monthly contribution (€)', 'Apport mensuel (€)')} <input type="number" step="any" value="${s.monthly ?? ''}" data-step="${i}" data-field="monthly"></label>
      <label>${i === steps.length - 1 ? tr('Until (empty = no end)', 'Jusqu’à (vide = sans fin)') : tr('Until', 'Jusqu’à')} <input type="month" value="${s.until || ''}" data-step="${i}" data-field="until"></label>
      ${steps.length > 1 ? `<button type="button" class="icon-btn" data-step-del="${i}" aria-label="${tr('Delete step', 'Supprimer le palier')}">✕</button>` : ''}</div>`,
    )
    .join('');
  const returns = d.settings.projection.returns || {};
  const used = new Set(d.targets.filter((t) => t.kind === 'class').map((t) => t.name));
  $('#returns-grid').innerHTML = ASSET_CLASSES.filter((c) => used.has(c) || c === 'Actions')
    .map((c) => `<label>${esc(labelClass(c))} (${tr('%/yr', '%/an')}) <input type="number" step="0.1" value="${returns[c] ?? ''}" data-setting="projection.returns.${c}"></label>`)
    .join('');
  renderMonteCarloParams();
  renderProjectionNumbers();
}

function renderProjectionNumbers() {
  const d = state.data;
  const c = curve();
  const st = status(c, goalMonth());
  $('#weighted-return').textContent = tr(`· target-weighted: ${pct(weightedReturn(d.settings, d.targets), 2)} per year`, `· pondéré par la cible : ${pct(weightedReturn(d.settings, d.targets), 2)} par an`);
  const goalLbl = d.settings.projection.goalLabel || monthLabel(goalMonth());
  const kpis = [
    [tr('Expected return', 'Rendement attendu'), pct(c.annualReturn, 2), tr('Weighted by the class target', 'Pondéré par la cible par classe')],
    [tr('Curve at last snapshot', 'Courbe au dernier relevé'), st ? euro(st.theoretical) : '—', st ? `${tr('Actual', 'Réel')} ${monthLabel(st.lastMonth)} : ${euro(st.lastReal)}` : ''],
    [`${tr('Curve', 'Courbe')} · ${goalLbl}`, st ? euro(st.goalTheoretical) : '—', `${tr('Goal', 'Objectif')} ${monthLabel(goalMonth())}`],
    [`Projection · ${goalLbl}`, st?.goalProjection ? euro(st.goalProjection) : '—', tr('From the last snapshot', 'Depuis le dernier relevé')],
  ];
  $('#projection-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`).join('');
  const review = yearlyReview(c);
  $('#yearly-table').innerHTML = `<thead><tr><th>${tr('Year', 'Année')}</th><th class="num">${tr('Start', 'Début')}</th><th class="num">${tr('End', 'Fin')}</th><th class="num">${tr('Actual progress', 'Progression réelle')}</th><th class="num">${tr('Expected', 'Attendue')}</th><th class="num">${tr('Gap', 'Écart')}</th><th>Verdict</th></tr></thead><tbody>${
    review
      .map(
        (r) => `<tr><td>${esc(r.label)}</td><td class="num">${euro(r.start)}</td><td class="num">${euro(r.end)} <span class="tag">${monthLabel(r.endMonth)}</span></td>
        <td class="num">${signedEuro(r.progress)}</td><td class="num">${signedEuro(r.expected)}</td>
        <td class="num ${r.gap >= 0 ? 'pos' : 'neg'}">${signedEuro(r.gap)} <span class="tag" title="${esc(tr('Gap as a share of the starting net worth', 'Écart rapporté au patrimoine de début'))}">${signedPct(r.gapPct)} ${esc(tr('of start', 'du début'))}</span></td>
        <td><span class="status ${r.gap >= 0 ? 'ok' : 'ko'}">${esc(r.verdict)}</span></td></tr>`,
      )
      .join('') || `<tr><td colspan="7" class="muted">${esc(tr('At least one year-end snapshot after the curve start is needed.', 'Il faut au moins un relevé de fin d’année après le départ de la courbe.'))}</td></tr>`
  }</tbody>`;
  scheduleMonteCarlo();
}

// ------------------------------------------------------------------ Monte-Carlo

const MC_CLASSES = ASSET_CLASSES;

/** Capital nécessaire pour la rente (euros d'aujourd'hui) et taux d'impôt retenu. */
function renteNeeds() {
  const d = state.data;
  const tax = renteTax();
  const sim = simulateRente(d.settings.rente, { fiMonth: goalMonth(), today: TODAY, scenarios: [], projectionRows: [], taxRate: tax.rate });
  return { needed: sim.needed, inflation: Number(d.settings.rente.inflation) || 0, tax };
}

// Historiques mensuels en euros, chargés une fois : MSCI World net depuis 12/2000 et,
// pour remonter à 1971, S&P 500 dividendes réinvestis converti en euros (1971-2000).
const histories = { msci: null, sp: null, inflight: null, triedAt: 0 };
const getJson = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
function ensureHistories() {
  if (histories.msci || histories.inflight) return;
  if (histories.triedAt && Date.now() - histories.triedAt < 15_000) return;
  histories.triedAt = Date.now();
  histories.inflight = Promise.all([
    getJson('/data/msci-world-eur-net-monthly.json'),
    histories.sp ? Promise.resolve(histories.sp) : getJson('/data/sp500-eur-tr-monthly-1971-2000.json'),
  ]).then(([msci, sp]) => {
    histories.msci = msci;
    histories.sp = sp;
    histories.inflight = null;
    if (msci && state.data && state.tab === 'projection') renderMonteCarlo();
  });
}
ensureHistories();
/** Rendements mensuels de l'historique choisi, ou null s'il n'est pas chargé. */
function equityHistoryFor(start) {
  const { msci, sp } = histories;
  if (!msci) return null;
  const tail = monthlyLogReturns(msci.levels);
  if (String(start) === '2001' || !sp || sp.end !== '2000-12' || msci.start !== '2000-12') return { returns: tail, start: msci.start, end: msci.end, long: false };
  return { returns: [...monthlyLogReturns(sp.levels), ...tail], start: sp.start, end: msci.end, long: true };
}

/** Paramètres de la simulation : calculés pour la cible, modifiables, jamais enregistrés. */
function mcParams() {
  state.mc ||= defaultMonteCarlo(state.data.targets);
  return state.mc;
}

function renderMonteCarloParams() {
  const mc = mcParams();
  const theory = mc.method === 'normale';
  for (const el of $$('input[name="mc-method"]')) el.checked = el.value === (theory ? 'normale' : 'historique');
  $('#mc-period').value = String(mc.historyStart) === '2001' ? '2001' : '1971';
  $('#mc-period').closest('label').hidden = theory;
  $('#mc-params').open = theory || $('#mc-params').open;
  $('#mc-params-help').textContent = theory
    ? tr('Annual volatility of each class (standard deviation of returns, in %) and correlation with equities, editable here. Each class’s return comes from the curve parameters below. These settings are not saved: next time, the page starts again from the values computed for your target.', 'Volatilité annuelle de chaque classe (écart type des rendements, en %) et corrélation avec les actions, modifiables ici. Le rendement de chaque classe est celui des paramètres de la courbe, plus bas. Ces réglages ne sont pas enregistrés : à la prochaine ouverture, la page repart des valeurs calculées pour votre cible.')
    : tr('Equities follow the actual history, with its own volatility, amplified by your target’s leverage if any. Other classes (REITs, crypto…) keep the volatilities below. These settings are not saved.', 'Les actions suivent l’historique réel, avec sa propre volatilité, amplifiée par le levier de votre cible s’il y en a un. Les autres classes (SCPI, crypto…) gardent les volatilités ci-dessous. Ces réglages ne sont pas enregistrés.');
  const used = new Set(state.data.targets.filter((t) => t.kind === 'class' && Number(t.pct) > 0).map((t) => t.name));
  const shown = MC_CLASSES.filter((c) => (used.has(c) || c === 'Actions') && !(c === 'Actions' && !theory));
  $('#mc-grid').innerHTML = `${shown
    .map((c) => `<label>${esc(labelClass(c))} : ${tr('volatility (%/yr)', 'volatilité (%/an)')} <input type="number" step="0.5" min="0" value="${mc.volatility?.[c] ?? ''}" data-mc="volatility.${c}"></label>`)
    .join('')}<label>${tr('Correlation with equities', 'Corrélation avec les actions')} <input type="number" step="0.05" min="-0.5" max="1" value="${mc.correlation ?? 0.4}" data-mc="correlation"></label>
    ${theory ? '' : `<label>${tr('Size of drawn blocks (months)', 'Taille des blocs tirés (mois)')} <input type="number" step="1" min="1" max="60" value="${mc.blockMonths ?? 12}" data-mc="blockMonths"></label>`}`;
  const def = defaultMonteCarlo(state.data.targets);
  $('#mc-pockets').textContent = theory && def.pockets.length
    ? tr(
      `Equities ${pct(def.volatility.Actions, 1)} by default: ${def.pockets.map((p) => `${p.name} ${pct(p.pct, 0)} (${pct(p.vol, 0)})`).join(', ')}, correlated at 0.85 with each other. For comparison, MSCI World alone: about 15%. Crypto ${pct(def.volatility.Crypto, 0)}, REITs/SCPI ${pct(def.volatility.SCPI, 0)}.`,
      `Actions ${pct(def.volatility.Actions, 1)} par défaut : ${def.pockets.map((p) => `${p.name} ${pct(p.pct, 0)} (${pct(p.vol, 0)})`).join(', ')}, corrélées à 0,85 entre elles. Pour comparaison, le MSCI World seul : environ 15 %. Crypto ${pct(def.volatility.Crypto, 0)}, SCPI ${pct(def.volatility.SCPI, 0)}.`,
    )
    : '';
}

let mcTimer = null;
function scheduleMonteCarlo() {
  clearTimeout(mcTimer);
  mcTimer = setTimeout(renderMonteCarlo, 250);
}

let mcRun = 0;
function renderMonteCarlo() {
  ensureHistories();
  chartTheme();
  const d = state.data;
  const goal = goalMonth();
  if (monthIndex(goal) <= monthIndex(TODAY)) {
    $('#mc-kpis').innerHTML = '';
    $('#mc-sub').textContent = tr('· set a goal in the future', '· objectif à renseigner dans le futur');
    mcRun++;
    return destroy('mc');
  }
  const start = totals(d.positions).total;
  const needs = renteNeeds();
  const mc = mcParams();
  const equityHistory = equityHistoryFor(mc.historyStart);
  const token = ++mcRun;
  // Calcul dans un Worker : la page reste fluide ; le graphique précédent reste affiché d'ici là.
  const busy = setTimeout(() => {
    if (token === mcRun) $('#mc-sub').textContent = tr('· computing…', '· calcul en cours…');
  }, 150);
  runMonteCarlo({
    settings: { ...d.settings, monteCarlo: mc }, targets: d.targets, plan: d.targetPlan, startMonth: TODAY, startCapital: start, endMonth: goal,
    seed: state.mcSeed, threshold: needs.needed, thresholdGrowth: needs.inflation, equityHistory: equityHistory?.returns, leverages: pocketLeverages(d.positions, d.targets),
  }).then((raw) => {
    clearTimeout(busy);
    if (raw && token === mcRun) paintMonteCarlo(raw, { d, goal, needs, mc, equityHistory });
  }).catch((err) => {
    clearTimeout(busy);
    if (token === mcRun) $('#mc-sub').textContent = `· ${tr('simulation failed:', 'simulation impossible :')} ${err.message}`;
  });
}

function paintMonteCarlo(raw, { d, goal, needs, mc, equityHistory }) {
  // Tous les montants dans la même unité : euros courants (comme la courbe) ou d'aujourd'hui (comme la rente).
  const today = state.mcUnit === 'aujourdhui';
  const r = today ? toTodayEuros(raw, TODAY) : raw;
  const conv = (month, v) => (today ? r.deflate(month, v) : v);
  const range = equityHistory ? `${monthLabel(equityHistory.start)} ${tr('to', 'à')} ${monthLabel(equityHistory.end)}` : '';
  $('#mc-explain').textContent = r.method === 'historique'
    ? tr(
      `Equities replay the actual market history in euros, dividends reinvested (${range}, ${equityHistory.returns.length} months${equityHistory.long ? ': S&P 500 converted to euros until end 2000, as no public monthly MSCI World exists before, then MSCI World' : ': MSCI World'}): each path chains blocks of ${r.blockMonths} consecutive months drawn at random. Crashes (${equityHistory.long ? '1973-1974, 1987, ' : ''}2001-2002, 2008, 2020, 2022), rebounds, and month-to-month links are therefore kept. The series is re-centred on your expected equity return (${pct(Number(d.settings.projection.returns?.Actions) || 0, 1)} per year instead of ${pct(r.historicalReturn, 1)} over the period) without changing its shape: the median path roughly follows the no-randomness curve.${r.equityLeverage > 1.005 ? ` Replayed months are amplified by your target’s leverage (${pct(r.equityLeverage * 100, 0)} equity exposure), with the same expected return.` : ''} REITs/SCPI and crypto follow a log-normal law (volatility and correlation below), without history. Monthly and annual contributions included. The dark band holds half of the paths, the light band 80%.`,
      `Les actions rejouent l'histoire réelle des marchés en euros, dividendes réinvestis (${range}, ${equityHistory.returns.length} mois${equityHistory.long ? ' : S&P 500 converti en euros jusqu’à fin 2000, faute de MSCI World mensuel public avant, puis MSCI World' : ' : MSCI World'}) : chaque trajectoire enchaîne des blocs de ${r.blockMonths} mois consécutifs tirés au hasard. Les krachs (${equityHistory.long ? '1973-1974, 1987, ' : ''}2001-2002, 2008, 2020, 2022), les rebonds et les liens d'un mois sur l'autre sont donc conservés. La série est recentrée sur votre rendement attendu des actions (${pct(Number(d.settings.projection.returns?.Actions) || 0, 1)} par an au lieu de ${pct(r.historicalReturn, 1)} sur la période), sans changer sa forme : la trajectoire médiane suit donc à peu près la courbe sans aléa.${r.equityLeverage > 1.005 ? ` Les mois rejoués sont amplifiés par le levier de votre cible (${pct(r.equityLeverage * 100, 0)} d’exposition actions), à rendement attendu inchangé.` : ''} Les SCPI et la crypto suivent une loi log-normale (volatilité et corrélation ci-dessous), sans historique. Apports mensuels et annuels inclus. La zone foncée contient la moitié des trajectoires, la zone claire 80 %.`,
    )
    : tr(
      `Your assumptions: each class’s return (curve parameters) and a volatility matched to your allocation (equities ${pct(Number(mc.volatility.Actions) || 0, 1)} with Nasdaq and leverage, versus about 15% for MSCI World alone), adjustable in “Simulation assumptions”. Log-normal monthly returns, independent from one month to the next: this method underestimates extreme crashes and long downturns. Monthly and annual contributions included. The dark band holds half of the paths, the light band 80%.`,
      `Vos hypothèses : rendement de chaque classe (paramètres de la courbe) et volatilité adaptée à votre allocation (actions ${pct(Number(mc.volatility.Actions) || 0, 1)} avec Nasdaq et levier, contre environ 15 % pour un MSCI World seul), réglables dans « Hypothèses de la simulation ». Rendements mensuels log-normaux, indépendants d’un mois sur l’autre : cette méthode sous-estime les krachs extrêmes et les longues baisses. Apports mensuels et annuels inclus. La zone foncée contient la moitié des trajectoires, la zone claire 80 %.`,
    );
  const goalLbl = d.settings.projection.goalLabel || monthLabel(goal);
  $('#mc-sub').textContent = `· ${r.paths.toLocaleString(locale())} ${tr('paths, volatility', 'trajectoires, volatilité')} ${pct(r.volatility, 1)}${r.method === 'historique' ? ` (${tr('historical', 'historique')})` : ''} · ${today ? tr('today’s euros', 'euros d’aujourd’hui') : tr('nominal euros', 'euros courants')}`;
  $('#mc-explain').textContent += today
    ? tr(` Amounts in today’s euros: each amount is divided by cumulative inflation (${pct(raw.inflation, 1)} per year, retirement setting), including start + contributions and the capital needed.`, ` Montants en euros d’aujourd’hui : chaque montant est divisé par l’inflation cumulée (${pct(raw.inflation, 1)} par an, réglage de la rente), y compris « départ + apports » et le capital nécessaire.`)
    : tr(` Amounts in nominal euros (those of the time, inflation not deducted), like the curve: the capital needed for retirement is therefore indexed on inflation (${pct(raw.inflation, 1)} per year).`, ` Montants en euros courants (ceux de l’époque, inflation non déduite), comme la courbe : le capital nécessaire pour la rente est donc indexé sur l’inflation (${pct(raw.inflation, 1)} par an).`);
  for (const el of $$('input[name="mc-unit"]')) el.checked = el.value === state.mcUnit;
  $('#mc-kpis').innerHTML = mcKpis(r, raw, needs, goalLbl, goal).map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub">${esc(s)}</div></div>`).join('');
  const accent = css('--series-1');
  const pts = (key) => r.rows.map((row) => ({ x: monthTs(row.month), y: row[key] }));
  const c = curve();
  const proj = c.rows.filter((row) => monthIndex(row.month) >= monthIndex(TODAY) && row.projection !== null).map((row) => ({ x: monthTs(row.month), y: conv(row.month, row.projection) }));
  destroy('mc');
  state.charts.mc = new Chart($('#chart-mc'), {
    type: 'line',
    data: {
      datasets: [
        // name : libellé dans l'encart ; short : libellé court de la bande mobile (absent = pas affiché sur mobile).
        { label: MC_P10_LABEL(), name: tr('Cautious (P10)', 'Prudent (P10)'), short: tr('Cautious', 'Prudent'), data: pts('p10'), borderWidth: 0, pointRadius: 0, fill: false, ...hoverPoint(accent), swatch: `${accent}80` },
        { label: tr('80% of cases', '80 % des cas'), name: tr('Favourable (P90)', 'Favorable (P90)'), short: tr('Favourable', 'Favorable'), data: pts('p90'), borderWidth: 0, pointRadius: 0, backgroundColor: `${accent}1f`, fill: 0, ...hoverPoint(accent), swatch: `${accent}80` },
        { label: MC_P25_LABEL(), name: 'P25', data: pts('p25'), borderWidth: 0, pointRadius: 0, fill: false, ...hoverPoint(accent), swatch: `${accent}b0` },
        { label: tr('50% of cases', '50 % des cas'), name: 'P75', data: pts('p75'), borderWidth: 0, pointRadius: 0, backgroundColor: `${accent}40`, fill: 2, ...hoverPoint(accent), swatch: `${accent}b0` },
        { label: tr('Median', 'Médiane'), name: tr('Median', 'Médiane'), short: tr('Median', 'Médiane'), data: pts('p50'), borderColor: accent, borderWidth: 2.2, pointRadius: 0, ...hoverPoint(accent) },
        { label: tr('Projection without randomness', 'Projection sans aléa'), name: tr('Projection without randomness', 'Projection sans aléa'), data: proj, borderColor: css('--series-3'), borderWidth: 1.5, borderDash: [6, 4], pointRadius: 0, ...hoverPoint(css('--series-3')) },
        { label: tr('Start + contributions', 'Départ + apports'), name: tr('Start + contributions', 'Départ + apports'), short: tr('Start + contrib.', 'Départ + apports'), data: pts('contributed'), borderColor: css('--text-3'), borderWidth: 1.2, borderDash: [2, 3], pointRadius: 0, ...hoverPoint(css('--text-3')) },
        ...(r.goal === null ? [] : [{ label: tr('Capital needed (retirement)', 'Capital nécessaire (rente)'), name: tr('Capital needed (retirement)', 'Capital nécessaire (rente)'), short: tr('Retirement', 'Rente'), data: pts('needed'), borderColor: css('--warn-border'), borderWidth: 1.4, borderDash: [8, 4], pointRadius: 0, ...hoverPoint(css('--warn-border')) }]),
      ],
    },
    plugins: [hoverGuidePlugin, mcReadoutPlugin],
    options: {
      maintainAspectRatio: false,
      parsing: false,
      // Sur mobile, l'encart des valeurs occupe une bande au-dessus des courbes au lieu de les recouvrir.
      layout: { padding: { top: evoNarrow() ? MC_STRIP : 0 } },
      interaction: { mode: 'sameX', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 8, filter: (item) => ![MC_P10_LABEL(), MC_P25_LABEL()].includes(item.text) } },
        // Les valeurs survolées s'affichent dans l'encart fixe (mcReadoutPlugin), pas dans une infobulle qui masque les courbes.
        tooltip: { enabled: false },
      },
      scales: {
        x: { type: 'linear', grid: { display: false }, min: monthTs(TODAY), max: monthTs(goal), ticks: { maxTicksLimit: 8, maxRotation: 0, callback: (v) => dateLabel(v) } },
        y: { beginAtZero: true, ticks: { callback: (v) => compact(v) } },
      },
    },
  });
}

const MC_STRIP = 68;
const MC_P10_LABEL = () => tr('10% of cases', '10 % des cas');
const MC_P25_LABEL = () => tr('25% of cases', '25 % des cas');

/** Tuiles du Monte-Carlo : [libellé, valeur, détail], toutes dans l'unité de r (raw : résultat en euros courants). */
function mcKpis(r, raw, needs, goalLbl, goal) {
  const today = r.unit === 'aujourdhui';
  return [
    [`${tr('Median', 'Médiane')} · ${goalLbl}`, compact(r.final.p50), tr('One path in two does better', 'Une trajectoire sur deux fait mieux')],
    [tr('Odds of reaching retirement income', 'Chances d’atteindre la rente'), r.probability === null ? '—' : pct(r.probability * 100, 0), r.goal === null ? tr('Retirement to set up', 'Rente à paramétrer') : tr(`Paths at ${compact(r.goal)} or more`, `Trajectoires à ${compact(r.goal)} ou plus`)],
    [tr('Low scenario (P25)', 'Scénario bas (P25)'), compact(r.final.p25), tr('3 paths in 4 do better', '3 trajectoires sur 4 font mieux')],
    [tr('High scenario (P75)', 'Scénario haut (P75)'), compact(r.final.p75), tr('1 path in 4 does better', '1 trajectoire sur 4 fait mieux')],
    [tr('Cautious scenario (P10)', 'Scénario prudent (P10)'), compact(r.final.p10), tr('9 paths in 10 do better', '9 trajectoires sur 10 font mieux')],
    [tr('Favourable scenario (P90)', 'Scénario favorable (P90)'), compact(r.final.p90), tr('1 path in 10 does better', '1 trajectoire sur 10 fait mieux')],
    [tr('Capital needed (retirement)', 'Capital nécessaire (rente)'), r.goal === null ? '—' : compact(r.goal), r.goal === null ? '' : today ? tr(`i.e. ${compact(raw.goal)} in ${goal.slice(0, 4)} euros`, `Soit ${compact(raw.goal)} en euros de ${goal.slice(0, 4)}`) : tr(`${compact(needs.needed)} today + inflation`, `${compact(needs.needed)} d’aujourd’hui + inflation`)],
    [tr('Below start + contributions', 'Sous départ + apports'), pct(r.belowContributed * 100, 0), tr(`Paths below ${compact(r.final.contributed)}: today’s net worth and future contributions`, `Trajectoires sous ${compact(r.final.contributed)} : patrimoine actuel et apports à venir`)],
  ];
}

// Encart fixe des valeurs du Monte-Carlo, comme celui de « Évolution du patrimoine » :
// à la date survolée, sinon à l'objectif. Valeurs de la plus haute à la plus basse.
const mcReadoutPlugin = {
  id: 'mcReadout',
  afterDraw(chart) {
    const box = $('#mc-readout');
    if (!box) return;
    const sets = chart.data.datasets;
    const active = chart.getActiveElements();
    const hovering = active.length > 0;
    const x = hovering ? sets[active[0].datasetIndex].data[active[0].index].x : sets[4].data.at(-1)?.x ?? null;
    if (x === null) {
      box.hidden = true;
      return;
    }
    const items = sets
      .map((ds) => ({ ds, y: ds.data.find((p) => p.x === x)?.y ?? null }))
      .filter((it) => it.y !== null)
      .sort((u, v) => v.y - u.y);
    const swatch = (ds) => `<span class="ro-swatch${ds.borderDash ? ' dashed' : ''}${ds.swatch ? ' band' : ''}" style="--c:${ds.swatch || ds.borderColor}"></span>`;
    const date = `${hovering ? '' : tr('At goal · ', 'À l’objectif · ')}${dateLabel(x)}`;
    const narrow = evoNarrow();
    box.classList.toggle('strip', narrow);
    box.classList.toggle('mc-strip', narrow);
    if (narrow) {
      const inline = items.filter((it) => it.ds.short).map((it) => `<span class="ro-item">${swatch(it.ds)}${esc(it.ds.short)} <b>${esc(compact(it.y))}</b></span>`).join('');
      box.innerHTML = `<div class="ro-head"><span class="ro-date">${esc(date)}</span></div><div class="ro-items">${inline}</div>`;
      box.hidden = false;
      Object.assign(box.style, { top: '0px', left: '0px', right: '0px' });
      return;
    }
    box.innerHTML = `<div class="ro-date">${esc(date)}</div>${items.map((it) => `<div class="ro-row">${swatch(it.ds)}<span class="ro-label">${esc(it.ds.name)}</span><span class="ro-value">${esc(euro(it.y))}</span></div>`).join('')}`;
    box.hidden = false;
    placeReadout(chart, box, hovering ? chart.scales.x.getPixelForValue(x) : null);
  },
};

// Tactile : un doigt qui glisse lit les valeurs (touch-action: pan-y laisse le défilement vertical) ;
// doigt levé, l'encart revient à l'objectif.
function setupMcTouch() {
  const canvas = $('#chart-mc');
  const release = (e) => {
    const chart = state.charts.mc;
    if (e.pointerType !== 'touch' || !chart) return;
    chart.setActiveElements([]);
    chart.update('none');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
}
setupMcTouch();

// ------------------------------------------------------------------ rente

/**
 * Impôt sur les retraits. Mode « auto » : règles de chaque enveloppe, appliquées à
 * la répartition actuelle du portefeuille et à la part de gains au moment de la rente.
 */
function renteTax() {
  const r = state.data.settings.rente;
  if (r.taxMode === 'manuel') return { mode: 'manuel', rate: Number(r.tax) || 0, lines: [] };
  const d = state.data;
  const profile = renteProfile({ positions: d.positions, movements: d.movements, accounts: d.accounts, prices: state.priceIndex || [], settings: d.settings, curve: curve(), goal: goalMonth(), today: TODAY });
  const autoShare = profile.gainShare;
  const manual = numOrNull(r.gainShare);
  const gainShare = manual === null ? autoShare : manual / 100;
  const res = withdrawalTax({ mix: profile.mix, gainShare, netYearly: (Number(r.incomeMonthly) || 0) * 12, scpiTax: r.scpiTax ?? 20, avAllowance: r.avAllowance ?? 4600 });
  return { mode: 'auto', ...res, gainShare, autoShare, known: profile.known, peaFull: profile.peaFull, peaFirst: profile.peaFirst };
}

function renderTax(tax) {
  const card = $('#tax-card');
  card.hidden = tax.mode !== 'auto';
  if (tax.mode !== 'auto') return;
  $('#tax-sub').textContent = `· ${tr('average rate', 'taux moyen')} ${pct(tax.rate, 1)}`;
  const lines = [...tax.lines].sort((a, b) => b.gross - a.gross);
  $('#tax-table').innerHTML = `<thead><tr><th>${tr('Account', 'Enveloppe')}</th><th class="num">${tr('Share', 'Part')}</th><th class="num">${tr('Gross withdrawal / yr', 'Retrait brut / an')}</th><th class="num">${tr('Tax / yr', 'Impôt / an')}</th><th class="num">${tr('Rate', 'Taux')}</th></tr></thead><tbody>${lines
    .map((l) => `<tr><td>${esc(TAX_RULES[l.group]?.label || l.group)}<small>${esc(TAX_RULES[l.group]?.rule || '')}</small></td><td class="num">${pct(l.weight * 100, 0)}</td><td class="num">${euro(l.gross)}</td><td class="num">${euro(l.tax)}</td><td class="num">${pct(l.rate, 1)}</td></tr>`)
    .join('')}</tbody><tfoot><tr><td>Total</td><td></td><td class="num">${euro(tax.gross)}</td><td class="num">${euro(tax.tax)}</td><td class="num">${pct(tax.rate, 1)}</td></tr></tfoot>`;
  const manualShare = numOrNull(state.data.settings.rente.gainShare) !== null;
  $('#tax-note').textContent = tr(
    `Gain share in each withdrawal: ${pct(tax.gainShare * 100, 0)}${manualShare ? ' (entered)' : tax.known ? ' (your actual net deposits and future contributions ÷ projected capital)' : ' (estimated: 1 − starting capital and contributions ÷ projected capital)'}. ${tax.peaFirst ? `Withdrawals split like the portfolio at retirement: future contributions go to the PEA first, then to life insurance once its ceiling is reached${tax.peaFull ? ` (around ${monthLabel(tax.peaFull)})` : ''}.` : 'Withdrawals split like the current portfolio.'} Life insurance older than 8 years, deposits under €150,000. PEA older than 5 years.`,
    `Part de gains dans chaque retrait : ${pct(tax.gainShare * 100, 0)}${manualShare ? ' (saisie)' : tax.known ? ' (d’après vos versements réels et les apports à venir)' : ' (estimée : 1 − capital de départ et apports ÷ capital projeté)'}. ${tax.peaFirst ? `Retraits répartis comme le portefeuille à la rente : les apports à venir vont d’abord sur le PEA, puis en assurance-vie une fois son plafond atteint${tax.peaFull ? ` (vers ${monthLabel(tax.peaFull)})` : ''}.` : 'Retraits répartis comme le portefeuille actuel.'} Assurance-vie de plus de 8 ans, versements sous 150 000 €. PEA de plus de 5 ans.`,
  );
}


const TAX_SLIDER = ['tax', tr('Tax rate on withdrawals', 'Taux d’impôt sur les retraits'), 0, 45, 1, (v) => pct(v, 0), tr('Applied to the whole amount withdrawn.', 'Appliqué à tout le montant retiré.')];
const sliderHtml = (r) => ([k, label, min, max, step, fmt, help]) => `<div class="slider">
      <div class="slider-top"><span>${label}</span><output data-out="${k}">${fmt(Number(r[k]))}</output></div>
      <input type="range" min="${min}" max="${max}" step="${step}" value="${r[k]}" data-rente="${k}" aria-label="${label}">
      ${help ? `<small>${help}</small>` : ''}</div>`;
const RENTE_SLIDERS = [
  ['incomeMonthly', tr('Target monthly net income', 'Revenu net mensuel visé'), 500, 8000, 50, (v) => euro(v), tr('In today’s euros.', 'En euros d’aujourd’hui.')],
  ['withdrawalRate', tr('Withdrawal rate', 'Taux de retrait'), 2, 6, 0.1, (v) => pct(v), tr('The 4% rule holds for 30 years; 3.5% is safer for a long retirement.', 'La règle des 4 % vaut pour 30 ans ; 3,5 % est plus prudent pour une rente longue.')],
  ['inflation', tr('Annual inflation', 'Inflation annuelle'), 0, 5, 0.1, (v) => pct(v), ''],
  ['returnNominal', tr('Return during retirement', 'Rendement pendant la rente'), 0, 10, 0.1, (v) => pct(v), tr('Investments outside the reserve, before inflation.', 'Placements hors réserve, avant inflation.')],
  ['endAge', tr('Simulation end age', 'Âge de fin de simulation'), 70, 105, 1, (v) => tr(`${v} yrs`, `${v} ans`), ''],
  ['reserveYears', tr('Safety reserve', 'Réserve de sécurité'), 0, 5, 0.5, (v) => tr(`${v} yr${v > 1 ? 's' : ''}`, `${String(v).replace('.', ',')} an${v > 1 ? 's' : ''}`), tr('Years of spending kept in euro funds or short-term bonds, topped up every year.', 'Années de dépenses placées en fonds euros ou obligataire court terme, reconstituées chaque année.')],
  ['reserveReturn', tr('Reserve return', 'Rendement de la réserve'), 0, 6, 0.1, (v) => pct(v), tr('Before inflation.', 'Avant inflation.')],
];

function renderRenteSliders() {
  const r = state.data.settings.rente;
  $('#rente-sliders').innerHTML = RENTE_SLIDERS.map(sliderHtml(r)).join('');
  const mode = r.taxMode === 'manuel' ? 'manuel' : 'auto';
  for (const el of $$('input[name="tax-mode"]')) el.checked = el.value === mode;
  $('#tax-auto').hidden = mode !== 'auto';
  $('#tax-manual').innerHTML = mode === 'manuel' ? sliderHtml(r)(TAX_SLIDER) : '';
  for (const el of $$('#tab-rente [data-setting]')) el.value = String(getSetting(el.dataset.setting) ?? '');
  $('#gain-share').value = numOrNull(r.gainShare) ?? '';
}

function renderRente() {
  chartTheme();
  const d = state.data;
  const fi = goalMonth();
  const c = curve();
  const atFi = c.rows.find((r) => r.month === fi);
  const scenarioKey = document.querySelector('input[name="rente-scenario"]:checked').value;
  const scenarios = [
    { key: 'theoretical', label: tr('Expected curve', 'Courbe attendue'), capital: atFi?.theoretical },
    { key: 'projection', label: tr('Projection from the last snapshot', 'Projection depuis le dernier relevé'), capital: atFi?.projection },
  ].filter((s) => Number.isFinite(s.capital));
  const tax = renteTax();
  renderTax(tax);
  if (tax.mode === 'auto') $('#gain-share').placeholder = `Auto : ${Math.round(tax.autoShare * 100)}`;
  const sim = simulateRente(d.settings.rente, { fiMonth: fi, today: TODAY, scenarios, mainKey: scenarioKey, projectionRows: c.rows, taxRate: tax.rate });
  const ageTxt = sim.startAge !== null ? ` · ${tr(`${sim.startAge} yrs`, `${sim.startAge} ans`)}` : '';
  const kpis = [
    [tr('Capital needed', 'Capital nécessaire'), euro(sim.needed), tr(`In today’s euros (${euro(sim.grossYearly)} gross/yr, tax ${pct(tax.rate, 1)})`, `En euros d’aujourd’hui (${euro(sim.grossYearly)} bruts/an, impôt ${pct(tax.rate, 1)})`)],
    [tr(`Same capital in ${fi.slice(0, 4)}`, `Même capital en ${fi.slice(0, 4)}`), euro(sim.neededNominal), `${tr('Retirement on', 'Rente le')} ${monthLabel(fi)}${ageTxt}`],
    [tr('Goal reached', 'Objectif atteint'), sim.reached ? monthLabel(sim.reached.month) : tr('Not before retirement', 'Pas avant la rente'), sim.reached?.age ? tr(`At ${sim.reached.age.toFixed(1)} yrs`, `À ${sim.reached.age.toFixed(1).replace('.', ',')} ans`) : tr('With the projection from actual', 'Avec la projection depuis le réel')],
    [tr('Capital at end of simulation', 'Capital en fin de simulation'), sim.depletedAge !== null ? tr('Depleted', 'Épuisé') : euro(sim.endCapital), sim.depletedAge !== null ? tr(`At ${sim.depletedAge} yrs`, `À ${sim.depletedAge} ans`) : tr(`${Math.round((sim.endRatio ?? 0) * 100)}% of the start, at ${d.settings.rente.endAge} (today’s euros)`, `${Math.round((sim.endRatio ?? 0) * 100)} % du départ, à ${d.settings.rente.endAge} ans (euros d’aujourd’hui)`)],
  ];
  $('#rente-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub" title="${esc(s)}">${esc(s)}</div></div>`).join('');
  $('#rente-scenarios').innerHTML = `<thead><tr><th>${tr('Scenario', 'Scénario')}</th><th class="num">${tr('Net worth at retirement', 'Patrimoine à la rente')}</th><th class="num">${tr('In today’s euros', 'En euros d’aujourd’hui')}</th><th class="num" title="${esc(tr(`Monthly net withdrawal that lasts until age ${d.settings.rente.endAge}, same assumptions as the curve`, `Retrait net mensuel qui tient jusqu’à ${d.settings.rente.endAge} ans, mêmes hypothèses que la courbe`))}">${tr('Possible net income', 'Revenu net possible')}</th><th class="num">${tr('Goal covered', 'Objectif couvert')}</th></tr></thead><tbody>${
    sim.scenarios
      .map((s) => `<tr${s.key === sim.main ? ' class="current"' : ''}><td>${esc(s.label)}${s.key === sim.main ? ` <small>${tr('curve below', 'courbe ci-dessous')}</small>` : ''}</td><td class="num">${euro(s.capital)}</td><td class="num">${euro(s.capitalToday)}</td><td class="num">${euro(s.income)} ${tr('/ month', '/ mois')}</td><td class="num"><span class="coverage ${s.coverage >= 1 ? 'ok' : 'ko'}">${pct(s.coverage * 100, 0)}</span></td></tr>`)
      .join('') || `<tr><td colspan="5" class="muted">${tr('Fill in the projection (Projection tab).', 'Renseignez la projection (onglet Projection).')}</td></tr>`
  }</tbody>`;
  const r = d.settings.rente;
  const ry = Number(r.reserveYears) || 0;
  $('#rente-reached').textContent = tr(
    `Safety reserve included in the capital: ${euro(sim.reserve)} (${ry} year${ry > 1 ? 's' : ''} of withdrawals, invested at ${pct(r.reserveReturn ?? 3, 1)}). Real return: ${pct(sim.realReturn, 2)} outside the reserve, ${pct(sim.reserveRealReturn, 2)} for the reserve, ${pct(sim.blendedRealReturn, 2)} on average. Fixed withdrawal at the start of each year, equal to the gross need: the capital stays stable with a withdrawal of at most ${pct(sim.stableRate, 2)}. Possible net income: what the capital lets you withdraw each year until age ${r.endAge} with these assumptions. Capital needed: the larger of ${euro(sim.neededByRate)} (${pct(Number(r.withdrawalRate) || 0, 1)} withdrawal rate)${sim.lastingCapital ? ` and ${euro(sim.lastingCapital)} (what lasts until age ${r.endAge}, i.e. a ${pct(sim.lastingRate, 2)} withdrawal)` : ''}.`,
    `Réserve de sécurité incluse dans le capital : ${euro(sim.reserve)} (${String(ry).replace('.', ',')} an${ry > 1 ? 's' : ''} de retraits, placée à ${pct(r.reserveReturn ?? 3, 1)}). Rendement réel : ${pct(sim.realReturn, 2)} hors réserve, ${pct(sim.reserveRealReturn, 2)} pour la réserve, ${pct(sim.blendedRealReturn, 2)} en moyenne. Retrait fixe en début d’année, égal au besoin brut : le capital reste stable avec un retrait de ${pct(sim.stableRate, 2)} au plus. Revenu net possible : ce que le capital permet de retirer chaque année jusqu’à ${r.endAge} ans avec ces hypothèses. Capital nécessaire : le plus grand montant entre ${euro(sim.neededByRate)} (taux de retrait de ${pct(Number(r.withdrawalRate) || 0, 1)})${sim.lastingCapital ? ` et ${euro(sim.lastingCapital)} (ce qui tient jusqu’à ${r.endAge} ans, soit un retrait de ${pct(sim.lastingRate, 2)})` : ''}.`,
  );
  const verdict = renteVerdict(sim);
  const vEl = $('#rente-verdict');
  vEl.className = `rente-verdict ${verdict?.level || ''}`;
  vEl.innerHTML = verdict ? `<b>${esc(verdict.title)}</b><span>${esc(verdict.text)}</span>` : '';
  const lineColor = css(verdict?.level === 'bad' ? '--error-border' : verdict?.level === 'warn' ? '--warn-border' : verdict?.level === 'ok' ? '--ok' : '--accent');
  destroy('rente');
  state.charts.rente = new Chart($('#chart-rente'), {
    type: 'line',
    data: {
      labels: sim.points.map((p) => tr(`${p.age} yrs`, `${p.age} ans`)),
      datasets: [
        { label: tr('Capital at start of year (today’s euros)', 'Capital en début d’année (euros d’aujourd’hui)'), data: sim.points.map((p) => p.capital), borderColor: lineColor, backgroundColor: `${lineColor}22`, fill: 'origin', pointRadius: 0, pointHoverRadius: 4, borderWidth: 2, tension: 0.2 },
        { label: tr('Capital needed', 'Capital nécessaire'), data: sim.points.map(() => sim.needed), borderColor: css('--text-3'), borderDash: [3, 3], borderWidth: 1.5, pointRadius: 0 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 2 } }, tooltip: tooltipEuro },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 12, maxRotation: 0 } }, y: { beginAtZero: true, ticks: { callback: (v) => compact(v) } } },
    },
  });
  $('#rente-table').innerHTML = `<thead><tr><th>${tr('Age', 'Âge')}</th><th class="num">${tr('Starting capital', 'Capital début')}</th><th class="num">${tr('Gross withdrawal', 'Retrait brut')}</th><th class="num">${tr('Of which reserve', 'Dont réserve')}</th><th class="num">${tr('Real return', 'Rendement réel')}</th><th class="num">${tr('Ending capital', 'Capital fin')}</th></tr></thead><tbody>${sim.table
    .map((t) => `<tr><td>${t.age}</td><td class="num">${euro(t.begin)}</td><td class="num">${euro(t.draw)}</td><td class="num">${euro(t.reserve)}</td><td class="num">${euro(t.gain)}</td><td class="num">${euro(t.end)}</td></tr>`)
    .join('')}</tbody>`;
}

export {
  RENTE_SLIDERS, TAX_SLIDER, mcParams, renderMonteCarlo, renderMonteCarloParams, renderProjection, renderProjectionNumbers, renderRente, renderRenteSliders, scheduleMonteCarlo, setSetting,
};
