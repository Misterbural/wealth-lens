// Tâches de suivi (onglet Conseils), partagées par le serveur, le site et l'appli mobile :
// - tâches qui se répètent chaque année (repeat = 'yearly') : quand on coche l'occurrence
//   de l'année, elle passe dans les terminées et la suivante est créée un an plus tard ;
// - rappels : une tâche datée devient « à faire » quelques jours avant son échéance ;
// - rappel annuel de la déclaration de revenus : donner tous les IFU reçus à un assistant IA
//   pour récapituler les cases à remplir (l'app ne fait aucun calcul fiscal).

export const TODO_REPEATS = ['yearly'];
export const TODO_KINDS = ['tax-ifu'];
/** Une tâche annuelle n'est comptée « en cours » qu'à partir de ce nombre de jours avant l'échéance. */
export const YEARLY_LEAD_DAYS = 30;
/** Une tâche datée devient une alerte (et une notification) ce nombre de jours avant l'échéance. */
export const REMINDER_DAYS = 7;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (d) => (d ? String(d).slice(0, 10) : '');

/** Même jour, n années plus tard (29 février → 28 février les années non bissextiles). */
export function addYears(date, n = 1) {
  const [y, m, d] = day(date).split('-').map(Number);
  const last = new Date(Date.UTC(y + n, m, 0)).getUTCDate();
  return `${String(y + n).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export function addDays(date, n) {
  const t = new Date(`${day(date)}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export const isYearly = (t) => t?.repeat === 'yearly' && DATE_RE.test(day(t.due));

/** Prochaine occurrence d'une tâche annuelle : un an après l'échéance, et après aujourd'hui. */
export function nextOccurrence(due, today) {
  let next = addYears(due, 1);
  while (today && next <= day(today)) next = addYears(next, 1);
  return next;
}

/** Tâche annuelle encore loin de son échéance : listée, mais pas comptée « à faire ». */
export const isUpcoming = (t, today, lead = YEARLY_LEAD_DAYS) => !t.done && isYearly(t) && day(t.due) > addDays(today, lead);

/** Ordre d'affichage : à faire d'abord, par échéance, puis sans date dans l'ordre choisi à la main ; faites à la fin. */
export const byDue = (a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || (day(a.due) || '9999').localeCompare(day(b.due) || '9999');

/** Tâches à faire maintenant : ouvertes, hors tâches annuelles encore lointaines, la plus proche échéance d'abord. */
export const activeTodos = (todos, today) => (todos || []).filter((t) => !t.done && String(t.text || '').trim() && !isUpcoming(t, today)).sort(byDue);

/** Une tâche datée est rangée par échéance : seules les tâches sans date se déplacent à la main. */
export const isMovable = (t) => !t.done && !day(t.due);

/**
 * Échange la tâche sans date i avec la précédente (dir −1) ou la suivante (dir +1) de même nature
 * (modifie la liste). Renvoie son nouvel index, ou i si elle ne peut pas bouger.
 */
export function moveTodo(todos, i, dir) {
  if (!todos[i] || !isMovable(todos[i])) return i;
  let j = i + dir;
  while (todos[j] && !isMovable(todos[j])) j += dir;
  if (!todos[j]) return i;
  [todos[i], todos[j]] = [todos[j], todos[i]];
  return j;
}

/**
 * Coche la tâche i (modifie la liste). Une tâche annuelle garde son occurrence faite
 * et la suivante est ajoutée juste avant elle (même texte, montant et répétition).
 * Renvoie la nouvelle occurrence, ou null.
 */
export function completeTodo(todos, i, { now = new Date(), today = now.toISOString().slice(0, 10) } = {}) {
  const t = todos[i];
  if (!t || t.done) return null;
  t.done = true;
  t.doneAt = now.toISOString();
  if (!isYearly(t)) return null;
  const due = nextOccurrence(t.due, today);
  if (todos.some((x) => !x.done && x.repeat === 'yearly' && x.text === t.text && day(x.due) === due)) return null;
  const next = { text: t.text, amount: t.amount ?? null, due, repeat: 'yearly', kind: t.kind || null, done: false, doneAt: null, createdAt: t.doneAt };
  todos.splice(i, 0, next);
  return next;
}

/**
 * Décoche la tâche i (modifie la liste). Pour une tâche annuelle, l'occurrence suivante
 * créée en la cochant est retirée. Renvoie l'index de la tâche après l'opération.
 */
export function reopenTodo(todos, i) {
  const t = todos[i];
  if (!t || !t.done) return i;
  const doneAt = t.doneAt;
  t.done = false;
  t.doneAt = null;
  if (!isYearly(t) || !doneAt) return i;
  const j = todos.findIndex((x) => x !== t && !x.done && x.repeat === 'yearly' && x.text === t.text && day(x.due) > day(t.due) && x.createdAt === doneAt);
  if (j < 0) return i;
  todos.splice(j, 1);
  return j < i ? i - 1 : i;
}

/** Coche ou décoche la tâche i. Renvoie { done, next, index }. */
export function toggleTodo(todos, i, done, opts) {
  if (done) {
    const next = completeTodo(todos, i, opts);
    return { done: true, next, index: next ? i + 1 : i };
  }
  return { done: false, next: null, index: reopenTodo(todos, i) };
}

/** Tâches datées à rappeler : ouvertes, échéance dans les `days` jours ou dépassée. */
export const dueReminders = (todos, today, days = REMINDER_DAYS) => (todos || [])
  .filter((t) => !t.done && String(t.text || '').trim() && DATE_RE.test(day(t.due)) && day(t.due) <= addDays(today, days));

// ------------------------------------------------------------------ déclaration de revenus

const fr = (lang) => lang !== 'en';

/** Le rappel IFU tombe le 15 avril (IFU reçus mi-mars, déclaration en ligne ouverte mi-avril). */
export function taxReminderDue(today) {
  const y = Number(day(today).slice(0, 4));
  const due = `${y}-04-15`;
  return due >= day(today) ? due : `${y + 1}-04-15`;
}

export const hasTaxReminder = (todos) => (todos || []).some((t) => t.kind === 'tax-ifu' && !t.done);

export function taxReminderTodo(today, lang = 'fr') {
  return {
    text: fr(lang)
      ? 'Déclaration de revenus : donner tous les IFU reçus à un assistant IA pour récapituler les cases à remplir'
      : 'Tax return: give every IFU (annual tax statement) received to an AI assistant to summarize the boxes to fill in',
    amount: null,
    due: taxReminderDue(today),
    repeat: 'yearly',
    kind: 'tax-ifu',
    done: false,
    doneAt: null,
    createdAt: new Date().toISOString(),
  };
}

/** Consigne à coller avec les IFU dans un assistant IA (année des revenus = année de l'échéance − 1). */
export function taxPrompt(due, lang = 'fr') {
  const year = Number(day(due).slice(0, 4)) || new Date().getFullYear();
  const income = year - 1;
  if (!fr(lang)) {
    return `Attached are all the IFU (French annual tax statements) I received for ${income}: brokers, banks, life insurance, SCPI and others.

1. List each statement: institution, account, and the amounts it reports.
2. Summarize, box by box, what goes on my ${year} French income tax return (forms 2042, 2042-C, and 2074 or 2047 when needed): dividends and interest, tax already withheld at source, capital gains and losses, SCPI rental income (French and foreign), life insurance withdrawals.
3. Flag what is usually pre-filled from the IFU, so I only check it, and what I must enter myself.
4. Point out anything that looks missing or inconsistent (a statement I usually receive, a sale without a gain, foreign income without a tax credit) and the choices I have to make, such as opting for the progressive scale instead of the flat tax.

Do not compute my final tax and do not guess missing amounts: ask me instead.`;
  }
  return `Voici tous les IFU (imprimés fiscaux uniques) que j'ai reçus pour ${income} : courtiers, banques, assurance-vie, SCPI et autres.

1. Liste chaque IFU : établissement, compte et montants déclarés.
2. Récapitule, case par case, ce qui va dans ma déclaration de revenus ${year} (2042, 2042-C, et 2074 ou 2047 si besoin) : dividendes et intérêts, prélèvements déjà payés, plus et moins-values, revenus fonciers des SCPI (France et étranger), rachats d'assurance-vie.
3. Distingue ce qui est en principe prérempli d'après les IFU (à vérifier seulement) de ce que je dois saisir moi-même.
4. Signale ce qui semble manquer ou incohérent (un IFU que je reçois d'habitude, une vente sans plus-value, des revenus étrangers sans crédit d'impôt) et les choix à faire, comme l'option pour le barème progressif au lieu du prélèvement forfaitaire.

Ne calcule pas mon impôt final et n'invente aucun montant manquant : pose-moi la question.`;
}
