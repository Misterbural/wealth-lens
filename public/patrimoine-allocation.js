// Wealth Lens desktop UI — Allocation vs target by class / sleeve / bond sleeve, and next-contribution split.
import { ASSET_CLASSES, BOND_SLEEVES, allocation, contributionBySupport, contributionPlan, isLongTerm, nextContribution } from '/patrimoine-model.js';
import { classLogo, logoHtml, pocketLogo } from '/brand-logos.js';
import { allocDonutHtml, drawAllocDonut } from '/lens-donut.js';
import { labelBondSleeve, labelClass, locale, t, tr } from '/i18n-client.js';
import { $, esc, euro, pct, signedEuro, state } from '/patrimoine-core.js';
import { CLASS_COLOR, destroy } from '/patrimoine-charts.js';
import { planTagText } from '/target-plan-ui.js';
import { renderPlanCard } from '/patrimoine-target-plan.js';

// ------------------------------------------------------------------ allocation

const NEAR_PTS = 1;
const ALLOC_HEAD = { class: () => tr('Class', 'Classe'), pocket: () => tr('Sleeve', 'Poche'), bond: () => tr('Duration', 'Durée') };
const ALLOC_SUB = { class: () => tr('Asset class · long-term portfolio', 'Classe d’actifs · portefeuille long terme'), pocket: () => tr('Equity sleeve', 'Poche actions'), bond: () => tr('Bond sleeve', 'Poche obligations') };
const allocLogo = (kind, name) => (kind === 'class' ? classLogo(name) : kind === 'bond' ? classLogo(name === 'Fonds euros' ? name : 'Obligations') : pocketLogo(name));
const allocDisplayName = (kind, name) => (kind === 'class' ? labelClass(name) : kind === 'bond' ? labelBondSleeve(name) : name);
const hasBonds = () => state.data.targets.some((x) => (x.kind === 'class' && x.name === 'Obligations' && Number(x.pct) > 0) || x.kind === 'bond') || allocation(state.data.positions, [], 'bond').base > 0;

/** Prochain changement programmé de la ligne (Cible dans le temps) : « → 10 % · sept. 2034 ». */
const planTag = (kind, name) => {
  const txt = planTagText(state.data.targetPlan, state.data.settings, kind, name);
  return txt ? `<small class="plan-tag" title="${esc(tr('Planned target change (Targets over time below)', 'Changement de cible programmé (Cible dans le temps, plus bas)'))}">${esc(txt)}</small>` : '';
};

/** Écart en points, même signe que l'écart en euros (actuel − cible), comme sur mobile. */
const signedPts = (v) => {
  const n = Math.abs(v).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${Math.abs(v) < 0.05 ? '' : v > 0 ? '+' : '−'}${n} pt`;
};

function allocRows(kind) {
  const a = allocation(state.data.positions, state.data.targets, kind);
  const id = `site-alloc-${kind}`;
  const colorOf = (r, i) => (kind === 'class' ? CLASS_COLOR[r.name] || `--series-${(i % 12) + 1}` : `--series-${(i % 12) + 1}`);
  const max = Math.max(100, ...a.rows.map((r) => Math.max(r.pct, r.targetPct ?? 0)));
  const scale = (v) => `${Math.min(100, (v / max) * 100)}%`;
  const headHtml = `<div class="alloc-row head"><span>${esc(ALLOC_HEAD[kind]())}</span><span class="opt-col">${esc(tr('Actual / target', 'Actuel / cible'))}</span><span class="alloc-num">${esc(tr('Actual', 'Actuel'))}</span><span class="alloc-num">${esc(tr('Target', 'Cible'))}</span><span class="alloc-num opt-col" title="${esc(tr('Actual minus target: negative = to top up', 'Actuel moins cible : négatif = à renforcer'))}">${esc(tr('Gap', 'Écart'))}</span><span class="opt-col" title="${esc(tr('Visual alert when weight leaves this band', 'Alerte visuelle hors de cette fourchette'))}">${esc(tr('Alert band', 'Alerte si hors de'))}</span><span></span></div>`;
  const rows = a.rows.map((r, i) => {
    const near = r.targetPct !== null && Math.abs(r.gapPts) < NEAR_PTS;
    const over = !near && r.targetPct !== null && r.pct > r.targetPct;
    const breach = a.base > 0 && ((r.max !== null && r.pct > r.max) || (r.min !== null && r.pct < r.min));
    const band = r.min !== null || r.max !== null ? `<div class="band" style="left:${scale(r.min ?? 0)};width:calc(${scale(r.max ?? max)} - ${scale(r.min ?? 0)})"></div>` : '';
    const open = state.allocOpen?.kind === kind && state.allocOpen?.name === r.name;
    const disp = allocDisplayName(kind, r.name);
    const tgtText = r.targetPct === null ? tr('Off-target', 'Hors cible') : `${tr('target', 'cible')} ${pct(r.targetPct, r.targetPct % 1 ? 1 : 0)}`;
    const logo = logoHtml(allocLogo(kind, r.name), disp);
    return {
      label: disp,
      pct: r.pct,
      amount: r.current,
      color: colorOf(r, i),
      badge: logo,
      targetText: tgtText,
      renderRow: ({ sliceAttr, dot }) => `<div class="alloc-row alloc-click ${breach ? 'breach' : ''}${open ? ' open' : ''}"${sliceAttr} data-alloc-open="${kind}|${esc(r.name)}" tabindex="0" role="button" aria-label="${esc(tr('Edit target', 'Modifier la cible'))} ${esc(disp)}">
        <div class="alloc-name"><span class="dot" style="background:${dot}" aria-hidden="true"></span>${logo}<span class="alloc-label">${esc(disp)}${breach ? `<span class="badge-breach">${r.max !== null && r.pct > r.max ? `&gt; ${pct(r.max, 0)}` : `&lt; ${pct(r.min, 0)}`}</span>` : ''}${r.comment ? `<small title="${esc(r.comment)}">${esc(r.comment)}</small>` : ''}</span></div>
        <div class="alloc-bar" title="${esc(tr('Actual', 'Actuel'))} ${pct(r.pct)}${r.targetPct !== null ? ` · ${tr('target', 'cible')} ${pct(r.targetPct)}` : ''}${r.min !== null || r.max !== null ? ` · ${tr('band', 'fourchette')} ${r.min ?? 0}–${r.max ?? 100}%` : ''}">${band}<div class="now ${breach ? 'breach' : near ? 'ok' : over ? 'over' : ''}" style="width:${scale(r.pct)}"></div>${r.targetPct !== null ? `<div class="tgt" style="left:${scale(r.targetPct)}"></div>` : ''}</div>
        <div class="alloc-num ${near && !breach ? 'pos' : ''}">${pct(r.pct)}<small>${euro(r.current)}</small></div>
        <div class="alloc-num alloc-target">${r.targetPct === null ? '<span class="muted">—</span>' : pct(r.targetPct, r.targetPct % 1 ? 1 : 0)}${planTag(kind, r.name)}</div>
        <div class="alloc-num opt-col ${r.gap === null ? '' : near ? 'gap-ok' : r.gap >= 0 ? 'gap-under' : 'gap-over'}">${r.gap === null ? '—' : `${near ? '✓ ' : ''}${signedEuro(-r.gap)}`}<small>${r.gapPts === null ? '' : signedPts(-r.gapPts)}</small></div>
        <div class="opt-col bounds-ro">${r.min !== null || r.max !== null ? `${r.min ?? 0} – ${r.max ?? 100}%` : '<span class="muted">—</span>'}</div>
        <span class="row-chev" aria-hidden="true">›</span>
      </div>`,
    };
  });
  return { html: allocDonutHtml({ id, ariaLabel: `${ALLOC_SUB[kind]()}: ${t('repartition')}`, rows, fmt: { euro, pct }, layout: 'split', headHtml, listClass: 'alloc-list' }), a, id };
}

function renderAllocation() {
  const bonds = hasBonds();
  $('#bond-card').hidden = !bonds;
  for (const kind of ['class', 'pocket', 'bond']) {
    destroy(`alloc-${kind}`);
    if (kind === 'bond' && !bonds) continue;
    const { html, a, id } = allocRows(kind);
    $(`#alloc-${kind}`).innerHTML = html;
    const chart = drawAllocDonut(id);
    if (chart) state.charts[`alloc-${kind}`] = chart;
    const sumEl = $(`#${kind}-sum`);
    const ok = Math.abs(a.targetSum - 100) < 0.01;
    sumEl.className = `target-sum ${ok ? 'ok' : 'warn'}`;
    sumEl.textContent = ok
      ? `${tr('Target', 'Cible')}: 100% · ${tr('base', 'base')} ${euro(a.base)}`
      : `${tr('Target', 'Cible')}: ${pct(a.targetSum)} (${tr('adjust to 100%', 'à ramener à 100 %')})`;
  }
  const used = new Set(state.data.targets.filter((x) => x.kind === 'class').map((x) => x.name));
  $('#class-add').innerHTML = `<option value="">${esc(tr('+ Add asset class to target…', '+ Ajouter une classe à la cible…'))}</option>${ASSET_CLASSES.filter((c) => !used.has(c)).map((c) => `<option value="${esc(c)}">${esc(labelClass(c))}</option>`).join('')}`;
  const usedBond = new Set(state.data.targets.filter((x) => x.kind === 'bond').map((x) => x.name));
  const freeBond = BOND_SLEEVES.filter((c) => !usedBond.has(c));
  $('#bond-add').hidden = !freeBond.length;
  $('#bond-add').innerHTML = `<option value="">${esc(tr('+ Add to target…', '+ Ajouter à la cible…'))}</option>${freeBond.map((c) => `<option value="${esc(c)}">${esc(labelBondSleeve(c))}</option>`).join('')}`;
  renderPlanCard();
  renderContribution();
}

function contribSettings() {
  const st = state.data.settings;
  st.contribution = { envelope: '', mode: 'split', ...(st.contribution || {}) };
  return st.contribution;
}

function renderContribution() {
  const c = contribSettings();
  const level = document.querySelector('input[name="contrib-level"]:checked').value;
  const amountEl = $('#contrib-amount');
  if (document.activeElement !== amountEl) amountEl.value = nextContribution(state.data.settings) || 1500;
  const amount = Number(amountEl.value);
  const envelopes = [...new Set(state.data.positions.filter((p) => isLongTerm(p) && p.envelope).map((p) => p.envelope))].sort((a, b) => a.localeCompare(b, 'fr'));
  if (c.envelope && !envelopes.includes(c.envelope)) envelopes.push(c.envelope);
  $('#contrib-envelope').innerHTML = `<option value="">${tr('All', 'Toutes')}</option>${envelopes.map((e) => `<option${e === c.envelope ? ' selected' : ''}>${esc(e)}</option>`).join('')}`;
  for (const r of document.querySelectorAll('input[name="contrib-mode"]')) r.checked = r.value === (c.mode === 'single' ? 'single' : 'split');
  const opts = { amount, level, envelope: c.envelope, mode: c.mode };
  const split = level === 'support' ? contributionBySupport(state.data.positions, state.data.targets, opts) : contributionPlan(state.data.positions, state.data.targets, opts);
  $('#contrib-result').innerHTML = split.length
    ? split
        .map((s) => `<li class="order"><span class="order-badge buy">${tr('Buy', 'Acheter')}</span><span class="order-main"><span class="order-label">${esc(s.name)}${s.assetClass && s.assetClass !== s.name ? ` <span class="tag">${esc(labelClass(s.assetClass))}</span>` : ''}</span><span class="order-sub">${s.lines.length ? `${esc(s.lines.join(', '))}${c.envelope ? ` · ${esc(c.envelope)}` : ''} · ` : ''}${pct((s.amount / amount) * 100)} ${tr('of the contribution', 'du versement')}</span></span><span></span><span class="order-amount buy">${euro(s.amount)}</span></li>`)
        .join('')
    : `<li class="order-empty muted">${c.envelope ? esc(tr(`No target line in “${c.envelope}”.`, `Aucune ligne de la cible dans « ${c.envelope} ».`)) : esc(tr('Enter an amount and a target.', 'Saisissez un montant et une cible.'))}</li>`;
}

export {
  ALLOC_SUB, NEAR_PTS, allocDisplayName, allocLogo, contribSettings, renderAllocation, renderContribution,
};
