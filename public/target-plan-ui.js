// Cible dans le temps (site et appli) : changements de cible programmés à une date ou à un âge.
// Rendu commun de la liste, de l'éditeur (nouvelle part visée et fourchette des lignes de la cible),
// de l'étiquette « → 10 % en sept. 2034 » et du graphique de la cible année par année.
// Les calculs (date d'un âge, cible à une date) sont dans patrimoine-model.js.
import { labelBondSleeve, labelClass, locale, tr } from '/i18n-client.js';
import { birthDateOf, parisDate, pendingPlan, planEntryDate, nextTargetChange, targetTimeline, targetsAt } from '/patrimoine-model.js';

export const PLAN_KINDS = ['class', 'pocket', 'bond'];
const KIND_LABEL = {
  class: () => tr('Asset classes', 'Classes d’actifs'),
  pocket: () => tr('Equity sleeves', 'Poches actions'),
  bond: () => tr('Bond sleeve', 'Poche obligations'),
};
export const kindLabel = (kind) => KIND_LABEL[kind]();
const lineName = (kind, name) => (kind === 'class' ? labelClass(name) : kind === 'bond' ? labelBondSleeve(name) : name);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = 1) => Number(v).toLocaleString(locale(), { maximumFractionDigits: d });
const pctText = (v) => `${num(v)} %`;
const bandText = (min, max) => (min === null && max === null ? '' : `${min ?? 0}–${max ?? 100} %`);
const dayOf = (d) => new Date(`${d}T12:00:00Z`);
export const fmtDay = (d) => dayOf(d).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtMonth = (d) => dayOf(d).toLocaleDateString(locale(), { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayBefore = (d) => new Date(dayOf(d).getTime() - 86400000).toISOString().slice(0, 10);
const kindsOf = (targets) => PLAN_KINDS.filter((k) => (targets || []).some((t) => t.kind === k));

/** Date d'effet lisible : « 1 septembre 2034 (40 ans) », ou l'âge seul sans date de naissance. */
export function whenLabel(entry, settings) {
  const when = planEntryDate(entry, settings);
  const age = entry.age ? tr(`age ${num(entry.age)}`, `${num(entry.age)} ans`) : '';
  if (!when) return tr(`At ${age} (birth date missing in Settings › Profile)`, `À ${age} (date de naissance à renseigner dans Réglages › Profil)`);
  return age ? `${fmtDay(when)} (${age})` : fmtDay(when);
}

/** Étiquette du prochain changement d'une ligne de la cible : « → 10 % · sept. 2034 », ou ''. */
export function planTagText(plan, settings, kind, name) {
  const next = nextTargetChange(plan, settings, kind, name);
  if (!next?.when) return '';
  return `→ ${pctText(next.pct)} · ${fmtMonth(next.when)}`;
}

/** Lignes changées d'un changement, comparées à la cible juste avant : « USA x2 : 20 → 10 % (7–13 %) ». */
export function changeLines(d, entry) {
  const when = planEntryDate(entry, d.settings);
  const others = (d.targetPlan || []).filter((e) => e !== entry);
  const before = entry.appliedAt ? [] : targetsAt(d.targets, others, d.settings, when ? dayBefore(when) : '9999-12-31');
  return (entry.changes || []).map((c) => {
    const b = before.find((t) => t.kind === c.kind && t.name === c.name);
    const band = bandText(c.min ?? null, c.max ?? null);
    return `${lineName(c.kind, c.name)} : ${b ? `${num(b.pct)} → ` : ''}${pctText(c.pct)}${band ? ` (${band})` : ''}`;
  });
}

/** Liste des changements (à venir d'abord, puis appliqués), avec Modifier / Supprimer. */
export function planListHtml(d, { mobile = false } = {}) {
  const plan = d.targetPlan || [];
  if (!plan.length) {
    return `<p class="muted small plan-empty">${esc(tr(
      'No change planned. Example: at 40, lower a leveraged sleeve from 20 % to 10 % and move the 10 points to the world sleeve. On that day the target switches by itself and an alert tells you what to buy or sell.',
      'Aucun changement programmé. Exemple : à 40 ans, baisser une poche à levier de 20 % à 10 % et reporter les 10 points sur la poche Monde. Le jour venu, la cible bascule toute seule et une alerte dit quoi acheter ou vendre.',
    ))}</p>`;
  }
  const pending = pendingPlan(plan, d.settings);
  const applied = plan.map((e, index) => ({ ...e, index })).filter((e) => e.appliedAt).sort((a, b) => b.appliedAt.localeCompare(a.appliedAt));
  const item = (e) => `<li class="plan-item${e.appliedAt ? ' applied' : ''}">
      <div class="plan-when"><b>${esc(whenLabel(plan[e.index], d.settings))}</b>${e.appliedAt ? `<span class="plan-badge">${esc(tr(`applied ${fmtDay(e.appliedAt)}`, `appliqué le ${fmtDay(e.appliedAt)}`))}</span>` : ''}</div>
      <ul class="plan-lines">${changeLines(d, plan[e.index]).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
      ${e.note ? `<p class="muted small plan-note">${esc(e.note)}</p>` : ''}
      <div class="plan-actions">
        ${e.appliedAt ? '' : `<button type="button" class="${mobile ? 'btn sm' : 'btn-secondary btn-sm'}" data-plan-edit="${e.index}">${esc(tr('Edit', 'Modifier'))}</button>`}
        <button type="button" class="${mobile ? 'btn sm ghost' : 'btn-danger-link'}" data-plan-del="${e.index}">${esc(e.appliedAt ? tr('Remove from history', 'Retirer de l’historique') : tr('Delete', 'Supprimer'))}</button>
      </div>
    </li>`;
  return `<ul class="plan-list">${[...pending, ...applied].map(item).join('')}</ul>`;
}

// ------------------------------------------------------------------ éditeur

/**
 * Brouillon d'un changement : index (null = nouveau), mode date | âge, valeurs saisies par ligne
 * (« kind|nom » → { pct, min, max }). Une ligne non touchée garde la cible en vigueur à la date choisie.
 */
export function newDraft(d, index = null) {
  const e = index === null ? null : d.targetPlan?.[index];
  const values = {};
  for (const c of e?.changes || []) values[`${c.kind}|${c.name}`] = { pct: c.pct, min: c.min ?? null, max: c.max ?? null };
  const hasBirth = !!birthDateOf(d.settings);
  return {
    index,
    mode: e ? (e.date ? 'date' : 'age') : hasBirth ? 'age' : 'date',
    date: e?.date || '',
    age: e?.age ?? '',
    note: e?.note || '',
    values,
    error: '',
  };
}

const draftEntry = (draft) => ({
  date: draft.mode === 'date' ? draft.date || null : null,
  age: draft.mode === 'age' && draft.age !== '' ? Number(draft.age) : null,
});

/** Cible en vigueur juste avant la date du brouillon (sans ce changement-ci). */
function baseline(d, draft) {
  const when = planEntryDate(draftEntry(draft), d.settings);
  const others = (d.targetPlan || []).filter((_, i) => i !== draft.index);
  return targetsAt(d.targets, others, d.settings, when ? dayBefore(when) : parisDate());
}

function shown(d, draft) {
  const base = baseline(d, draft);
  return base.map((t) => {
    const v = draft.values[`${t.kind}|${t.name}`];
    return { kind: t.kind, name: t.name, base: t, pct: v ? v.pct : t.pct, min: v ? v.min : t.min ?? null, max: v ? v.max : t.max ?? null, touched: !!v };
  });
}

function whenText(d, draft) {
  const when = planEntryDate(draftEntry(draft), d.settings);
  if (when) return tr(`In force from ${fmtDay(when)}`, `En vigueur le ${fmtDay(when)}`);
  return draft.mode === 'age' && !birthDateOf(d.settings) ? tr('Enter your birth date in Settings › Profile first.', 'Renseignez d’abord votre date de naissance dans Réglages › Profil.') : '';
}

const beforeText = (r) => {
  const band = bandText(r.base.min ?? null, r.base.max ?? null);
  return `${tr(`now ${num(r.base.pct)} %`, `avant : ${num(r.base.pct)} %`)}${band ? ` · ${band}` : ''}`;
};

/**
 * Date ou âge saisi : met à jour l'éditeur sur place (date d'effet, cible de départ des lignes non
 * touchées) sans le redessiner, pour garder la saisie et le clic en cours.
 */
export function refreshEditor(root, d, draft) {
  const w = root.querySelector('[data-plan-when]');
  if (w) w.textContent = whenText(d, draft);
  for (const r of shown(d, draft)) {
    const key = `${r.kind}|${r.name}`;
    const inputs = [...root.querySelectorAll('[data-plan-line]')].filter((x) => x.dataset.planLine === key);
    const small = inputs[0]?.closest('.pct-input')?.previousElementSibling?.querySelector('small');
    if (small) small.textContent = beforeText(r);
    if (!r.touched) for (const x of inputs) x.value = r[x.dataset.planField] ?? '';
  }
}

export function planEditorHtml(d, draft, { mobile = false } = {}) {
  const rows = shown(d, draft);
  const input = (key, field, v, label) => `<span class="pct-input"><input type="number" min="0" max="100" step="0.5" inputmode="decimal" value="${v ?? ''}" placeholder="—" data-plan-line="${esc(key)}" data-plan-field="${field}" aria-label="${esc(label)}"><span>%</span></span>`;
  const sections = kindsOf(rows).map((kind) => {
    const list = rows.filter((r) => r.kind === kind);
    const sum = list.reduce((a, r) => a + Number(r.pct || 0), 0);
    const ok = Math.abs(sum - 100) < 0.01;
    return `<div class="plan-kind">
      <div class="plan-kind-head"><h4>${esc(kindLabel(kind))}</h4><span class="target-sum ${ok ? 'ok' : 'warn'}" data-plan-sum="${kind}">${esc(tr(`Total ${num(sum)} %`, `Total ${num(sum)} %`))}</span></div>
      <div class="plan-grid">
        <span class="plan-gh">${esc(tr('Line', 'Ligne'))}</span><span class="plan-gh">${esc(tr('Target', 'Part visée'))}</span><span class="plan-gh">${esc(tr('Alert below', 'Alerte sous'))}</span><span class="plan-gh">${esc(tr('Alert above', 'Alerte au-dessus'))}</span>
        ${list.map((r) => {
          const key = `${r.kind}|${r.name}`;
          const name = lineName(r.kind, r.name);
          const changed = Number(r.pct) !== Number(r.base.pct) || (r.min ?? null) !== (r.base.min ?? null) || (r.max ?? null) !== (r.base.max ?? null);
          return `<span class="plan-line${changed ? ' changed' : ''}">${esc(name)}<small>${esc(beforeText(r))}</small></span>
            ${input(key, 'pct', r.pct, `${name} : ${tr('target (%)', 'part visée (%)')}`)}${input(key, 'min', r.min, `${name} : ${tr('alert below (%)', 'alerte sous (%)')}`)}${input(key, 'max', r.max, `${name} : ${tr('alert above (%)', 'alerte au-dessus de (%)')}`)}`;
        }).join('')}
      </div>
    </div>`;
  }).join('');
  return `<div class="plan-editor${mobile ? ' mobile' : ''}">
    <div class="plan-when-row">
      <div class="segmented" role="radiogroup" aria-label="${esc(tr('When', 'Quand'))}">
        <label><input type="radio" name="plan-mode" value="age" data-plan-mode ${draft.mode === 'age' ? 'checked' : ''}> <span>${esc(tr('At an age', 'À un âge'))}</span></label>
        <label><input type="radio" name="plan-mode" value="date" data-plan-mode ${draft.mode === 'date' ? 'checked' : ''}> <span>${esc(tr('On a date', 'À une date'))}</span></label>
      </div>
      ${draft.mode === 'age'
        ? `<label class="plan-field"><span>${esc(tr('Age', 'Âge'))}</span><input type="number" min="1" max="120" step="1" inputmode="numeric" value="${esc(draft.age)}" data-plan-field="age" aria-label="${esc(tr('Age', 'Âge'))}"></label>`
        : `<label class="plan-field"><span>${esc(tr('Date', 'Date'))}</span><input type="date" value="${esc(draft.date)}" min="${parisDate()}" data-plan-field="date" aria-label="${esc(tr('Date', 'Date'))}"></label>`}
      <span class="muted small" data-plan-when>${esc(whenText(d, draft))}</span>
    </div>
    ${sections}
    <label class="plan-field plan-note-field"><span>${esc(tr('Note (optional)', 'Note (facultatif)'))}</span><input type="text" maxlength="500" value="${esc(draft.note)}" data-plan-field="note" placeholder="${esc(tr('e.g. the 10 points go to the world sleeve', 'ex. les 10 points libérés vont sur la poche Monde'))}"></label>
    ${draft.error ? `<p class="${mobile ? 'errmsg' : 'alert error'}" role="alert">${esc(draft.error)}</p>` : ''}
    <div class="plan-editor-actions">
      <button type="button" class="${mobile ? 'btn primary' : 'btn-primary'}" data-plan-save>${esc(draft.index === null ? tr('Plan this change', 'Programmer ce changement') : tr('Save', 'Enregistrer'))}</button>
      <button type="button" class="${mobile ? 'btn' : 'btn-secondary'}" data-plan-cancel>${esc(tr('Cancel', 'Annuler'))}</button>
    </div>
  </div>`;
}

/** Saisie d'un champ de l'éditeur. Renvoie true si l'éditeur doit être redessiné (mode, date, âge). */
export function readEditorInput(d, draft, el) {
  if (el.hasAttribute('data-plan-mode')) {
    draft.mode = el.value === 'age' ? 'age' : 'date';
    return true;
  }
  const field = el.dataset.planField;
  if (el.dataset.planLine) {
    const key = el.dataset.planLine;
    // Première saisie sur une ligne : elle part de la cible en vigueur à la date choisie.
    if (!draft.values[key]) {
      const t = baseline(d, draft).find((x) => `${x.kind}|${x.name}` === key);
      draft.values[key] = { pct: t?.pct ?? null, min: t?.min ?? null, max: t?.max ?? null };
    }
    const v = el.value === '' ? null : Math.max(0, Math.min(100, Number(el.value)));
    draft.values[key][field] = Number.isFinite(v) ? v : null;
    return false;
  }
  if (field === 'date') draft.date = el.value;
  else if (field === 'age') draft.age = el.value;
  else if (field === 'note') draft.note = el.value;
  return field === 'date' || field === 'age';
}

/** Lignes du brouillon telles qu'enregistrées : celles qui diffèrent de la cible en vigueur avant. */
function draftChanges(d, draft) {
  return shown(d, draft)
    .filter((r) => r.touched && r.pct !== null)
    .filter((r) => Number(r.pct) !== Number(r.base.pct) || (r.min ?? null) !== (r.base.min ?? null) || (r.max ?? null) !== (r.base.max ?? null))
    .map((r) => ({ kind: r.kind, name: r.name, pct: Number(r.pct), min: r.min ?? null, max: r.max ?? null }));
}

/** Totaux par niveau, pour les mettre à jour sans redessiner l'éditeur pendant la saisie. */
export function editorSums(d, draft) {
  const rows = shown(d, draft);
  return Object.fromEntries(kindsOf(rows).map((k) => [k, rows.filter((r) => r.kind === k).reduce((a, r) => a + Number(r.pct || 0), 0)]));
}

/** Changement prêt à enregistrer, ou une erreur à afficher. Renvoie { plan } (liste complète) ou { error }. */
export function draftToPlan(d, draft) {
  const at = draftEntry(draft);
  if (draft.mode === 'date' && !at.date) return { error: tr('Choose a date.', 'Choisissez une date.') };
  if (draft.mode === 'age' && !(at.age > 0)) return { error: tr('Enter an age.', 'Indiquez un âge.') };
  const when = planEntryDate(at, d.settings);
  if (!when) return { error: tr('Enter your birth date in Settings › Profile to plan a change at an age.', 'Renseignez votre date de naissance dans Réglages › Profil pour programmer un changement à un âge.') };
  if (when <= parisDate()) return { error: tr(`That date (${fmtDay(when)}) is not in the future: change the target directly above.`, `Cette date (${fmtDay(when)}) n’est pas à venir : modifiez directement la cible ci-dessus.`) };
  const changes = draftChanges(d, draft);
  if (!changes.length) return { error: tr('Change at least one target weight or band.', 'Changez au moins une part visée ou une fourchette.') };
  for (const c of changes) {
    if (c.min !== null && c.max !== null && c.min > c.max) return { error: tr(`${c.name}: the low alert is above the high one.`, `${c.name} : l’alerte basse dépasse l’alerte haute.`) };
  }
  const entry = { ...at, note: draft.note.trim() || null, changes, appliedAt: null };
  const plan = [...(d.targetPlan || [])];
  if (draft.index === null) plan.push(entry);
  else plan[draft.index] = { ...plan[draft.index], ...entry };
  return { plan };
}

// ------------------------------------------------------------------ graphique

/** Années affichées : au moins 10 ans, et 3 ans après le dernier changement. */
function horizon(d) {
  const last = pendingPlan(d.targetPlan, d.settings).filter((e) => e.when).at(-1)?.when;
  const today = parisDate();
  const years = last ? Math.max(10, Number(last.slice(0, 4)) - Number(today.slice(0, 4)) + 3) : 10;
  return Math.min(60, years);
}

/** Niveaux qui changent (le graphique montre ceux-là, poches d'abord). */
export function chartKinds(d) {
  const kinds = new Set(pendingPlan(d.targetPlan, d.settings).filter((e) => e.when).flatMap((e) => e.changes.map((c) => c.kind)));
  return ['pocket', 'class', 'bond'].filter((k) => kinds.has(k));
}

/** Cible année par année d'un niveau (paliers), couleurs des lignes de l'onglet Allocation. */
export function drawPlanChart(canvas, d, kind, colorOf) {
  if (!canvas || typeof Chart === 'undefined') return null;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const { names, points } = targetTimeline(d.targets, d.targetPlan, d.settings, kind, { years: horizon(d) });
  if (points.length < 2) return null;
  const ts = (date) => Date.parse(`${date}T00:00:00Z`);
  const datasets = names.map((name, i) => {
    const c = colorOf(name, i);
    const color = c.startsWith('--') ? css(c) : c;
    return {
      label: lineName(kind, name),
      data: points.map((p) => ({ x: ts(p.date), y: p.values[name] ?? 0 })),
      borderColor: color,
      backgroundColor: color,
      borderWidth: 2,
      pointRadius: (ctx) => (ctx.dataIndex > 0 && ctx.dataIndex < points.length - 1 ? 3 : 0),
      stepped: 'before',
    };
  });
  const muted = css('--text-3') || css('--muted') || '#888';
  const grid = css('--border') || 'rgba(128,128,128,.2)';
  return new Chart(canvas, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: { display: true, position: 'bottom', labels: { color: muted, boxWidth: 10, boxHeight: 10 } },
        tooltip: { callbacks: { title: (items) => fmtDay(new Date(items[0].parsed.x).toISOString().slice(0, 10)), label: (c) => `${c.dataset.label} : ${pctText(c.parsed.y)}` } },
      },
      scales: {
        x: {
          type: 'linear',
          min: ts(points[0].date),
          max: ts(points.at(-1).date),
          ticks: { color: muted, maxTicksLimit: 8, callback: (v, i) => (i === 0 ? tr('today', 'auj.') : new Date(v).getUTCFullYear()) },
          grid: { color: grid },
        },
        y: { min: 0, suggestedMax: 60, ticks: { color: muted, callback: (v) => `${v} %` }, grid: { color: grid } },
      },
    },
  });
}
