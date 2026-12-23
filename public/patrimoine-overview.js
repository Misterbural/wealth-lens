// Wealth Lens desktop UI — Header, profiles, widget pairing, "Today" chip and drawer, KPIs, overview cards, exposure and yearly history.
import {
  DROP_SCENARIOS, adviceFor, contributionFor, currentMonth, dropImpact, equityExposure, pendingCash, ruleAlerts, status, totals,
} from '/patrimoine-model.js';
import { labelClass, locale, t, tr } from '/i18n-client.js';
import { $, TODAY, api, compact, curve, esc, euro, fmtMonth, goalMonth, isoDay, pct, signedEuro, signedPct, sortedHistory, state } from '/patrimoine-core.js';
import { renderClassesDonut, renderEvolution } from '/patrimoine-charts.js';
import { posView, renderPositions } from '/patrimoine-positions.js';
import { adviceCard, renderGoalsCount, todoItem } from '/patrimoine-goals-ui.js';
import { activeTodos } from '/patrimoine-todos.js';
import { safetyCardHtml } from '/safety-net-ui.js';

// ------------------------------------------------------------------ header, profiles & KPIs

function renderPersonSwitch() {
  const sw = $('#person-switch');
  if (!sw) return;
  sw.hidden = state.people.length <= 1;
  sw.innerHTML = state.people
    .map((p) => `<label><input type="radio" name="person" value="${esc(p.id)}" ${p.id === state.person ? 'checked' : ''}> ${esc(p.name)}</label>`)
    .join('');
}

function renderProfilesCard() {
  const box = $('#profiles-card');
  if (!box) return;
  const rows = state.people
    .map((p) => {
      const isDef = p.isDefault || p.id === state.defaultPerson;
      const isActive = p.id === state.person;
      return `<div class="profile-row${isActive ? ' active' : ''}" data-profile-id="${esc(p.id)}">
        <div class="profile-main">
          <strong>${esc(p.name)}</strong>
          <span class="muted small">${esc(p.id)}</span>
          ${isActive ? `<span class="tag">${esc(tr('Active', 'Actif'))}</span>` : ''}
          ${isDef ? `<span class="tag ok">${esc(t('profileDefaultBadge'))}</span>` : ''}
        </div>
        <div class="row profile-actions">
          ${!isActive ? `<button type="button" class="btn-secondary" data-prof-switch="${esc(p.id)}">${esc(tr('Open', 'Ouvrir'))}</button>` : ''}
          ${!isDef ? `<button type="button" class="btn-secondary" data-prof-default="${esc(p.id)}">${esc(t('profileSetDefault'))}</button>` : ''}
          <button type="button" class="btn-secondary" data-prof-rename="${esc(p.id)}" data-prof-name="${esc(p.name)}">${esc(t('profileRename'))}</button>
          <button type="button" class="btn-danger-link" data-prof-delete="${esc(p.id)}" data-prof-name="${esc(p.name)}">${esc(t('profileDelete'))}</button>
        </div>
      </div>`;
    })
    .join('');
  box.innerHTML = `<div class="profiles-list">${rows}</div>
    <form class="inline-form profile-add-form" id="profile-create-form">
      <label class="grow">${esc(t('profileNameLabel'))} <input id="profile-new-name" placeholder="${esc(t('profileNamePlaceholder'))}" maxlength="80" required></label>
      <button type="submit" class="btn-primary">${esc(t('profileAddBtn'))}</button>
    </form>`;
}

function widgetPairingUrl(key) {
  return `wealth-lens-widget://link?k=${encodeURIComponent(key)}`;
}

async function loadWidgetStatus() {
  if (!state.person) return;
  try {
    state.widget = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/widget`);
  } catch (e) {
    state.widget = { error: e.message };
  }
  if (state.tab === 'reglages') renderWidgetCard();
}

function renderWidgetCard() {
  const box = $('#widget-card');
  if (!box) return;
  if (!state.widget) {
    box.innerHTML = `<p class="muted small">${esc(t('loading'))}</p>`;
    loadWidgetStatus();
    return;
  }
  const w = state.widget;
  const fmtDt = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : '');
  const statusLine = w.error
    ? `<div class="alert error">${esc(w.error)}</div>`
    : w.linked
      ? `<p class="small"><strong>${esc(t('widgetStatusLinked'))}</strong> · ${esc(fmtDt(w.createdAt))}${w.lastUsedAt ? ` · ${esc(tr('last polled', 'dernier appel'))} ${esc(fmtDt(w.lastUsedAt))}` : ''}</p>`
      : `<p class="muted small">${esc(t('widgetStatusUnlinked'))}</p>`;
  const keyBox = state.widgetKey
    ? `<div class="widget-key-box">
        <p class="small"><strong>${esc(t('widgetKeyCreated'))}</strong></p>
        <div class="row">
          <input type="text" readonly value="${esc(widgetPairingUrl(state.widgetKey))}" id="widget-link-input" class="mono grow">
          <button type="button" class="btn-secondary" id="widget-copy-link">${esc(t('widgetCopyLink'))}</button>
          <a class="btn-primary" href="${esc(widgetPairingUrl(state.widgetKey))}">${esc(tr('Open in mobile app', 'Ouvrir dans l’appli'))}</a>
        </div>
      </div>`
    : '';
  box.innerHTML = `${statusLine}
    <div class="row">
      <button type="button" class="btn-primary" id="widget-create-key" ${state.widgetBusy ? 'disabled' : ''}>${esc(w.linked ? t('widgetRegenBtn') : t('widgetLinkBtn'))}</button>
      ${w.linked ? `<button type="button" class="btn-danger-link" id="widget-revoke-key" ${state.widgetBusy ? 'disabled' : ''}>${esc(t('widgetRevokeBtn'))}</button>` : ''}
    </div>
    ${state.widgetMsg ? `<p class="small muted">${esc(state.widgetMsg)}</p>` : ''}
    ${keyBox}`;
}

function todayLabel(m) {
  if (m.lines?.some((l) => !l.crypto && l.date === isoDay())) return t('today');
  if (!m.lines?.some((l) => !l.crypto)) return t('last24h');
  // Bourse fermée : les cryptos, cotées en continu, bougent encore sur 24 heures glissantes.
  return m.lines.some((l) => l.crypto) ? tr('Last session + 24h crypto', 'Dernière séance + cryptos 24 h') : t('lastSession');
}

function renderTodayChip() {
  const btn = $('#today-chip');
  if (!btn) return;
  const m = state.today;
  if (!m || m.total === null || !m.lines?.length) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  btn.className = `today-chip ${m.total > 0 ? 'pos' : m.total < 0 ? 'neg' : ''}`;
  btn.textContent = `${todayLabel(m)} ${signedPct(m.total, 2)} · ${signedEuro(m.gain)} ›`;
}

/** Matelas de sécurité (jauge de la Synthèse) : chiffres du serveur, d'après les positions et le budget. */
let safetySeq = 0;
async function loadSafety() {
  const person = state.person;
  const seq = ++safetySeq;
  if (!person) return;
  try {
    const res = await api(`/api/patrimoine/${encodeURIComponent(person)}/indicators`);
    if (state.person !== person || seq !== safetySeq) return; // réponse dépassée
    state.safety = res.safetyNet;
  } catch {
    if (seq !== safetySeq) return;
    state.safety = null;
  }
  if (state.data) renderKpis();
}

async function loadToday() {
  const person = state.person;
  if (!person) return;
  try {
    const res = await api(`/api/patrimoine/${encodeURIComponent(person)}/today?amounts=1`);
    if (state.person !== person) return;
    state.today = res;
    renderTodayChip();
    if (state.tab === 'positions' && posView.period === '1d') renderPositions();
  } catch {
    state.today = null;
    renderTodayChip();
  }
}

function openTodayDrawer() {
  const m = state.today;
  if (!m?.lines?.length) return;
  state.posOpen = null;
  state.allocOpen = null;
  state.posDrawerReturn = document.activeElement;
  const lines = [...m.lines].sort((a, b) => a.crypto - b.crypto || b.change - a.change); // bourse puis cryptos, chacune par performance
  const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const total = totals(state.data.positions).total;
  const shortDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const clock = (iso) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const stamp = (iso) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // En-tête : bourse (clôture de la dernière séance, ou heure du dernier cours si elle est du jour)
  // et cryptos (cotées en continu : date et heure du dernier cours).
  const stamps = [];
  const mk = m.market;
  if (mk?.date) {
    stamps.push(mk.date === isoDay()
      ? (mk.at ? tr(`Stock market (ETFs, stocks): price at ${clock(mk.at)}`, `Bourse (ETF, actions) : cours de ${clock(mk.at)}`) : tr('Stock market (ETFs, stocks): today’s session', 'Bourse (ETF, actions) : séance du jour'))
      : tr(`Stock market (ETFs, stocks): close of ${shortDay(mk.date)}`, `Bourse (ETF, actions) : clôture du ${shortDay(mk.date)}`));
  }
  const cryptoAt = m.crypto ? m.crypto.at || m.pricesAt : null;
  if (m.crypto) stamps.push(cryptoAt ? tr(`Crypto (quoted 24/7): price as of ${stamp(cryptoAt)}`, `Cryptos (cotées 24 h/24) : cours du ${stamp(cryptoAt)}`) : tr('Crypto (quoted 24/7)', 'Cryptos (cotées 24 h/24)'));
  if (!stamps.length) stamps.push(tr('Live-quoted holdings', 'Lignes cotées en continu'));
  $('#pos-drawer-title').innerHTML = `<span>${esc(todayLabel(m))}${stamps.map((x) => `<small>${esc(x)}</small>`).join('')}</span>`;
  $('#pos-drawer-body').innerHTML = `
    <div class="d-hero">
      <div class="d-big ${cls(m.gain)}">${esc(signedEuro(m.gain))}</div>
      <div class="chips"><span class="chip ${cls(m.total)}">${esc(signedPct(m.total, 2))}</span><span class="chip">${esc(euro(m.value))} ${esc(tr('tracked', 'suivis'))} (${esc(pct(total > 0 ? (m.value / total) * 100 : 0, 0))})</span></div>
    </div>
    <div class="table-wrap"><table class="compact-table">
      <thead><tr><th>${esc(tr('Pocket / asset', 'Poche / support'))}</th><th class="num">${esc(tr('Gain', 'Gain'))}</th><th class="num">${esc(tr('Change', 'Var.'))}</th></tr></thead>
      <tbody>${lines.map((l) => `<tr>
        <td><strong>${esc(l.name)}</strong><div class="muted small">${esc(euro(l.value))}${l.price > 0 ? ` · ${esc(tr('price', 'cours'))} ${esc(`${l.price.toLocaleString(locale(), { minimumFractionDigits: l.price >= 1000 ? 0 : l.price >= 1 ? 2 : 4, maximumFractionDigits: l.price >= 1000 ? 0 : l.price >= 1 ? 2 : 4 })} €`)}` : ''}</div></td>
        <td class="num ${cls(l.gain)}">${esc(signedEuro(l.gain))}</td>
        <td class="num ${cls(l.change)}"><strong>${esc(signedPct(l.change, 2))}</strong></td>
      </tr>`).join('')}</tbody>
    </table></div>
    <p class="muted small d-note">${esc(tr('Change vs previous trading day close (24h for crypto). Daily-NAV funds, REITs/SCPI, euro funds, and cash are excluded.', 'Variation depuis la clôture de la veille (24 h pour les cryptos). Fonds à VL quotidienne, SCPI, fonds euros et liquidités exclus.'))}</p>`;
  $('#pos-drawer').hidden = false;
  $('#pos-drawer-bg').hidden = false;
  document.body.classList.add('drawer-open');
  requestAnimationFrame(() => $('#pos-drawer').classList.add('in'));
  $('#pos-drawer-close').focus({ preventScroll: true });
}

function renderKpis() {
  const d = state.data;
  const tot = totals(d.positions);
  const hist = sortedHistory();
  const prev = hist.filter((h) => h.month !== TODAY).at(-1);
  const delta = prev ? tot.total - prev.total : null;
  const st = status(curve(), goalMonth());
  const goalLbl = d.settings.projection.goalLabel || fmtMonth(goalMonth());
  $('#hero-total').textContent = euro(tot.total);
  renderTodayChip();
  const chips = [];
  if (delta !== null) chips.push(`<span class="chip ${delta >= 0 ? 'pos' : 'neg'}">${esc(signedEuro(delta))} ${esc(t('sinceMonth', { month: fmtMonth(prev.month) }))}${prev.total ? ` (${esc(signedPct((delta / prev.total) * 100))})` : ''}</span>`);
  chips.push(`<span class="chip" title="${esc(tr('Long-term portfolio compared against your target allocation', 'Portefeuille long terme, comparé à la cible'))}">${esc(euro(tot.invested))} ${esc(t('longTermChip'))}</span>`);
  if (tot.savings > 0) chips.push(`<span class="chip" title="${esc(tr('Safety net (emergency fund, checking) and project buckets', 'Portefeuilles Sécurité et Projet'))}">${esc(euro(tot.savings))} ${esc(t('safetyProjectsChip'))}</span>`);
  const pend = pendingCash(d.positions);
  if (pend.total > 0) chips.push(`<button type="button" class="chip chip-pending" data-pending-open title="${esc(tr('Unsettled sale proceeds included in total net worth', 'Produit d’une vente pas encore versé, compté dans le total'))}">${esc(tr('incl.', 'dont'))} ${esc(euro(pend.total))} ${esc(t('pendingSettlementChip'))}</button>`);
  $('#hero-chips').innerHTML = chips.join('');
  const kpis = [
    [t('gapToCurve'), st ? signedEuro(st.gap) : '—', st ? `${signedPct(st.gapPct)} ${tr('vs the expected curve', 'de la courbe')} · ${fmtMonth(st.lastMonth)}` : t('fillProjection'), st ? (st.gap >= 0 ? 'pos' : 'neg') : ''],
    [`${t('subProjection')} · ${goalLbl}`, st?.goalProjection ? compact(st.goalProjection) : '—', st ? `${t('expectedCurveLabel')}: ${compact(st.goalTheoretical)}` : ''],
  ];
  $('#kpis').innerHTML = kpis
    .map(([label, value, sub, cls = '']) => `<div class="k"><div class="l">${esc(label)}</div><div class="v ${cls}">${esc(value)}</div><div class="s" title="${esc(sub)}">${esc(sub)}</div></div>`)
    .join('') + (state.safety ? safetyCardHtml(state.safety, { euro: (v) => euro(v), attrs: 'data-safety-open' }) : '');
  const open = activeTodos(d.todos, isoDay()).length;
  $('#todo-count').textContent = open ? String(open) : '';
  renderGoalsCount();
  renderRuleAlerts();
}

function renderRuleAlerts() {
  const alerts = ruleAlerts(state.data.positions, state.data.targets);
  $('#rule-alerts').innerHTML = alerts
    .map(
      (a) => `<button type="button" class="note-alert red" data-goto="allocation"><span class="ico" aria-hidden="true">!</span>
        <span class="txt"><b>${esc(a.kind === 'class' ? labelClass(a.name) : a.name)} ${esc(tr('at', 'à'))} ${pct(a.pct)}, ${a.side === 'max' ? `${esc(tr('above', 'au-dessus de'))} ${pct(a.max, 0)}` : `${esc(tr('below', 'sous'))} ${pct(a.min, 0)}`}</b>
        <small>${a.kind === 'class' ? esc(tr('Of long-term portfolio', 'Du portefeuille')) : esc(tr('Of equity sleeve', 'De la partie actions'))}. ${esc(tr('Back to', 'Revenir à'))} ${pct(a.targetPct, 0)} (${a.gap > 0 ? esc(tr('buy', 'renforcer')) : esc(tr('trim', 'alléger'))} ~${euro(Math.abs(a.gap))}).</small></span>
        <span class="go" aria-hidden="true">›</span></button>`,
    )
    .join('');
}

// ------------------------------------------------------------------ overview

function renderSynthese() {
  renderEvolution();
  renderClassesDonut();
  renderExposure();
  const open = activeTodos(state.data.todos, isoDay());
  $('#next-todos').innerHTML = open.length
    ? open.slice(0, 5).map((x) => todoItem(x, state.data.todos.indexOf(x), true)).join('')
    : `<li class="todo-empty">${esc(t('nothingTodo'))}</li>`;
  const advice = adviceFor({ ...state.data, today: TODAY }).filter((a) => a.level === 'warn').slice(0, 2);
  $('#top-advice').innerHTML = advice.map(adviceCard).join('');
  renderHistory();
}

let exposureDrop = 20;
const setExposureDrop = (v) => {
  exposureDrop = v;
};
const monthsText = (n) => (n >= 24 ? `${Math.floor(n / 12)} ${tr('yrs', 'ans')}${n % 12 ? ` ${n % 12} ${tr('mo', 'mois')}` : ''}` : `${n} ${tr('mo', 'mois')}`);
function renderExposure() {
  const box = $('#exposure-card');
  const exp = equityExposure(state.data.positions);
  box.hidden = !(exp.capital > 0);
  if (box.hidden) return;
  const monthly = contributionFor(state.data.settings, currentMonth());
  const imp = dropImpact(exp, exposureDrop, monthly);
  const lev = exp.leverageExtra > 0.5;
  const crypto = exp.crypto > 0 ? (exp.crypto * 50) / 100 : 0;
  const share = (v) => (exp.total > 0 ? pct((v / exp.total) * 100) : '—');
  box.innerHTML = `<div class="card-head"><h2>${esc(t('marketExposure'))}</h2><span class="muted small">${esc(t('leverageIncludedNote'))}</span></div>
    <div class="expo-grid">
      <div>
        <div class="hero-lbl">${esc(t('effectiveEquityExposure'))}</div>
        <div class="ex-big"><span class="v">${euro(exp.exposure)}</span><span class="p ${lev ? 'lev' : ''}">${pct((exp.exposure / exp.capital) * 100, 0)} ${esc(t('ofEquityCapital'))}</span></div>
        <div class="ex-bar"><i style="flex:${exp.capital};background:var(--series-1)"></i>${lev ? `<i class="lev" style="flex:${exp.leverageExtra}"></i>` : ''}</div>
        <div class="ex-leg"><span><i style="background:var(--series-1)"></i>${esc(t('investedCapital'))} ${euro(exp.capital)}</span>${lev ? `<span><i class="lev-sw"></i>${esc(t('leverageLabel'))} +${euro(exp.leverageExtra)}</span>` : ''}</div>
        <div class="ex-lines">${exp.lines.map((l) => `<div><span>${esc(l.label)} <small class="muted">${esc(l.envelopes.join(' + '))}</small></span><span class="${l.leverage !== 1 ? 'ex-x' : 'muted'}">×${l.leverage.toLocaleString(locale())}</span><b>${euro(l.exposure)}</b></div>`).join('')}</div>
      </div>
      <div class="ex-scn">
        <div class="ex-h">${esc(t('ifEquitiesDrop'))}</div>
        <div class="segmented" role="radiogroup" aria-label="${esc(t('ifEquitiesDrop'))}">${DROP_SCENARIOS.map((d) => `<label><input type="radio" name="expo-drop" value="${d}"${d === exposureDrop ? ' checked' : ''}> −${d}%</label>`).join('')}</div>
        <div class="ex-loss"><span class="neg">−${euro(imp.loss)}</span><small>−${share(imp.loss)} ${esc(t('ofNetWorth'))}</small></div>
        <p class="muted small">${[imp.months ? `≈ ${monthsText(imp.months)} ${tr('of contributions at', 'd’apports à')} ${euro(monthly)}/${tr('mo', 'mois')}` : '', lev ? `${tr('incl.', 'dont')} −${euro(imp.fromLeverage)} ${tr('from leverage (unlevered:', 'dus au levier (sans levier :')} −${euro(imp.withoutLeverage)})` : ''].filter(Boolean).join(' · ')}</p>
        <div class="ex-mini">
          ${crypto ? `<div><span>${esc(tr('Crypto −50%', 'Cryptos −50 %'))}</span><b class="neg">−${euro(crypto)}</b><small>−${share(crypto)}</small></div>` : ''}
          <div><span>${esc(t('nonMarketAssets'))}</span><b>${euro(exp.other)}</b><small>${esc(t('nonMarketHint'))}</small></div>
        </div>
        <p class="muted small">${esc(t('dailyLeverageNote'))}</p>
      </div>
    </div>`;
}

const HISTORY_SHOWN = 12;
function renderHistory() {
  const hist = sortedHistory();
  $('#history-count').textContent = hist.length ? t('snapshotsCount', { n: hist.length }) : '';
  const rows = [...hist].reverse();
  const shown = state.historyAll ? rows : rows.slice(0, HISTORY_SHOWN);
  $('#history-table').innerHTML = rows.length
    ? `<div class="hist-row hist-head"><span>${esc(t('monthCol'))}</span><span class="num">${esc(t('netWorthCol'))}</span><span class="num">${esc(t('changeCol'))}</span><span class="num opt">${esc(t('investedCol'))}</span><span class="opt">${esc(t('noteCol'))}</span><span></span></div>${shown
        .map((h, i) => {
          const prev = rows[i + 1];
          const delta = prev ? h.total - prev.total : null;
          return `<div class="hist-row"><span class="m">${esc(fmtMonth(h.month))}</span><span class="num v">${euro(h.total)}</span>
            <span class="num ${delta === null ? 'muted' : delta >= 0 ? 'pos' : 'neg'}">${delta === null ? '—' : `${signedEuro(delta)} <small>${signedPct((delta / prev.total) * 100)}</small>`}</span>
            <span class="num opt muted">${h.invested ? euro(h.invested) : '—'}</span><span class="opt hnote">${esc(h.note || '')}</span>
            <button type="button" class="icon-btn" data-del-history="${esc(h.month)}" aria-label="${esc(t('delete'))} ${esc(fmtMonth(h.month))}" title="${esc(t('delete'))}">✕</button></div>`;
        })
        .join('')}${rows.length > HISTORY_SHOWN ? `<button type="button" class="more-btn" id="history-more">${state.historyAll ? esc(t('showLast12')) : esc(t('showAllSnapshots', { n: rows.length }))}</button>` : ''}`
    : `<p class="muted">${esc(t('noSnapshots'))}</p>`;
}

export {
  exposureDrop, loadSafety, loadToday, openTodayDrawer, renderExposure, renderHistory, renderKpis, renderPersonSwitch, renderProfilesCard, renderSynthese, renderWidgetCard, setExposureDrop, widgetPairingUrl,
};
