import './people.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateAlerts } from '../src/patrimoine-alerts.js';
import { adviceFor } from '../src/patrimoine-model.js';
import { openStore } from '../src/patrimoine-store.js';
import {
  activeTodos, addYears, completeTodo, dueReminders, hasTaxReminder, isUpcoming, moveTodo, nextOccurrence, reopenTodo, taxPrompt, taxReminderDue, taxReminderTodo, toggleTodo,
} from '../src/patrimoine-todos.js';

const yearly = (text, due, extra = {}) => ({ text, amount: null, due, repeat: 'yearly', done: false, doneAt: null, createdAt: '2026-01-01T00:00:00.000Z', ...extra });

test('addYears keeps the day, Feb 29 falls back to Feb 28', () => {
  assert.equal(addYears('2026-06-01'), '2027-06-01');
  assert.equal(addYears('2028-02-29'), '2029-02-28');
  assert.equal(addYears('2028-02-29', 4), '2032-02-29');
});

test('nextOccurrence skips years already past when ticked late', () => {
  assert.equal(nextOccurrence('2026-06-01', '2026-06-03'), '2027-06-01');
  assert.equal(nextOccurrence('2024-01-15', '2026-12-19'), '2027-01-15');
});

test('ticking a yearly task keeps it done and creates next year’s one; unticking removes it', () => {
  const todos = [{ text: 'Autre', due: null, done: false }, yearly('Sortie PEE', '2026-06-01', { amount: 3000 })];
  const now = new Date('2026-06-02T08:00:00Z');
  const next = completeTodo(todos, 1, { now, today: '2026-06-02' });
  assert.equal(todos.length, 3);
  assert.deepEqual({ ...next }, { text: 'Sortie PEE', amount: 3000, due: '2027-06-01', repeat: 'yearly', kind: null, done: false, doneAt: null, createdAt: now.toISOString() });
  assert.equal(todos[1], next);
  assert.equal(todos[2].done, true);
  assert.equal(todos[2].doneAt, now.toISOString());
  // Cocher de nouveau ne crée pas de doublon.
  todos[2].done = false;
  assert.equal(completeTodo(todos, 2, { now, today: '2026-06-02' }), null);
  assert.equal(todos.filter((t) => t.text === 'Sortie PEE' && !t.done).length, 1);
  // Décocher retire l'occurrence suivante créée en la cochant.
  const idx = reopenTodo(todos, 2);
  assert.equal(idx, 1);
  assert.equal(todos.length, 2);
  assert.equal(todos[1].done, false);
  assert.equal(todos[1].due, '2026-06-01');
});

test('a one-off task is unchanged by toggleTodo, besides done/doneAt', () => {
  const todos = [{ text: 'Vérifier PEA', due: '2026-12-20', done: false }];
  const r = toggleTodo(todos, 0, true, { today: '2026-12-19' });
  assert.equal(r.next, null);
  assert.equal(todos.length, 1);
  assert.equal(todos[0].done, true);
  assert.equal(toggleTodo(todos, 0, false).index, 0);
  assert.equal(todos[0].done, false);
  assert.equal(todos[0].doneAt, null);
});

test('yearly tasks far from their date are listed but not counted as open', () => {
  const todos = [yearly('Contrôle de janvier', '2027-01-15'), yearly('Sortie PEE', '2027-06-01'), { text: 'Ponctuelle', done: false }];
  assert.equal(isUpcoming(todos[0], '2026-12-19'), false);
  assert.equal(isUpcoming(todos[1], '2026-12-19'), true);
  assert.deepEqual(activeTodos(todos, '2026-12-19').map((t) => t.text), ['Contrôle de janvier', 'Ponctuelle']);
});

test('dated tasks become a reminder alert a week before they are due', () => {
  const todos = [yearly('Sortie PEE', '2027-06-01'), { text: 'Déclarer les loyers', due: '2026-12-22', done: false }, { text: 'En retard', due: '2026-12-01', done: false }, { text: 'Faite', due: '2026-12-20', done: true }];
  assert.deepEqual(dueReminders(todos, '2026-12-19').map((t) => t.text), ['Déclarer les loyers', 'En retard']);
  const alerts = evaluateAlerts({ positions: [], targets: [], settings: {}, todos, today: '2026-12-19', lang: 'fr' }).filter((a) => a.key.startsWith('todo:'));
  assert.deepEqual(alerts.map((a) => [a.level, a.title]), [['warn', 'Tâche à faire : Déclarer les loyers'], ['alert', 'Tâche à faire : En retard']]);
  const pee = evaluateAlerts({ positions: [], targets: [], settings: {}, todos, today: '2027-05-28', lang: 'fr' }).find((a) => a.key.startsWith('todo:2027-06-01'));
  assert.equal(pee.title, 'Rappel annuel : Sortie PEE');
  assert.match(pee.text, /01\/06\/2027/);
  // Réglage désactivé : aucun rappel.
  assert.equal(evaluateAlerts({ positions: [], targets: [], settings: { alerts: { tasks: false } }, todos, today: '2026-12-19' }).some((a) => a.key.startsWith('todo:')), false);
});

test('advice counts only tasks to do now', () => {
  const advice = adviceFor({ positions: [], targets: [], history: [], settings: {}, todos: [yearly('Sortie PEE', '2099-06-01')] });
  assert.equal(advice.some((a) => /tâche/.test(a.title)), false);
});

test('tax reminder: April 15, yearly, once, with a prompt that computes no tax', () => {
  assert.equal(taxReminderDue('2026-12-19'), '2027-04-15');
  assert.equal(taxReminderDue('2027-03-01'), '2027-04-15');
  const t = taxReminderTodo('2026-12-19');
  assert.equal(t.repeat, 'yearly');
  assert.equal(t.kind, 'tax-ifu');
  assert.match(t.text, /IFU/);
  assert.equal(hasTaxReminder([t]), true);
  assert.equal(hasTaxReminder([{ ...t, done: true }]), false);
  const p = taxPrompt('2027-04-15');
  assert.match(p, /pour 2026/);
  assert.match(p, /déclaration de revenus 2027/);
  assert.match(p, /Ne calcule pas mon impôt final/);
  assert.match(taxPrompt('2027-04-15', 'en'), /Do not compute my final tax/);
});

test('store keeps repeat and kind, and refuses a yearly task without a date', async () => {
  const store = await openStore(':memory:');
  const id = store.people()[0].id;
  store.write(id, 'todos', [taxReminderTodo('2026-12-19'), yearly('Sortie PEE', '2027-06-01'), { text: 'Simple', repeat: 'weekly', kind: 'nope' }]);
  const todos = store.read(id).todos;
  assert.deepEqual(todos.map((t) => [t.repeat, t.kind]), [['yearly', 'tax-ifu'], ['yearly', null], [null, null]]);
  assert.throws(() => store.write(id, 'todos', [{ text: 'Sans date', repeat: 'yearly' }]), /yearly task needs a due date/);
});

test('tâches ouvertes par échéance ; seules les tâches sans date se déplacent', () => {
  const t = (text, due = null, done = false) => ({ text, due, done });
  const todos = [t('B', '2034-09-01'), t('Libre 1'), t('Faite', '2026-01-01', true), t('A', '2027-04-15'), t('Libre 2')];
  assert.deepEqual(activeTodos(todos, '2026-12-22').map((x) => x.text), ['A', 'B', 'Libre 1', 'Libre 2']);
  const advice = adviceFor({ positions: [], targets: [], history: [], settings: {}, todos });
  assert.match(JSON.stringify(advice), /Prochaine : A/);
  assert.equal(moveTodo(todos, 0, 1), 0); // datée : ne bouge pas
  assert.equal(moveTodo(todos, 1, 1), 4); // saute les tâches datées et faites
  assert.deepEqual(todos.map((x) => x.text), ['B', 'Libre 2', 'Faite', 'A', 'Libre 1']);
  assert.equal(moveTodo(todos, 4, 1), 4);
});
