// Wealth Lens desktop UI — Equity look-through (real portfolio composition).
import { equityLines, positionValue, targetEquityLines } from '/patrimoine-model.js';
import { buildModel, exposure, shifts } from '/target.js';
import { drawLensDonuts, lensDonutsHtml, updateLensCompanyCard } from '/lens-donut.js';
import { labelCountry, labelSector, locale, tr } from '/i18n-client.js';
import { $, api, esc, euro, pct, state } from '/patrimoine-core.js';

// ------------------------------------------------------------------ equity look-through

function renderAnalyse() {
  const { lines, unmapped } = equityLines(state.data.positions);
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const label = (k) => state.catalog.find((c) => c.key === k)?.label || k;
  const total = lines.reduce((s, l) => s + l.value, 0);
  const hasTarget = target.lines.length > 0;
  const tgtOf = new Map(target.lines.map((l) => [l.key, l.value]));
  const curOf = new Map(lines.map((l) => [l.key, l.value]));
  const keys = [...new Set([...lines.map((l) => l.key), ...target.lines.map((l) => l.key)])];
  const contributors = (k) => state.data.positions.filter((p) => p.assetClass === 'Actions' && p.indexKey === k && (positionValue(p) > 0 || tgtOf.has(k)));
  const targetPockets = (k) => state.data.targets.filter((x) => x.kind === 'pocket' && Number(x.pct) > 0 && x.indexKey === k);
  const head = `<th>${esc(tr('Tracked index', 'Indice répliqué'))}</th><th>${esc(tr('Holdings', 'Lignes'))}</th><th class="num">${esc(tr('Exposure', 'Exposition'))}</th><th class="num">${esc(tr('Weight', 'Part'))}</th>${hasTarget ? `<th class="num">${esc(tr('Target exposure', 'Exposition cible'))}</th><th class="num">${esc(tr('Target weight', 'Part cible'))}</th>` : ''}`;
  $('#equity-lines').innerHTML = `<thead><tr>${head}</tr></thead><tbody>${
    keys
      .sort((a, b) => (curOf.get(b) || 0) - (curOf.get(a) || 0) || (tgtOf.get(b) || 0) - (tgtOf.get(a) || 0))
      .map((k) => {
        const cur = curOf.get(k) || 0;
        const tgt = tgtOf.get(k) || 0;
        const heldWho = contributors(k).map((p) => `${esc(p.label)} <span class="tag">${esc(p.envelope || '')}${Number(p.leverage) > 1 ? ` · ×${p.leverage}` : ''}</span>`);
        const who = (heldWho.length ? heldWho : targetPockets(k).map((x) => `${esc(x.name)} <span class="tag">${esc(tr('target', 'cible'))}${Number(x.leverage) > 1 ? ` · ×${x.leverage}` : ''}</span>`)).join('<br>');
        const cells = hasTarget ? `<td class="num">${euro(tgt)}</td><td class="num">${pct((tgt / target.exposure) * 100)}</td>` : '';
        return `<tr><td>${esc(label(k))}</td><td class="label">${who}</td><td class="num">${cur ? euro(cur) : '—'}</td><td class="num">${pct(total ? (cur / total) * 100 : 0)}</td>${cells}</tr>`;
      })
      .join('') || `<tr><td colspan="${hasTarget ? 6 : 4}" class="muted">${esc(tr('No equity holdings mapped to an index yet (set the Index column in Positions).', 'Aucune ligne actions reliée à un indice (colonne Indice des positions).'))}</td></tr>`
  }</tbody>`;
  const missing = state.data.positions.filter((p) => p.assetClass === 'Actions' && !p.indexKey && positionValue(p) > 0);
  const alerts = [];
  if (unmapped) alerts.push(`${euro(unmapped)} ${esc(tr('of equities without a mapped index, excluded from look-through:', 'd’actions sans indice, exclus de l’analyse :'))} ${missing.map((p) => esc(p.label)).join(', ')}.`);
  if (target.unmapped.length) alerts.push(`${esc(tr('Target sleeve(s) without an index:', 'Poche(s) cible sans indice :'))} ${target.unmapped.map(esc).join(', ')}.`);
  $('#equity-alert').innerHTML = alerts.map((a) => `<div class="alert">${a}</div>`).join('');
  $('#run-lens').disabled = !lines.length || !!state.lensRunning;
  const sig = lensSignature(lines, target);
  if (state.lens?.sig === sig) return state.lens.result ? renderLens(state.lens.result) : undefined;
  $('#lens-results').hidden = true;
  if (lines.length && !state.lensRunning) runLens(false);
}

const lensSignature = (lines, target) => JSON.stringify([state.person, lines.map((l) => [l.key, Math.round(l.value / 50)]).sort(), target.lines.map((l) => l.key).sort()]);

const lensBasis = () => document.querySelector('input[name="lens-basis"]:checked')?.value || 'exposure';

function rescale(exp, factor) {
  const by = Object.fromEntries(Object.entries(exp.by).map(([dim, rows]) => [dim, rows.map((g) => ({ ...g, pct: g.pct * factor }))]));
  return { ...exp, by };
}

function lensExposureData(r) {
  const model = buildModel(r);
  const byKey = new Map(model.lines.map((l) => [l.key, l.label]));
  const amounts = (lines) => Object.fromEntries(lines.filter((l) => byKey.has(l.key)).map((l) => [byKey.get(l.key), l.value]));
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const withTarget = target.lines.some((l) => byKey.has(l.key));
  const capital = target.capital || r.total;
  const curRaw = exposure(model, amounts(equityLines(state.data.positions).lines));
  const tgtRaw = exposure(model, amounts(target.lines));
  const ratio = { cur: curRaw.total / capital, tgt: tgtRaw.total / capital };
  const onCapital = lensBasis() === 'capital';
  return {
    cur: onCapital ? rescale(curRaw, ratio.cur) : curRaw,
    tgt: onCapital ? rescale(tgtRaw, ratio.tgt) : tgtRaw,
    ratio,
    withTarget,
  };
}

function refreshLensCompany() {
  if (!state.lens?.result) return;
  const { cur, tgt, withTarget } = lensExposureData(state.lens.result);
  const chart = updateLensCompanyCard({
    cur, tgt, withTarget, expanded: state.lensOpen, filter: state.lensFilter,
    fmt: { euro, pct }, logos: state.lens.logos, prefix: 'site-lens',
  });
  state.lensCharts = (state.lensCharts || []).filter((c) => c?.canvas?.isConnected);
  if (chart) state.lensCharts.push(chart);
}

function renderLens(r) {
  $('#lens-results').hidden = false;
  const { cur, tgt, ratio, withTarget } = lensExposureData(r);
  const top10 = (e) => e.by.company.slice(0, 10).reduce((s, x) => s + x.pct, 0);
  const first = (e, dim) => e.by[dim].find((g) => g.label !== 'Non renseigné');
  const sub = (txt) => (withTarget ? `${tr('Target', 'Cible')}: ${txt}` : '');
  const fc = first(cur, 'country');
  const fs = first(cur, 'sector');
  const tc = first(tgt, 'country');
  const ts = first(tgt, 'sector');
  const kpis = [
    [tr('Exposure / capital', 'Exposition / capital'), pct(ratio.cur * 100, 0), sub(`${pct(ratio.tgt * 100, 0)}${ratio.tgt > 1.005 ? ` (${tr('levered', 'levier')})` : ''}`)],
    [tr('Top 10 companies', '10 premières sociétés'), pct(top10(cur)), sub(pct(top10(tgt)))],
    [tr('Top country', '1er pays'), fc ? labelCountry(fc.label) : '—', `${fc ? pct(fc.pct) : ''}${withTarget && tc ? ` · ${tr('target', 'cible')} ${tc.label === fc?.label ? '' : `${labelCountry(tc.label)} `}${pct(tc.pct)}` : ''}`],
    [tr('Top sector', '1er secteur'), fs ? labelSector(fs.label) : '—', `${fs ? pct(fs.pct) : ''}${withTarget && ts ? ` · ${tr('target', 'cible')} ${ts.label === fs?.label ? '' : `${labelSector(ts.label)} `}${pct(ts.pct)}` : ''}`],
  ];
  $('#lens-kpis').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${esc(l)}</div><div class="value">${esc(v)}</div><div class="sub" title="${esc(s)}">${esc(s)}</div></div>`).join('');
  for (const c of state.lensCharts || []) c.destroy();
  $('#lens-donuts').innerHTML = lensDonutsHtml({ cur, tgt, withTarget, expanded: state.lensOpen, filter: state.lensFilter, searchOpen: state.lensSearchOpen, geoMode: state.lensGeo, fmt: { euro, pct }, logos: state.lens?.logos, prefix: 'site-lens' });
  state.lensCharts = drawLensDonuts();
  $('#lens-hint').textContent = tr(
    `Hover a slice or row to inspect its weight${withTarget ? ', alongside its target allocation weight' : ''}.`,
    `Survolez une tranche ou une ligne : sa part s’affiche au centre${withTarget ? ', avec sa part cible' : ''}.`,
  );
  $('#lens-basis').hidden = !withTarget;
  renderEvolutions(cur, tgt, ratio, withTarget);
}

function renderEvolutions(cur, tgt, ratio, withTarget) {
  const box = $('#lens-evolutions');
  box.hidden = !withTarget;
  if (!withTarget) return;
  const groups = [
    [tr('Countries', 'Pays'), 'country', 5, labelCountry],
    [tr('Sectors', 'Secteurs'), 'sector', 5, labelSector],
    [tr('Companies', 'Sociétés'), 'company', 5, (s) => s],
    [tr('Regions & markets', 'Régions et marchés'), 'region', 3, (s) => s],
  ];
  const item = (x, fmtLbl) => {
    const cls = x.diff > 0 ? 'up' : 'down';
    const lbl = fmtLbl(x.label);
    return `<li><span class="lbl" title="${esc(lbl)}">${esc(lbl)}</span><span class="from-to">${pct(x.before)} → ${pct(x.after)}</span><span class="diff ${cls}">${x.diff > 0 ? '+' : '−'}${Math.abs(x.diff).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} pt</span></li>`;
  };
  const market = shifts(cur, tgt, 'market', 2).filter((x) => x.label !== 'Non renseigné');
  const all = [];
  const html = groups
    .map(([title, dim, n, fmtLbl]) => {
      let list = shifts(cur, tgt, dim, n + 1).filter((x) => x.label !== 'Non renseigné' && Math.abs(x.diff) >= 0.05);
      if (dim === 'region') list = [...list, ...market].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
      list = list.slice(0, n);
      if (dim !== 'region') all.push(...list.map((x) => ({ ...x, label: fmtLbl(x.label), dim: title })));
      return list.length ? `<div><h3>${esc(title)}</h3><ul class="evol-list">${list.map((x) => item(x, fmtLbl)).join('')}</ul></div>` : '';
    })
    .join('');
  const top = all.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
  const lev = ratio.tgt - ratio.cur;
  const lead = [
    Math.abs(lev) >= 0.005 ? tr(`Equity exposure moves from ${pct(ratio.cur * 100, 0)} to ${pct(ratio.tgt * 100, 0)} of invested capital.`, `L’exposition actions passe de ${pct(ratio.cur * 100, 0)} à ${pct(ratio.tgt * 100, 0)} du capital investi.`) : '',
    top ? tr(`Largest shift: ${top.label} (${top.dim.toLowerCase()}), ${pct(top.before)} → ${pct(top.after)}.`, `Plus gros changement : ${top.label} (${top.dim.toLowerCase()}), ${pct(top.before)} → ${pct(top.after)}.`) : tr('Target leaves underlying exposure nearly unchanged.', 'La cible ne change presque rien à l’exposition.'),
  ].filter(Boolean).join(' ');
  $('#lens-evol-lead').textContent = lead;
  $('#lens-evol-body').innerHTML = html;
}

async function runLens(forceCompute = false) {
  const { lines } = equityLines(state.data.positions);
  const target = targetEquityLines(state.data.positions, state.data.targets);
  const held = new Set(lines.map((l) => l.key));
  const sig = lensSignature(lines, target);
  const statusEl = $('#lens-status');
  const idle = statusEl.textContent;
  state.lensRunning = true;
  $('#run-lens').disabled = true;
  statusEl.textContent = tr('Loading underlying fund holdings…', 'Lecture de la composition des fonds…');
  $('#equity-alert').innerHTML = '';
  try {
    const logosP = state.lens?.logos || import('/company-logos.js').catch(() => null);
    let result = null;
    if (!forceCompute) {
      const cached = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/lens`).catch(() => null);
      if (cached?.data?.lines?.length) result = cached.data;
    }
    if (!result) {
      result = await api('/api/compute', {
        mode: 'amount',
        positions: lines.map((l) => ({ kind: 'catalog', key: l.key, value: l.value })),
        candidates: target.lines.filter((l) => !held.has(l.key)).map((l) => ({ kind: 'catalog', key: l.key })),
      });
    }
    const logos = await logosP;
    state.lens = { sig, result, logos };
  } catch (e) {
    state.lens = { sig, result: null, logos: state.lens?.logos || null, error: e.message };
  } finally {
    state.lensRunning = false;
    statusEl.textContent = idle;
  }
  if (state.tab !== 'analyse') return;
  renderAnalyse();
  if (state.lens.error) $('#equity-alert').insertAdjacentHTML('beforeend', `<div class="alert error">${esc(tr('Look-through failed:', 'Échec de l’analyse :'))} ${esc(state.lens.error)}</div>`);
  if (state.lens.result?.warning) $('#equity-alert').insertAdjacentHTML('beforeend', `<div class="alert">${esc(state.lens.result.warning)}</div>`);
}

export {
  refreshLensCompany, renderAnalyse, renderLens, runLens,
};
