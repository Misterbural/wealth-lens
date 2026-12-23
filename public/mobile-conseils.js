// Page Conseils de l'appli mobile (cloche, lien « Conseils » de la Synthèse) : alertes,
// tâches, ce que disent les chiffres, règles notées et historique des alertes.
import { adviceFor } from '/patrimoine-model.js';
import { activeTodos, byDue, hasTaxReminder, isMovable, isUpcoming, moveTodo, taxPrompt, taxReminderTodo, toggleTodo } from '/patrimoine-todos.js';
import {
  $, adaptAlertText, api, base, confirmTap, dateTime, esc, euro, hooks, locale, maskText, num, openSheet, plural, pref, save, seg, setPref, state, today, toast, TODAY, tr,
} from '/mobile-core.js';

const local = { filter: pref('todo-filter', 'open'), todo: null, note: null };

const cleanAlertText = (s) => (s ? String(s).replace(/[\s\u00a0]*%\s*points/g, '\u00a0points') : s);
const item = (cls, title, text, when = '') => `<div class="aitem ${cls}"><b>${esc(adaptAlertText(maskText(cleanAlertText(title))))}</b>${text ? `<p>${esc(adaptAlertText(maskText(cleanAlertText(text))))}</p>` : ''}${when ? `<div class="when">${when}</div>` : ''}</div>`;

export function render() {
  const d = state.data;
  const live = hooks.liveAlerts();
  const norm = (t) => String(t).replace(/\s*:\s*/g, ' ').toLowerCase();
  const advice = adviceFor({ ...d, today: TODAY }).filter((a) => !live.some((l) => norm(l.title) === norm(a.title)));
  const past = state.alerts.filter((a) => !live.some((l) => l.id === a.id) && !a.key.startsWith('rule:'));
  const todos = d.todos;
  const shown = todos.map((t, i) => [t, i]).filter(([t]) => local.filter === 'all' || (local.filter === 'done' ? t.done : !t.done)).sort(([a], [b]) => byDue(a, b));
  const now = today();
  const open = activeTodos(todos, now);
  const later = todos.filter((t) => isUpcoming(t, now)).length;
  const doneCount = todos.filter((t) => t.done).length;
  const amount = open.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  $('#main').innerHTML = `<section class="screen">
    <h2>${esc(tr('Active alerts', 'Alertes en cours'))} <span class="muted">${live.length || ''}</span></h2>
    <div class="alist">${live.map((a) => item(a.level === 'alert' ? 'alert-red' : 'warn', a.title, a.text)).join('') || `<div class="card empty">${esc(tr('No active alerts.', 'Aucune alerte en cours.'))}</div>`}</div>
    ${hooks.serverAlerts().length ? `<button type="button" class="btn block" data-seen-all>${esc(tr('Mark all as seen', 'Tout marquer comme vu'))}</button>` : ''}

    <h2>${esc(tr('Tasks', 'Tâches'))} <button type="button" class="link" data-todo-new>${esc(tr('+ Add', '+ Ajouter'))}</button></h2>
    ${seg('data-todo-filter', [['open', tr('Open', 'En cours')], ['done', tr('Done', 'Terminées')], ['all', tr('All', 'Toutes')]], local.filter)}
    <div class="card" style="margin-top:8px">${shown.map(([t, i]) => {
      const late = t.due && !t.done && t.due < now;
      const doneOn = t.done && t.doneAt ? `${tr('Done', 'Fait le')} ${new Date(t.doneAt).toLocaleDateString(locale())}` : '';
      const meta = [t.amount ? euro(t.amount) : '', t.repeat === 'yearly' && doneOn ? doneOn : t.due ? `${late ? tr('Overdue · ', 'En retard · ') : ''}${new Date(t.due).toLocaleDateString(locale())}` : doneOn, t.repeat === 'yearly' ? `↻ ${tr('yearly', 'chaque année')}` : ''].filter(Boolean).join(' · ');
      return `<div class="todo ${t.done ? 'done' : ''} ${isUpcoming(t, now) ? 'upcoming' : ''}"><button type="button" class="box" data-todo-toggle="${i}" aria-label="${esc(t.done ? tr('Reopen', 'Remettre en cours') : tr('Mark done', 'Marquer comme faite'))}"></button>
        <button type="button" class="txt" data-todo-edit="${i}">${esc(t.text)}${meta ? `<small class="${late ? 'late' : ''}">${meta}</small>` : ''}</button></div>`;
    }).join('') || `<p class="empty">${esc(local.filter === 'done' ? tr('No completed tasks.', 'Aucune tâche terminée.') : tr('No open tasks.', 'Aucune tâche en cours.'))}</p>`}</div>
    <p class="note">${open.length} ${esc(tr('open', 'en cours'))}${amount ? ` · ${euro(amount)}` : ''}${later ? ` · ${esc(tr(`${later} yearly later on`, `${later} annuelle${later > 1 ? 's' : ''} plus tard`))}` : ''} · ${plural(doneCount, tr('completed', 'terminée'), tr('completed', 'terminées'))}.
      ${doneCount ? `<button type="button" class="link" data-todo-clear>${esc(tr('Clear completed', 'Effacer les terminées'))}</button>` : ''}</p>
    ${hasTaxReminder(todos) ? '' : `<button type="button" class="btn block ghost" data-todo-tax>${esc(tr('+ Yearly tax-return reminder (IFU)', '+ Rappel annuel de la déclaration (IFU)'))}</button>`}

    <h2>${esc(tr('What the numbers say', 'Ce que disent les chiffres'))}</h2>
    <div class="alist">${advice.map((a) => item(a.level === 'bad' || a.level === 'alert' ? 'alert-red' : a.level === 'warn' ? 'warn' : a.level === 'ok' ? 'ok' : '', a.title, a.text)).join('') || item('ok', tr('Everything on target', 'Tout est aligné'), tr('No notable drift from target.', 'Aucun écart notable à la cible.'))}</div>

    <h2>${esc(tr('My rules & notes', 'Mes règles et conseils'))} <button type="button" class="link" data-note-new>${esc(tr('+ Add', '+ Ajouter'))}</button></h2>
    <div class="alist">${d.notes.map((n, i) => `<button type="button" class="aitem note-card" data-note-edit="${i}"><b>${esc(maskText(n.title || tr('Untitled', 'Sans titre')))}</b>${n.body ? `<p>${esc(maskText(n.body))}</p>` : ''}</button>`).join('') || `<div class="card empty">${esc(tr('No notes yet.', 'Aucune règle notée.'))}</div>`}</div>

    ${past.length ? `<h2>${esc(tr('Alerts over the last 30 days', 'Alertes des 30 derniers jours'))}</h2><div class="alist">${past
      .map((a) => item(a.seenAt ? '' : 'unseen', a.title, a.text, `${dateTime(a.openedAt)}${a.kind === 'event' ? '' : a.closedAt ? ` · ${tr('closed', 'terminée le')} ${dateTime(a.closedAt)}` : ` · ${tr('active', 'en cours')}`}${a.notifiedAt ? ` · ${tr('notified', 'notifiée')}` : ''}`))
      .join('')}</div>` : ''}
    <p class="note">${esc(tr('Alerts are evaluated each trading day after market close. Configure thresholds and push in Settings.', 'Alertes vérifiées chaque jour de bourse après la clôture. Seuils et notifications : Réglages.'))}</p>
  </section>`;
}

// ------------------------------------------------------------------ sheets

function todoSheet() {
  const isNew = local.todo === null;
  const t = isNew ? { text: '', amount: null, due: null, repeat: null } : state.data.todos[local.todo];
  if (!t) return `<p class="empty">${esc(tr('Task not found.', 'Tâche introuvable.'))}</p>`;
  return `<h3>${esc(isNew ? tr('New task', 'Nouvelle tâche') : tr('Task', 'Tâche'))}</h3>
    <label class="field">${esc(tr('Task', 'Tâche'))}<textarea rows="2" id="todo-text" placeholder="${esc(tr('e.g. Buy MSCI World ETF', 'Ex. Acheter ETF MSCI World'))}">${esc(t.text)}</textarea></label>
    <label class="field">${esc(tr('Amount (€)', 'Montant (€)'))}<input type="number" inputmode="decimal" step="any" id="todo-amount" value="${t.amount ?? ''}" placeholder="—"></label>
    <label class="field">${esc(tr('Due date', 'Échéance'))}<input type="date" id="todo-due" value="${t.due || ''}"></label>
    <label class="switch-row"><span>${esc(tr('Every year', 'Chaque année'))}<small>${esc(tr('Ticking it creates next year’s one, same date.', 'La cocher crée celle de l’an prochain, à la même date.'))}</small></span><input type="checkbox" class="switch" id="todo-repeat" ${t.repeat === 'yearly' ? 'checked' : ''}></label>
    ${t.kind === 'tax-ifu' && !t.done ? `<button type="button" class="btn block" data-todo-prompt>${esc(tr('Copy the AI prompt', 'Copier la consigne pour l’IA'))}</button>
      <p class="note">${esc(tr('Paste it into your AI assistant with every IFU attached. The app computes no tax.', 'À coller dans votre assistant IA avec tous les IFU en pièces jointes. L’app ne calcule aucun impôt.'))}</p>` : ''}
    ${isNew ? `<button type="button" class="btn block primary" data-todo-save>${esc(tr('Add task', 'Ajouter la tâche'))}</button>` : `
      ${isMovable(t) ? `<div class="btn-row"><button type="button" class="btn" data-todo-move="-1">${esc(tr('Move up', 'Monter'))}</button><button type="button" class="btn" data-todo-move="1">${esc(tr('Move down', 'Descendre'))}</button></div>` : ''}
      <button type="button" class="btn block primary" data-todo-save>${esc(tr('Save', 'Enregistrer'))}</button>
      <button type="button" class="btn block ghost" data-todo-del>${esc(tr('Delete task', 'Supprimer la tâche'))}</button>`}`;
}

function noteSheet() {
  const n = state.data.notes[local.note];
  if (!n) return `<p class="empty">${esc(tr('Note not found.', 'Règle introuvable.'))}</p>`;
  return `<h3>${esc(tr('Rule or note', 'Règle ou conseil'))}</h3>
    <label class="field">${esc(tr('Title', 'Titre'))}<input id="note-title" value="${esc(n.title || '')}" placeholder="${esc(tr('e.g. Rebalancing rule', 'Ex. Règle de rééquilibrage'))}"></label>
    <label class="field">${esc(tr('Text', 'Texte'))}<textarea rows="8" id="note-body" placeholder="${esc(tr('Rule, reminder, note…', 'Règle, rappel, conseil…'))}">${esc(n.body || '')}</textarea></label>
    <button type="button" class="btn block ghost" data-note-del>${esc(tr('Delete', 'Supprimer'))}</button>`;
}

function saveTodo() {
  const text = $('#todo-text').value.trim();
  if (!text) return toast(tr('Task description required', 'Texte de la tâche manquant'));
  const fields = { text, amount: num($('#todo-amount').value), due: $('#todo-due').value || null, repeat: $('#todo-repeat').checked ? 'yearly' : null };
  if (fields.repeat && !fields.due) return toast(tr('A yearly task needs a due date', 'Une tâche annuelle a besoin d’une échéance'));
  if (local.todo === null) state.data.todos.unshift({ ...fields, done: false, createdAt: new Date().toISOString() });
  else Object.assign(state.data.todos[local.todo], fields);
  save('todos', 0);
  history.back();
}

// ------------------------------------------------------------------ événements

document.addEventListener('click', (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  if (el.hasAttribute('data-seen-all')) {
    api(`${base()}/alerts`, { seen: true })
      .then((r) => {
        state.alerts = r.alerts || [];
        hooks.renderBell();
        hooks.render();
      })
      .catch((err) => toast(err.message));
    return;
  }
  if (el.dataset.todoFilter) {
    local.filter = el.dataset.todoFilter;
    setPref('todo-filter', local.filter);
    return hooks.render();
  }
  if (el.dataset.todoToggle !== undefined) {
    const i = Number(el.dataset.todoToggle);
    const t = state.data.todos[i];
    if (!t) return;
    const { done, next } = toggleTodo(state.data.todos, i, !t.done, { today: today() });
    save('todos', 0);
    if (next) toast(tr(`Done. Next one on ${new Date(next.due).toLocaleDateString(locale())}`, `Faite. Prochaine le ${new Date(next.due).toLocaleDateString(locale())}`));
    else if (done) toast(tr('Task completed', 'Tâche faite'));
    return hooks.render();
  }
  if (el.hasAttribute('data-todo-tax')) {
    if (!hasTaxReminder(state.data.todos)) {
      state.data.todos.unshift(taxReminderTodo(today(), document.documentElement.lang));
      save('todos', 0);
      toast(tr('Reminder added', 'Rappel ajouté'));
    }
    return hooks.render();
  }
  if (el.hasAttribute('data-todo-prompt')) {
    const t = state.data.todos[local.todo];
    if (!t) return;
    navigator.clipboard.writeText(taxPrompt(t.due, document.documentElement.lang))
      .then(() => toast(tr('Prompt copied', 'Consigne copiée')))
      .catch(() => toast(tr('Copy failed', 'Copie impossible')));
    return;
  }
  if (el.hasAttribute('data-todo-new')) {
    local.todo = null;
    return openSheet(todoSheet);
  }
  if (el.dataset.todoEdit !== undefined) {
    local.todo = Number(el.dataset.todoEdit);
    return openSheet(todoSheet);
  }
  if (el.hasAttribute('data-todo-save')) return saveTodo();
  if (el.dataset.todoMove) {
    const j = moveTodo(state.data.todos, local.todo, Number(el.dataset.todoMove));
    if (j === local.todo) return;
    local.todo = j;
    save('todos', 300);
    return toast(Number(el.dataset.todoMove) < 0 ? 'Tâche montée' : 'Tâche descendue');
  }
  if (el.hasAttribute('data-todo-del')) {
    if (!confirmTap(el, 'Confirmer la suppression')) return;
    state.data.todos.splice(local.todo, 1);
    save('todos', 0);
    return history.back();
  }
  if (el.hasAttribute('data-todo-clear')) {
    if (!confirmTap(el, 'Confirmer : effacer les terminées')) return;
    state.data.todos = state.data.todos.filter((t) => !t.done);
    save('todos', 0);
    return hooks.render();
  }
  if (el.hasAttribute('data-note-new')) {
    state.data.notes.unshift({ title: '', body: '' });
    local.note = 0;
    return openSheet(noteSheet);
  }
  if (el.dataset.noteEdit !== undefined) {
    local.note = Number(el.dataset.noteEdit);
    return openSheet(noteSheet);
  }
  if (el.hasAttribute('data-note-del')) {
    if (!confirmTap(el, 'Confirmer la suppression')) return;
    state.data.notes.splice(local.note, 1);
    save('notes', 0);
    return history.back();
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'note-title' || el.id === 'note-body') {
    const n = state.data.notes[local.note];
    if (!n) return;
    n[el.id === 'note-title' ? 'title' : 'body'] = el.value;
    save('notes', 800);
  }
});
// Une règle laissée vide à la fermeture du panneau disparaît (elle n'est pas enregistrée).
window.addEventListener('popstate', () => {
  if (state.data) state.data.notes = state.data.notes.filter((n) => n.title?.trim() || n.body?.trim());
});
