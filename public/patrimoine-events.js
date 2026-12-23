// Wealth Lens desktop UI — Delegated DOM event handlers for the desktop UI (change, input, click, keyboard).
import { EURO_FUND_RE, RENTE_DEFAULTS, addMonths, defaultMonteCarlo, isMonth, linkToGoal, monthLabel, positionValue } from '/patrimoine-model.js';
import { revealLensCard } from '/lens-donut.js';
import { askConfirm, confirmDelete } from '/confirm-dialog.js';
import { goalAllocationAdvice } from '/patrimoine-goals.js';
import { locale, setLang, t, tr } from '/i18n-client.js';
import { $, $$, TODAY, api, esc, euro, isoDay, masked, numOrNull, save, setSaveState, state } from '/patrimoine-core.js';
import { hasTaxReminder, moveTodo, taxPrompt, taxReminderTodo, toggleTodo } from '/patrimoine-todos.js';
import { renderEvolution } from '/patrimoine-charts.js';
import {
  openTodayDrawer, renderExposure, renderHistory, renderKpis, renderPersonSwitch, renderProfilesCard, renderWidgetCard, setExposureDrop, widgetPairingUrl,
} from '/patrimoine-overview.js';
import {
  addPosition, closePosDrawer, isCash, openPosDrawer, posView, refreshAllocDrawer, refreshPosDrawerNumbers, refreshPositionNumbers, refreshQuotes, renderAllocDrawer, renderPosDrawer, renderPositions, savePosView,
} from '/patrimoine-positions.js';
import { contribSettings, renderAllocation, renderContribution } from '/patrimoine-allocation.js';
import {
  goalReturns, goalStatuses, newGoalKey, newGoalPicked, refreshGoalResult, renderConseils, renderGoalPreview, renderTodos, todoMsg, updateGoalFormPickSummary,
} from '/patrimoine-goals-ui.js';
import {
  RENTE_SLIDERS, TAX_SLIDER, mcParams, renderMonteCarlo, renderMonteCarloParams, renderProjection, renderProjectionNumbers, renderRente, renderRenteSliders, scheduleMonteCarlo, setSetting,
} from '/patrimoine-projection.js';
import { refreshLensCompany, renderLens, runLens } from '/patrimoine-lens.js';
import { openTrackingDrawer } from '/patrimoine-tracking.js';
import { authUi, backtestUi, historyImportUi, importFile, indicesUi, loadPerson, perf, renderAll, setMasked, showError, showGroup, showOnboarding, showTab } from '/patrimoine.js';

export function bindEvents() {
  document.addEventListener('change', async (e) => {
    if (e.target.name === 'expo-drop') {
      setExposureDrop(Number(e.target.value));
      return renderExposure();
    }
    const el = e.target;
    if (el.name === 'wl-lang') return setLang(el.value);
    if (el.id === 'onboarding-import-file' && el.files[0]) return importFile(el.files[0], { fromOnboarding: true });
    if (el.name === 'person') return loadPerson(el.value).catch(showError);
    if (el.name === 'range') {
      state.evoZoom = null;
      return renderEvolution();
    }
    if (el.name === 'mc-unit') {
      state.mcUnit = el.value;
      return renderMonteCarlo();
    }
    if (el.name === 'mc-method') {
      mcParams().method = el.value;
      renderMonteCarloParams();
      return renderMonteCarlo();
    }
    if (el.name === 'tax-mode') {
      state.data.settings.rente.taxMode = el.value;
      save('settings', 0);
      renderRenteSliders();
      return renderRente();
    }
    if (el.matches('[data-new-goal-pos]')) {
      updateGoalFormPickSummary();
      return renderGoalPreview();
    }
    if (el.matches('[data-goal-alloc]')) {
      const g = state.data.goals.find((x) => x.key === el.dataset.goalAlloc);
      if (!g) return;
      const v = numOrNull(el.value);
      g.alloc = { ...(g.alloc || {}) };
      if (v === null) delete g.alloc[el.dataset.gclass];
      else g.alloc[el.dataset.gclass] = Math.max(0, Math.min(100, v));
      if (!Object.keys(g.alloc).length) g.alloc = null;
      save('goals', 0);
      refreshGoalResult(state.data.goals.indexOf(g));
      return;
    }
    if (el.matches('[data-goal-link]')) {
      const p = state.data.positions[el.dataset.goalLink];
      if (!p) return;
      linkToGoal(p, el.checked ? el.dataset.goalKey : null);
      save('positions', 0);
      const sel = `[data-goal-link="${el.dataset.goalLink}"][data-goal-key="${el.dataset.goalKey}"]`;
      renderAll();
      $(sel)?.focus();
      return;
    }
    if (el.id?.startsWith('pf-') && el.tagName === 'SELECT') {
      state.filters[{ 'pf-scope': 'scope', 'pf-envelope': 'envelope', 'pf-class': 'assetClass', 'pf-pocket': 'pocket', 'pf-goal': 'goal' }[el.id]] = el.value;
      return renderPositions();
    }
    if (el.dataset.lensFilter && el.dataset.lensFilter !== 'query' && el.closest('#lens-donuts') && state.lens?.result) {
      state.lensFilter[el.dataset.lensFilter] = el.value;
      return renderLens(state.lens.result);
    }
    if (el.name === 'lens-basis') return state.lens?.result && renderLens(state.lens.result);
    if (el.name === 'todo-filter') return renderTodos();
    if (el.name === 'contrib-level') return renderContribution();
    if (el.name === 'contrib-mode' || el.id === 'contrib-envelope') {
      const c = contribSettings();
      if (el.name === 'contrib-mode') c.mode = el.value;
      else c.envelope = el.value;
      renderContribution();
      renderConseils();
      return save('settings', 0);
    }
    if (el.name === 'rente-scenario') return renderRente();
    if (el.name === 'pos-group') {
      posView.group = el.value;
      savePosView();
      return renderPositions();
    }
    if (el.name === 'pos-period') {
      posView.period = el.value;
      savePosView();
      if (posView.period !== 'all') await perf.loadPrices().catch(() => {});
      return renderPositions();
    }
    if (el.id === 'pos-details') {
      posView.details = el.checked;
      savePosView();
      return renderPositions();
    }
    if (el.matches('[data-pos]')) {
      // Compte nommé « fonds euros » : rangé dans la classe Fonds euros, pas dans les liquidités.
      const pos = state.data.positions[el.dataset.pos];
      const reclass = el.dataset.field === 'label' && pos?.assetClass === 'Liquidités' && EURO_FUND_RE.test(pos.label || '');
      if (reclass) {
        pos.assetClass = 'Fonds euros';
        save('positions');
      }
      // Classe, portée, indice : la ligne change d'apparence ou de calcul.
      // Enveloppe ou poche modifiée en regroupant dessus : la ligne change de bloc.
      // Le tableau se redessine (bloc, classe, logo) ; le panneau garde le champ en cours.
      renderPositions();
      if (el.closest('#pos-drawer') && (reclass || el.tagName === 'SELECT' || el.type === 'checkbox' || ['quoteSymbol', 'isin'].includes(el.dataset.field))) {
        renderPosDrawer();
        $(`#pos-drawer [data-pos="${el.dataset.pos}"][data-field="${el.dataset.field}"]`)?.focus();
      }
      return;
    }
    if (el.matches('[data-todo-done]')) {
      const { next } = toggleTodo(state.data.todos, Number(el.dataset.todoDone), el.checked, { today: isoDay() });
      save('todos', 0);
      if (next) todoMsg(tr(`Done. Next one on ${new Date(next.due).toLocaleDateString(locale())}.`, `Fait. Prochaine le ${new Date(next.due).toLocaleDateString(locale())}.`));
      return renderAll();
    }
    if ((el.id === 'class-add' || el.id === 'bond-add') && el.value) {
      state.data.targets.push({ kind: el.id === 'bond-add' ? 'bond' : 'class', name: el.value, pct: 0 });
      save('targets', 0);
      return renderAllocation();
    }
    if (el.matches('[data-target-meta]')) {
      const { targetKind: kind, targetName: name, targetMeta: field } = el.dataset;
      const t = state.data.targets.find((x) => x.kind === kind && x.name === name);
      if (!t) return;
      t[field] = field === 'leverage' ? numOrNull(el.value) : el.value || null;
      save('targets', 0);
      return renderAll();
    }
    if (el.matches('[data-target-kind]')) {
      renderAll();
      if (el.closest('#pos-drawer')) {
        refreshAllocDrawer();
        // Part visée vidée ou ajoutée : le bouton « Retirer de la cible » apparaît ou disparaît.
        const { kind, name } = state.allocOpen || {};
        const inTarget = state.data.targets.some((t) => t.kind === kind && t.name === name);
        if (el.hasAttribute('data-target-main') && inTarget !== !!$('#pos-drawer [data-del-target]')) {
          const bound = document.activeElement?.dataset?.bound;
          renderAllocDrawer();
          if (bound) $(`#pos-drawer [data-bound="${bound}"]`)?.focus();
        }
      }
      return;
    }
    if (el.id === 'import-file' && el.files[0]) return importFile(el.files[0]);
  });

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.matches('[data-pos]')) {
      const p = state.data.positions[el.dataset.pos];
      const f = el.dataset.field;
      p[f] = el.type === 'checkbox' ? el.checked : ['quantity', 'price', 'value', 'leverage'].includes(f) ? numOrNull(el.value) : el.value;
      if (f === 'pending' && p.pending) p.scope = 'invest'; // produit d'une vente : reste dans le portefeuille investi
      if (f === 'goal') linkToGoal(p, el.value);
      refreshPositionNumbers();
      refreshPosDrawerNumbers();
      renderKpis();
      return save('positions');
    }
    if (el.matches('[data-gfield]')) {
      const g = state.data.goals[el.dataset.goal];
      const f = el.dataset.gfield;
      g[f] = ['target', 'initial', 'monthly'].includes(f) ? numOrNull(el.value) : f === 'name' ? el.value : el.value || null;
      refreshGoalResult(Number(el.dataset.goal));
      return save('goals', 700);
    }
    if (el.closest?.('#goal-form')) return renderGoalPreview();
    if (el.matches('[data-target-meta]')) return;
    if (el.matches('[data-bound]')) {
      const { targetKind: kind, targetName: name, bound } = el.dataset;
      const t = state.data.targets.find((x) => x.kind === kind && x.name === name);
      if (!t) return;
      const v = numOrNull(el.value);
      t[bound] = v === null ? null : Math.max(0, Math.min(100, v));
      renderKpis();
      refreshAllocDrawer();
      return save('targets', 700);
    }
    if (el.matches('[data-target-kind]')) {
      const { targetKind: kind, targetName: name } = el.dataset;
      const v = numOrNull(el.value);
      const list = state.data.targets;
      const i = list.findIndex((t) => t.kind === kind && t.name === name);
      if (v === null) {
        if (i >= 0) list.splice(i, 1);
      } else if (i >= 0) list[i].pct = Math.max(0, Math.min(100, v));
      else list.push({ kind, name, pct: Math.max(0, Math.min(100, v)) });
      renderContribution();
      renderKpis();
      refreshAllocDrawer();
      return save('targets', 700);
    }
    if (el.id === 'contrib-amount') {
      contribSettings().amount = numOrNull(el.value);
      renderContribution();
      return save('settings', 700);
    }
    if (el.matches('[data-mc]')) {
      const mc = mcParams();
      const keys = el.dataset.mc.split('.');
      const v = el.tagName === 'SELECT' ? el.value : numOrNull(el.value);
      if (keys.length === 2) mc[keys[0]] = { ...mc[keys[0]], [keys[1]]: v ?? 0 };
      else mc[keys[0]] = v ?? mc[keys[0]];
      return scheduleMonteCarlo();
    }
    if (el.id === 'pf-search') {
      state.filters.search = el.value;
      return renderPositions();
    }
    if (el.dataset.lensFilter === 'query' && el.closest('#lens-donuts') && state.lens?.result) {
      state.lensFilter.query = el.value;
      state.lensSearchOpen = true;
      return refreshLensCompany();
    }
    if (el.id === 'gain-share') {
      const v = numOrNull(el.value);
      state.data.settings.rente.gainShare = v === null ? null : Math.max(0, Math.min(95, v));
      renderRente();
      return save('settings', 700);
    }
    if (el.matches('[data-todo-text]')) {
      if (!el.value.trim()) return;
      state.data.todos[el.dataset.todoText].text = el.value;
      return save('todos', 800);
    }
    if (el.matches('[data-note]')) {
      state.data.notes[el.dataset.note][el.dataset.field] = el.value;
      return save('notes', 800);
    }
    if (el.matches('[data-step]')) {
      const steps = state.data.settings.projection.contributions;
      steps[el.dataset.step][el.dataset.field] = el.dataset.field === 'monthly' ? numOrNull(el.value) ?? 0 : el.value || null;
      renderProjectionNumbers();
      renderKpis();
      return save('settings', 700);
    }
    if (el.matches('[data-setting]')) {
      const path = el.dataset.setting;
      const v = el.type === 'number' || el.tagName === 'SELECT' && /^\d+(\.\d+)?$/.test(el.value) ? numOrNull(el.value) : el.value || null;
      setSetting(path, v);
      for (const other of $$(`[data-setting="${path}"]`)) if (other !== el) other.value = el.value;
      renderKpis();
      if (state.tab === 'projection') renderProjectionNumbers();
      if (state.tab === 'rente') renderRente();
      if (state.tab === 'positions') renderPositions();
      return save('settings', 700);
    }
    if (el.matches('[data-rente]')) {
      const k = el.dataset.rente;
      const v = Number(el.value);
      state.data.settings.rente[k] = v;
      const def = [...RENTE_SLIDERS, TAX_SLIDER].find((s) => s[0] === k);
      $(`[data-out="${k}"]`).textContent = def[5](v);
      renderRente();
      return save('settings', 700);
    }
  });

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('button, [data-goto]');
    if (!el) return;
    if (el.closest('#tabs')) return showGroup(el.dataset.group);
    if (el.closest('#subtabs')) return showTab(el.dataset.tab);
    if (el.dataset.goto) return showTab(el.dataset.goto);
    if (el.hasAttribute('data-safety-open')) {
      showTab('reglages');
      return $('#profile-safety')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (el.dataset.tdMeasure) {
      const i = Number(el.dataset.tdPos);
      const p = state.data.positions[i];
      const base = state.catalog.find((c) => c.key === p?.indexKey)?.label || p?.indexKey || el.dataset.tdMeasure;
      const label = Number(p?.leverage) > 1 ? `${base} ×${Number(p.leverage)}` : base;
      return openTrackingDrawer(el.dataset.tdMeasure, { label, isin: String(p?.isin || '').trim().toUpperCase() || null, back: p ? { label: p.label, open: () => openPosDrawer(i) } : null });
    }
    if (el.id === 'refresh-prices') return refreshQuotes(el);
    if (el.id === 'rente-defaults') {
      Object.assign(state.data.settings.rente, RENTE_DEFAULTS);
      renderRenteSliders();
      renderRente();
      return save('settings', 0);
    }
    if (el.id === 'privacy-toggle') return setMasked(!masked);
    if (el.dataset.goalApply) {
      const g = state.data.goals.find((x) => x.key === el.dataset.goalApply);
      const st = goalStatuses().find((x) => x.key === el.dataset.goalApply);
      if (!g || !st) return;
      g.alloc = Object.fromEntries(goalAllocationAdvice(st, goalReturns()).mix.map((m) => [m.name, m.pct]));
      save('goals', 0);
      return refreshGoalResult(state.data.goals.indexOf(g));
    }
    if (el.id === 'history-more') {
      state.historyAll = !state.historyAll;
      return renderHistory();
    }
    if (el.id === 'history-add-toggle') {
      const form = $('#history-form');
      form.hidden = !form.hidden;
      el.setAttribute('aria-expanded', String(!form.hidden));
      if (!form.hidden) $('#history-total').focus();
      return;
    }
    if (el.id === 'mc-reset') {
      const method = mcParams().method;
      state.mc = { ...defaultMonteCarlo(state.data.targets), method };
      renderMonteCarloParams();
      return renderMonteCarlo();
    }
    if (el.id === 'mc-rerun') {
      state.mcSeed = Math.floor(Math.random() * 1e9);
      return renderMonteCarlo();
    }
    if (el.id === 'pf-reset') {
      state.filters = { search: '', scope: '', envelope: '', assetClass: '', pocket: '', goal: '' };
      return renderPositions();
    }
    if (el.id === 'add-position') return addPosition();
    if (el.id === 'add-movement') {
      showTab('mouvements');
      return perf.openMovement({ envelope: state.filters.envelope });
    }
    if (el.dataset.posMoveEnv !== undefined) {
      showTab('mouvements');
      return perf.openMovement({ envelope: el.dataset.posMoveEnv });
    }
    if (el.dataset.posMove !== undefined) {
      closePosDrawer();
      showTab('mouvements');
      return perf.openMovement({ index: Number(el.dataset.posMove) });
    }
    if (el.id === 'align-qty') {
      perf.alignQuantities();
      return renderPositions();
    }
    if (el.dataset.groupToggle) {
      const id = el.dataset.groupToggle;
      if (posView.collapsed.has(id)) posView.collapsed.delete(id);
      else posView.collapsed.add(id);
      savePosView();
      return renderPositions();
    }
    if (el.dataset.pendingClear !== undefined) {
      const p = state.data.positions[el.dataset.pendingClear];
      if (!p || !(await askConfirm({ title: `Vider « ${p.label} » ?`, message: `${euro(positionValue(p), 2)} en attente. La ligne disparaît du patrimoine.`, confirmLabel: 'Vider', danger: true }))) return;
      closePosDrawer();
      state.data.positions.splice(el.dataset.pendingClear, 1);
      save('positions', 0);
      return renderAll();
    }
    if (el.hasAttribute('data-pending-open')) {
      const i = state.data.positions.findIndex((p) => p.pending && isCash(p));
      if (i < 0) return;
      showTab('positions');
      return openPosDrawer(i);
    }
    if (el.dataset.delPos !== undefined) {
      const p = state.data.positions[el.dataset.delPos];
      if (!(await confirmDelete(`la position « ${p.label} »`))) return;
      closePosDrawer();
      state.data.positions.splice(el.dataset.delPos, 1);
      save('positions', 0);
      return renderAll();
    }
    if (el.dataset.goalDel !== undefined) {
      const g = state.data.goals[el.dataset.goalDel];
      const linked = state.data.positions.filter((p) => p.goal === g.key);
      const n = linked.length;
      if (!(await confirmDelete(`l’objectif « ${g.name} »`, n ? `${n} position${n > 1 ? 's' : ''} rattachée${n > 1 ? 's' : ''} : ${n > 1 ? 'elles restent' : 'elle reste'} dans le patrimoine, sans objectif.` : ''))) return;
      state.data.goals.splice(el.dataset.goalDel, 1);
      for (const p of linked) p.goal = null;
      if (state.filters.goal === g.key) state.filters.goal = '';
      save('goals', 0);
      if (n) save('positions', 0);
      return renderAll();
    }
    if (el.dataset.delHistory) {
      if (!(await confirmDelete(`le relevé ${monthLabel(el.dataset.delHistory)}`))) return;
      state.data.history = state.data.history.filter((h) => h.month !== el.dataset.delHistory);
      save('history', 0);
      return renderAll();
    }
    if (el.dataset.delTarget) {
      closePosDrawer();
      const [kind, name] = el.dataset.delTarget.split('|');
      state.data.targets = state.data.targets.filter((t) => !(t.kind === kind && t.name === name));
      save('targets', 0);
      return renderAll();
    }
    if (el.dataset.todoDel !== undefined) {
      state.data.todos.splice(el.dataset.todoDel, 1);
      save('todos', 0);
      return renderAll();
    }
    if (el.dataset.todoMove) {
      const [i, dir] = el.dataset.todoMove.split('|').map(Number);
      const j = moveTodo(state.data.todos, i, dir);
      if (j === i) return;
      save('todos', 300);
      renderTodos();
      return $(`[data-todo-move="${j}|${dir}"]`)?.focus();
    }
    if (el.dataset.todoPrompt !== undefined) {
      const t = state.data.todos[el.dataset.todoPrompt];
      if (!t) return;
      navigator.clipboard.writeText(taxPrompt(t.due, document.documentElement.lang))
        .then(() => todoMsg(tr('Prompt copied: paste it into your AI assistant with every IFU attached.', 'Consigne copiée : collez-la dans votre assistant IA avec tous les IFU en pièces jointes.')))
        .catch(() => todoMsg(tr('Copy failed.', 'Copie impossible.')));
      return;
    }
    if (el.id === 'todo-tax') {
      if (hasTaxReminder(state.data.todos)) return;
      state.data.todos.unshift(taxReminderTodo(isoDay(), document.documentElement.lang));
      save('todos', 0);
      return renderAll();
    }
    if (el.id === 'todo-clear') {
      const done = state.data.todos.filter((t) => t.done).length;
      if (!done || !(await confirmDelete(`${done} tâche${done > 1 ? 's' : ''} terminée${done > 1 ? 's' : ''}`))) return;
      state.data.todos = state.data.todos.filter((t) => !t.done);
      save('todos', 0);
      return renderAll();
    }
    if (el.id === 'add-note') {
      state.data.notes.unshift({ title: '', body: '' });
      renderConseils();
      $('[data-note="0"][data-field="title"]')?.focus();
      return;
    }
    if (el.dataset.noteDel !== undefined) {
      state.data.notes.splice(el.dataset.noteDel, 1);
      save('notes', 0);
      return renderConseils();
    }
    if (el.id === 'add-step') {
      const steps = state.data.settings.projection.contributions;
      const last = steps.at(-1);
      if (last && !last.until) last.until = addMonths(TODAY, 12);
      steps.push({ until: null, monthly: last?.monthly ?? 0 });
      save('settings', 0);
      return renderProjection();
    }
    if (el.dataset.stepDel !== undefined) {
      state.data.settings.projection.contributions.splice(el.dataset.stepDel, 1);
      save('settings', 0);
      return renderProjection();
    }
    if (el.id === 'run-lens') return runLens(true);
    if (el.id === 'today-chip') return openTodayDrawer();
    if (el.id === 'alloc-test-backtest') {
      backtestUi.useTarget();
      return showTab('backtest');
    }
    if (el.id === 'history-import-btn' || el.id === 'footer-import-history') {
      return historyImportUi.open();
    }
    if (el.dataset.profSwitch) {
      return loadPerson(el.dataset.profSwitch).catch(showError);
    }
    if (el.dataset.profDefault) {
      try {
        const r = await api('/api/patrimoine/people', { op: 'set-default', id: el.dataset.profDefault });
        state.people = r.people;
        state.defaultPerson = r.defaultPerson;
        renderPersonSwitch();
        renderProfilesCard();
        setSaveState(t('saved'), 'ok');
      } catch (err) {
        showError(err);
      }
      return;
    }
    if (el.dataset.profRename) {
      const id = el.dataset.profRename;
      const cur = el.dataset.profName || '';
      const next = window.prompt(t('profileRenamePrompt'), cur);
      if (!next || !next.trim() || next.trim() === cur) return;
      try {
        const r = await api('/api/patrimoine/people', { op: 'rename', id, name: next.trim() });
        state.people = r.people;
        state.defaultPerson = r.defaultPerson;
        renderPersonSwitch();
        renderProfilesCard();
        setSaveState(t('saved'), 'ok');
      } catch (err) {
        showError(err);
      }
      return;
    }
    if (el.dataset.profDelete) {
      const id = el.dataset.profDelete;
      const name = el.dataset.profName || id;
      if (!(await askConfirm({
        title: t('profileDelete'),
        message: t('profileDeleteConfirm', { name }),
        confirmLabel: t('delete'),
        danger: true,
      }))) return;
      try {
        const r = await api('/api/patrimoine/people', { op: 'delete', id });
        state.people = r.people;
        state.defaultPerson = r.defaultPerson;
        if (!state.people.length) {
          renderPersonSwitch();
          showOnboarding();
        } else if (state.person === id) {
          await loadPerson(state.defaultPerson || state.people[0].id);
        } else {
          renderPersonSwitch();
          renderProfilesCard();
        }
      } catch (err) {
        showError(err);
      }
      return;
    }
    if (el.id === 'widget-create-key') {
      state.widgetBusy = true;
      state.widgetMsg = '';
      renderWidgetCard();
      try {
        const r = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/widget`, { op: 'create' });
        state.widget = { linked: r.linked, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt };
        state.widgetKey = r.key;
        state.widgetMsg = '';
      } catch (err) {
        state.widgetMsg = err.message;
      } finally {
        state.widgetBusy = false;
        renderWidgetCard();
      }
      return;
    }
    if (el.id === 'widget-revoke-key') {
      if (!(await askConfirm({
        title: t('widgetRevokeBtn'),
        message: tr('Revoking this key stops the home-screen widget from updating until you link it again.', 'Révoquer cette clé coupe la mise à jour du widget jusqu’à une nouvelle liaison.'),
        confirmLabel: t('widgetRevokeBtn'),
        danger: true,
      }))) return;
      state.widgetBusy = true;
      renderWidgetCard();
      try {
        state.widget = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/widget`, { op: 'revoke' });
        state.widgetKey = null;
        state.widgetMsg = tr('Widget unlinked.', 'Widget délié.');
      } catch (err) {
        state.widgetMsg = err.message;
      } finally {
        state.widgetBusy = false;
        renderWidgetCard();
      }
      return;
    }
    if (el.id === 'widget-copy-link' && state.widgetKey) {
      try {
        await navigator.clipboard.writeText(widgetPairingUrl(state.widgetKey));
        el.textContent = t('copied');
        setTimeout(() => { el.textContent = t('widgetCopyLink'); }, 1500);
      } catch {}
      return;
    }
    if (el.hasAttribute('data-lens-search-toggle') && el.closest('#lens-donuts') && state.lens?.result) {
      const wrap = $('#site-lens-search-wrap');
      const input = $('#site-lens-filter-query');
      const wasOpen = state.lensSearchOpen || !!(state.lensFilter.query || '');
      state.lensSearchOpen = !wasOpen;
      if (wrap) wrap.hidden = !state.lensSearchOpen;
      el.setAttribute('aria-expanded', String(state.lensSearchOpen));
      if (state.lensSearchOpen) {
        input?.focus();
      } else if (state.lensFilter.query) {
        state.lensFilter.query = '';
        if (input) input.value = '';
        refreshLensCompany();
      }
      return;
    }
    if (el.hasAttribute('data-lens-search-clear') && el.closest('#lens-donuts') && state.lens?.result) {
      const input = $('#site-lens-filter-query');
      state.lensFilter.query = '';
      if (input) input.value = '';
      refreshLensCompany();
      input?.focus();
      return;
    }
    if (el.dataset.lensGeo && el.closest('#lens-donuts') && state.lens?.result) {
      const next = el.dataset.lensGeo === 'zone' ? 'zone' : 'country';
      if (state.lensGeo === next) return;
      state.lensGeo = next;
      try { localStorage.setItem('patrimoine-lens-geo', next); } catch {}
      return renderLens(state.lens.result);
    }
    if (el.dataset.lensMore && el.closest('#lens-donuts') && state.lens?.result) {
      const dim = el.dataset.lensMore;
      const level = Number(el.dataset.lensLevel) || 0;
      const fewer = level < (Number(state.lensOpen[dim]) || 0);
      state.lensOpen[dim] = level;
      renderLens(state.lens.result);
      if (fewer) revealLensCard(dim);
      return;
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target.id === 'onboarding-protect') {
      const on = e.target.checked;
      const fields = $('#onboarding-auth-fields');
      if (fields) fields.hidden = !on;
      if ($('#onboarding-pw')) $('#onboarding-pw').required = on;
      if ($('#onboarding-pw-confirm')) $('#onboarding-pw-confirm').required = on;
      if (on) $('#onboarding-pw')?.focus();
    }
  });

  document.addEventListener('submit', async (e) => {
    if (e.target.id === 'onboarding-create-form') {
      e.preventDefault();
      const name = $('#onboarding-name').value.trim();
      if (!name) return;
      const protect = Boolean($('#onboarding-protect')?.checked);
      const pw = $('#onboarding-pw')?.value || '';
      const pwConfirm = $('#onboarding-pw-confirm')?.value || '';
      if (protect) {
        if (pw.length < 8) {
          $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(tr('Password must be at least 8 characters.', 'Le mot de passe doit contenir au moins 8 caractères.'))}</div>`;
          return;
        }
        if (pw !== pwConfirm) {
          $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(tr('Passwords do not match.', 'Les mots de passe ne correspondent pas.'))}</div>`;
          return;
        }
      }
      try {
        if (protect) {
          await api('/api/auth/password', { newPassword: pw });
          await authUi.refresh();
        }
        const r = await api('/api/patrimoine/people', { op: 'create', name });
        state.people = r.people;
        state.defaultPerson = r.defaultPerson;
        e.target.reset();
        if ($('#onboarding-auth-fields')) $('#onboarding-auth-fields').hidden = true;
        await loadPerson(r.person.id);
      } catch (err) {
        $('#onboarding-alert').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
      }
      return;
    }
    if (e.target.id === 'profile-create-form') {
      e.preventDefault();
      const input = $('#profile-new-name');
      const name = input?.value.trim();
      if (!name) return;
      try {
        const r = await api('/api/patrimoine/people', { op: 'create', name });
        state.people = r.people;
        state.defaultPerson = r.defaultPerson;
        input.value = '';
        renderPersonSwitch();
        renderProfilesCard();
        setSaveState(t('saved'), 'ok');
      } catch (err) {
        showError(err);
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.target.dataset?.lensFilter !== 'query' || !e.target.closest?.('#lens-donuts') || !state.lens?.result) return;
    if (state.lensFilter.query) {
      state.lensFilter.query = '';
      e.target.value = '';
      refreshLensCompany();
    } else {
      state.lensSearchOpen = false;
      const wrap = $('#site-lens-search-wrap');
      const btn = $('#lens-donuts [data-lens-search-toggle]');
      if (wrap) wrap.hidden = true;
      if (btn) {
        btn.setAttribute('aria-expanded', 'false');
        btn.focus();
      }
    }
  });

  document.querySelector('#todo-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#todo-text').value.trim();
    if (!text) return;
    const due = $('#todo-due').value || null;
    const repeat = $('#todo-repeat').checked ? 'yearly' : null;
    if (repeat && !due) {
      $('#todo-due').setCustomValidity(tr('A yearly task needs a due date.', 'Une tâche annuelle a besoin d’une échéance.'));
      $('#todo-due').reportValidity();
      return $('#todo-due').addEventListener('input', () => $('#todo-due').setCustomValidity(''), { once: true });
    }
    state.data.todos.unshift({ text, amount: numOrNull($('#todo-amount').value), due, repeat, done: false, createdAt: new Date().toISOString() });
    e.target.reset();
    save('todos', 0);
    renderAll();
    $('#todo-text').focus();
  });

  document.querySelector('#goal-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#goal-name').value.trim();
    const target = numOrNull($('#goal-target').value);
    const due = $('#goal-due').value || null;
    if (!name || !target || (due && !isMonth(due))) return;
    state.data.goals ||= [];
    const picked = newGoalPicked();
    const key = newGoalKey();
    const initial = (numOrNull($('#goal-initial').value) ?? 0) + picked.reduce((s, p) => s + positionValue(p), 0);
    state.data.goals.push({
      key, name, target, due, start: TODAY,
      initial: Math.round(initial * 100) / 100, monthly: numOrNull($('#goal-monthly').value) ?? 0, comment: null,
    });
    for (const p of picked) linkToGoal(p, key);
    e.target.reset();
    $('#goal-pick').open = false;
    save('goals', 0);
    if (picked.length) save('positions', 0);
    renderAll();
  });

  document.querySelector('#history-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const month = $('#history-month').value;
    const total = numOrNull($('#history-total').value);
    if (!isMonth(month) || total === null) return;
    state.data.history = state.data.history.filter((h) => h.month !== month);
    state.data.history.push({ month, total, invested: null, note: $('#history-note').value.trim() || null });
    e.target.reset();
    $('#history-month').value = TODAY;
    save('history', 0);
    renderAll();
  });

  document.querySelector('#pocket-add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#pocket-add').value.trim();
    if (!name || state.data.targets.some((x) => x.kind === 'pocket' && x.name === name)) return;
    state.data.targets.push({ kind: 'pocket', name, pct: 0 });
    e.target.reset();
    save('targets', 0);
    renderAllocation();
  });

  document.addEventListener('focusout', (e) => {
    if (!e.target.matches?.('[data-note]')) return;
    const card = e.target.closest('.note');
    setTimeout(() => {
      if (card.contains(document.activeElement)) return;
      const before = state.data.notes.length;
      state.data.notes = state.data.notes.filter((n) => n.title?.trim() || n.body?.trim());
      if (state.data.notes.length !== before) renderConseils();
    });
  });
}
