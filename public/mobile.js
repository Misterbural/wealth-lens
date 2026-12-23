/* global Chart */
// Wealth Lens mobile web app (/app, packaged for Android/iOS & PWA):
// phone-first interface sharing the exact same backend API (/api/patrimoine)
// and calculation engine (patrimoine-model.js) as the desktop app.
// This file handles: 0-profile onboarding, routing, Overview, and Allocation.
import {
  adviceFor, allocation, ASSET_CLASSES, allocLines, isLongTerm, repartitionLabel, kindBase, BOND_SLEEVES,
  contributionBySupport, contributionFor, contributionPlan, nextContribution, DROP_SCENARIOS, dropImpact, equityExposure,
  monthEnd, monthIndex, pendingCash, positionValue, realSeries, rebasedCurve, ruleAlerts, status, thinSeries, totals,
} from '/patrimoine-model.js';
import { classLogo, logoHtml, pocketLogo } from '/brand-logos.js';
import { refreshSafetySheet, safetySheet } from '/mobile-indicators.js';
import { mergeRefreshedPrices } from '/patrimoine-ledger.js';
import { safetyCardHtml } from '/safety-net-ui.js';
import { activeTodos, toggleTodo } from '/patrimoine-todos.js';
import {
  $, $$, adaptAlertText, api, base, bindChartTouch, chartDefaults, clearPeopleCache, closeSheet, compact, confirmTap, css, curve,
  dateTime, dayLabel, deName, destroyCharts, DAY, esc, euro, edits, getLang, goalMonth, hooks, labelBondSleeve, labelClass,
  labelRepartition, locale, maskText, monthName, months, nf, openSheet, pct, pending, readCache, readoutHtml, refreshSheet,
  save, writeCache, seg, setLang, sheetOpen, signedEuro, signedPct, state, timeScales, toast, TODAY, today, tr, ui, valueAt,
  hoverLine, subtabs, pref, setPref, sessionPref, setSessionPref, PERSON, PERSON_NAME, DEFAULT_PERSON,
} from '/mobile-core.js';
import * as budget from '/mobile-budget.js';
import * as portefeuille from '/mobile-portefeuille.js';
import * as avenir from '/mobile-avenir.js';
import * as conseils from '/mobile-conseils.js';
import * as reglages from '/mobile-reglages.js';
import { allocDonutHtml, drawAllocDonut } from '/lens-donut.js';
import { drawLens, lensHtml, prefetchLens } from '/mobile-lens.js';
import { planCtaHtml, planTagHtml } from '/mobile-target-plan.js';
import { createRouteController, evolutionReadoutItems, niceEvolutionYMax, safeLinearGradient } from '/mobile-route.js';

// ------------------------------------------------------------------ 0-profile onboarding

function renderOnboarding() {
  document.body.classList.add('on-onboarding');
  $('#title').firstChild.textContent = 'Wealth Lens';
  $('#subtitle').innerHTML = '';
  for (const id of ['#nav', '#eye', '#bell', '#gear', '#back']) {
    const el = $(id);
    if (el) el.hidden = true;
  }
  $('#main').innerHTML = `<section class="screen" style="padding-top:20px">
    <div class="card hero" style="text-align:left">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <span class="lbl" style="margin:0">Wealth Lens</span>
        <div>${seg('data-onb-lang', [['en', 'EN'], ['fr', 'FR']], getLang())}</div>
      </div>
      <h2 style="margin:6px 0 8px;font-size:20px;text-transform:none;letter-spacing:0;color:var(--text)">${esc(tr('Welcome to Wealth Lens', 'Bienvenue sur Wealth Lens'))}</h2>
      <p class="note" style="margin:0 0 16px">${esc(tr(
        'No profile exists yet. Create your first profile to start tracking your net worth, allocation, and budget — or restore an existing JSON backup.',
        'Aucun profil n’existe encore. Créez votre premier profil pour suivre votre patrimoine, votre allocation et votre budget — ou restaurez une sauvegarde JSON.',
      ))}</p>
      <form id="m-onb-form">
        <label class="field first">${esc(tr('Profile name', 'Nom du profil'))}
          <input id="m-onb-name" name="name" placeholder="${esc(tr('e.g. Alex, Personal…', 'Ex. Alex, Personnel…'))}" required autocomplete="off">
        </label>
        <div id="m-onb-auth-wrap" style="margin:10px 0 12px" hidden>
          <label class="switch-row" style="padding:6px 0">
            <span><small>${esc(tr('Protect this instance with a password (optional)', 'Protéger cette instance par mot de passe (optionnel)'))}</small></span>
            <input type="checkbox" class="switch" id="m-onb-protect">
          </label>
          <div id="m-onb-auth-fields" hidden>
            <label class="field">${esc(tr('Password (min 8 chars)', 'Mot de passe (8 car. min.)'))}
              <input type="password" id="m-onb-pw" autocomplete="new-password" minlength="8">
            </label>
            <label class="field">${esc(tr('Confirm password', 'Confirmer le mot de passe'))}
              <input type="password" id="m-onb-pw-confirm" autocomplete="new-password" minlength="8">
            </label>
          </div>
        </div>
        <button type="submit" class="btn block primary" id="m-onb-submit">${esc(tr('Create my first profile', 'Créer mon premier profil'))}</button>
      </form>
      <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
        <label class="btn block" style="text-align:center;cursor:pointer">${esc(tr('Import a JSON backup', 'Importer une sauvegarde JSON'))}<input type="file" accept="application/json,.json" id="m-onb-import" hidden></label>
      </div>
      <p class="errmsg" id="m-onb-err" hidden></p>
    </div>
  </section>`;

  fetch('/api/auth/status', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((st) => {
      const wrap = $('#m-onb-auth-wrap');
      if (wrap && st && !st.enabled) wrap.hidden = false;
    })
    .catch(() => {});

  $('#m-onb-protect')?.addEventListener('change', (e) => {
    const on = e.target.checked;
    const fields = $('#m-onb-auth-fields');
    if (fields) fields.hidden = !on;
    if ($('#m-onb-pw')) $('#m-onb-pw').required = on;
    if ($('#m-onb-pw-confirm')) $('#m-onb-pw-confirm').required = on;
  });

  $('#m-onb-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#m-onb-name')?.value.trim();
    const btn = $('#m-onb-submit');
    const err = $('#m-onb-err');
    if (!name) return;
    const protect = Boolean($('#m-onb-protect')?.checked);
    const pw = $('#m-onb-pw')?.value || '';
    const pwConfirm = $('#m-onb-pw-confirm')?.value || '';
    if (protect) {
      if (pw.length < 8) {
        if (err) {
          err.textContent = tr('Password must be at least 8 characters.', 'Le mot de passe doit contenir au moins 8 caractères.');
          err.hidden = false;
        }
        return;
      }
      if (pw !== pwConfirm) {
        if (err) {
          err.textContent = tr('Passwords do not match.', 'Les mots de passe ne correspondent pas.');
          err.hidden = false;
        }
        return;
      }
    }
    if (btn) btn.disabled = true;
    if (err) err.hidden = true;
    try {
      if (protect) await api('/api/auth/password', { newPassword: pw });
      await api('/api/patrimoine/people', { op: 'create', name });
      clearPeopleCache();
      location.reload();
    } catch (ex) {
      if (err) {
        err.textContent = ex.message;
        err.hidden = false;
      }
      if (btn) btn.disabled = false;
    }
  });

  $('#m-onb-import')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    const err = $('#m-onb-err');
    if (!f) return;
    if (err) err.hidden = true;
    try {
      const parsed = JSON.parse(await f.text());
      await api('/api/patrimoine-import', parsed);
      clearPeopleCache();
      location.reload();
    } catch (ex) {
      if (err) {
        err.textContent = `${tr('Import failed', 'Import impossible')} : ${ex.message}`;
        err.hidden = false;
      }
      e.target.value = '';
    }
  });

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-onb-lang]');
    if (!el) return;
    if (el.dataset.onbLang !== getLang()) {
      setLang(el.dataset.onbLang);
      location.reload();
    }
  });
}

// ------------------------------------------------------------------ data load

async function load() {
  if (!PERSON) return renderOnboarding();
  if (!state.data) {
    const c = readCache();
    if (c) {
      Object.assign(state, { data: c.data, alerts: c.alerts || [], today: c.today || null, safety: c.safety || null, cachedAt: c.at, live: false });
      render();
    }
  }
  let data;
  const seq = edits.seq;
  try {
    data = await api(base(), undefined, { fresh: true });
  } catch (e) {
    if (!state.data || !e.network) throw e;
    state.offline = true;
    if (navigator.onLine !== false) navigator.serviceWorker?.controller?.postMessage({ type: 'check' });
    return render();
  }
  if (state.live && (pending.size || sheetOpen() || seq !== edits.seq || edits.inFlight > 0)) return;
  Object.assign(state, { data, loadedAt: Date.now(), live: true, offline: false });
  render();
  refreshSheet();
  writeCache();
  loadAlerts();
  loadToday();
  loadSafety();
  refreshPrices(true);
  prefetchLens();
}
hooks.reload = async () => {
  if (!PERSON) return;
  state.data = await api(base(), undefined, { fresh: true });
  Object.assign(state, { loadedAt: Date.now(), live: true, offline: false });
  budget.invalidate();
  render();
  writeCache();
};
hooks.invalidateBudget = budget.invalidate;

async function loadAlerts() {
  if (!PERSON) return;
  try {
    state.alerts = (await api(`${base()}/alerts`, { check: true })).alerts || [];
    writeCache();
  } catch (e) {
    if (!e.network) state.alerts = [];
  }
  renderBell();
  if (state.tab === 'synthese') renderAlertsBox();
  if (state.tab === 'conseils') render();
}

/** Matelas de sécurité : jauge de la Synthèse, chiffres du serveur (positions et budget). */
const safetyBoxHtml = () => (state.safety ? safetyCardHtml(state.safety, { euro: (v) => euro(v, 0), attrs: 'data-open="safety"' }) : '');
let safetySeq = 0;
async function loadSafety() {
  if (!PERSON) return;
  const seq = ++safetySeq;
  try {
    const { safetyNet } = await api(`${base()}/indicators`);
    if (seq !== safetySeq) return; // réponse dépassée
    state.safety = safetyNet;
    writeCache();
  } catch (e) {
    if (seq !== safetySeq) return;
    if (!e.network) state.safety = null;
  }
  for (const box of document.querySelectorAll('[data-sn-box]')) box.innerHTML = safetyBoxHtml();
  refreshSafetySheet();
}
hooks.loadSafety = loadSafety;

async function loadToday() {
  if (!PERSON) return;
  try {
    state.today = await api(`${base()}/today?amounts=1`);
    writeCache();
  } catch (e) {
    if (!e.network) state.today = null;
  }
  const box = $('#today-chip');
  if (box && state.tab === 'synthese') box.outerHTML = todayChip();
  if (state.tab === 'portefeuille') portefeuille.dayLoaded();
}

async function refreshPrices(ifStale) {
  if (!state.data || pending.has('positions') || (ifStale && !state.live)) return;
  try {
    const r = await api(`${base()}/refresh-prices`, ifStale ? { ifStale: true } : {});
    if (r.skipped) return;
    mergeRefreshedPrices(state.data, r.data);
    render();
    refreshSheet();
    writeCache();
    loadToday().then(refreshSheet);
    if (!ifStale) toast(r.updated ? tr(`${r.updated} quote(s) updated`, `${r.updated} cours mis à jour`) : tr('No quotes to update', 'Aucun cours à mettre à jour'));
  } catch (e) {
    if (!ifStale) toast(`${tr('Quotes unreachable', 'Cours injoignables')} : ${e.message}`);
  }
}
hooks.refreshPrices = refreshPrices;

// ------------------------------------------------------------------ derived

const sortedHistory = () => [...state.data.history].sort((a, b) => monthIndex(a.month) - monthIndex(b.month));

function serverAlerts() {
  const since = Date.now() - 7 * DAY;
  return state.alerts.filter((a) => !a.seenAt && !a.key.startsWith('rule:') && (!a.closedAt || (a.kind === 'event' && new Date(a.openedAt) >= since)));
}
function liveAlerts() {
  const rules = ruleAlerts(state.data.positions, state.data.targets).map((a) => ({
    level: 'alert',
    title: tr(
      `${labelClass(a.name)} at ${pct(a.pct)}, ${a.side === 'max' ? `above ${pct(a.max, 0)}` : `below ${pct(a.min, 0)}`}`,
      `${a.name} à ${pct(a.pct)}, ${a.side === 'max' ? `au-dessus de ${pct(a.max, 0)}` : `sous ${pct(a.min, 0)}`}`,
    ),
    text: tr(`Target ${pct(a.targetPct, 0)} (${kindBase(a.kind)}).`, `Cible ${pct(a.targetPct, 0)} ${kindBase(a.kind)}.`),
    goto: a.kind,
  }));
  return [...rules, ...serverAlerts().map((a) => ({ level: a.level === 'alert' ? 'alert' : 'warn', title: a.title, text: a.text, id: a.id }))];
}
hooks.liveAlerts = liveAlerts;
hooks.serverAlerts = serverAlerts;
hooks.loadAlerts = loadAlerts;

// ------------------------------------------------------------------ navigation

const TABS = {
  synthese: { label: tr('Overview', 'Synthèse'), icon: '<path d="M3 13l5-5 3 3 7-7"/><path d="M14 4h4v4"/>' },
  allocation: { label: 'Allocation', icon: '<circle cx="11" cy="11" r="8"/><path d="M11 3v8h8"/>' },
  portefeuille: { label: tr('Portfolio', 'Portefeuille'), icon: '<rect x="3" y="6" width="16" height="12" rx="2"/><path d="M8 6V4h6v2"/>', screen: portefeuille },
  budget: { label: 'Budget', icon: '<rect x="3" y="5" width="16" height="12" rx="2"/><path d="M3 9h16M14 13h2"/>', screen: budget },
  avenir: { label: tr('Future', 'Avenir'), icon: '<path d="M11 3a8 8 0 1 0 8 8"/><path d="M11 7v4l3 2"/><path d="M16 3h3v3"/>', screen: avenir },
};
const PAGES = {
  conseils: { title: tr('Advice', 'Conseils'), screen: conseils },
  reglages: { title: tr('Settings', 'Réglages'), screen: reglages },
};

function renderNav() {
  $('#nav').innerHTML = Object.entries(TABS)
    .map(([k, tb]) => `<button type="button" data-tab="${k}" ${k === state.tab ? 'aria-current="page"' : ''}><span class="pill"><svg viewBox="0 0 22 22" aria-hidden="true">${tb.icon}</svg></span>${esc(tb.label)}</button>`)
    .join('');
}

const view = { range: sessionPref('range', 'all'), histAll: false, allocKind: pref('alloc-kind', 'pocket'), contribLevel: 'pocket', rowName: null, drop: 20 };

const router = createRouteController({
  getHash: () => location.hash,
  getHistoryState: () => history.state,
  pushState: (s, tTitle, u) => history.pushState(s, tTitle, u),
  replaceState: (s, tTitle, u) => history.replaceState(s, tTitle, u),
  isSheetOpen: sheetOpen,
  closeSheet,
  getTab: () => state.tab,
  setTab: (tab) => {
    // Retour à la Synthèse : le budget a pu changer entre-temps (opérations triées, synchro).
    if (tab === 'synthese' && state.tab !== tab && state.live) loadSafety();
    state.tab = tab;
  },
  getSub: (tab) => {
    if (tab === 'allocation') return view.allocKind;
    if (tab === 'portefeuille') return portefeuille.getSub();
    if (tab === 'budget') return budget.getSub();
    if (tab === 'avenir') return avenir.getSub();
    return null;
  },
  setSub: (tab, sub) => {
    if (tab === 'allocation') {
      view.allocKind = sub;
      setPref('alloc-kind', sub);
    } else if (tab === 'portefeuille') portefeuille.setSub(sub);
    else if (tab === 'budget') budget.setSub(sub);
    else if (tab === 'avenir') avenir.setSub(sub);
  },
  onScrollTop: (smooth) => window.scrollTo(smooth ? { top: 0, behavior: 'smooth' } : { top: 0 }),
  render,
});

function routeFromHash() {
  router.applyHash();
}

function render() {
  if (!PERSON) return renderOnboarding();
  if (!state.data) return;
  renderNav();
  renderBell();
  const page = PAGES[state.tab];
  const def = page || TABS[state.tab];
  document.body.classList.toggle('on-page', !!page);
  $('#title').firstChild.textContent = def.title || def.label;
  const at = state.data.pricesAt;
  const other = PERSON !== DEFAULT_PERSON;
  document.body.classList.toggle('other-person', other);
  $('#subtitle').innerHTML = page
    ? (other ? `<span class="who">${esc(tr(`${PERSON_NAME}'s portfolio`, `Patrimoine ${deName(PERSON_NAME)}`))}</span>` : '')
    : [other ? `<span class="who">${esc(PERSON_NAME)}</span>` : '', state.offline ? `<span class="off">${esc(tr('Offline · cached', 'Hors ligne · données du'))} ${dateTime(state.cachedAt)}</span>` : at ? `${esc(tr('Quotes', 'Cours du'))} ${dateTime(at)}` : ''].filter(Boolean).join(' · ');
  document.body.classList.toggle('offline', state.offline);
  $('#eye').setAttribute('aria-pressed', String(ui.masked));
  $('#gear').setAttribute('aria-current', String(state.tab === 'reglages'));
  $('#bell').setAttribute('aria-current', String(state.tab === 'conseils'));
  destroyCharts();
  if (state.tab === 'synthese') renderSynthese();
  else if (state.tab === 'allocation') renderAllocation();
  else def.screen.render();
}
hooks.render = render;

// ------------------------------------------------------------------ overview

function renderSynthese() {
  const d = state.data;
  const tVal = totals(d.positions);
  const hist = sortedHistory();
  const prev = hist.filter((h) => h.month !== TODAY).at(-1);
  const delta = prev ? tVal.total - prev.total : null;
  const c = curve();
  const st = status(c, goalMonth());
  const goalLbl = d.settings.projection.goalLabel || monthName(goalMonth());
  const ranges = [['ytd', 'YTD'], ['12', tr('1Y', '1 an')], ['36', tr('3Y', '3 ans')], ['all', tr('All', 'Tout')], ['goal', tr('Goal', 'Objectif')]];

  $('#main').innerHTML = `<section class="screen">
    <div class="card hero">
      <div class="lbl">${esc(tr('Total net worth', 'Patrimoine total'))}</div>
      <div class="big">${euro(tVal.total)}</div>
      <div class="chips">
        ${todayChip()}
        ${delta === null ? '' : `<span class="chip ${delta >= 0 ? 'pos' : 'neg'}">${signedEuro(delta)} ${esc(tr('since', 'depuis'))} ${monthName(prev.month)}${prev.total ? ` (${signedPct((delta / prev.total) * 100)})` : ''}</span>`}
        <span class="chip">${euro(tVal.invested)} ${esc(tr('long-term', 'long terme'))}</span>
        ${tVal.savings > 0 ? `<span class="chip">${euro(tVal.savings)} ${esc(tr('savings & projects', 'sécurité et projets'))}</span>` : ''}
        ${pendingCash(d.positions).total > 0 ? `<span class="chip pending">${esc(tr('incl.', 'dont'))} ${euro(pendingCash(d.positions).total)} ${esc(tr('pending settlement', 'en attente de règlement'))}</span>` : ''}
      </div>
      <div class="periods" role="group" aria-label="${esc(tr('Period', 'Période'))}">${ranges.map(([v, l]) => `<button type="button" data-range="${v}" aria-pressed="${view.range === v}">${esc(l)}</button>`).join('')}</div>
      <div class="chart-box"><canvas id="chart-evo" aria-label="${esc(tr('Net worth history: drag to inspect values', 'Évolution du patrimoine : glissez le doigt pour lire les valeurs'))}"></canvas></div>
      <div class="readout" id="readout"></div>
      <p class="chart-hint">${esc(tr('Drag along the curve to inspect values at any date.', 'Glissez le doigt sur la courbe pour lire les valeurs à une date.'))}</p>
    </div>
    <div class="kgrid">
      <div class="k"><div class="l">${esc(tr('Gap vs expected', 'Écart à la courbe'))}</div><div class="v ${st ? (st.gap >= 0 ? 'pos' : 'neg') : ''}">${st ? signedEuro(st.gap) : '—'}</div><div class="s">${st ? `${signedPct(st.gapPct)} ${esc(tr('vs curve', 'de la courbe'))} · ${monthName(st.lastMonth)}` : esc(tr('Configure projection', 'Projection à renseigner'))}</div></div>
      <div class="k"><div class="l">${esc(tr('Projection', 'Projection'))} · ${esc(goalLbl)}</div><div class="v">${st?.goalProjection ? compact(st.goalProjection) : '—'}</div><div class="s">${st ? `${esc(tr('Expected curve', 'Courbe attendue'))} ${compact(st.goalTheoretical)}` : ''}</div></div>
    </div>
    <div class="sn-box" data-sn-box>${safetyBoxHtml()}</div>
    <div class="alerts" id="alerts-box"></div>
    <div id="exposure-box">${exposureHtml()}</div>
    <h2>${esc(tr('Breakdown', 'Répartition'))} <button type="button" class="link" data-tab="allocation">Allocation ›</button></h2>
    ${repartitionCard()}
    <h2>${esc(tr('Next actions', 'Prochaines actions'))} <button type="button" class="link" data-go="conseils">${esc(tr('Advice', 'Conseils'))} ›</button></h2>
    <div class="card" id="todos">${todosHtml()}</div>
    <h2>${esc(tr('Monthly snapshots', 'Relevés mensuels'))} <span class="muted">${hist.length || ''}</span></h2>
    <div class="card">${historyHtml(hist)}</div>
    <p class="note">${st ? esc(tr(`Target expected return: ${pct(c.annualReturn, 2)} / year.`, `Rendement attendu de la cible : ${pct(c.annualReturn, 2)} par an.`)) : ''}</p>
  </section>`;
  renderAlertsBox();
  drawEvolution(c);
  const repChart = drawAllocDonut('synthese-repartition');
  if (repChart) state.charts.push(repChart);
}

// ------------------------------------------------------------------ today

function todayLabel(m) {
  if (m.lines.some((l) => !l.crypto && l.date === today())) return tr('Today', 'Aujourd’hui');
  if (!m.lines.some((l) => !l.crypto)) return '24h';
  // Bourse fermée : les cryptos, cotées en continu, bougent encore sur 24 heures glissantes.
  return m.lines.some((l) => l.crypto) ? tr('Last session + 24h crypto', 'Dernière séance + cryptos 24 h') : tr('Last session', 'Dernière séance');
}
const shortDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function todayChip() {
  const m = state.today;
  if (!m || m.total === null || !m.lines?.length) return '<span id="today-chip" hidden></span>';
  return `<button type="button" id="today-chip" class="chip tap ${m.total > 0 ? 'pos' : m.total < 0 ? 'neg' : ''}" data-today>${esc(todayLabel(m))} ${signedPct(m.total, 2)} · ${signedEuro(m.gain)} ›</button>`;
}

// Cours unitaire d'un support (public, donc affiché même en mode masqué) : centimes sous 1 000 €,
// plus de décimales pour les cryptos à moins de 1 €.
const quotePrice = (v) => `${nf(v, v >= 1000 ? 0 : v >= 1 ? 2 : 4)} €`;

const clock = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

/**
 * En-tête de « Dernière séance » : une ligne par type de cotation présent. Bourse (ETF, actions) :
 * clôture de la dernière séance, ou heure du dernier cours si la séance est celle du jour.
 * Cryptos : cotées en continu, date et heure du dernier cours.
 */
function todayStamps(m) {
  const out = [];
  const mk = m.market;
  if (mk?.date) {
    out.push(mk.date === today()
      ? (mk.at ? tr(`Stock market (ETFs, stocks): price at ${clock(mk.at)}`, `Bourse (ETF, actions) : cours de ${clock(mk.at)}`) : tr('Stock market (ETFs, stocks): today’s session', 'Bourse (ETF, actions) : séance du jour'))
      : tr(`Stock market (ETFs, stocks): close of ${shortDay(mk.date)}`, `Bourse (ETF, actions) : clôture du ${shortDay(mk.date)}`));
  }
  const at = m.crypto ? m.crypto.at || m.pricesAt : null;
  if (m.crypto) out.push(at ? tr(`Crypto (quoted 24/7): price as of ${dateTime(at)}`, `Cryptos (cotées 24 h/24) : cours du ${dateTime(at)}`) : tr('Crypto (quoted 24/7)', 'Cryptos (cotées 24 h/24)'));
  // Réponse d'un serveur plus ancien (sans market / crypto) : heure des derniers cours.
  if (!out.length && m.pricesAt) out.push(`${tr('Quotes', 'Cours du')} ${dateTime(m.pricesAt)}`);
  return out;
}

function todaySheet() {
  return () => {
    const m = state.today;
    if (!m?.lines?.length) return `<h3>${esc(tr('Today', 'Aujourd’hui'))}</h3><p class="empty">${esc(tr('No quoted holdings today.', 'Aucune ligne cotée aujourd’hui.'))}</p>`;
    const lines = [...m.lines].sort((a, b) => a.crypto - b.crypto || b.change - a.change); // bourse puis cryptos, chacune par performance
    const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    const total = totals(state.data.positions).total;
    return `<h3>${esc(todayLabel(m))}</h3>${todayStamps(m).map((s) => `<div class="sub">${esc(s)}</div>`).join('')}
      <div class="td-big"><span class="v ${cls(m.gain)}">${signedEuro(m.gain)}</span><span class="p ${cls(m.total)}">${signedPct(m.total, 2)}</span></div>
      <div class="ln head td"><span>${esc(tr('Sleeve', 'Poche'))}</span><span>${esc(tr('Gain', 'Gain'))}</span><b>${esc(tr('Change', 'Variation'))}</b></div>
      ${lines.map((l) => `<div class="ln td"><span>${esc(l.name)}<small>${euro(l.value)}${l.price > 0 ? ` · ${esc(tr('price', 'cours'))} ${quotePrice(l.price)}` : ''}</small></span><span class="${cls(l.gain)}">${signedEuro(l.gain)}</span><b class="${cls(l.change)}">${signedPct(l.change, 2)}</b></div>`).join('')}
      <p class="note flush">${esc(tr(
        `${euro(m.value)} tracked (${pct(total > 0 ? (m.value / total) * 100 : 0, 0)} of net worth). Change vs previous close (crypto: 24h). Daily-NAV funds, REITs/SCPI, euro funds, and cash are excluded.`,
        `${euro(m.value)} suivis, soit ${pct(total > 0 ? (m.value / total) * 100 : 0, 0)} du patrimoine. Variation depuis la clôture de la veille (cryptos : sur 24 h). Sans cotation en continu, donc absents : fonds à valeur quotidienne (PEE, fonds actifs), SCPI, fonds euros et liquidités.`,
      ))}</p>`;
  };
}

// ------------------------------------------------------------------ market exposure

const monthlyContribution = () => contributionFor(state.data.settings, TODAY);

function exposureHtml() {
  const exp = equityExposure(state.data.positions);
  if (!(exp.capital > 0)) return '';
  const imp = dropImpact(exp, view.drop, monthlyContribution());
  const ratio = (exp.exposure / exp.capital) * 100;
  const lev = exp.leverageExtra > 0.5;
  const crypto = dropImpact({ ...exp, exposure: exp.crypto, capital: exp.crypto, leverageExtra: 0 }, 50);
  return `<h2>${esc(tr('Market exposure', 'Exposition aux marchés'))} <button type="button" class="link" data-open="exposure">${esc(tr('Details', 'Détail'))} ›</button></h2>
    <div class="card expo">
      <div class="lbl">${esc(tr('Effective equity exposure', 'Exposition actions effective'))}</div>
      <div class="ex-big"><span class="v">${euro(exp.exposure)}</span><span class="p ${lev ? 'lev' : ''}">${pct(ratio, 0)} ${esc(tr('of equity capital', 'du capital actions'))}</span></div>
      <div class="ex-bar"><i style="flex:${exp.capital};background:var(--series-1)"></i>${lev ? `<i class="lev" style="flex:${exp.leverageExtra}"></i>` : ''}</div>
      <div class="ex-leg"><span><i style="background:var(--series-1)"></i>${esc(tr('Invested capital', 'Capital investi'))} ${euro(exp.capital)}</span>${lev ? `<span><i style="background:var(--over)"></i>${esc(tr('Leverage', 'Levier'))} +${euro(exp.leverageExtra)}</span>` : ''}</div>
      <div class="scn">
        <div class="h">${esc(tr('If equity markets drop by', 'Si les marchés actions baissent de'))}</div>
        ${seg('data-drop', DROP_SCENARIOS.map((d) => [String(d), `−${d}%`]), String(view.drop), `role="group" aria-label="${esc(tr('Market drop scenario', 'Baisse des marchés'))}"`)}
        <div class="imp"><span class="big">−${euro(imp.loss)}</span><span class="r">${imp.share === null ? '' : `−${pct(imp.share)} ${tr('of<br>net worth', 'du<br>patrimoine')}`}</span>
          <span class="s">${[imp.months ? `≈ ${months(imp.months)} ${tr(`of contributions at ${euro(monthlyContribution())}/mo`, `d’apports à ${euro(monthlyContribution())}/mois`)}` : '', lev ? `${tr('incl.', 'dont')} −${euro(imp.fromLeverage)} ${tr('from leverage', 'dus au levier')}` : ''].filter(Boolean).join(' · ')}</span></div>
      </div>
    </div>
    <div class="kgrid">
      ${exp.crypto > 0 ? `<div class="k"><div class="l">${esc(tr('Crypto −50%', 'Cryptos −50 %'))}</div><div class="v neg">−${euro(crypto.loss)}</div><div class="s">${crypto.share === null ? '' : `−${pct(crypto.share)} ${esc(tr('of net worth', 'du patrimoine'))}`}</div></div>` : ''}
      <div class="k"><div class="l">${esc(tr('Off-market', 'Hors marchés'))}</div><div class="v">${euro(exp.other)}</div><div class="s">${esc(tr('Cash, euro funds, REITs/SCPI', 'Liquidités, fonds euros, SCPI'))}</div></div>
    </div>`;
}

function exposureSheet() {
  return () => {
    const exp = equityExposure(state.data.positions);
    const monthly = monthlyContribution();
    return `<h3>${esc(tr('Effective exposure by holding', 'Exposition effective par ligne'))}</h3><div class="sub">${esc(tr('Notional amount exposed to equity markets', 'Montant réellement exposé aux marchés actions'))}</div>
      <div class="ln head"><span>${esc(tr('Holding', 'Ligne'))}</span><span>${esc(tr('Leverage', 'Levier'))}</span><b>${esc(tr('Exposure', 'Exposition'))}</b></div>
      ${exp.lines.map((l) => `<div class="ln"><span>${esc(l.label)}<small>${esc(l.envelopes.join(' + '))} · ${euro(l.value)}${l.leverage !== 1 ? ` ${esc(tr('invested', 'investis'))}` : ''}</small></span><span class="${l.leverage !== 1 ? 'x' : 'muted'}">×${nf(l.leverage, l.leverage % 1 ? 1 : 0)}</span><b>${euro(l.exposure)}</b></div>`).join('')}
      <div class="ln total"><span>Total</span><span></span><b>${euro(exp.exposure)}</b></div>
      <h3 class="sub-h">${esc(tr('Scenarios', 'Scénarios'))}</h3>
      <div class="lines">${DROP_SCENARIOS.map((d) => {
        const i = dropImpact(exp, d, monthly);
        return `<div><span>${esc(tr(`−${d}% market drop`, `Baisse de ${d} %`))}</span><b class="neg">−${euro(i.loss)}${i.share === null ? '' : ` · −${pct(i.share)}`}</b></div>`;
      }).join('')}</div>
      <p class="note flush">${esc(tr(
        `% = share of total net worth.${exp.leverageExtra > 0.5 ? ` Without leverage, a ${view.drop}% drop would cost ${euro((exp.capital * view.drop) / 100)}.` : ''} Note: daily-reset leveraged ETFs can drift slightly over multi-week drawdowns.`,
        `% = part du patrimoine total.${exp.leverageExtra > 0.5 ? ` Sans levier, une baisse de ${view.drop} % coûterait ${euro((exp.capital * view.drop) / 100)}.` : ''} Approximation : un ETF à levier quotidien peut perdre un peu plus ou un peu moins que deux fois la baisse sur plusieurs semaines.`,
      ))}</p>`;
  };
}

function renderAlertsBox() {
  const box = $('#alerts-box');
  if (!box) return;
  const items = liveAlerts();
  const shown = items.slice(0, 2);
  const rest = items.length - shown.length;
  box.innerHTML = shown
    .map((a) => `<button type="button" class="alert ${a.level === 'alert' ? 'alert-red' : ''}" data-go="conseils"><span class="ico">!</span><div><b>${esc(adaptAlertText(a.title))}</b><small>${esc(adaptAlertText(maskText(a.text || '')))}</small></div></button>`)
    .join('') + (rest > 0 ? `<button type="button" class="more" data-go="conseils">+ ${rest} ${esc(tr(rest > 1 ? 'more alerts' : 'more alert', rest > 1 ? 'autres alertes' : 'autre alerte'))}</button>` : '');
}

const CLASS_COLOR = { Actions: '--series-1', Obligations: '--series-5', SCPI: '--series-2', Immobilier: '--series-8', Crypto: '--series-6', 'Fonds euros': '--series-7', Liquidités: '--series-3', Autre: '--series-4' };
const CASH_SHADE = { Épargne: 100, 'Liquidités à investir': 70, 'Comptes courants': 45 };

function repartitionCard() {
  const map = new Map();
  for (const p of state.data.positions) {
    const k = repartitionLabel(p);
    map.set(k, (map.get(k) || 0) + positionValue(p));
  }
  const total = [...map.values()].reduce((s, v) => s + v, 0);
  const items = [...map].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!total) return `<div class="card"><p class="empty">${esc(tr('No positions yet.', 'Aucune position.'))}</p></div>`;
  const color = (k) => {
    const shade = CASH_SHADE[k];
    if (shade) return `color-mix(in srgb, var(${CLASS_COLOR.Liquidités}) ${shade}%, var(--surface-3))`;
    return CLASS_COLOR[k] || '--series-other';
  };
  const rows = items.map(([k, v]) => {
    const share = (v / total) * 100;
    const disp = labelRepartition(k);
    const logo = logoHtml(classLogo(k), disp);
    return {
      label: disp,
      pct: share,
      amount: v,
      color: color(k),
      badge: logo,
      renderRow: ({ sliceAttr, dot }) => `<div class="lg rep-item"${sliceAttr}>
        <span class="dot" style="background:${dot}" aria-hidden="true"></span>
        ${logo}
        <div class="rep-txt">
          <span class="rep-name">${esc(disp)}</span>
          <span class="rep-meta"><b>${pct(share)}</b><span class="rep-eur">${euro(v)}</span></span>
        </div>
      </div>`,
    };
  });
  return `<section class="card lens-donut rep-donut">${allocDonutHtml({
    id: 'synthese-repartition',
    ariaLabel: tr('Net worth breakdown', 'Répartition du patrimoine'),
    rows,
    fmt: { euro, pct },
    layout: 'split',
    listClass: 'lg-list rep-legend',
    empty: tr('No positions yet.', 'Aucune position.'),
  })}</section>`;
}

function todosHtml() {
  const todos = state.data.todos;
  const now = today();
  const open = activeTodos(todos, now);
  const items = open.slice(0, 5).map((tItem) => {
    const late = tItem.due && tItem.due < now;
    const meta = [tItem.amount ? euro(tItem.amount) : '', tItem.due ? `${late ? tr('Overdue · ', 'En retard · ') : ''}${new Date(tItem.due).toLocaleDateString(locale())}` : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="todo" data-todo="${todos.indexOf(tItem)}"><span class="box"></span><span class="txt">${esc(tItem.text)}${meta ? `<small class="${late ? 'late' : ''}">${meta}</small>` : ''}</span></button>`;
  });
  const advice = adviceFor({ ...state.data, today: TODAY }).filter((a) => a.level === 'warn').slice(0, 2);
  return (items.join('') || `<p class="empty">${esc(tr('Nothing pending right now.', 'Rien à faire pour l’instant.'))}</p>`) +
    (open.length > 5 ? `<button type="button" class="more" data-go="conseils">${esc(tr(`See all ${open.length} tasks`, `Voir les ${open.length} tâches`))}</button>` : '') +
    advice.map((a) => `<div class="advice"><b>${esc(a.title)}</b><p>${esc(maskText(a.text))}</p></div>`).join('');
}

function historyHtml(hist) {
  if (!hist.length) return `<p class="empty">${esc(tr('No monthly snapshots yet.', 'Aucun relevé.'))}</p>`;
  const rows = [...hist].reverse();
  const shown = view.histAll ? rows : rows.slice(0, 6);
  return `<div class="hist">${shown
    .map((h, i) => {
      const prev = rows[i + 1];
      const delta = prev ? h.total - prev.total : null;
      return `<span>${monthName(h.month)}</span><b>${euro(h.total)}</b><span class="d ${delta === null ? 'muted' : delta >= 0 ? 'pos' : 'neg'}">${delta === null ? '—' : prev.total ? signedPct((delta / prev.total) * 100) : signedEuro(delta)}</span>`;
    })
    .join('')}</div>${rows.length > 6 ? `<button type="button" class="more" data-hist-all>${view.histAll ? esc(tr('Show less', 'Réduire')) : esc(tr(`Show all ${rows.length} snapshots`, `Afficher les ${rows.length} relevés`))}</button>` : ''}`;
}

// ------------------------------------------------------------------ evolution chart

const monthTs = (m) => Date.parse(monthEnd(m));

function drawEvolution(c) {
  const d = state.data;
  const real = realSeries(d.history, d.points).map((p) => ({ x: Date.parse(p.date), y: p.total }));
  if (!real.length) real.push({ x: Date.parse(today()), y: totals(d.positions).total });
  const lastRealPt = real.at(-1);
  const lastReal = lastRealPt.x;
  const lastRealVal = lastRealPt.y;
  const lastRealMonth = new Date(lastReal).toISOString().slice(0, 7);
  const theoretical = c.rows.map((r) => ({ x: monthTs(r.month), y: r.theoretical }));
  const projection = c.rows.filter((r) => r.projection !== null && monthIndex(r.month) >= monthIndex(lastRealMonth)).map((r) => ({ x: monthTs(r.month), y: r.projection }));
  let min = Math.min(real[0].x, theoretical[0]?.x ?? Infinity);
  let max = lastReal;
  if (view.range === 'goal') max = monthTs(goalMonth());
  else if (view.range === 'ytd') min = Date.parse(`${new Date(lastReal).getUTCFullYear() - 1}-12-31`);
  else if (view.range !== 'all') min = lastReal - Number(view.range) * 30.44 * DAY;
  const from = min > real[0].x + DAY ? real.find((p) => p.x >= min) : null;
  const expected = from && from.x < lastReal ? rebasedCurve(d.settings, c.annualReturn, from.x, from.y, max, monthTs) : theoretical;
  const inRange = (pts) => pts.filter((p) => p.x >= min - 31 * DAY && p.x <= max + 31 * DAY);
  const accent = css('--accent');
  const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
  const evoStroke = ({ chart }) => (dark
    ? safeLinearGradient(chart, (a) => [a.left, 0, a.right, 0], [[0, '#6584f5'], [0.48, '#c3a7bf'], [1, accent]], accent)
    : accent);
  const evoFill = ({ chart }) => safeLinearGradient(
    chart,
    (a) => [0, a.top, 0, a.bottom],
    [[0, dark ? 'rgba(125, 142, 244, 0.28)' : `${accent}2b`], [1, dark ? 'rgba(241, 192, 134, 0.01)' : `${accent}03`]],
    `${accent}26`,
  );
  const series = [
    { label: tr('Actual', 'Réel'), data: inRange(thinSeries(real, { min, max, maxPoints: 300 })), borderColor: evoStroke, backgroundColor: evoFill, swatch: accent, fill: 'origin', borderWidth: 2.2 },
    { label: tr('Expected', 'Attendue'), data: inRange(expected), borderColor: css('--text-3'), borderWidth: 1.5, borderDash: [3, 3], dash: true },
  ];
  if (view.range === 'goal') series.push({ label: 'Projection', data: inRange(projection), borderColor: css('--series-3'), borderWidth: 2, borderDash: [6, 4], dash: true });
  const visible = series.flatMap((s) => s.data.filter((p) => p.x >= min && p.x <= max).map((p) => p.y));
  chartDefaults();
  const canvas = $('#chart-evo');
  const chart = new Chart(canvas, {
    type: 'line',
    data: { datasets: series.map((s) => ({ pointRadius: 0, tension: 0.15, ...s })) },
    plugins: [hoverLine],
    options: {
      maintainAspectRatio: false, parsing: false, animation: false, events: [],
      layout: { padding: { left: 4, right: 2 } },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: timeScales({ min, max, yMin: Math.min(...visible) * 0.97, yMax: niceEvolutionYMax(Math.max(...visible), view.range === 'goal') }),
    },
  });
  state.charts.push(chart);
  const readout = (hx) => {
    const x = hx ?? Math.min(lastReal, max);
    const { items, gap, expectedVal, todayDiff } = evolutionReadoutItems({
      series, x, hx, range: view.range, goalLabel: monthName(goalMonth()), valueAt, compact, lastReal, lastRealVal,
    });
    const todayHtml = todayDiff
      ? `<span class="readout-today">${esc(tr('today:', 'aujourd’hui :'))} <b class="${todayDiff.delta > 0.5 ? 'pos' : todayDiff.delta < -0.5 ? 'neg' : ''}">${signedEuro(todayDiff.delta)} (${signedPct(todayDiff.pct)})</b></span>`
      : '';
    $('#readout').innerHTML = readoutHtml(dayLabel(x), items,
      gap !== null ? ` · <span class="${gap >= 0 ? 'pos' : 'neg'}">${signedEuro(gap)} (${signedPct((gap / expectedVal) * 100)}) ${esc(tr('vs expected', 'vs attendu'))}</span>` : '') + todayHtml;
  };
  readout(null);
  bindChartTouch(canvas, chart, { min, max, onRead: readout });
}

// ------------------------------------------------------------------ allocation

const fr1 = (v) => nf(Math.abs(v), 1);
const NEAR_PTS = 1;
const nearTarget = (r) => r.targetPct !== null && Math.abs(r.gapPts) < NEAR_PTS;
function gapChip(r) {
  if (r.targetPct === null) return `<span class="gap nil">${esc(tr('Untargeted', 'Hors cible'))}</span>`;
  const diff = -r.gap;
  const pts = -r.gapPts;
  const c = nearTarget(r) ? 'ok' : pts > 0 ? 'over' : 'under';
  return `<span class="gap ${c}">${c === 'ok' ? '✓ ' : ''}${signedEuro(diff)}<small>${fr1(pts)} pt ${pts > 0 ? esc(tr('over', 'au-dessus')) : esc(tr('under', 'en retard'))}</small></span>`;
}

const rowLines = (kind, name) => allocLines(state.data.positions, kind, name, state.data.targets);
const rowLogo = (kind, name) => (kind === 'class' ? classLogo(name) : kind === 'bond' ? classLogo(name === 'Fonds euros' ? name : 'Obligations') : pocketLogo(name));
const rowDisp = (kind, name) => (kind === 'class' ? labelClass(name) : kind === 'bond' ? labelBondSleeve(name) : name);
const KIND_SUM = {
  class: tr('Long-term portfolio', 'Portefeuille long terme'),
  pocket: tr('Equity sleeve', 'Partie actions'),
  bond: tr('Bond sleeve', 'Poche obligations'),
};
const KIND_SUB = {
  class: tr('Asset class · long-term portfolio', 'Classe d’actifs · portefeuille long terme'),
  pocket: tr('Equity sleeve bucket', 'Poche de la partie actions'),
  bond: tr('Bond sleeve', 'Poche obligations'),
};
const hasBonds = () => state.data.targets.some((tItem) => (tItem.kind === 'class' && tItem.name === 'Obligations' && Number(tItem.pct) > 0) || tItem.kind === 'bond') || allocation(state.data.positions, [], 'bond').base > 0;

function breachOf(r, b) {
  if (!(b > 0)) return null;
  if (r.max !== null && r.pct > r.max) return `&gt; ${nf(r.max, r.max % 1 ? 1 : 0)}%`;
  if (r.min !== null && r.pct < r.min) return `&lt; ${nf(r.min, r.min % 1 ? 1 : 0)}%`;
  return null;
}

const SUPPORTS_SHOWN = 3;
function supportsText(lines) {
  const byLabel = new Map();
  for (const p of lines) {
    const v = positionValue(p);
    if (!(v > 0) || !p.label) continue;
    byLabel.set(p.label, (byLabel.get(p.label) || 0) + v);
  }
  const names = [...byLabel].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const more = names.length - SUPPORTS_SHOWN;
  return names.slice(0, SUPPORTS_SHOWN).join(' · ') + (more > 0 ? ` +${more}` : '');
}

function contribSettings() {
  const st = state.data.settings;
  st.contribution = { envelope: '', mode: 'split', ...(st.contribution || {}) };
  return st.contribution;
}
const contribAmount = () => Math.round(nextContribution(state.data.settings, TODAY) || 1500);

function allocDonutCard(kind, a) {
  const id = `alloc-donut-${kind}`;
  const colorOf = (r, i) => (kind === 'class' ? CLASS_COLOR[r.name] || `--series-${(i % 12) + 1}` : `--series-${(i % 12) + 1}`);
  const scaleTop = Math.max(1, ...a.rows.map((r) => Math.max(r.pct, r.targetPct ?? 0, r.max ?? 0))) * 1.1;
  const scale = (v) => `${Math.min(100, (v / scaleTop) * 100)}%`;
  const rows = a.rows.map((r, i) => {
    const breach = breachOf(r, a.base);
    const near = nearTarget(r);
    const over = !near && r.targetPct !== null && r.pct > r.targetPct;
    const band = r.min !== null || r.max !== null ? `<div class="band" style="left:${scale(r.min ?? 0)};width:calc(${scale(r.max ?? scaleTop)} - ${scale(r.min ?? 0)})"></div>` : '';
    const sub = supportsText(rowLines(kind, r.name));
    const bandRange = r.min !== null || r.max !== null ? `${r.min ?? 0}–${r.max ?? 100}%` : '';
    const targetVal = r.targetPct === null ? '—' : pct(r.targetPct, r.targetPct % 1 ? 1 : 0);
    const tgtText = r.targetPct === null ? tr('Untargeted', 'Hors cible') : `${tr('target', 'cible')} ${pct(r.targetPct, r.targetPct % 1 ? 1 : 0)}`;
    const disp = rowDisp(kind, r.name);
    const logo = logoHtml(rowLogo(kind, r.name), disp);
    return {
      label: disp,
      pct: r.pct,
      amount: r.current,
      color: colorOf(r, i),
      badge: logo,
      targetText: tgtText,
      renderRow: ({ sliceAttr, dot, rest }) => `<div class="lg alloc-item${breach ? ' breach' : ''}${rest ? ' rest' : ''}"${sliceAttr}>
        <div class="ai-head">
          <span class="dot" style="background:${dot}" aria-hidden="true"></span>
          ${logo}
          <div class="n">${esc(disp)}${breach ? `<span class="badge">${breach}</span>` : ''}${sub ? `<small>${esc(sub)}</small>` : ''}</div>
          ${gapChip(r)}
          <button type="button" class="bd-go donut-go" data-row="${esc(r.name)}" aria-label="${esc(tr(`Edit target for ${disp}`, `Régler la cible de ${disp}`))}">›</button>
        </div>
        <div class="bar">${band}<div class="now ${breach ? 'breach' : near ? 'ok' : over ? 'over' : ''}" style="width:${scale(r.pct)}"></div>${r.targetPct !== null ? `<div class="tgt" style="left:${scale(r.targetPct)}"></div>` : ''}</div>
        <div class="nums"><div>${esc(tr('Current', 'Actuel'))}<b>${pct(r.pct)}</b></div><div>${esc(tr('Target', 'Cible'))}<b>${targetVal}${bandRange ? `<span class="band-tag"> · ${bandRange}</span>` : ''}${planTagHtml(kind, r.name)}</b></div><div>${esc(tr('Amount', 'Montant'))}<b class="${near && !breach ? 'pos' : ''}">${euro(r.current)}</b></div></div>
      </div>`,
    };
  });
  return `<section class="card lens-donut alloc-donut">${allocDonutHtml({ id, ariaLabel: `${KIND_SUM[kind]} breakdown`, rows, fmt: { euro, pct }, empty: tr('No lines.', 'Aucune ligne.') })}</section>`;
}

function renderAllocation() {
  destroyCharts();
  if (!['class', 'pocket', 'bond', 'lens'].includes(view.allocKind) || (view.allocKind === 'bond' && !hasBonds())) view.allocKind = 'pocket';
  const kind = view.allocKind;
  const tabs = subtabs('data-kind', [['class', tr('Classes', 'Classes')], ['pocket', tr('Equities', 'Actions')], ...(hasBonds() ? [['bond', tr('Bonds', 'Obligations')]] : []), ['lens', 'Composition']], kind);
  if (kind === 'lens') {
    $('#main').innerHTML = `<section class="screen">${tabs}${lensHtml()}</section>`;
    return drawLens();
  }
  const a = allocation(state.data.positions, state.data.targets, kind);
  const ok = Math.abs(a.targetSum - 100) < 0.01;
  const c = contribSettings();
  $('#main').innerHTML = `<section class="screen">
    ${tabs}
    <div class="sum"><span>${esc(KIND_SUM[kind])} · ${euro(a.base)}</span><span>${esc(tr('Target', 'Cible'))} <b class="${ok ? '' : 'warn'}">${pct(a.targetSum, a.targetSum % 1 ? 1 : 0)}</b></span></div>
    ${a.rows.length ? allocDonutCard(kind, a) : `<div class="card empty">${esc(tr('No holdings yet.', 'Aucune ligne.'))}</div>`}
    <button type="button" class="cta" data-open="contrib"><div><b>${esc(tr('Allocate a contribution', 'Répartir un versement'))}</b><small>${euro(contribAmount())} · ${c.mode === 'single' ? esc(tr('all into most underweight', 'tout sur la plus en retard')) : esc(tr('split across underweight', 'réparti selon les retards'))}${c.envelope ? ` · ${esc(c.envelope)}` : ''}</small></div><span class="sp"></span><span aria-hidden="true" style="font-size:22px">›</span></button>
    ${planCtaHtml()}
    <button type="button" class="btn block" data-open="add-target">${esc(kind === 'class' ? tr('+ Add asset class to target', '+ Ajouter une classe à la cible') : kind === 'bond' ? tr('+ Add bond sleeve to target', '+ Ajouter une durée à la cible') : tr('+ Add equity pocket to target', '+ Ajouter une poche à la cible'))}</button>
    ${kind === 'pocket' ? `<button type="button" class="cta bt-cta" data-alloc-backtest><div><b>${esc(tr('Backtest my target allocation', 'Tester ma cible sur l’historique'))}</b><small>${esc(tr('Replayed day by day on real markets since 1999', 'Rejouée jour par jour sur les marchés depuis 1999'))}</small></div><span class="sp"></span><span aria-hidden="true" style="font-size:22px">›</span></button>` : ''}
    <p class="note">${esc(tr('Tap a slice or row for details, or › to adjust its target and alert band.', 'Touchez une tranche ou une ligne pour lire le détail, ou › pour régler sa cible et sa fourchette d’alerte.'))} ${ok ? '' : esc(tr('Target total is not 100%.', 'La cible ne fait pas 100 % : à corriger.'))}</p>
  </section>`;
  const chart = drawAllocDonut(`alloc-donut-${kind}`);
  if (chart) state.charts.push(chart);
}

const target = (kind, name) => state.data.targets.find((tItem) => tItem.kind === kind && tItem.name === name);

let catalogPromise = null;
function ensureCatalog() {
  if (state.catalog || catalogPromise) return;
  catalogPromise = api('/api/catalog')
    .then((c) => {
      state.catalog = c.indices || [];
      if (sheetOpen()) refreshSheet();
    })
    .catch(() => {
      catalogPromise = null;
    });
}

function rowSheet(kind, name) {
  view.rowName = name;
  if (kind === 'pocket') ensureCatalog();
  return () => {
    const a = allocation(state.data.positions, state.data.targets, kind);
    const r = a.rows.find((x) => x.name === name);
    if (!r) return `<p class="empty">${esc(tr('Line not found.', 'Ligne introuvable.'))}</p>`;
    const tItem = target(kind, name);
    const lines = rowLines(kind, name).map((p) => ({ p, v: positionValue(p) })).sort((x, y) => y.v - x.v);
    const stepper = (field, value, label) => `<div class="stepper" data-step="${field}">
        <button type="button" data-delta="-0.5" aria-label="${esc(tr('Decrease', 'Diminuer'))} ${esc(label)}">−</button>
        <input id="alloc-step-${field}" name="alloc-step-${field}" type="number" inputmode="decimal" step="0.5" min="0" max="100" value="${value ?? ''}" placeholder="—" aria-label="${esc(label)} (%)">
        <button type="button" data-delta="0.5" aria-label="${esc(tr('Increase', 'Augmenter'))} ${esc(label)}">+</button></div>`;
    const diff = r.targetPct === null ? null : -r.gap;
    const color = diff === null ? 'inherit' : nearTarget(r) ? 'var(--ok)' : diff > 0 ? 'var(--over)' : 'var(--accent)';
    const disp = rowDisp(kind, name);
    let pocketTargetHtml = '';
    if (kind === 'pocket' && tItem) {
      const catalog = state.catalog || [];
      const levOpts = [['', 'Auto'], ['1', '×1'], ['2', '×2'], ['3', '×3']];
      if (tItem.leverage && !levOpts.some(([v]) => Number(v) === Number(tItem.leverage))) levOpts.push([String(tItem.leverage), `×${tItem.leverage}`]);
      pocketTargetHtml = `<label class="field">${esc(tr('Target benchmark', 'Indice cible'))}<select id="pocket-index" name="pocket-index"><option value="">${esc(tr('Automatic (from holdings)', 'Automatique (selon les lignes)'))}</option>${catalog
        .map((c) => `<option value="${esc(c.key)}" ${c.key === tItem.indexKey ? 'selected' : ''}>${esc(c.label)}</option>`)
        .join('')}${tItem.indexKey && !catalog.some((c) => c.key === tItem.indexKey) ? `<option selected value="${esc(tItem.indexKey)}">${esc(tItem.indexKey)}</option>` : ''}</select></label>
        <div class="field">${esc(tr('Target leverage', 'Levier cible'))}${seg('data-target-lev', levOpts, tItem.leverage ? String(tItem.leverage) : '')}</div>
        <p class="note flush">${esc(tr('Used for target Composition and Backtest (auto uses held lines).', 'Utilisés pour la cible dans Composition et le backtest (en automatique, reprend les lignes détenues).'))}</p>`;
    }
    return `<h3 class="with-logo">${logoHtml(rowLogo(kind, name), disp, 'logo lg')}${esc(disp)}</h3><div class="sub">${esc(KIND_SUB[kind])}${tItem?.comment ? ` · ${esc(tItem.comment)}` : ''}</div>
      ${kind === 'pocket' ? `<label class="field">${esc(tr('Pocket name', 'Nom de la poche'))}<input id="pocket-rename" name="pocket-rename" value="${esc(name)}" autocomplete="off"></label>` : ''}
      <div class="srow"><span>${esc(tr('Current', 'Actuel'))}</span><b>${pct(r.pct)} · ${euro(r.current)}</b></div>
      <div class="srow"><span>${esc(tr('Target drift', 'Écart à la cible'))}</span><b style="color:${color}">${diff === null ? esc(tr('Untargeted', 'Hors cible')) : `${signedEuro(diff)} · ${fr1(r.gapPts)} pt ${diff > 0 ? esc(tr('over', 'au-dessus')) : esc(tr('under', 'en retard'))}`}</b></div>
      <div class="srow"><span>${esc(tr('Target', 'Cible'))}</span>${stepper('pct', r.targetPct, tr('Target', 'Cible'))}</div>
      <div class="srow"><span>${esc(tr('Alert if below', 'Alerte si sous'))}</span>${stepper('min', r.min, tr('Low band', 'Seuil bas'))}</div>
      <div class="srow"><span>${esc(tr('Alert if above', 'Alerte si au-dessus de'))}</span>${stepper('max', r.max, tr('High band', 'Seuil haut'))}</div>
      ${pocketTargetHtml}
      <div class="srow" style="display:block"><span>${esc(tr('Holdings', 'Lignes'))} (${lines.length})</span><div class="lines">${lines
        .map(({ p, v }) => `<div><span>${esc(p.label)}${p.envelope ? `<span class="env">${esc(p.envelope)}</span>` : ''}</span><b>${euro(v)}</b></div>`)
        .join('') || `<div><span>${esc(tr('No holdings', 'Aucune ligne'))}</span></div>`}</div></div>
      ${tItem ? `<button type="button" class="btn block" data-untarget>${esc(tr('Remove from target', 'Retirer de la cible'))}</button>` : ''}`;
  };
}

function renamePocket(from, to) {
  if (!to || to === from) return;
  if (state.data.targets.some((tItem) => tItem.kind === 'pocket' && tItem.name === to)) return toast(tr(`Pocket "${to}" already exists.`, `La poche « ${to} » existe déjà.`));
  for (const tItem of state.data.targets) if (tItem.kind === 'pocket' && tItem.name === from) tItem.name = to;
  for (const p of state.data.positions) if (p.assetClass === 'Actions' && (p.pocket || 'Autre') === from) p.pocket = to;
  save('targets', 0);
  save('positions', 0);
  view.rowName = to;
  render();
  openSheet(rowSheet('pocket', to));
}

function setTargetField(kind, name, field, value) {
  let tItem = target(kind, name);
  if (!tItem) {
    if (field !== 'pct' || value === null) return;
    tItem = { kind, name, pct: 0 };
    state.data.targets.push(tItem);
  }
  if (field === 'pct') tItem.pct = value ?? 0;
  else tItem[field] = value;
  save('targets', field === 'indexKey' || field === 'leverage' ? 0 : undefined);
  render();
  refreshSheet();
}

function addTargetSheet(kind) {
  return () => {
    const have = new Set(state.data.targets.filter((tItem) => tItem.kind === kind).map((tItem) => tItem.name));
    const held = kind === 'class'
      ? ASSET_CLASSES
      : kind === 'bond'
        ? BOND_SLEEVES
        : [...new Set(state.data.positions.filter((p) => p.assetClass === 'Actions' && isLongTerm(p)).map((p) => p.pocket || 'Autre'))];
    const free = held.filter((n) => !have.has(n));
    return `<h3>${esc(kind === 'class' ? tr('Add asset class', 'Ajouter une classe') : kind === 'bond' ? tr('Add bond sleeve', 'Ajouter une durée') : tr('Add equity pocket', 'Ajouter une poche'))}</h3><div class="sub">${esc(tr('Starts at 0%: adjust its weight right after.', 'Elle entre dans la cible à 0 % : réglez ensuite sa part.'))}</div>
      <div class="menu">${free.map((n) => `<button type="button" class="mrow" data-add-target="${esc(n)}"><span class="mt">${esc(rowDisp(kind, n))}</span><span class="chev">›</span></button>`).join('') || `<p class="empty" style="padding-top:12px">${esc(tr('Everything is already targeted.', 'Tout est déjà dans la cible.'))}</p>`}</div>
      ${kind === 'pocket' ? `<label class="field">${esc(tr('New pocket', 'Nouvelle poche'))}<input id="new-pocket" name="new-pocket" placeholder="${esc(tr('e.g. Emerging Markets', 'Ex. Émergents'))}"></label><button type="button" class="btn block primary" data-add-pocket>${esc(tr('Add', 'Ajouter'))}</button>` : ''}`;
  };
}

function addTarget(name) {
  const kind = view.allocKind;
  if (!name || target(kind, name)) return;
  state.data.targets.push({ kind, name, pct: 0 });
  save('targets', 0);
  render();
  openSheet(rowSheet(kind, name));
}

function contribSheet() {
  return () => {
    const c = contribSettings();
    const level = view.contribLevel;
    const envs = [...new Set(state.data.positions.filter((p) => isLongTerm(p) && p.envelope).map((p) => p.envelope))].sort();
    const opts = { amount: contribAmount(), level, envelope: c.envelope, mode: c.mode };
    const plan = level === 'support' ? contributionBySupport(state.data.positions, state.data.targets, opts) : contributionPlan(state.data.positions, state.data.targets, opts);
    return `<h3>${esc(tr('Allocate a contribution', 'Répartir un versement'))}</h3><div class="sub">${esc(tr('Without selling: cash goes to the most underweight targets (in €).', 'Sans rien vendre : le montant va aux lignes les plus en retard (en euros) sur leur cible.'))}</div>
      <label class="field">${esc(tr('Amount (€)', 'Montant (€)'))}<input type="number" inputmode="decimal" min="0" step="50" id="contrib-amount" value="${contribAmount()}"></label>
      <div class="field">${esc(tr('Level', 'Niveau'))}${seg('data-clevel', [['pocket', tr('Equity pockets', 'Poches actions')], ['class', tr('Asset classes', 'Classes d’actifs')], ['support', tr('By holding', 'Par support')]], level)}</div>
      <div class="field">${esc(tr('Mode', 'Mode'))}${seg('data-cmode', [['single', tr('All into most underweight', 'Tout sur la plus en retard')], ['split', tr('Split', 'Répartir')]], c.mode)}</div>
      <label class="field">${esc(tr('Account', 'Enveloppe'))}<select id="contrib-envelope"><option value="">${esc(tr('All', 'Toutes'))}</option>${envs.map((e) => `<option ${e === c.envelope ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></label>
      <div class="orders">${plan
        .map((o) => `<div class="order"><div class="t"><span>${esc(level === 'class' ? labelClass(o.name) : o.name)}${o.assetClass && o.assetClass !== o.name ? ` <small>· ${esc(labelClass(o.assetClass))}</small>` : ''}</span><span>${euro(o.amount)}</span></div>${o.lines.length ? `<small>${esc(o.lines.join(' · '))}</small>` : ''}</div>`)
        .join('') || `<p class="empty">${esc(tr('Nothing to allocate: check amount and targets.', 'Rien à répartir : vérifiez le montant et la cible.'))}</p>`}</div>`;
  };
}

// ------------------------------------------------------------------ events

function go(route) {
  router.goPage(route);
}
hooks.go = go;
hooks.goRoute = (tab, sub, opts) => router.goRoute(tab, sub, opts);
hooks.goSub = (sub, opts) => router.goSub(sub, opts);

document.addEventListener('click', (e) => {
  if (!PERSON) return;
  const el = e.target.closest('button, a');
  if (!el) return;
  if (el.dataset.tab) return router.goTab(el.dataset.tab);
  if (el.dataset.go) return go(el.dataset.go);
  if (el.id === 'back') {
    if (history.state?.fromApp) return history.back();
    location.replace('#synthese');
    return;
  }
  if (el.id === 'bell') return go('conseils');
  if (el.id === 'gear') return go('reglages');
  if (el.id === 'eye') {
    ui.masked = !ui.masked;
    try {
      localStorage.setItem('patrimoine-masked', ui.masked ? '1' : '0');
    } catch {}
    render();
    return refreshSheet();
  }
  if (el.dataset.range) {
    view.range = el.dataset.range;
    setSessionPref('range', view.range);
    $$('[data-range]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
    const evo = state.charts.find((ch) => ch.canvas?.id === 'chart-evo');
    if (evo) {
      evo.destroy();
      state.charts = state.charts.filter((ch) => ch !== evo);
    }
    return drawEvolution(curve());
  }
  if (el.dataset.kind) return router.goSub(el.dataset.kind);
  if (el.dataset.row !== undefined) return openSheet(rowSheet(view.allocKind, el.dataset.row));
  if (el.dataset.open === 'contrib') return openSheet(contribSheet());
  if (el.dataset.open === 'exposure') return openSheet(exposureSheet());
  if (el.dataset.open === 'safety') {
    loadSafety();
    return openSheet(safetySheet);
  }
  if (el.hasAttribute('data-alloc-backtest')) {
    avenir.openBacktest();
    return router.goRoute('avenir', 'backtest');
  }
  if (el.hasAttribute('data-today')) return openSheet(todaySheet());
  if (el.dataset.drop) {
    view.drop = Number(el.dataset.drop);
    const box = $('#exposure-box');
    if (box) box.innerHTML = exposureHtml();
    return;
  }
  if (el.dataset.open === 'add-target') return openSheet(addTargetSheet(view.allocKind));
  if (el.dataset.addTarget) return addTarget(el.dataset.addTarget);
  if (el.hasAttribute('data-add-pocket')) return addTarget($('#new-pocket')?.value.trim());
  if (el.dataset.todo !== undefined) {
    const i = Number(el.dataset.todo);
    if (!state.data.todos[i]) return;
    const { next } = toggleTodo(state.data.todos, i, true, { today: today() });
    save('todos', 0);
    toast(next ? tr(`Done. Next one on ${new Date(next.due).toLocaleDateString(locale())}`, `Faite. Prochaine le ${new Date(next.due).toLocaleDateString(locale())}`) : tr('Task completed', 'Tâche faite'));
    return ($('#todos').innerHTML = todosHtml());
  }
  if (el.hasAttribute('data-hist-all')) {
    view.histAll = !view.histAll;
    return render();
  }
  if (el.dataset.delta && el.closest('.stepper[data-step]')) {
    const box = el.closest('[data-step]');
    const input = $('input', box);
    const cur = input.value === '' ? (box.dataset.step === 'pct' ? 0 : null) : Number(input.value);
    const b = cur ?? (box.dataset.step === 'min' ? 0 : 100);
    const next = Math.max(0, Math.min(100, Math.round((b + Number(el.dataset.delta)) * 2) / 2));
    return setTargetField(view.allocKind, view.rowName, box.dataset.step, next);
  }
  if (el.hasAttribute('data-target-lev') && view.rowName && sheetOpen()) {
    const raw = el.getAttribute('data-target-lev');
    return setTargetField(view.allocKind, view.rowName, 'leverage', raw === '' ? null : Number(raw));
  }
  if (el.hasAttribute('data-untarget')) {
    if (!confirmTap(el, tr('Confirm: remove from target', 'Confirmer : retirer de la cible'))) return;
    state.data.targets = state.data.targets.filter((tItem) => !(tItem.kind === view.allocKind && tItem.name === view.rowName));
    save('targets', 0);
    render();
    return history.back();
  }
  if (el.dataset.clevel) {
    view.contribLevel = el.dataset.clevel;
    return refreshSheet();
  }
  if (el.dataset.cmode) {
    contribSettings().mode = el.dataset.cmode;
    save('settings');
    render();
    return refreshSheet();
  }
});

document.addEventListener('change', (e) => {
  if (!PERSON) return;
  const el = e.target;
  if (el.closest('.stepper[data-step]') && view.rowName && sheetOpen()) {
    const v = el.value === '' ? null : Math.max(0, Math.min(100, Number(el.value)));
    return setTargetField(view.allocKind, view.rowName, el.closest('[data-step]').dataset.step, v);
  }
  if (el.id === 'pocket-index' && view.rowName && sheetOpen()) return setTargetField(view.allocKind, view.rowName, 'indexKey', el.value || null);
  if (el.id === 'pocket-rename') return renamePocket(view.rowName, el.value.trim());
  if (el.id === 'contrib-amount') {
    contribSettings().amount = Number(el.value) > 0 ? Number(el.value) : null;
    save('settings');
    render();
    return refreshSheet();
  }
  if (el.id === 'contrib-envelope') {
    contribSettings().envelope = el.value;
    save('settings');
    render();
    return refreshSheet();
  }
});

function renderBell() {
  const n = state.data ? liveAlerts().length : 0;
  const b = $('#bell-count');
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 9 ? '9+' : String(n);
}
hooks.renderBell = renderBell;

window.addEventListener('popstate', () => PERSON && router.onPopState());
window.addEventListener('hashchange', () => PERSON && router.onHashChange());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => !document.documentElement.dataset.theme && render());
document.addEventListener('visibilitychange', () => {
  if (!PERSON) return;
  if (document.hidden) return writeCache();
  if (updateReady && !pending.size && !sheetOpen()) return location.reload();
  if (Date.now() - lastCheck > 5 * 60_000 && (navigator.onLine !== false || (state.live && !state.offline))) {
    lastCheck = resumedAt = Date.now();
    navigator.serviceWorker?.controller?.postMessage({ type: 'check' });
  }
  reglages.checkUpdatesOnResume();
  if (!state.data || pending.size || sheetOpen() || (state.live && Date.now() - state.loadedAt < 60_000)) return;
  load().catch(() => {});
});
window.addEventListener('online', () => PERSON && !state.live && load().catch(() => {}));
setInterval(() => !document.hidden && PERSON && state.data && refreshPrices(true), 10 * 60_000);

const params = new URLSearchParams(location.search);
if (PERSON && (params.has('banque') || params.has('banque_erreur'))) {
  reglages.bankReturned(params.get('banque'), params.get('banque_erreur'));
  history.replaceState(null, '', '/app#reglages');
}
reglages.initUpdates().catch(() => {});

const startedAt = Date.now();
let lastCheck = startedAt;
let resumedAt = startedAt;
let updateReady = false;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'auth') location.replace(`/app?reauth=1${location.hash}`);
    if (e.data?.type !== 'updated') return;
    if (Date.now() - resumedAt < 30_000 && !pending.size && !sheetOpen()) location.reload();
    else updateReady = true;
  });
  navigator.serviceWorker.startMessages?.();
  reglages.registerWorker().then(async () => {
    const reg = await navigator.serviceWorker.ready;
    const files = performance.getEntriesByType('resource').map((r) => new URL(r.name)).filter((u) => u.origin === location.origin && !u.pathname.startsWith('/api/')).map((u) => u.pathname);
    reg.active?.postMessage({ type: 'shell', urls: [...new Set(files)] });
    if (PERSON) await reglages.keepPush();
  }).catch(() => {});
}
if (params.has('reauth')) history.replaceState(null, '', `/app${location.hash}`);

const SCROLL_KEY = 'patrimoine-app-scroll';
const keepScroll = () => {
  try {
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ hash: location.hash, y: Math.round(window.scrollY), at: Date.now() }));
  } catch {}
};
window.addEventListener('pagehide', keepScroll);
document.addEventListener('visibilitychange', () => document.hidden && keepScroll());
(() => {
  let kept = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || 'null');
    sessionStorage.removeItem(SCROLL_KEY);
  } catch {}
  if (!kept || kept.hash !== location.hash || !(kept.y > 0) || Date.now() - kept.at > 30 * 60_000) return;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const main = $('#main');
  const stop = () => {
    obs.disconnect();
    ['touchstart', 'wheel', 'keydown'].forEach((ev) => window.removeEventListener(ev, stop));
  };
  const obs = new ResizeObserver(() => {
    window.scrollTo(0, kept.y);
    if (Math.abs(window.scrollY - kept.y) < 2) stop();
  });
  obs.observe(main);
  ['touchstart', 'wheel', 'keydown'].forEach((ev) => window.addEventListener(ev, stop, { passive: true }));
  setTimeout(stop, 5000);
})();

if (!PERSON) {
  renderOnboarding();
} else {
  routeFromHash();
  load().catch((e) => {
    $('#main').innerHTML = `<div class="card soon"><b>${esc(tr('Unable to load', 'Chargement impossible'))}</b><p>${esc(e.message)}</p><button type="button" class="btn" data-reload>${esc(tr('Retry', 'Réessayer'))}</button></div>`;
    $('#main [data-reload]').addEventListener('click', () => location.reload());
  });
}

const scrollTimers = new WeakMap();
document.addEventListener('scroll', (e) => {
  const el = e.target === document ? document.body : e.target;
  if (!(el instanceof Element)) return;
  el.classList.add('scrolling');
  clearTimeout(scrollTimers.get(el));
  scrollTimers.set(el, setTimeout(() => el.classList.remove('scrolling'), 900));
}, { capture: true, passive: true });
