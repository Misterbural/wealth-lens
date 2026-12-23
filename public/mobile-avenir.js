/* global Chart */
// Onglet Avenir de l'appli mobile : objectifs (montant à une date, positions rattachées),
// projection (bilan par année, Monte-Carlo, paramètres de la courbe) et rente.
import {
  addMonths, ASSET_CLASSES, defaultMonteCarlo, isMonth, toTodayEuros, monthEnd, monthIndex, monthlyLogReturns, monthsBetween, pocketLeverages, positionValue,
  isLongTerm, linkToGoal, RENTE_DEFAULTS, renteVerdict, simulateRente, status, TAX_RULES, totals, weightedReturn, withdrawalTax, yearlyReview,
} from '/patrimoine-model.js';
import { describeRequired, goalAllocation, goalAllocationAdvice, goalsOverview, requiredReturn } from '/patrimoine-goals.js';
import { renteProfile } from '/patrimoine-ledger.js';
import { runMonteCarlo } from '/mc-run.js';
import { loadedPrices, loadPrices } from '/mobile-perf.js';
import * as backtest from '/mobile-backtest.js';
import {
  $, bindChartTouch, chartDefaults, cls, compact, confirmTap, css, curve, esc, euro, getSetting, goalMonth, hooks, kpi, labelClass, locale, monthName, months, nf, num,
  openSheet, pct, plural, pref, readoutHtml, refreshSheet, save, seg, setPref, setSetting, sheetOpen, signedEuro, signedPct, srow, state, subtabs,
  timeScales, toast, TODAY, tr, valueAt, hoverLine, maskText,
} from '/mobile-core.js';

const VALID_SUBS = new Set(['objectifs', 'projection', 'rente', 'backtest']);
const savedSub = pref('av-sub', null);
const local = {
  sub: VALID_SUBS.has(savedSub) ? savedSub : 'objectifs',
  subExplicit: VALID_SUBS.has(savedSub),
  goal: null, form: null, mc: null, seed: 42, mcUnit: 'courants', histories: null, scenario: 'projection', yearsAll: false,
};
const goalReturns = () => state.data.settings.projection.returns || {};
const rateText = (r) => (r === null || r === undefined ? '—' : r === Infinity ? tr('Unreachable', 'Inatteignable') : r === -Infinity || r <= 0 ? tr('None', 'Aucun') : `${pct(r)} / ${tr('yr', 'an')}`);
const monthTs = (m) => Date.parse(monthEnd(m));
const LEVEL = { ok: 'ok', warn: 'warn', bad: 'alert-red' };

function effectiveSub() {
  if (!local.subExplicit && state.data && !(state.data.goals || []).length) return 'projection';
  return local.sub;
}

export function render() {
  const sub = effectiveSub();
  $('#main').innerHTML = `<section class="screen">
    ${subtabs('data-av-sub', [['objectifs', tr('Goals', 'Objectifs')], ['projection', 'Projection'], ['rente', tr('Drawdown', 'Rente')], ['backtest', 'Backtest']], sub)}
    ${sub === 'objectifs' ? goalsHtml() : sub === 'projection' ? projectionHtml() : sub === 'backtest' ? backtest.html() : renteHtml()}
  </section>`;
  if (sub === 'projection') drawMonteCarlo();
  if (sub === 'rente') drawRente();
  if (sub === 'backtest') backtest.draw();
}

export const getSub = () => effectiveSub();
export function setSub(sub) {
  if (!VALID_SUBS.has(sub)) return;
  local.sub = sub;
  local.subExplicit = true;
  setPref('av-sub', sub);
}

export function openBacktest() {
  backtest.useTarget();
  setSub('backtest');
}

// ------------------------------------------------------------------ goals

const statuses = () => goalsOverview(state.data.goals || [], state.data.positions, goalReturns(), TODAY);

function goalsHtml() {
  const list = statuses();
  return `${list.map((g) => `<button type="button" class="card goal" data-av-goal="${esc(g.key)}">
      <div class="t"><b>${esc(g.name)}</b><span class="vchip ${g.level}">${esc(g.verdict)}</span></div>
      <div class="track"><i class="${g.progress >= 100 ? 'ok' : ''}" style="width:${g.progress.toFixed(1)}%"></i></div>
      <div class="gl"><span>${euro(g.current)} ${esc(tr('of', 'sur'))} ${euro(g.target)}</span><span>${pct(g.progress, 0)}</span></div>
      <div class="gl muted"><span>${g.due ? `${monthName(g.due)}${g.monthsLeft ? ` · ${months(g.monthsLeft)}` : ''}` : esc(tr('No deadline', 'Sans échéance'))}</span><span>${esc(tr('Needs', 'Il faut'))} ${rateText(g.requiredNow)}</span></div>
    </button>`).join('') || `<div class="card empty" style="margin-top:12px">${esc(tr('No goals yet. A goal is a target amount by a date (e.g. home down payment), funded by linked holdings and monthly savings.', 'Aucun objectif pour l’instant. Un objectif : un montant à atteindre à une date (un apport immobilier, 30 000 € en 2029), financé par des positions existantes et des apports.'))}</div>`}
    <button type="button" class="btn block primary" data-av-newgoal>${esc(tr('+ New goal', '+ Nouvel objectif'))}</button>`;
}

function pickHtml(isOn, ownKey) {
  const goals = state.data.goals || [];
  const nameOf = (k) => goals.find((g) => g.key === k)?.name || tr('another goal', 'un autre objectif');
  const groups = new Map();
  state.data.positions.forEach((p, i) => {
    if (!p.label?.trim()) return;
    const env = p.envelope || tr('No account', 'Sans enveloppe');
    if (!groups.has(env)) groups.set(env, []);
    groups.get(env).push([p, i]);
  });
  return [...groups].map(([env, rows]) => `<div class="pick-env">${esc(env)}</div>${rows.map(([p, i]) => {
    const other = p.goal && p.goal !== ownKey && goals.some((g) => g.key === p.goal);
    return `<label class="switch-row"><span>${esc(p.label)}<small>${esc(p.assetClass || '')} · ${euro(positionValue(p))}${other ? ` · ${esc(tr(`linked to "${nameOf(p.goal)}"`, `déjà sur « ${nameOf(p.goal)} »`))}` : ''}</small></span><input id="av-pick-${i}" name="av-pick-${i}" type="checkbox" class="switch" data-av-pick="${i}" ${isOn(p, i) ? 'checked' : ''}></label>`;
  }).join('')}`).join('') || `<p class="empty">${esc(tr('No positions.', 'Aucune position.'))}</p>`;
}

function goalSheet() {
  const goals = state.data.goals || [];
  const i = goals.findIndex((g) => g.key === local.goal);
  const g = goals[i];
  const st = statuses().find((x) => x.key === local.goal);
  if (!g || !st) return `<p class="empty">${esc(tr('Goal not found.', 'Objectif introuvable.'))}</p>`;
  const d = describeRequired(st.requiredNow, goalReturns(), st.monthsLeft);
  const fld = (k, label, type) => `<label class="field">${esc(label)}<input id="av-gfield-${k}" name="av-gfield-${k}" data-av-gfield="${k}" type="${type}" ${type === 'number' ? 'inputmode="decimal" step="any" min="0"' : ''} value="${esc(g[k] ?? '')}"></label>`;
  return `<h3>${esc(g.name)}</h3><div class="sub"><span class="vchip ${st.level}">${esc(st.verdict)}</span></div>
    <div class="track" style="margin-top:12px"><i class="${st.progress >= 100 ? 'ok' : ''}" style="width:${st.progress.toFixed(1)}%"></i></div>
    <div class="gl"><span>${euro(st.current)} ${esc(tr('of', 'sur'))} ${euro(st.target)}</span><span>${pct(st.progress, 0)}</span></div>
    <div class="kgrid">
      ${kpi(tr('Required return', 'Rendement nécessaire'), rateText(st.requiredNow), st.monthsLeft ? `${tr('by', 'd’ici')} ${monthName(st.due)}, ${euro(st.monthly)}/${tr('mo', 'mois')}` : st.due ? tr('Deadline reached', 'Échéance atteinte') : tr('Deadline?', 'Échéance ?'))}
      ${kpi(tr('Expected return', 'Rendement attendu'), st.expected === null ? '—' : `${pct(st.expected)} / ${tr('yr', 'an')}`, st.byClass.map((c) => `${c.name} ${pct(c.share, 0)}`).join(' · ') || tr('Based on holdings', 'Selon les positions'))}
      ${kpi(`Projection · ${st.due ? monthName(st.due) : '—'}`, st.projection === null ? '—' : euro(st.projection), st.projection === null ? '' : `${st.projection >= st.target ? tr('ahead by', 'cible dépassée de') : tr('short by', 'manque')} ${euro(Math.abs(st.projection - st.target))}`, st.projection === null ? '' : st.projection >= st.target ? 'pos' : 'neg')}
      ${kpi(tr('Linked holdings', 'Positions rattachées'), String(st.linked.length), st.linked.length ? euro(st.current) : tr('from initial capital', 'calcul depuis l’apport initial'))}
    </div>
    ${st.requiredNow !== null && st.monthsLeft > 0 && st.current < st.target ? `<div class="aitem ${LEVEL[d.level] || ''}" style="margin-top:8px"><b>${esc(tr('Required:', 'Il faut :'))} ${rateText(st.requiredNow)}</b><p>${esc(d.text)}</p></div>` : ''}
    ${st.notes.map((t) => `<div class="aitem ${st.level === 'bad' ? 'alert-red' : 'warn'}" style="margin-top:8px"><b>${esc(tr('Watch out', 'À surveiller'))}</b><p>${esc(maskText(t))}</p></div>`).join('')}
    ${goalAllocHtml(g, st)}
    <h2>${esc(tr('Settings', 'Réglages'))}</h2>
    ${fld('name', tr('Name', 'Nom'), 'text')}${fld('target', tr('Target amount (€)', 'Montant cible (€)'), 'number')}${fld('due', tr('Deadline', 'Échéance'), 'month')}${fld('initial', tr('Starting capital (€)', 'Capital de départ (€)'), 'number')}${fld('monthly', tr('Monthly contribution (€)', 'Apport mensuel (€)'), 'number')}${fld('start', tr('Start', 'Début'), 'month')}
    <h2>${esc(tr('Linked holdings', 'Positions rattachées'))}</h2>
    ${pickHtml((p) => p.goal === g.key, g.key)}
    <button type="button" class="btn block ghost" data-av-goaldel>${esc(tr('Delete goal', 'Supprimer l’objectif'))}</button>`;
}

function goalAllocHtml(g, st) {
  const a = goalAllocation(g, state.data.positions);
  const adv = goalAllocationAdvice(st, goalReturns());
  const advPct = new Map(adv.mix.map((m) => [m.name, m.pct]));
  const names = [...new Set([...a.rows.map((r) => r.name), ...adv.mix.map((m) => m.name)])];
  const same = adv.mix.every((m) => Number(g.alloc?.[m.name]) === m.pct) && Object.keys(g.alloc || {}).every((k) => advPct.has(k) || !Number(g.alloc[k]));
  const monthlyTip = adv.monthlyNeeded !== null && adv.monthlyNeeded > st.monthly + 0.5 ? ` ${tr(`With this mix, you'd need about ${euro(Math.ceil(adv.monthlyNeeded))}/mo.`, `Avec ce dosage, il faudrait verser environ ${euro(Math.ceil(adv.monthlyNeeded))} par mois.`)}` : '';
  return `<h2>Allocation</h2>
    <div class="galloc"><div class="gh"><span>${esc(tr('Class', 'Classe'))}</span><span>${esc(tr('Current', 'Actuel'))}</span><span>${esc(tr('Target', 'Cible'))}</span><span>${esc(tr('Advice', 'Conseil'))}</span></div>${names
      .map((n, idx) => {
        const r = a.rows.find((x) => x.name === n) || { pct: 0, current: 0, targetPct: null };
        return `<div class="gr"><span>${esc(n)}<small>${euro(r.current)}</small></span><b>${pct(r.pct, 0)}</b>
          <input id="av-galloc-${idx}" name="av-galloc-${idx}" type="number" inputmode="decimal" min="0" max="100" step="5" value="${r.targetPct ?? ''}" placeholder="—" data-av-galloc="${esc(n)}" aria-label="Target ${esc(n)} (%)">
          <span class="muted">${advPct.has(n) ? pct(advPct.get(n), 0) : '—'}</span></div>`;
      })
      .join('')}</div>
    <div class="aitem ${LEVEL[adv.level] || ''}" style="margin-top:8px"><b>${esc(tr('Advice:', 'Conseil :'))} ${esc(adv.mix.map((m) => `${m.name} ${pct(m.pct, 0)}`).join(' · '))}</b><p>${esc(maskText(adv.text + monthlyTip))}</p></div>
    ${same ? '' : `<button type="button" class="btn block" data-av-gapply>${esc(tr('Apply advice as target', 'Prendre le conseil comme cible'))}</button>`}`;
}

function goalPreview() {
  const f = local.form;
  const pickedValue = [...f.picked].map((i) => state.data.positions[i]).filter(Boolean).reduce((s, p) => s + positionValue(p), 0);
  const target = num(f.target);
  if (!target || !isMonth(f.due)) return '';
  const n = monthsBetween(TODAY, f.due);
  if (n <= 0) return `<div class="aitem warn"><p>${esc(tr('Pick a deadline after this month.', 'Choisissez une échéance après ce mois-ci.'))}</p></div>`;
  const req = requiredReturn(pickedValue + (num(f.initial) ?? 0), num(f.monthly) ?? 0, target, n);
  const d = describeRequired(req, goalReturns(), n);
  return `<div class="aitem ${LEVEL[d.level] || ''}"><b>${esc(tr('Required return:', 'Rendement nécessaire :'))} ${rateText(req)} (${months(n)})</b><p>${esc(d.text)}</p></div>`;
}

function newGoalSheet() {
  const f = local.form;
  const picked = [...f.picked].map((i) => state.data.positions[i]).filter(Boolean);
  const pickedValue = picked.reduce((s, p) => s + positionValue(p), 0);
  const preview = goalPreview();
  const fld = (k, label, type, ph = '') => `<label class="field">${esc(label)}<input id="av-nfield-${k}" name="av-nfield-${k}" data-av-nfield="${k}" type="${type}" ${type === 'number' ? 'inputmode="decimal" step="any" min="0"' : ''} value="${esc(f[k])}" placeholder="${esc(ph)}"></label>`;
  return `<h3>${esc(tr('New goal', 'Nouvel objectif'))}</h3><div class="sub">${esc(tr('A target amount by a date, funded by existing holdings, an initial deposit, and monthly savings.', 'Un montant à atteindre à une date, financé par des positions existantes, un apport de départ et un apport chaque mois.'))}</div>
    ${fld('name', tr('Name', 'Nom'), 'text', tr('e.g. Home down payment', 'Ex. Apport immobilier'))}${fld('target', tr('Target amount (€)', 'Montant cible (€)'), 'number')}${fld('due', tr('Deadline', 'Échéance'), 'month')}${fld('initial', tr('Initial capital (€)', 'Apport initial (€)'), 'number', '0')}${fld('monthly', tr('Monthly contribution (€)', 'Apport mensuel (€)'), 'number', '0')}
    <div id="av-preview">${preview}</div>
    <h2>${esc(tr('Link existing holdings', 'Partir de positions existantes'))} <span class="muted">${picked.length ? `${plural(picked.length, tr('holding', 'position'), tr('holdings', 'positions'))} · ${euro(pickedValue)}` : ''}</span></h2>
    ${pickHtml((p, i) => f.picked.has(i), null)}
    <button type="button" class="btn block primary" data-av-creategoal>${esc(tr('Create goal', 'Créer l’objectif'))}</button>`;
}

function createGoal() {
  const f = local.form;
  const name = f.name.trim();
  const target = num(f.target);
  if (!name || !target || (f.due && !isMonth(f.due))) return toast(tr('Name and target amount required', 'Nom et montant cible attendus'));
  const picked = [...f.picked].map((i) => state.data.positions[i]).filter(Boolean);
  const key = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const initial = (num(f.initial) ?? 0) + picked.reduce((s, p) => s + positionValue(p), 0);
  state.data.goals ||= [];
  state.data.goals.push({ key, name, target, due: f.due || null, start: TODAY, initial: Math.round(initial * 100) / 100, monthly: num(f.monthly) ?? 0, comment: null });
  for (const p of picked) linkToGoal(p, key);
  save('goals', 0);
  if (picked.length) save('positions', 0);
  toast(tr('Goal created', 'Objectif créé'));
  history.back();
}

// ------------------------------------------------------------------ projection

function projectionHtml() {
  const d = state.data;
  const c = curve();
  const st = status(c, goalMonth());
  const goalLbl = d.settings.projection.goalLabel || monthName(goalMonth());
  const review = yearlyReview(c).reverse();
  const shownYears = local.yearsAll ? review : review.slice(0, 4);
  return `<div class="kgrid">
      ${kpi(tr('Expected return', 'Rendement attendu'), pct(c.annualReturn, 2), tr('weighted by target', 'pondéré par la cible'))}
      ${kpi(tr('Expected at last snapshot', 'Courbe au dernier relevé'), st ? compact(st.theoretical) : '—', st ? `${tr('actual', 'réel')} ${monthName(st.lastMonth)}: ${compact(st.lastReal)}` : '')}
      ${kpi(`${tr('Expected', 'Courbe')} · ${esc(goalLbl)}`, st ? compact(st.goalTheoretical) : '—', `${tr('goal', 'objectif')} ${monthName(goalMonth())}`)}
      ${kpi(`Projection · ${esc(goalLbl)}`, st?.goalProjection ? compact(st.goalProjection) : '—', tr('from last snapshot', 'depuis le dernier relevé'))}
    </div>
    <button type="button" class="btn block" data-av-params>${esc(tr('Curve parameters & contributions', 'Paramètres de la courbe et apports'))}</button>

    <h2>${esc(tr('Monte Carlo simulation', 'Simulation de Monte-Carlo'))} <button type="button" class="link" data-av-rerun>${esc(tr('Re-roll', 'Nouveau tirage'))}</button></h2>
    <div class="card" id="mc-card"><p class="empty">${esc(tr('Computing…', 'Calcul…'))}</p></div>

    <h2>${esc(tr('Annual review', 'Bilan par année'))}</h2>
    ${shownYears.map((r) => `<div class="card yr">
      <div class="t"><b>${esc(r.label)}</b><span class="vchip ${r.gap >= 0 ? 'ok' : 'bad'}">${esc(r.verdict)}</span></div>
      <div class="nums"><div>${esc(tr('Progress', 'Progression'))}<b>${signedEuro(r.progress)}</b></div><div>${esc(tr('Expected', 'Attendue'))}<b>${signedEuro(r.expected)}</b></div><div>${esc(tr('Gap', 'Écart'))}<b class="${cls(r.gap)}">${signedEuro(r.gap)}</b></div></div>
      <div class="gl muted"><span>${compact(r.start)} → ${compact(r.end)} (${monthName(r.endMonth)})</span><span class="${cls(r.gapPct)}">${signedPct(r.gapPct)} ${esc(tr('of start', 'du début'))}</span></div>
    </div>`).join('') || `<div class="card empty">${esc(tr('At least one year-end snapshot after the curve start is required.', 'Il faut au moins un relevé de fin d’année après le départ de la courbe.'))}</div>`}
    ${review.length > shownYears.length ? `<button type="button" class="more" data-av-years>${esc(tr(`Show all ${review.length} years`, `Afficher les ${review.length} années`))}</button>` : ''}
    ${!(d.goals || []).length ? `<button type="button" class="card av-goal-bridge" data-av-go-goals><span><b>${esc(tr('A dated project to fund?', 'Un projet daté à financer ?'))}</b><small>${esc(tr('Create a goal in Goals', 'Créez un objectif dans Objectifs'))}</small></span><span class="chev" aria-hidden="true">›</span></button>` : ''}`;
}

// Historiques mensuels en euros, chargés une fois (MSCI World net depuis 2000, S&P 500 avant).
async function loadHistories() {
  if (local.histories?.loading || local.histories?.msci) return;
  if (local.histories?.triedAt && Date.now() - local.histories.triedAt < 15_000) return;
  const first = !local.histories;
  const prevSp = local.histories?.sp || null;
  local.histories = { loading: first, msci: null, sp: prevSp, triedAt: Date.now() };
  const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [msci, sp] = await Promise.all([
    get('/data/msci-world-eur-net-monthly.json'),
    prevSp ? Promise.resolve(prevSp) : get('/data/sp500-eur-tr-monthly-1971-2000.json'),
  ]);
  local.histories = { msci, sp, triedAt: Date.now() };
  if ((first || msci) && state.tab === 'avenir' && local.sub === 'projection' && !sheetOpen()) hooks.render();
}
function equityHistory(start) {
  const { msci, sp } = local.histories || {};
  if (!msci) return null;
  const tail = monthlyLogReturns(msci.levels);
  if (String(start) === '2001' || !sp || sp.end !== '2000-12' || msci.start !== '2000-12') return { returns: tail, start: msci.start, end: msci.end, long: false };
  return { returns: [...monthlyLogReturns(sp.levels), ...tail], start: sp.start, end: msci.end, long: true };
}
const mcParams = () => (local.mc ||= defaultMonteCarlo(state.data.targets));

function renteTax() {
  const r = state.data.settings.rente;
  if (r.taxMode === 'manuel') return { mode: 'manuel', rate: Number(r.tax) || 0, lines: [] };
  loadPrices(); // versements restants après un retrait
  const d = state.data;
  const profile = renteProfile({ positions: d.positions, movements: d.movements, accounts: d.accounts, prices: loadedPrices() || [], settings: d.settings, curve: curve(), goal: goalMonth(), today: TODAY });
  const autoShare = profile.gainShare;
  const manual = num(r.gainShare);
  const gainShare = manual === null ? autoShare : manual / 100;
  return { mode: 'auto', ...withdrawalTax({ mix: profile.mix, gainShare, netYearly: (Number(r.incomeMonthly) || 0) * 12, scpiTax: r.scpiTax ?? 20, avAllowance: r.avAllowance ?? 4600 }), gainShare, autoShare, peaFull: profile.peaFull, peaFirst: profile.peaFirst };
}

let mcRun = 0;
function drawMonteCarlo() {
  const box = $('#mc-card');
  if (!box) return;
  loadHistories();
  const d = state.data;
  const goal = goalMonth();
  if (monthIndex(goal) <= monthIndex(TODAY)) {
    mcRun++;
    box.innerHTML = `<p class="empty">${esc(tr('Set a future target date in curve parameters.', 'Renseignez un objectif dans le futur (paramètres de la courbe).'))}</p>`;
    return;
  }
  const mc = mcParams();
  const hist = equityHistory(mc.historyStart);
  if (mc.method !== 'normale' && local.histories?.loading) {
    mcRun++;
    box.innerHTML = `<p class="empty">${esc(tr('Loading market history…', 'Chargement de l’historique des marchés…'))}</p>`;
    return;
  }
  const tax = renteTax();
  const needs = simulateRente(d.settings.rente, { fiMonth: goal, today: TODAY, scenarios: [], projectionRows: [], taxRate: tax.rate });
  const token = ++mcRun;
  // Calcul dans un Worker : l'écran reste fluide pendant le calcul.
  if (!box.querySelector('canvas')) box.innerHTML = `<p class="empty">${esc(tr('Running simulation…', 'Calcul de la simulation…'))}</p>`;
  runMonteCarlo({
    settings: { ...d.settings, monteCarlo: mc }, targets: d.targets, plan: d.targetPlan, startMonth: TODAY, startCapital: totals(d.positions).total, endMonth: goal,
    seed: local.seed, threshold: needs.needed, thresholdGrowth: Number(d.settings.rente.inflation) || 0, equityHistory: mc.method === 'normale' ? null : hist?.returns, leverages: pocketLeverages(d.positions, d.targets),
  }).then((raw) => {
    const card = $('#mc-card');
    if (raw && token === mcRun && card) paintMonteCarlo(card, raw, { d, goal, needs, mc, hist });
  }).catch((err) => {
    const card = $('#mc-card');
    if (token === mcRun && card) card.innerHTML = `<p class="empty">${esc(tr('Simulation unavailable:', 'Simulation impossible :'))} ${esc(err.message)}</p>`;
  });
}

function paintMonteCarlo(box, raw, { d, goal, needs, mc, hist }) {
  // Tous les montants dans la même unité : euros courants (comme la courbe) ou d'aujourd'hui (comme la rente).
  const today = local.mcUnit === 'aujourdhui';
  const r = today ? toTodayEuros(raw, TODAY) : raw;
  const conv = (month, v) => (today ? r.deflate(month, v) : v);
  const goalLbl = d.settings.projection.goalLabel || monthName(goal);
  const prob = r.probability === null ? '—' : pct(r.probability * 100, 0);
  box.innerHTML = `${seg('data-av-mcmethod', [['historique', tr('Real history', 'Historique réel')], ['normale', tr('My assumptions', 'Mes hypothèses')]], r.method === 'historique' ? 'historique' : 'normale')}
    ${seg('data-av-mcunit', [['courants', tr('Nominal euros', 'Euros courants')], ['aujourdhui', tr('Today’s euros', 'Euros d’aujourd’hui')]], local.mcUnit, 'style="margin-top:6px"')}
    <div class="kgrid mc-kgrid">
      ${kpi(`${tr('Median', 'Médiane')} · ${esc(goalLbl)}`, compact(r.final.p50), tr('1 in 2 does better', '1 sur 2 fait mieux'))}
      ${kpi(tr('Chance of reaching income', 'Chances d’atteindre la rente'), prob, r.goal === null ? tr('configure retirement income', 'rente à paramétrer') : `${tr('target', 'seuil')} ${compact(r.goal)}`)}
      ${kpi(tr('Low case (P25)', 'Scénario bas (P25)'), compact(r.final.p25), tr('3 in 4 do better', '3 sur 4 font mieux'))}
      ${kpi(tr('High case (P75)', 'Scénario haut (P75)'), compact(r.final.p75), tr('1 in 4 does better', '1 sur 4 fait mieux'))}
      ${kpi(tr('Cautious case (P10)', 'Scénario prudent (P10)'), compact(r.final.p10), tr('9 in 10 do better', '9 sur 10 font mieux'))}
      ${kpi(tr('Favorable case (P90)', 'Scénario favorable (P90)'), compact(r.final.p90), tr('1 in 10 does better', '1 sur 10 fait mieux'))}
      ${kpi(tr('Capital needed (income)', 'Capital nécessaire (rente)'), r.goal === null ? '—' : compact(r.goal), r.goal === null ? '' : today ? `${compact(raw.goal)} ${tr('in', 'en')} ${goal.slice(0, 4)}` : `${compact(needs.needed)} ${tr('today', 'aujourd’hui')}`)}
      ${kpi(tr('Below start + contributions', 'Sous départ + apports'), pct(r.belowContributed * 100, 0), `${tr('start + contributions:', 'départ + apports :')} ${compact(r.final.contributed)}`)}
    </div>
    <div class="chart-box tall"><canvas id="chart-mc" aria-label="${esc(tr('Monte Carlo simulation: drag to read values', 'Simulation de Monte-Carlo : glissez le doigt pour lire les valeurs'))}"></canvas></div>
    <div class="readout" id="mc-readout"></div>
    <p class="note">${r.paths.toLocaleString(locale())} ${esc(tr('paths, volatility', 'trajectoires, volatilité'))} ${pct(r.volatility, 1)}. ${r.method === 'historique'
      ? esc(tr(`Equities replay real EUR market history (${hist ? `${monthName(hist.start)} to ${monthName(hist.end)}` : ''}) in ${r.blockMonths}-month blocks, recentered on your expected return: crashes and rebounds are preserved.${r.equityLeverage > 1.005 ? ` Replayed months are amplified by your target’s leverage (${pct(r.equityLeverage * 100, 0)} equity exposure), with the same expected return.` : ''}`, `Les actions rejouent l’histoire réelle des marchés en euros (${hist ? `${monthName(hist.start)} à ${monthName(hist.end)}` : ''}) par blocs de ${r.blockMonths} mois, recentrée sur votre rendement attendu : krachs et rebonds sont conservés.${r.equityLeverage > 1.005 ? ` Les mois rejoués sont amplifiés par le levier de votre cible (${pct(r.equityLeverage * 100, 0)} d’exposition actions), à rendement attendu inchangé.` : ''}`))
      : esc(tr('Independent monthly log-normal returns: this method underestimates extreme crashes.', 'Rendements log-normaux indépendants d’un mois sur l’autre : cette méthode sous-estime les krachs extrêmes.'))} ${esc(tr('Dark band: middle 50%, light band: 80%.', 'Zone foncée : la moitié des trajectoires, zone claire : 80 %.'))} ${today
      ? esc(tr(`Amounts in today’s euros: deflated by cumulative inflation (${pct(raw.inflation, 1)}/yr), including start + contributions and target capital.`, `Montants en euros d’aujourd’hui : tous divisés par l’inflation cumulée (${pct(raw.inflation, 1)} par an), départ + apports et capital nécessaire compris.`))
      : esc(tr(`Amounts in nominal euros (before inflation), matching the curve: target capital is indexed to inflation (${pct(raw.inflation, 1)}/yr).`, `Montants en euros courants (inflation non déduite), comme la courbe : le capital nécessaire pour la rente est indexé sur l’inflation (${pct(raw.inflation, 1)} par an).`))}</p>
    <button type="button" class="btn block" data-av-mcparams>${esc(tr('Simulation assumptions', 'Hypothèses de la simulation'))}</button>`;
  const accent = css('--series-1');
  const pts = (k) => r.rows.map((row) => ({ x: monthTs(row.month), y: row[k] }));
  const c = curve();
  const proj = c.rows.filter((row) => monthIndex(row.month) >= monthIndex(TODAY) && row.projection !== null).map((row) => ({ x: monthTs(row.month), y: conv(row.month, row.projection) }));
  const series = [
    { label: 'P10', data: pts('p10'), borderWidth: 0, fill: false, key: 'p10' },
    { label: 'P90', data: pts('p90'), borderWidth: 0, backgroundColor: `${accent}1f`, fill: 0, key: 'p90' },
    { label: 'P25', data: pts('p25'), borderWidth: 0, fill: false, key: 'p25' },
    { label: 'P75', data: pts('p75'), borderWidth: 0, backgroundColor: `${accent}40`, fill: 2, key: 'p75' },
    { label: tr('Median', 'Médiane'), data: pts('p50'), borderColor: accent, borderWidth: 2.2, key: 'p50' },
    { label: tr('Deterministic', 'Sans aléa'), data: proj, borderColor: css('--series-3'), borderWidth: 1.5, borderDash: [6, 4], dash: true, key: 'proj' },
    { label: tr('Start + contrib.', 'Départ + apports'), data: pts('contributed'), borderColor: css('--text-3'), borderWidth: 1.2, borderDash: [2, 3], dash: true, key: 'paid' },
    ...(r.goal === null ? [] : [{ label: tr('Income target', 'Rente'), data: pts('needed'), borderColor: css('--warn'), borderWidth: 1.4, borderDash: [8, 4], dash: true, key: 'need' }]),
  ];
  const min = monthTs(TODAY);
  const max = monthTs(goal);
  chartDefaults();
  const canvas = $('#chart-mc');
  const chart = new Chart(canvas, {
    type: 'line',
    data: { datasets: series.map((s) => ({ pointRadius: 0, tension: 0.1, ...s })) },
    plugins: [hoverLine],
    options: { maintainAspectRatio: false, parsing: false, animation: false, events: [], plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: timeScales({ min, max, yMin: 0 }) },
  });
  state.charts.push(chart);
  const readout = (hx) => {
    const x = hx ?? max;
    const v = (k) => {
      const s = series.find((it) => it.key === k);
      return s ? valueAt(s.data, x) : null;
    };
    const items = [
      { label: 'P90', color: `${accent}80`, y: v('p90') },
      { label: 'P75', color: `${accent}b0`, y: v('p75') },
      { label: tr('Median', 'Médiane'), color: accent, y: v('p50') },
      { label: 'P25', color: `${accent}b0`, y: v('p25') },
      { label: 'P10', color: `${accent}80`, y: v('p10') },
      { label: tr('Deterministic', 'Sans aléa'), color: css('--series-3'), dash: true, y: v('proj') },
      { label: tr('Start + contrib.', 'Départ + apports'), color: css('--text-3'), dash: true, y: v('paid') },
      { label: tr('Income target', 'Rente'), color: css('--warn'), dash: true, y: v('need') },
    ].filter((it) => Number.isFinite(it.y)).map((it) => ({ ...it, value: compact(it.y) }));
    $('#mc-readout').innerHTML = readoutHtml(hx === null ? `${tr('At goal', 'À l’objectif')} · ${monthName(goal)}` : monthName(new Date(x).toISOString().slice(0, 7)), items);
  };
  readout(null);
  bindChartTouch(canvas, chart, { min, max, onRead: readout });
}

function mcSheet() {
  const mc = mcParams();
  const theory = mc.method === 'normale';
  const used = new Set(state.data.targets.filter((t) => t.kind === 'class' && Number(t.pct) > 0).map((t) => t.name));
  const shown = ASSET_CLASSES.filter((c) => (used.has(c) || c === 'Actions') && !(c === 'Actions' && !theory));
  const fld = (key, label, value, step) => {
    const id = `av-mc-${key.replace(/[^a-z0-9]+/gi, '-')}`;
    return `<label class="srow"><span>${esc(label)}</span><input id="${id}" name="${id}" class="inline-num" type="number" inputmode="decimal" step="${step}" value="${value ?? ''}" data-av-mc="${key}"></label>`;
  };
  return `<h3>${esc(tr('Simulation assumptions', 'Hypothèses de la simulation'))}</h3><div class="sub">${esc(theory
    ? tr('Annual volatility per asset class and correlation with equities. Expected return per class comes from curve parameters.', 'Volatilité annuelle de chaque classe et corrélation avec les actions. Le rendement de chaque classe est celui des paramètres de la courbe.')
    : tr('Equities follow real market history; other classes use these volatilities.', 'Les actions suivent l’historique réel ; les autres classes gardent ces volatilités.'))} ${esc(tr('These settings are not persisted.', 'Ces réglages ne sont pas enregistrés.'))}</div>
    ${theory ? '' : `<div class="field">${esc(tr('History', 'Historique'))}${seg('data-av-mcstart', [['1971', tr('Since 1971', 'Depuis 1971')], ['2001', tr('Since 2001', 'Depuis 2001')]], String(mc.historyStart) === '2001' ? '2001' : '1971')}</div>`}
    ${shown.map((c) => fld(`volatility.${c}`, `${labelClass(c)}: ${tr('volatility (%/yr)', 'volatilité (%/an)')}`, mc.volatility?.[c], 0.5)).join('')}
    ${fld('correlation', tr('Correlation with equities', 'Corrélation avec les actions'), mc.correlation ?? 0.4, 0.05)}
    ${theory ? '' : fld('blockMonths', tr('Sampled block size (months)', 'Taille des blocs tirés (mois)'), mc.blockMonths ?? 12, 1)}
    <button type="button" class="btn block" data-av-mcreset>${esc(tr('Reset to values derived from my target', 'Revenir aux valeurs calculées pour ma cible'))}</button>`;
}

/** Paramètres de la courbe : départ, objectif, apports par paliers, rendements par classe (aussi dans Réglages). */
export function projectionSheet() {
  const d = state.data;
  const p = d.settings.projection;
  const steps = p.contributions?.length ? p.contributions : [{ until: null, monthly: 0 }];
  const returns = p.returns || {};
  const used = new Set(d.targets.filter((t) => t.kind === 'class').map((t) => t.name));
  const fld = (path, label, type) => {
    const id = `av-set-${path.replace(/[^a-z0-9]+/gi, '-')}`;
    return `<label class="field">${esc(label)}<input id="${id}" name="${id}" data-av-setting="${path}" type="${type}" ${type === 'number' ? 'inputmode="decimal" step="any"' : ''} value="${esc(getSetting(path) ?? '')}"></label>`;
  };
  return `<h3>${esc(tr('Projection & contributions', 'Projection et apports'))}</h3><div class="sub">${esc(tr(`The curve starts from an initial capital, adds planned monthly contributions, and compounds at the target-weighted return (${pct(weightedReturn(d.settings, d.targets), 2)}/yr).`, `La courbe part d’un capital de départ, ajoute les apports prévus chaque mois et capitalise au rendement pondéré par la cible (${pct(weightedReturn(d.settings, d.targets), 2)} par an).`))}</div>
    ${fld('projection.startMonth', tr('Start month', 'Mois de départ'), 'month')}${fld('projection.startCapital', tr('Starting capital (€)', 'Capital de départ (€)'), 'number')}
    ${fld('projection.goalMonth', tr('Goal (month)', 'Objectif (mois)'), 'month')}${fld('projection.goalLabel', tr('Goal label (e.g. Age 45)', 'Nom de l’objectif (ex. 45 ans)'), 'text')}
    ${fld('projection.extraYearly', tr('Extra annual contributions (€/yr)', 'Apports annuels en plus (€/an)'), 'number')}${fld('driftThreshold', tr('Target drift alert threshold (pts)', 'Seuil d’alerte d’écart à la cible (points)'), 'number')}
    <h2>${esc(tr('Monthly contributions', 'Apports mensuels'))}</h2>
    ${steps.map((s, i) => `<div class="step">
      <label class="field">${esc(tr('Contribution (€/mo)', 'Apport (€/mois)'))}<input id="av-step-${i}-monthly" name="av-step-${i}-monthly" type="number" inputmode="decimal" step="any" data-av-step="${i}" data-f="monthly" value="${s.monthly ?? ''}"></label>
      <label class="field">${esc(i === steps.length - 1 ? tr('Until (blank: ongoing)', 'Jusqu’à (vide : sans fin)') : tr('Until', 'Jusqu’à'))}<input id="av-step-${i}-until" name="av-step-${i}-until" type="month" data-av-step="${i}" data-f="until" value="${s.until || ''}"></label>
      ${steps.length > 1 ? `<button type="button" class="ibtn sm" data-av-stepdel="${i}" aria-label="${esc(tr('Delete step', 'Supprimer le palier'))}">✕</button>` : ''}
    </div>`).join('')}
    <button type="button" class="btn block" data-av-stepadd>${esc(tr('+ Add step', '+ Ajouter un palier'))}</button>
    <h2>${esc(tr('Expected annual return by class', 'Rendement annuel attendu par classe'))}</h2>
    ${ASSET_CLASSES.filter((c) => used.has(c) || c === 'Actions').map((c, idx) => `<label class="srow"><span>${esc(labelClass(c))} (${esc(tr('%/yr', '%/an'))})</span><input id="av-ret-${idx}" name="av-ret-${idx}" class="inline-num" type="number" inputmode="decimal" step="0.1" data-av-setting="projection.returns.${c}" value="${returns[c] ?? ''}"></label>`).join('')}`;
}

// ------------------------------------------------------------------ rente

const getSliders = () => [
  ['incomeMonthly', tr('Target net monthly income', 'Revenu net mensuel visé'), 500, 8000, 50, (v) => euro(v), tr('In today’s euros.', 'En euros d’aujourd’hui.')],
  ['withdrawalRate', tr('Withdrawal rate', 'Taux de retrait'), 2, 6, 0.1, (v) => pct(v), tr('3.5% is more cautious than 4% for a long retirement.', '3,5\u00A0% est plus prudent que 4\u00A0% pour une rente longue.')],
  ['inflation', tr('Annual inflation', 'Inflation annuelle'), 0, 5, 0.1, (v) => pct(v), ''],
  ['returnNominal', tr('Return during retirement', 'Rendement pendant la rente'), 0, 10, 0.1, (v) => pct(v), tr('Investments excluding reserve, before inflation.', 'Placements hors réserve, avant inflation.')],
  ['endAge', tr('Simulation end age', 'Âge de fin de simulation'), 70, 105, 1, (v) => `${v} ${tr('yrs', 'ans')}`, ''],
  ['reserveYears', tr('Safety reserve', 'Réserve de sécurité'), 0, 5, 0.5, (v) => `${nf(v, v % 1 ? 1 : 0)} ${tr(v > 1 ? 'yrs' : 'yr', v > 1 ? 'ans' : 'an')}`, tr('Years of spending in cash or short-term bonds.', 'Années de dépenses en fonds euros ou obligataire court terme.')],
  ['reserveReturn', tr('Reserve return', 'Rendement de la réserve'), 0, 6, 0.1, (v) => pct(v), tr('Before inflation.', 'Avant inflation.')],
];
const getTaxSlider = () => ['tax', tr('Tax rate on withdrawals', 'Taux d’impôt sur les retraits'), 0, 45, 1, (v) => pct(v, 0), tr('Applied to the full withdrawn amount.', 'Appliqué à tout le montant retiré.')];
const slider = (r) => ([k, label, min, max, step, fmt, help]) => `<div class="slider"><div class="sl-t"><span>${esc(label)}</span><output data-av-out="${k}">${fmt(Number(r[k]))}</output></div>
  <input id="av-rente-${k}" name="av-rente-${k}" type="range" min="${min}" max="${max}" step="${step}" value="${r[k]}" data-av-rente="${k}" aria-label="${esc(label)}">${help ? `<small>${esc(help)}</small>` : ''}</div>`;

function renteSim() {
  const d = state.data;
  const fi = goalMonth();
  const c = curve();
  const atFi = c.rows.find((r) => r.month === fi);
  const scenarios = [
    { key: 'theoretical', label: tr('Expected curve', 'Courbe attendue'), capital: atFi?.theoretical },
    { key: 'projection', label: tr('Projected from actual', 'Projection depuis le réel'), capital: atFi?.projection },
  ].filter((s) => Number.isFinite(s.capital));
  const tax = renteTax();
  return { tax, sim: simulateRente(d.settings.rente, { fiMonth: fi, today: TODAY, scenarios, mainKey: local.scenario, projectionRows: c.rows, taxRate: tax.rate }), fi };
}

function renteHtml() {
  const d = state.data;
  const r = d.settings.rente;
  const { tax, sim, fi } = renteSim();
  const ageTxt = sim.startAge !== null ? ` · ${sim.startAge} ${tr('yrs', 'ans')}` : '';
  const lines = [...(tax.lines || [])].sort((a, b) => b.gross - a.gross);
  const verdict = renteVerdict(sim);
  return `<div class="kgrid">
      ${kpi(tr('Capital needed', 'Capital nécessaire'), compact(sim.needed), `${tr('today’s euros, tax', 'euros d’aujourd’hui, impôt')} ${pct(tax.rate, 1)}`)}
      ${kpi(`${tr('Same capital in', 'Même capital en')} ${fi.slice(0, 4)}`, compact(sim.neededNominal), `${tr('income', 'rente')} ${monthName(fi)}${ageTxt}`)}
      ${kpi(tr('Goal reached', 'Objectif atteint'), sim.reached ? monthName(sim.reached.month) : tr('Not before target', 'Pas avant la rente'), sim.reached?.age ? `${tr('at age', 'à')} ${nf(sim.reached.age, 1)}${tr('', ' ans')}` : tr('projected from actual', 'projection depuis le réel'))}
      ${kpi(tr('Ending capital', 'Capital en fin de simulation'), sim.depletedAge !== null ? tr('Depleted', 'Épuisé') : compact(sim.endCapital), sim.depletedAge !== null ? `${tr('at age', 'à')} ${sim.depletedAge}${tr('', ' ans')}` : `${Math.round((sim.endRatio ?? 0) * 100)}% ${tr('of start, at age', 'du départ, à')} ${r.endAge}${tr('', ' ans')}`, sim.depletedAge !== null ? 'neg' : '')}
    </div>
    <h2>${esc(tr('Where I’ll stand', 'Où j’en serai'))}</h2>
    ${sim.scenarios.map((s) => `<div class="card yr"><div class="t"><b>${esc(s.label)}</b><span class="vchip ${s.coverage >= 1 ? 'ok' : 'bad'}">${pct(s.coverage * 100, 0)} ${esc(tr('funded', 'couvert'))}</span></div>
      <div class="nums"><div>${esc(tr('At target', 'À la rente'))}<b>${compact(s.capital)}</b></div><div>${esc(tr('In today’s €', 'En € d’aujourd’hui'))}<b>${compact(s.capitalToday)}</b></div><div>${esc(tr('Possible income', 'Revenu possible'))}<b>${euro(s.income)}/${esc(tr('mo', 'mois'))}</b></div></div></div>`).join('') || `<div class="card empty">${esc(tr('Configure projection settings.', 'Renseignez la projection.'))}</div>`}
    ${sim.scenarios.length ? `<p class="note">${esc(tr(`Possible income: net monthly withdrawal lasting until age ${r.endAge} under the same curve assumptions.`, `Revenu possible : retrait net mensuel qui tient jusqu’à ${r.endAge} ans, mêmes hypothèses que la courbe.`))}${sim.lastingCapital ? esc(tr(` Capital needed for ${euro(Number(r.incomeMonthly) || 0)}/mo: the larger of ${compact(sim.neededByRate)} (${pct(Number(r.withdrawalRate) || 0, 1)} rate) and ${compact(sim.lastingCapital)} (lasts until age ${r.endAge}).`, ` Capital nécessaire pour ${euro(Number(r.incomeMonthly) || 0)}/mois : le plus grand entre ${compact(sim.neededByRate)} (taux de ${pct(Number(r.withdrawalRate) || 0, 1)}) et ${compact(sim.lastingCapital)} (tient jusqu’à ${r.endAge} ans).`)) : ''}</p>` : ''}
    <h2>${esc(tr('Withdrawal phase', 'Phase de rente'))} <span class="muted">${esc(tr('today’s euros', 'euros d’aujourd’hui'))}</span></h2>
    <div class="card">
      ${seg('data-av-scenario', [['projection', tr('From actual', 'Depuis le réel')], ['theoretical', tr('Expected curve', 'Courbe attendue')]], local.scenario)}
      ${verdict ? `<div class="rente-verdict"><span class="vchip ${verdict.level}">${esc(verdict.title)}</span><span class="note flush">${esc(verdict.text)}</span></div>` : ''}
      <div class="chart-box"><canvas id="chart-rente" aria-label="${esc(tr('Capital during withdrawal: drag to inspect', 'Capital pendant la rente : glissez le doigt pour lire'))}"></canvas></div>
      <div class="readout" id="rente-readout"></div>
      <p class="note">${esc(tr(`Beginning-of-year capital. Safety reserve included: ${euro(sim.reserve)}, invested at ${pct(r.reserveReturn ?? 3, 1)}. Real return: ${pct(sim.realReturn, 2)} excl. reserve, ${pct(sim.blendedRealReturn, 2)} blended. Fixed beginning-of-year withdrawal: capital stays flat up to ${pct(sim.stableRate, 2)}.`, `Capital en début d’année. Réserve de sécurité incluse : ${euro(sim.reserve)}, placée à ${pct(r.reserveReturn ?? 3, 1)}. Rendement réel : ${pct(sim.realReturn, 2)} hors réserve, ${pct(sim.blendedRealReturn, 2)} en moyenne. Retrait fixe en début d’année : capital stable jusqu’à ${pct(sim.stableRate, 2)} de retrait.`))}</p>
    </div>
    <h2>${esc(tr('Assumptions', 'Hypothèses'))}</h2>
    <div class="card">
      <label class="field first">${esc(tr('Withdrawal start', 'Début de la rente'))}<input id="av-rente-goalMonth" name="av-rente-goalMonth" type="month" data-av-setting="projection.goalMonth" value="${esc(d.settings.projection.goalMonth || '')}"></label>
      <label class="field">${esc(tr('Birth month', 'Mois de naissance'))}<input id="av-rente-birthMonth" name="av-rente-birthMonth" type="month" data-av-setting="rente.birthMonth" value="${esc(r.birthMonth || '')}"></label>
      ${getSliders().map(slider(r)).join('')}
      <button type="button" class="btn block ghost" data-av-rentedefaults>${esc(tr('Reset defaults', 'Réglages par défaut'))}</button>
    </div>
    <h2>${esc(tr('Withdrawal tax', 'Impôt sur les retraits'))}</h2>
    <div class="card">
      ${seg('data-av-taxmode', [['auto', tr('By wrapper', 'Par enveloppe')], ['manuel', tr('Flat rate', 'Taux unique')]], r.taxMode === 'manuel' ? 'manuel' : 'auto')}
      ${tax.mode === 'manuel' ? slider(r)(getTaxSlider()) : `
        <div class="lines">${lines.map((l) => `<div><span>${esc(TAX_RULES[l.group]?.label || l.group)} <span class="env">${pct(l.weight * 100, 0)}</span></span><b>${euro(l.tax)}/${esc(tr('yr', 'an'))} · ${pct(l.rate, 1)}</b></div>`).join('')}
          <div><span><b>${esc(tr('Total', 'Total'))}</b> ${esc(tr('on', 'sur'))} ${euro(tax.gross)} ${esc(tr('gross/yr', 'bruts/an'))}</span><b>${euro(tax.tax)} · ${pct(tax.rate, 1)}</b></div></div>
        <label class="srow"><span>${esc(tr('Gain share in withdrawals (%)', 'Part de gains dans les retraits (%)'))}</span><input id="av-rente-gainshare" name="av-rente-gainshare" class="inline-num" type="number" inputmode="decimal" min="0" max="95" step="1" data-av-gainshare value="${num(r.gainShare) ?? ''}" placeholder="auto ${Math.round(tax.autoShare * 100)}"></label>
        <label class="srow"><span>${esc(tr('Direct REITs: income tax rate (%)', 'SCPI en direct : taux sur les revenus (%)'))}</span><input id="av-rente-scpiTax" name="av-rente-scpiTax" class="inline-num" type="number" inputmode="decimal" min="0" max="60" step="0.5" data-av-setting="rente.scpiTax" value="${r.scpiTax ?? 20}"></label>
        <div class="field">${esc(tr('Life-insurance allowance', 'Abattement assurance-vie'))}${seg('data-av-allowance', [['4600', tr('€4,600 (single)', '4 600 € (seul)')], ['9200', tr('€9,200 (couple)', '9 200 € (couple)')]], String(r.avAllowance ?? 4600))}</div>
        <p class="note">${esc(tax.peaFirst
          ? tr(`Withdrawals proportional to the portfolio at retirement: future contributions go to the PEA first, then to life insurance once its ceiling is reached${tax.peaFull ? ` (around ${monthName(tax.peaFull)})` : ''}. Assumes mature tax wrappers.`, `Retraits répartis comme le portefeuille à la rente : les apports à venir vont d’abord sur le PEA, puis en assurance-vie une fois son plafond atteint${tax.peaFull ? ` (vers ${monthName(tax.peaFull)})` : ''}. Assurance-vie de plus de 8 ans, PEA de plus de 5 ans.`)
          : tr('Withdrawals proportional to current portfolio. Assumes mature tax wrappers.', 'Retraits répartis comme le portefeuille actuel. Assurance-vie de plus de 8 ans, PEA de plus de 5 ans.'))}</p>`}
    </div>`;
}

function drawRente() {
  const canvas = $('#chart-rente');
  if (!canvas) return;
  const { sim } = renteSim();
  if (!sim.table.length) return;
  const level = renteVerdict(sim)?.level;
  const accent = css(level === 'bad' ? '--neg' : level === 'warn' ? '--warn' : level === 'ok' ? '--ok' : '--accent');
  // Âge en abscisse (x en années) pour lire au doigt comme les autres courbes.
  const ageTs = (a) => a * 365.25 * 86_400_000;
  const series = [
    { label: tr('Capital', 'Capital'), data: sim.points.map((p) => ({ x: ageTs(p.age), y: p.capital })), borderColor: accent, backgroundColor: `${accent}22`, fill: 'origin', borderWidth: 2 },
    { label: tr('Needed', 'Nécessaire'), data: sim.points.map((p) => ({ x: ageTs(p.age), y: sim.needed })), borderColor: css('--text-3'), borderDash: [3, 3], borderWidth: 1.5, dash: true },
  ];
  const min = ageTs(sim.points[0].age);
  const max = ageTs(sim.points.at(-1).age);
  chartDefaults();
  const scales = timeScales({ min, max, yMin: 0 });
  scales.x.ticks.callback = (v) => `${Math.round(v / ageTs(1))} ${tr('yrs', 'ans')}`;
  const chart = new Chart(canvas, {
    type: 'line',
    data: { datasets: series.map((s) => ({ pointRadius: 0, tension: 0.2, ...s })) },
    plugins: [hoverLine],
    options: { maintainAspectRatio: false, parsing: false, animation: false, events: [], plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales },
  });
  state.charts.push(chart);
  const readout = (hx) => {
    const x = hx ?? max;
    const age = Math.round(x / ageTs(1));
    const pt = sim.points.find((p) => p.age === age) || sim.points.at(-1);
    const row = sim.table.find((t) => t.age === pt.age);
    $('#rente-readout').innerHTML = readoutHtml(`${pt.age} ${tr('yrs', 'ans')}`, [
      { label: tr('Starting capital', 'Capital début d’année'), color: accent, value: compact(pt.capital) },
      { label: tr('Gross withdrawal', 'Retrait brut'), color: css('--series-2'), value: row ? compact(row.draw) : '—' },
      { label: tr('Needed', 'Nécessaire'), color: css('--text-3'), dash: true, value: compact(sim.needed) },
    ]);
  };
  readout(null);
  bindChartTouch(canvas, chart, { min, max, onRead: readout });
}

// ------------------------------------------------------------------ événements

let renderTimer = null;
/** Recalcul de l'écran derrière un réglage (curseur, champ), regroupé pendant la saisie. */
function later() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => (sheetOpen() ? null : hooks.render()), 250);
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  if (el.dataset.avSub) {
    return hooks.goSub(el.dataset.avSub);
  }
  if (el.hasAttribute('data-av-go-goals')) {
    return hooks.goSub('objectifs');
  }
  if (el.dataset.avGoal) {
    local.goal = el.dataset.avGoal;
    return openSheet(goalSheet);
  }
  if (el.hasAttribute('data-av-newgoal')) {
    local.form = { name: '', target: '', due: addMonths(TODAY, 36), initial: '', monthly: '', picked: new Set() };
    return openSheet(newGoalSheet);
  }
  if (el.hasAttribute('data-av-creategoal')) return createGoal();
  if (el.hasAttribute('data-av-gapply')) {
    const g = (state.data.goals || []).find((x) => x.key === local.goal);
    const st = statuses().find((x) => x.key === local.goal);
    if (!g || !st) return;
    g.alloc = Object.fromEntries(goalAllocationAdvice(st, goalReturns()).mix.map((m) => [m.name, m.pct]));
    save('goals', 0);
    return refreshSheet();
  }
  if (el.hasAttribute('data-av-goaldel')) {
    if (!confirmTap(el, 'Confirmer la suppression')) return;
    state.data.goals = (state.data.goals || []).filter((g) => g.key !== local.goal);
    for (const p of state.data.positions) if (p.goal === local.goal) p.goal = null;
    save('goals', 0);
    save('positions', 0);
    return history.back();
  }
  if (el.hasAttribute('data-av-rentedefaults')) {
    Object.assign(state.data.settings.rente, RENTE_DEFAULTS);
    save('settings', 0);
    return hooks.render();
  }
  if (el.hasAttribute('data-av-params')) return openSheet(projectionSheet);
  if (el.hasAttribute('data-av-rerun')) {
    local.seed = Math.floor(Math.random() * 1e9);
    return hooks.render();
  }
  if (el.hasAttribute('data-av-years')) {
    local.yearsAll = true;
    return hooks.render();
  }
  if (el.dataset.avMcunit) {
    local.mcUnit = el.dataset.avMcunit;
    return hooks.render();
  }
  if (el.dataset.avMcmethod) {
    mcParams().method = el.dataset.avMcmethod;
    return hooks.render();
  }
  if (el.hasAttribute('data-av-mcparams')) return openSheet(mcSheet);
  if (el.dataset.avMcstart) {
    mcParams().historyStart = el.dataset.avMcstart;
    return refreshSheet();
  }
  if (el.hasAttribute('data-av-mcreset')) {
    local.mc = null;
    toast('Valeurs calculées pour la cible');
    return refreshSheet();
  }
  if (el.hasAttribute('data-av-stepadd')) {
    const steps = (state.data.settings.projection.contributions ||= []);
    const last = steps.at(-1);
    if (last && !last.until) last.until = addMonths(TODAY, 12);
    steps.push({ until: null, monthly: last?.monthly ?? 0 });
    save('settings', 0);
    return refreshSheet();
  }
  if (el.dataset.avStepdel !== undefined) {
    state.data.settings.projection.contributions.splice(Number(el.dataset.avStepdel), 1);
    save('settings', 0);
    return refreshSheet();
  }
  if (el.dataset.avScenario) {
    local.scenario = el.dataset.avScenario;
    return hooks.render();
  }
  if (el.dataset.avTaxmode) {
    state.data.settings.rente.taxMode = el.dataset.avTaxmode;
    save('settings', 0);
    return hooks.render();
  }
  if (el.dataset.avAllowance) {
    state.data.settings.rente.avAllowance = Number(el.dataset.avAllowance);
    save('settings', 0);
    return hooks.render();
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.matches('[data-av-gfield]')) {
    const g = (state.data.goals || []).find((x) => x.key === local.goal);
    if (!g) return;
    const f = el.dataset.avGfield;
    g[f] = ['target', 'initial', 'monthly'].includes(f) ? num(el.value) : f === 'name' ? el.value : el.value || null;
    return save('goals', 700);
  }
  if (el.matches('[data-av-nfield]') && local.form) {
    local.form[el.dataset.avNfield] = el.value;
    const box = $('#av-preview');
    if (box) box.innerHTML = goalPreview();
    return;
  }
  if (el.matches('[data-av-rente]')) {
    const k = el.dataset.avRente;
    const v = Number(el.value);
    state.data.settings.rente[k] = v;
    const def = [...getSliders(), getTaxSlider()].find((s) => s[0] === k);
    const out = $(`[data-av-out="${k}"]`);
    if (out && def) out.textContent = def[5](v);
    save('settings', 700);
    return;
  }
  if (el.matches('[data-av-mc]')) {
    const mc = mcParams();
    const keys = el.dataset.avMc.split('.');
    const v = num(el.value);
    if (keys.length === 2) mc[keys[0]] = { ...mc[keys[0]], [keys[1]]: v ?? 0 };
    else mc[keys[0]] = v ?? mc[keys[0]];
    return;
  }
  if (el.matches('[data-av-step]')) {
    const steps = state.data.settings.projection.contributions;
    const f = el.dataset.f;
    steps[el.dataset.avStep][f] = f === 'monthly' ? num(el.value) ?? 0 : el.value || null;
    return save('settings', 700);
  }
  if (el.matches('[data-av-setting]')) {
    const v = el.type === 'number' ? num(el.value) : el.value || null;
    setSetting(el.dataset.avSetting, v);
    return save('settings', 700);
  }
  if (el.matches('[data-av-gainshare]')) {
    const v = num(el.value);
    state.data.settings.rente.gainShare = v === null ? null : Math.max(0, Math.min(95, v));
    return save('settings', 700);
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('[data-av-pick]')) {
    const i = Number(el.dataset.avPick);
    if (local.form && $('[data-av-creategoal]')) {
      if (el.checked) local.form.picked.add(i);
      else local.form.picked.delete(i);
    } else {
      const p = state.data.positions[i];
      if (p) {
        linkToGoal(p, el.checked ? local.goal : null);
        save('positions', 0);
      }
    }
    return refreshSheet();
  }
  if (el.matches('[data-av-galloc]')) {
    const g = (state.data.goals || []).find((x) => x.key === local.goal);
    if (!g) return;
    const v = num(el.value);
    g.alloc = { ...(g.alloc || {}) };
    if (v === null) delete g.alloc[el.dataset.avGalloc];
    else g.alloc[el.dataset.avGalloc] = Math.max(0, Math.min(100, v));
    if (!Object.keys(g.alloc).length) g.alloc = null;
    save('goals', 0);
    return refreshSheet();
  }
  // Curseurs et champs de la page Rente : recalcul une fois le doigt levé.
  if (el.matches('[data-av-rente], [data-av-gainshare], [data-av-setting]') && !sheetOpen()) return later();
});
