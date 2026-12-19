// Wealth Lens desktop UI — Allocation › « Cible dans le temps » : changements de cible programmés
// (date ou âge), liste, graphique année par année et panneau « Programmer un changement ».
import { allocation } from '/patrimoine-model.js';
import { tr } from '/i18n-client.js';
import { askConfirm } from '/confirm-dialog.js';
import { $, esc, save, state } from '/patrimoine-core.js';
import { destroy } from '/patrimoine-charts.js';
import { chartKinds, drawPlanChart, editorSums, kindLabel, newDraft, planEditorHtml, planListHtml, readEditorInput, refreshEditor, draftToPlan } from '/target-plan-ui.js';
import { closePosDrawer } from '/patrimoine-positions.js';
import { renderAll } from '/patrimoine.js';

const colorOf = (kind) => {
  const rows = allocation(state.data.positions, state.data.targets, kind).rows.map((r) => r.name);
  return (name, i) => {
    const at = rows.indexOf(name);
    return `--series-${((at >= 0 ? at : rows.length + i) % 12) + 1}`;
  };
};

/** Carte « Cible dans le temps » de l'onglet Allocation. */
export function renderPlanCard() {
  const box = $('#plan-card');
  if (!box || !state.data) return;
  const d = state.data;
  d.targetPlan ||= [];
  for (const k of ['pocket', 'class', 'bond']) destroy(`plan-${k}`);
  const kinds = chartKinds(d);
  box.innerHTML = `<div class="card-head">
      <h2>${esc(tr('Targets over time', 'Cible dans le temps'))}</h2>
      <button type="button" class="btn-secondary" id="plan-new" data-plan-new>${esc(tr('+ Plan a change', '+ Programmer un changement'))}</button>
    </div>
    <p class="muted small">${esc(tr(
      'Change target weights at a date or an age. On that day the target switches by itself and an alert says what to buy or sell; until then, the projection and the Monte Carlo follow this schedule.',
      'Changez des parts visées à une date ou à un âge. Le jour venu, la cible bascule toute seule et une alerte dit quoi acheter ou vendre ; d’ici là, la projection et le Monte Carlo suivent ce calendrier.',
    ))}</p>
    ${planListHtml(d)}
    ${kinds.length ? `<details class="plan-chart-box" ${state.planChartOpen ? 'open' : ''}>
      <summary>${esc(tr('Target year by year', 'Cible année par année'))}</summary>
      ${kinds.map((k) => `<div class="plan-chart"><h4>${esc(kindLabel(k))}</h4><div class="plan-canvas"><canvas id="plan-chart-${k}" aria-label="${esc(`${tr('Target year by year', 'Cible année par année')} : ${kindLabel(k)}`)}" role="img"></canvas></div></div>`).join('')}
    </details>` : ''}`;
  const details = box.querySelector('.plan-chart-box');
  const draw = () => {
    for (const k of kinds) {
      destroy(`plan-${k}`);
      const chart = drawPlanChart(box.querySelector(`#plan-chart-${k}`), d, k, colorOf(k));
      if (chart) state.charts[`plan-${k}`] = chart;
    }
  };
  if (details) {
    details.addEventListener('toggle', () => {
      state.planChartOpen = details.open;
      if (details.open) draw();
    });
    if (details.open) draw();
  }
}

function renderPlanDrawer({ focus = null } = {}) {
  const draft = state.planDraft;
  $('#pos-drawer-title').innerHTML = `<span>${esc(draft.index === null ? tr('Plan a target change', 'Programmer un changement de cible') : tr('Edit the planned change', 'Modifier le changement programmé'))}<small>${esc(tr('Allocation › Targets over time', 'Allocation › Cible dans le temps'))}</small></span>`;
  $('#pos-drawer-body').innerHTML = planEditorHtml(state.data, draft);
  if (focus) $(`#pos-drawer ${focus}`)?.focus();
}

export function openPlanDrawer(index = null) {
  state.posOpen = null;
  state.allocOpen = null;
  state.planDraft = newDraft(state.data, index);
  state.posDrawerReturn = document.activeElement;
  renderPlanDrawer();
  $('#pos-drawer').hidden = false;
  $('#pos-drawer-bg').hidden = false;
  document.body.classList.add('drawer-open');
  requestAnimationFrame(() => $('#pos-drawer').classList.add('in'));
  $('#pos-drawer-close').focus({ preventScroll: true });
}

function savePlan(plan) {
  state.data.targetPlan = plan;
  save('targetPlan', 0);
  renderAll();
}

export function initTargetPlan() {
  document.addEventListener('click', async (e) => {
    const el = e.target.closest?.('[data-plan-new], [data-plan-edit], [data-plan-del], [data-plan-save], [data-plan-cancel]');
    if (!el) return;
    if (el.hasAttribute('data-plan-new')) return openPlanDrawer(null);
    if (el.dataset.planEdit !== undefined) return openPlanDrawer(Number(el.dataset.planEdit));
    if (el.dataset.planDel !== undefined) {
      const i = Number(el.dataset.planDel);
      const ok = await askConfirm({
        title: tr('Delete this planned change?', 'Supprimer ce changement programmé ?'),
        message: tr('The current target does not change.', 'La cible actuelle ne change pas.'),
        confirmLabel: tr('Delete', 'Supprimer'),
        danger: true,
      });
      if (!ok) return;
      return savePlan(state.data.targetPlan.filter((_, j) => j !== i));
    }
    if (!state.planDraft) return;
    if (el.hasAttribute('data-plan-cancel')) return closePosDrawer();
    if (el.hasAttribute('data-plan-save')) {
      const r = draftToPlan(state.data, state.planDraft);
      if (r.error) {
        state.planDraft.error = r.error;
        return renderPlanDrawer({ focus: '[data-plan-save]' });
      }
      closePosDrawer();
      savePlan(r.plan);
    }
  });
  const onEdit = (e) => {
    const el = e.target;
    if (!state.planDraft || !el.closest?.('#pos-drawer') || !(el.matches('[data-plan-field]') || el.matches('[data-plan-mode]'))) return;
    // Date ou âge : mis à jour sur place à chaque saisie ; mode (âge ou date) : le champ change.
    if (el.matches('[data-plan-mode]')) {
      if (e.type !== 'change') return;
      readEditorInput(state.data, state.planDraft, el);
      return renderPlanDrawer({ focus: `[data-plan-mode][value="${el.value}"]` });
    }
    readEditorInput(state.data, state.planDraft, el);
    if (['date', 'age'].includes(el.dataset.planField)) refreshEditor($('#pos-drawer-body'), state.data, state.planDraft);
    for (const [kind, sum] of Object.entries(editorSums(state.data, state.planDraft))) {
      const tag = $(`#pos-drawer [data-plan-sum="${kind}"]`);
      if (!tag) continue;
      tag.textContent = tr(`Total ${sum.toLocaleString('en-US')} %`, `Total ${sum.toLocaleString('fr-FR')} %`);
      tag.className = `target-sum ${Math.abs(sum - 100) < 0.01 ? 'ok' : 'warn'}`;
    }
  };
  document.addEventListener('input', onEdit);
  document.addEventListener('change', onEdit);
}
