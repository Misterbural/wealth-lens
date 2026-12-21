// Wealth Lens desktop UI — Savings goals, to-dos and advice cards.
import { adviceFor, isMonth, monthLabel, monthsBetween, positionValue } from '/patrimoine-model.js';
import { classLogo, logoHtml } from '/brand-logos.js';
import { activeTodos, byDue, hasTaxReminder, isMovable, isUpcoming } from '/patrimoine-todos.js';
import { describeRequired, goalAllocation, goalAllocationAdvice, goalsOverview, requiredReturn } from '/patrimoine-goals.js';
import { labelClass, locale, tr } from '/i18n-client.js';
import { $, $$, TODAY, esc, euro, isoDay, maskText, numOrNull, pct, state } from '/patrimoine-core.js';
import { NEAR_PTS } from '/patrimoine-allocation.js';
import { alertsUi } from '/patrimoine.js';

// ------------------------------------------------------------------ tâches

// ------------------------------------------------------------------ objectifs

const GOAL_FIELDS = [
  ['target', tr('Target amount (€)', 'Montant cible (€)'), 'number'],
  ['due', tr('Due date', 'Échéance'), 'month'],
  ['initial', tr('Starting capital (€)', 'Capital de départ (€)'), 'number'],
  ['monthly', tr('Monthly contribution (€)', 'Apport mensuel (€)'), 'number'],
  ['start', tr('Start', 'Début'), 'month'],
];
const goalReturns = () => state.data.settings.projection.returns || {};
const newGoalKey = () => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const months = (n) => (n >= 24
  ? tr(`${Math.floor(n / 12)} years${n % 12 ? ` ${n % 12} mo` : ''}`, `${Math.floor(n / 12)} ans${n % 12 ? ` ${n % 12} mois` : ''}`)
  : tr(`${n} months`, `${n} mois`));
const rateText = (r) => (r === null ? '—' : r === Infinity ? tr('Out of reach', 'Inatteignable') : r === -Infinity || r <= 0 ? tr('None', 'Aucun') : `${pct(r)} ${tr('/ yr', '/ an')}`);
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

/**
 * Liste à cocher des positions existantes, groupées par enveloppe, pour les
 * rattacher à un objectif. checked(p) : ligne cochée ; ownKey : objectif édité
 * (null à la création). Une ligne déjà rattachée à un autre objectif le dit :
 * la cocher la déplace.
 */
function goalPickerHtml(checked, ownKey, attrs) {
  const goals = state.data.goals || [];
  const nameOf = (k) => goals.find((g) => g.key === k)?.name || tr('another goal', 'un autre objectif');
  const groups = new Map();
  state.data.positions.forEach((p, i) => {
    if (!p.label?.trim()) return;
    const env = p.envelope || tr('No account', 'Sans enveloppe');
    if (!groups.has(env)) groups.set(env, []);
    groups.get(env).push([p, i]);
  });
  if (!groups.size) return `<p class="muted small">${tr('No position entered yet.', 'Aucune position saisie pour l’instant.')}</p>`;
  return [...groups]
    .map(([env, rows]) => `<fieldset class="goal-pick-group"><legend>${esc(env)}</legend>${rows
      .map(([p, i]) => {
        const other = p.goal && p.goal !== ownKey && goals.some((g) => g.key === p.goal);
        return `<label class="goal-pick-row"><input type="checkbox" ${attrs(i)} ${checked(p) ? 'checked' : ''}>
          <span class="goal-pick-label">${esc(p.label)}${other ? `<span class="muted small"> · ${esc(tr(`already on “${nameOf(p.goal)}”`, `déjà sur « ${nameOf(p.goal)} »`))}</span>` : ''}</span>
          <span class="muted small goal-pick-class">${esc(p.assetClass ? labelClass(p.assetClass) : '')}</span><span class="num">${euro(positionValue(p))}</span></label>`;
      })
      .join('')}</fieldset>`)
    .join('');
}

// Positions cochées dans le formulaire de création.
const newGoalPicked = () => $$('[data-new-goal-pos]:checked').map((el) => state.data.positions[el.dataset.newGoalPos]).filter(Boolean);

function renderGoalFormPicker() {
  const keep = new Set(newGoalPicked());
  $('#goal-pick-list').innerHTML = goalPickerHtml((p) => keep.has(p), null, (i) => `data-new-goal-pos="${i}"`);
  updateGoalFormPickSummary();
}

function updateGoalFormPickSummary() {
  const picked = newGoalPicked();
  const value = picked.reduce((s, p) => s + positionValue(p), 0);
  $('#goal-pick-summary').textContent = picked.length ? `(${plural(picked.length, 'position')} · ${euro(value)})` : tr('(none)', '(aucune)');
}

function goalStatuses() {
  return goalsOverview(state.data.goals || [], state.data.positions, goalReturns(), TODAY);
}

function renderGoalsCount() {
  const late = state.data.goals?.length ? goalStatuses().filter((g) => g.level === 'bad').length : 0;
  $('#goals-count').textContent = late ? String(late) : '';
  $('#goals-count').title = late ? tr(`${late} goal${late > 1 ? 's' : ''} behind`, `${late} objectif${late > 1 ? 's' : ''} en retard`) : '';
}

function renderGoalPreview() {
  const target = numOrNull($('#goal-target').value);
  const due = $('#goal-due').value;
  if (!target || !isMonth(due)) return ($('#goal-preview').innerHTML = '');
  const n = monthsBetween(TODAY, due);
  const picked = newGoalPicked().reduce((s, p) => s + positionValue(p), 0);
  const cash = numOrNull($('#goal-initial').value) ?? 0;
  const req = requiredReturn(picked + cash, numOrNull($('#goal-monthly').value) ?? 0, target, n);
  const d = describeRequired(req, goalReturns(), n);
  const base = picked ? tr(` Start: ${euro(picked)} of positions${cash ? ` + ${euro(cash)} contribution` : ''}.`, ` Départ : ${euro(picked)} de positions${cash ? ` + ${euro(cash)} d’apport` : ''}.`) : '';
  $('#goal-preview').innerHTML = adviceCard({
    level: d.level,
    title: n > 0 ? tr(`Required return: ${rateText(req)} over ${months(n)}`, `Rendement nécessaire : ${rateText(req)} sur ${months(n)}`) : tr('Due date passed', 'Échéance passée'),
    text: n > 0 ? d.text + base : tr('Pick a due date after this month.', 'Choisissez une échéance après ce mois-ci.'),
  });
}

function goalResultHtml(g) {
  const ret = goalReturns();
  const kpis = [
    [tr('Current value', 'Valeur actuelle'), euro(g.current), g.linked.length ? tr(`${g.linked.length} linked position${g.linked.length > 1 ? 's' : ''}`, `${g.linked.length} position${g.linked.length > 1 ? 's' : ''} rattachée${g.linked.length > 1 ? 's' : ''}`) : tr('No linked position', 'Aucune position rattachée')],
    [tr('Required return', 'Rendement nécessaire'), rateText(g.requiredNow), g.monthsLeft ? tr(`by ${monthLabel(g.due)} (${months(g.monthsLeft)}), with ${euro(g.monthly)} / month`, `d’ici ${monthLabel(g.due)} (${months(g.monthsLeft)}), avec ${euro(g.monthly)} / mois`) : g.due ? tr('Due date reached', 'Échéance atteinte') : tr('Due date to fill in', 'Échéance à renseigner')],
    [tr('Expected return', 'Rendement attendu'), g.expected === null ? '—' : `${pct(g.expected)} ${tr('/ yr', '/ an')}`, g.byClass.length ? g.byClass.map((c) => `${labelClass(c.name)} ${pct(c.share, 0)}`).join(' · ') : tr('Based on linked positions', 'Selon les positions rattachées')],
    [`Projection · ${g.due ? monthLabel(g.due) : '—'}`, g.projection === null ? '—' : euro(g.projection), g.projection === null ? '' : `${g.projection >= g.target ? tr('target exceeded by', 'cible dépassée de') : tr('short by', 'manque')} ${euro(Math.abs(g.projection - g.target))}`, g.projection === null ? '' : g.projection >= g.target ? 'pos' : 'neg'],
  ];
  const d = describeRequired(g.requiredNow, ret, g.monthsLeft);
  const startReq = g.requiredAtStart;
  const lines = g.linked.length
    ? `<div class="table-wrap goal-lines"><table><thead><tr><th>Position</th><th>${tr('Account', 'Enveloppe')}</th><th>${tr('Class', 'Classe')}</th><th class="num">${tr('Value', 'Valeur')}</th></tr></thead><tbody>${g.linked
        .map((p) => `<tr><td>${esc(p.label)}</td><td>${esc(p.envelope || '')}</td><td>${esc(labelClass(p.assetClass))}</td><td class="num">${euro(positionValue(p))}</td></tr>`)
        .join('')}</tbody></table></div>`
    : `<p class="muted small">${esc(tr('No linked position: pick below the lines that fund this goal. Meanwhile, the calculation starts from the initial contribution.', 'Aucune position rattachée : choisissez ci-dessous les lignes qui financent cet objectif. En attendant, le calcul part de l’apport initial.'))}</p>`;
  return `<div class="goal-progress"><div class="track"><div class="fill ${g.progress >= 100 ? 'ok' : ''}" style="width:${g.progress.toFixed(1)}%"></div></div>
      <div class="legend"><span>${euro(g.current)} ${tr('of', 'sur')} ${euro(g.target)}</span><span>${pct(g.progress, 0)}</span></div></div>
    <div class="kpis compact-kpis">${kpis
      .map(([label, value, sub, cls = '']) => `<div class="kpi"><div class="label">${esc(label)}</div><div class="value ${cls}">${esc(value)}</div><div class="sub" title="${esc(sub)}">${esc(sub)}</div></div>`)
      .join('')}</div>
    ${g.requiredNow !== null && g.monthsLeft > 0 && g.current < g.target ? adviceCard({ level: d.level, title: `${tr('Needed:', 'Il faut :')} ${rateText(g.requiredNow)}`, text: d.text }) : ''}
    ${g.notes.map((t) => adviceCard({ level: g.level === 'bad' ? 'bad' : 'warn', title: tr('To watch', 'À surveiller'), text: t })).join('')}
    ${goalAllocHtml(g)}
    ${startReq !== null && startReq !== undefined && g.totalMonths > 0 ? `<p class="muted small">${tr(`At the start (${monthLabel(g.start)}), with ${euro(g.initial)} then ${euro(g.monthly)} per month, required return: ${rateText(startReq)}.`, `Au départ (${monthLabel(g.start)}), avec ${euro(g.initial)} puis ${euro(g.monthly)} par mois, rendement nécessaire : ${rateText(startReq)}.`)}</p>` : ''}
    ${lines}`;
}

/**
 * Allocation d'un objectif, comme l'onglet Allocation : part actuelle des
 * positions rattachées par classe, cible choisie et allocation conseillée
 * (rendement nécessaire, horizon, apports).
 */
function goalAllocHtml(st) {
  const goal = (state.data.goals || []).find((x) => x.key === st.key) || {};
  const a = goalAllocation(goal, state.data.positions);
  const adv = goalAllocationAdvice(st, goalReturns());
  const advPct = new Map(adv.mix.map((m) => [m.name, m.pct]));
  const names = [...new Set([...a.rows.map((r) => r.name), ...adv.mix.map((m) => m.name)])];
  const rowOf = (n) => a.rows.find((r) => r.name === n) || { name: n, current: 0, pct: 0, targetPct: null, gap: null };
  const max = 100;
  const scale = (v) => `${Math.min(100, (v / max) * 100)}%`;
  const hasTarget = a.rows.some((r) => r.targetPct !== null);
  const sumOk = !hasTarget || Math.abs(a.targetSum - 100) < 0.01;
  const rows = names
    .map((n) => {
      const r = rowOf(n);
      const tgt = r.targetPct;
      const near = tgt !== null && Math.abs(tgt - r.pct) < NEAR_PTS;
      return `<div class="galloc-row">
        <div class="alloc-name">${logoHtml(classLogo(n), n)}<span class="alloc-label">${esc(labelClass(n))}</span></div>
        <div class="alloc-bar" title="${tr('Current', 'Actuel')} ${pct(r.pct)}${tgt !== null ? ` · ${tr('target', 'cible')} ${pct(tgt)}` : ''}"><div class="now ${near ? 'ok' : tgt !== null && r.pct > tgt ? 'over' : ''}" style="width:${scale(r.pct)}"></div>${tgt !== null ? `<div class="tgt" style="left:${scale(tgt)}"></div>` : ''}</div>
        <div class="alloc-num">${pct(r.pct, 0)}<small>${euro(r.current)}</small></div>
        <label class="alloc-num"><span class="pct-input"><input type="number" min="0" max="100" step="5" value="${tgt ?? ''}" placeholder="—" data-goal-alloc="${esc(st.key)}" data-gclass="${esc(n)}" aria-label="${tr('Target', 'Cible')} ${esc(labelClass(n))} (%)"><span>%</span></span></label>
        <div class="alloc-num muted">${advPct.has(n) ? pct(advPct.get(n), 0) : '—'}</div>
      </div>`;
    })
    .join('');
  const monthlyTip = adv.monthlyNeeded !== null && adv.monthlyNeeded > st.monthly + 0.5
    ? tr(` With this mix (${pct(adv.expected)} expected), you would need to invest about ${euro(Math.ceil(adv.monthlyNeeded))} per month.`, ` Avec ce dosage (${pct(adv.expected)} attendus), il faudrait verser environ ${euro(Math.ceil(adv.monthlyNeeded))} par mois.`)
    : '';
  const same = adv.mix.length && adv.mix.every((m) => Number(goal.alloc?.[m.name]) === m.pct) && Object.keys(goal.alloc || {}).every((k) => advPct.has(k) || !Number(goal.alloc[k]));
  return `<div class="goal-alloc">
      <div class="card-head"><h3>${tr('Goal allocation', 'Allocation de l’objectif')}</h3>${hasTarget ? `<span class="target-sum ${sumOk ? 'ok' : 'warn'}">${sumOk ? `${tr('Target', 'Cible')} : 100 % · ${euro(a.base)}` : tr(`Target: ${pct(a.targetSum)} (bring back to 100%)`, `Cible : ${pct(a.targetSum)} (à ramener à 100 %)`)}</span>` : ''}</div>
      <div class="galloc-row head"><span>${tr('Class', 'Classe')}</span><span>${tr('Current / target', 'Actuel / cible')}</span><span class="alloc-num">${tr('Current', 'Actuel')}</span><span class="alloc-num">${tr('Target', 'Cible')}</span><span class="alloc-num">${tr('Advice', 'Conseil')}</span></div>
      ${rows}
      ${adviceCard({ level: adv.level, title: `${tr('Advice:', 'Conseil :')} ${adv.mix.map((m) => `${labelClass(m.name)} ${pct(m.pct, 0)}`).join(' · ')}`, text: adv.text + monthlyTip })}
      ${same ? '' : `<button type="button" class="btn-secondary" data-goal-apply="${esc(st.key)}">${tr('Use the advice as target', 'Prendre le conseil comme cible')}</button>`}
    </div>`;
}

function pickSummary(key) {
  const linked = state.data.positions.filter((p) => p.goal === key);
  return linked.length ? `${plural(linked.length, 'position')} · ${euro(linked.reduce((s, p) => s + positionValue(p), 0))}` : tr('none', 'aucune');
}

function renderGoals() {
  renderGoalFormPicker();
  renderGoalPreview();
  const goals = state.data.goals || [];
  // Les listes de positions ouvertes le restent quand la page se redessine.
  const openPicks = new Set($$('[data-goal-pick][open]').map((el) => el.dataset.goalPick));
  const byKey = new Map(goalStatuses().map((g) => [g.key, g]));
  // Affichage par échéance (l'ordre enregistré reste celui de création).
  const order = goals.map((g, i) => [g, i]).sort(([a], [b]) => (a.due || '9999-12').localeCompare(b.due || '9999-12'));
  $('#goals-list').innerHTML =
    order
      .map(([g, i]) => `<div class="card goal-card">
        <div class="goal-head">
          <input class="goal-name" data-goal="${i}" data-gfield="name" value="${esc(g.name)}" aria-label="${esc(tr('Goal name', 'Nom de l’objectif'))}">
          <span class="goal-verdict ${byKey.get(g.key).level}" data-goal-verdict="${i}">${esc(byKey.get(g.key).verdict)}</span>
          <button type="button" class="icon-btn" data-goal-del="${i}" aria-label="${esc(tr(`Delete goal ${g.name}`, `Supprimer l’objectif ${g.name}`))}">✕</button>
        </div>
        <div class="param-grid">${GOAL_FIELDS.map(([k, label, type]) => `<label>${label} <input type="${type}" ${type === 'number' ? 'class="money" step="any" min="0"' : ''} data-goal="${i}" data-gfield="${k}" value="${esc(g[k] ?? '')}"></label>`).join('')}</div>
        <div data-goal-result="${i}">${goalResultHtml(byKey.get(g.key))}</div>
        <details class="goal-pick" data-goal-pick="${esc(g.key)}" ${openPicks.has(g.key) ? 'open' : ''}>
          <summary>${tr('Choose linked positions', 'Choisir les positions rattachées')} <span class="muted">(${pickSummary(g.key)})</span></summary>
          <div class="goal-pick-list">${goalPickerHtml((p) => p.goal === g.key, g.key, (j) => `data-goal-link="${j}" data-goal-key="${esc(g.key)}"`)}</div>
        </details>
      </div>`)
      .join('') || `<div class="card"><p class="muted">${tr('No goal yet.', 'Aucun objectif pour l’instant.')}</p></div>`;
}

function refreshGoalResult(i) {
  const g = state.data.goals[i];
  const st = goalStatuses().find((x) => x.key === g.key);
  const el = $(`[data-goal-result="${i}"]`);
  if (el && st) el.innerHTML = goalResultHtml(st);
  const badge = $(`[data-goal-verdict="${i}"]`);
  if (badge && st) {
    badge.className = `goal-verdict ${st.level}`;
    badge.textContent = st.verdict;
  }
  renderGoalsCount();
}

function todoItem(t, i, mini = false) {
  const late = t.due && !t.done && t.due < isoDay();
  const upcoming = isUpcoming(t, isoDay());
  const yearly = t.repeat === 'yearly' ? `<span class="todo-repeat-badge" title="${esc(tr('Comes back every year: ticking it creates next year’s one', 'Revient chaque année : la cocher crée celle de l’an prochain'))}">↻ ${esc(tr('yearly', 'chaque année'))}</span>` : '';
  const prompt = t.kind === 'tax-ifu' && !t.done && !mini ? ` <button type="button" class="link-btn todo-prompt" data-todo-prompt="${i}">${esc(tr('Copy the AI prompt', 'Copier la consigne pour l’IA'))}</button>` : '';
  return `<li class="todo ${t.done ? 'done' : ''} ${upcoming ? 'upcoming' : ''}">
    <input type="checkbox" ${t.done ? 'checked' : ''} data-todo-done="${i}" aria-label="${tr('Done', 'Fait')}">
    <input class="todo-text" value="${esc(t.text)}" data-todo-text="${i}" aria-label="${tr('Task', 'Tâche')}" ${mini ? 'readonly' : ''}>
    ${mini ? `<span class="todo-amount">${t.amount ? euro(t.amount) : ''}</span>` : `
    <span class="todo-amount">${t.amount ? euro(t.amount) : ''}</span>
    <span class="todo-due ${late ? 'late' : ''}">${t.done && t.doneAt && t.repeat === 'yearly' ? `${tr('Done on', 'Fait le')} ${new Date(t.doneAt).toLocaleDateString(locale())}` : t.due ? `${late ? tr('Late · ', 'En retard · ') : ''}${new Date(t.due).toLocaleDateString(locale())}` : t.done && t.doneAt ? `${tr('Done on', 'Fait le')} ${new Date(t.doneAt).toLocaleDateString(locale())}` : ''}${yearly}${prompt}</span>
    <span class="todo-tools">
      ${isMovable(t) ? `<button type="button" class="icon-btn" data-todo-move="${i}|-1" aria-label="${tr('Move up', 'Monter')}">↑</button>
      <button type="button" class="icon-btn" data-todo-move="${i}|1" aria-label="${tr('Move down', 'Descendre')}">↓</button>` : ''}
      <button type="button" class="icon-btn" data-todo-del="${i}" aria-label="${tr('Delete', 'Supprimer')}">✕</button>
    </span>`}
  </li>`;
}

let todoMsgTimer = null;
/** Message court sous la liste des tâches (prochaine occurrence, consigne copiée). */
function todoMsg(text) {
  const el = $('#todo-msg');
  if (!el) return;
  el.textContent = text;
  clearTimeout(todoMsgTimer);
  todoMsgTimer = setTimeout(() => { el.textContent = ''; }, 6000);
}

function renderTodos() {
  const filter = document.querySelector('input[name="todo-filter"]:checked').value;
  const todos = state.data.todos;
  const items = todos.map((t, i) => [t, i]).filter(([t]) => filter === 'all' || (filter === 'done' ? t.done : !t.done)).sort(([a], [b]) => byDue(a, b));
  $('#todo-list').innerHTML = items.length ? items.map(([t, i]) => todoItem(t, i)).join('') : `<li class="todo-empty">${filter === 'done' ? tr('No completed task.', 'Aucune tâche terminée.') : tr('No open task.', 'Aucune tâche en cours.')}</li>`;
  const open = activeTodos(todos, isoDay());
  const later = todos.filter((t) => isUpcoming(t, isoDay())).length;
  const amount = open.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const doneCount = todos.filter((t) => t.done).length;
  $('#todo-summary').textContent = tr(
    `${open.length} open${amount ? ` · ${euro(amount)} of transactions` : ''}${later ? ` · ${later} yearly later on` : ''} · ${doneCount} completed`,
    `${open.length} en cours${amount ? ` · ${euro(amount)} de mouvements` : ''}${later ? ` · ${later} annuelle${later > 1 ? 's' : ''} plus tard` : ''} · ${doneCount} terminée${doneCount > 1 ? 's' : ''}`,
  );
  $('#todo-tax').hidden = hasTaxReminder(todos);
}

// ------------------------------------------------------------------ conseils

const adviceCard = (a) => `<div class="advice-card ${a.level}"><strong>${esc(maskText(a.title))}</strong><p>${esc(maskText(a.text))}</p></div>`;

function renderConseils() {
  alertsUi.renderCard();
  const advice = adviceFor({ ...state.data, today: TODAY });
  $('#advice-auto').innerHTML = advice.length ? advice.map(adviceCard).join('') : adviceCard({ level: 'ok', title: tr('All aligned', 'Tout est aligné'), text: tr('No notable gap with the target.', 'Aucun écart notable à la cible.') });
  $('#notes').innerHTML = state.data.notes
    .map(
      (n, i) => `<div class="note">
      <div class="note-head"><input value="${esc(n.title || '')}" placeholder="${tr('Title', 'Titre')}" data-note="${i}" data-field="title" aria-label="${tr('Title', 'Titre')}">
        <button type="button" class="icon-btn" data-note-del="${i}" aria-label="${tr('Delete', 'Supprimer')}">✕</button></div>
      <textarea rows="3" data-note="${i}" data-field="body" placeholder="${tr('Rule, reminder, advice…', 'Règle, rappel, conseil…')}" aria-label="${tr('Text', 'Texte')}">${esc(n.body || '')}</textarea></div>`,
    )
    .join('') || `<p class="muted">${tr('No saved note.', 'Aucun conseil enregistré.')}</p>`;
}

export {
  adviceCard, goalReturns, goalStatuses, newGoalKey, newGoalPicked, refreshGoalResult, renderConseils, renderGoalPreview, renderGoals, renderGoalsCount, renderTodos, todoItem, todoMsg, updateGoalFormPickSummary,
};
