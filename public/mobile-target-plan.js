// Appli mobile — Allocation › « Cible dans le temps » : changements de cible programmés (date ou
// âge), dans un panneau du bas : liste, graphique de la cible année par année, éditeur.
import { allocation, pendingPlan } from '/patrimoine-model.js';
import { $, esc, hooks, openSheet, refreshSheet, save, sheetNode, sheetOpen, onSheetRender, state, toast, tr } from '/mobile-core.js';
import { chartKinds, drawPlanChart, draftToPlan, editorSums, kindLabel, newDraft, planEditorHtml, planListHtml, planTagText, readEditorInput, refreshEditor } from '/target-plan-ui.js';

const local = { draft: null, charts: [] };

/** Étiquette du prochain changement d'une ligne (« → 10 % · sept. 2034 »), ou ''. */
export function planTagHtml(kind, name) {
  const txt = planTagText(state.data.targetPlan, state.data.settings, kind, name);
  return txt ? `<span class="plan-tag">${esc(txt)}</span>` : '';
}

/** Bouton de l'écran Allocation. */
export function planCtaHtml() {
  const n = pendingPlan(state.data.targetPlan, state.data.settings).length;
  return `<button type="button" class="cta" data-plan-open><div><b>${esc(tr('Targets over time', 'Cible dans le temps'))}</b><small>${esc(n ? tr(`${n} planned change${n > 1 ? 's' : ''}`, `${n} changement${n > 1 ? 's' : ''} programmé${n > 1 ? 's' : ''}`) : tr('Change the target at an age or a date', 'Changer la cible à un âge ou à une date'))}</small></div><span class="sp"></span><span aria-hidden="true" style="font-size:22px">›</span></button>`;
}

const colorOf = (kind) => {
  const rows = allocation(state.data.positions, state.data.targets, kind).rows.map((r) => r.name);
  return (name, i) => `--series-${(((rows.indexOf(name) >= 0 ? rows.indexOf(name) : rows.length + i)) % 12) + 1}`;
};

function listSheet() {
  local.draft = null;
  const d = state.data;
  const kinds = chartKinds(d);
  return `<h3>${esc(tr('Targets over time', 'Cible dans le temps'))}</h3>
    <div class="sub">${esc(tr('On the day, the target switches by itself and an alert says what to buy or sell. Until then, the projection follows this schedule.', 'Le jour venu, la cible bascule toute seule et une alerte dit quoi acheter ou vendre. D’ici là, la projection suit ce calendrier.'))}</div>
    ${planListHtml(d, { mobile: true })}
    ${kinds.map((k) => `<h3 class="sub-h">${esc(kindLabel(k))}</h3><div class="chart-box plan-canvas"><canvas id="m-plan-chart-${k}" role="img" aria-label="${esc(kindLabel(k))}"></canvas></div>`).join('')}
    <button type="button" class="btn block primary" data-plan-new>${esc(tr('+ Plan a change', '+ Programmer un changement'))}</button>`;
}

function editorSheet() {
  const draft = local.draft;
  return `<h3>${esc(draft.index === null ? tr('Plan a target change', 'Programmer un changement de cible') : tr('Edit the planned change', 'Modifier le changement programmé'))}</h3>
    ${planEditorHtml(state.data, draft, { mobile: true })}`;
}

onSheetRender((el) => {
  for (const c of local.charts) try { c.destroy(); } catch {}
  local.charts = [];
  for (const k of ['pocket', 'class', 'bond']) {
    const canvas = el.querySelector(`#m-plan-chart-${k}`);
    if (!canvas) continue;
    const chart = drawPlanChart(canvas, state.data, k, colorOf(k));
    if (chart) local.charts.push(chart);
  }
});

function savePlan(plan) {
  state.data.targetPlan = plan;
  save('targetPlan', 0);
  hooks.render();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-plan-open], [data-plan-new], [data-plan-edit], [data-plan-del], [data-plan-save], [data-plan-cancel]');
  if (!el || !state.data) return;
  if (el.hasAttribute('data-plan-open')) return openSheet(listSheet);
  if (!sheetOpen()) return;
  if (el.hasAttribute('data-plan-new')) {
    local.draft = newDraft(state.data, null);
    return openSheet(editorSheet);
  }
  if (el.dataset.planEdit !== undefined) {
    local.draft = newDraft(state.data, Number(el.dataset.planEdit));
    return openSheet(editorSheet);
  }
  if (el.dataset.planDel !== undefined) {
    // Deux appuis : le premier arme le bouton.
    if (el.dataset.armed !== '1') {
      el.dataset.armed = '1';
      el.textContent = tr('Tap again to delete', 'Appuyer encore pour supprimer');
      return;
    }
    const i = Number(el.dataset.planDel);
    savePlan(state.data.targetPlan.filter((_, j) => j !== i));
    return openSheet(listSheet);
  }
  if (el.hasAttribute('data-plan-cancel')) return openSheet(listSheet);
  if (el.hasAttribute('data-plan-save') && local.draft) {
    const r = draftToPlan(state.data, local.draft);
    if (r.error) {
      local.draft.error = r.error;
      return refreshSheet();
    }
    savePlan(r.plan);
    toast(tr('Target change planned.', 'Changement de cible programmé.'));
    return openSheet(listSheet);
  }
});

const onEdit = (e) => {
  const el = e.target;
  if (!local.draft || !sheetOpen() || !(el.matches?.('[data-plan-field]') || el.matches?.('[data-plan-mode]'))) return;
  if (el.matches('[data-plan-mode]')) {
    if (e.type !== 'change') return;
    readEditorInput(state.data, local.draft, el);
    return refreshSheet();
  }
  readEditorInput(state.data, local.draft, el);
  const root = sheetNode();
  if (['date', 'age'].includes(el.dataset.planField)) refreshEditor(root, state.data, local.draft);
  for (const [kind, sum] of Object.entries(editorSums(state.data, local.draft))) {
    const tag = $(`[data-plan-sum="${kind}"]`, root);
    if (!tag) continue;
    tag.textContent = tr(`Total ${sum.toLocaleString('en-US')} %`, `Total ${sum.toLocaleString('fr-FR')} %`);
    tag.className = `target-sum ${Math.abs(sum - 100) < 0.01 ? 'ok' : 'warn'}`;
  }
};
document.addEventListener('input', onEdit);
document.addEventListener('change', onEdit);
