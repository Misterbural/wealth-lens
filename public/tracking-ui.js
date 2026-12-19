/* global Chart */
// Écart de suivi réel des ETF d'un indice (frais compris) : carte commune au site et à l'appli
// mobile, affichée sur la fiche de l'indice (Paramètres → Données d'indices). Calcul côté
// serveur : src/tracking-difference.js (GET /api/indices/:key/tracking).
import { locale, tr } from '/i18n-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const signed = (v, d = 2, unit = ' %') => (Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}${unit}` : '—');
const day = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '—');
const years = (y) => (Number.isFinite(y) ? (y >= 1 ? tr(`${num(y, 1)} yrs`, `${num(y, 1)} ans`) : tr(`${Math.round(y * 12)} mo`, `${Math.round(y * 12)} mois`)) : '');
const cls = (v) => (!Number.isFinite(v) ? '' : v >= 0 ? 'td-pos' : 'td-neg');

/**
 * Écart de suivi à reporter dans le backtest (coût, %/an) : sur 5 ans (frais récents), sinon 3 ans,
 * sinon depuis le lancement s'il a au moins un an, sinon ce qu'il y a.
 */
export function backtestTd(row) {
  const p = row?.periods || {};
  const pick = p[5] || p[3] || (row?.own?.years >= 1 ? row.own : null) || p[1] || row?.own;
  return Number.isFinite(pick?.drag) ? Math.round(pick.drag * 100) / 100 : null;
}
/** Période sur laquelle est calculée la tracking error affichée : la plus longue jusqu'à 5 ans. */
const tePeriod = (e) => e.periods?.[5] || e.periods?.[3] || e.own;
export const tdKey = (indexKey, leverage) => `${indexKey}|${Number(leverage) || 1}`;

export async function loadTracking(api, indexKey, person) {
  const qs = new URLSearchParams(person ? { person } : {});
  return api(`/api/indices/${encodeURIComponent(indexKey)}/tracking?${qs}`);
}

function intro(r) {
  if (!r.etfs.length) return tr('Add the ISIN of an ETF tracking this index to measure its real gap, fees included. Your own lines linked to this index appear here automatically.', 'Ajoutez l’ISIN d’un ETF qui réplique cet indice pour mesurer son écart réel, frais compris. Vos lignes reliées à cet indice apparaissent ici d’elles-mêmes.');
  const per = r.end ? tr(`Annualised gap over 1, 3, 5 and 10 years to ${day(r.end)}, and since each ETF’s launch`, `Écart annualisé sur 1, 3, 5 et 10 ans jusqu’au ${day(r.end)}, et depuis le lancement de chaque ETF`) : '';
  const vs = r.benchmark
    ? tr(`, vs ${r.benchmark.label} net, in euros, dividends reinvested. Adjusted ETF prices (Yahoo Finance): every cost of the fund is included.`, `, face au ${r.benchmark.label} net, en euros, dividendes réinvestis. Cours ajustés des ETF (Yahoo Finance) : tous les frais du fonds sont inclus.`)
    : tr(' (no series for this index: ETFs compared with the reference).', ' (pas de série pour cet indice : ETF comparés à la référence).');
  return `${per}${vs}`;
}

function rowBadges(e) {
  const out = [];
  if (e.mine) out.push(`<span class="td-tag mine">${esc(tr('My line', 'Ma ligne'))}${e.envelopes?.length ? ` · ${esc(e.envelopes.join(', '))}` : ''}</span>`);
  if (e.extra) out.push(`<span class="td-tag">${esc(tr('Added', 'Ajouté'))}</span>`);
  if (e.leverage !== 1) out.push(`<span class="td-tag">×${e.leverage}</span>`);
  if (e.reference) out.push(`<span class="td-tag">${esc(tr('Reference', 'Référence'))}</span>`);
  return out.join(' ');
}

const periodLabel = (n) => (n === 1 ? tr('1 yr', '1 an') : tr(`${n} yrs`, `${n} ans`));

/** Contenu de la carte (sans le conteneur) : tableau par période, courbe, détail par année, ajout d'un ISIN. */
export function trackingHtml(r, { mobile = false, busy = false, error = '', loading = false, usedTd = {}, canUse = true, message = '' } = {}) {
  const titleText = esc(tr('ETFs tracking this index: real gap, fees included', 'ETF qui le répliquent : écart réel, frais compris'));
  const title = mobile ? `<h3 class="sub-h td-title">${titleText}</h3>` : `<h2 class="td-title">${titleText}</h2>`;
  if (loading && !r) return `${title}<p class="td-note">${esc(tr('Loading price histories…', 'Chargement des historiques de cours…'))}</p>`;
  if (!r) return `${title}${error ? `<div class="td-err">${esc(error)}</div>` : ''}`;
  const rows = r.etfs;
  const periods = r.periods || [1, 3, 5, 10];
  const ok = rows.filter((e) => !e.error);
  const lev = (e) => (e.leverage !== 1 && r.benchmark ? tr(` (vs ${r.benchmark.label} ×${e.leverage} daily)`, ` (face au ${r.benchmark.label} ×${e.leverage} quotidien)`) : '');
  const useBtn = (e) => {
    if (!canUse || !r.benchmark || e.reference) return '';
    const td = backtestTd(e);
    if (td === null) return '';
    const used = usedTd[tdKey(r.indexKey, e.leverage)];
    return used !== undefined && used !== null && Math.abs(used - td) < 0.005
      ? `<span class="td-used">${esc(tr('Used in the backtest', 'Utilisé dans le backtest'))}</span>`
      : `<button type="button" class="td-link td-use" data-td-use="${esc(e.id)}" title="${esc(tr(`Backtest tracking difference for ${r.benchmark.label} ×${e.leverage}: ${num(td)} %/yr`, `Écart de suivi du backtest pour ${r.benchmark.label} ×${e.leverage} : ${num(td)} %/an`))}">${esc(tr('Use in the backtest', 'Utiliser dans le backtest'))}</button>`;
  };
  const removeBtn = (e) => {
    if (e.mine || !e.isin) return '';
    const hide = e.listed && !e.extra;
    const label = hide ? tr('Hide', 'Masquer') : tr('Remove', 'Retirer');
    return `<button type="button" class="td-link td-remove" data-td-remove="${esc(e.isin)}" ${busy ? 'disabled' : ''} aria-label="${esc(`${label} ${e.label}`)}">${esc(label)}</button>`;
  };
  const name = (e) => `<b>${esc(e.label)}</b>${e.isin ? ` <span class="td-note">${esc(e.isin)}</span>` : ''} ${rowBadges(e)}`;
  const cellTitle = (p) => (p ? tr(`ETF ${signed(p.annual)}/yr, index ${signed(p.indexAnnual)}/yr, from ${day(p.start)}`, `ETF ${signed(p.annual)}/an, indice ${signed(p.indexAnnual)}/an, depuis le ${day(p.start)}`) : '');
  const gapCell = (e, p) => (e.reference ? '—' : p ? `<span class="${cls(p.diff)}" title="${esc(cellTitle(p))}">${esc(signed(p.diff))}</span>` : `<span class="td-note">${esc(tr('too recent', 'trop récent'))}</span>`);
  const te = (e) => {
    const p = tePeriod(e);
    return p?.trackingError != null ? `${num(p.trackingError)} %` : '—';
  };

  let body = '';
  if (mobile) {
    body = rows.map((e) => {
      if (e.error) return `<div class="bank td-etf"><div class="srow first"><span>${name(e)}</span></div><p class="errmsg">${esc(e.error)}</p><div class="td-actions">${removeBtn(e)}</div></div>`;
      const shown = periods.filter((n) => e.periods?.[n]);
      return `<div class="bank td-etf">
        <div class="td-etf-name">${name(e)}${lev(e) ? `<div class="td-note">${esc(lev(e).trim())}</div>` : ''}</div>
        ${e.reference ? `<p class="td-note">${esc(tr('The other ETFs are compared with this one.', 'Les autres ETF sont comparés à celui-ci.'))}</p>` : `
        ${shown.map((n, i) => `<div class="srow${i ? '' : ' first'}"><span>${esc(tr(`Gap / yr over ${periodLabel(n)}`, `Écart / an sur ${periodLabel(n)}`))}</span><b>${gapCell(e, e.periods[n])}</b></div>`).join('')}
        ${e.own ? `<div class="srow${shown.length ? '' : ' first'}"><span>${esc(tr(`Since ${day(e.own.start)} (${years(e.own.years)})`, `Depuis le ${day(e.own.start)} (${years(e.own.years)})`))}</span><b class="${cls(e.own.diff)}">${esc(signed(e.own.diff))}/${esc(tr('yr', 'an'))}</b></div>` : ''}
        <div class="srow"><span>${esc(tr('Tracking error', 'Tracking error'))}</span><b>${esc(te(e))}</b></div>`}
        <div class="td-actions">${useBtn(e)} ${removeBtn(e)}</div>
      </div>`;
    }).join('');
  } else {
    body = rows.length
      ? `<div class="table-wrap"><table class="td-table">
        <thead><tr><th>${esc(tr('ETF', 'ETF'))}</th>${periods.map((n) => `<th class="num">${esc(periodLabel(n))}</th>`).join('')}<th class="num">${esc(tr('Since launch', 'Depuis le lancement'))}</th><th class="num" title="${esc(tr('Over 5 years, or the longest period available', 'Sur 5 ans, ou la plus longue période disponible'))}">${esc(tr('Tracking error', 'Tracking error'))}</th><th></th></tr></thead>
        <tbody>${rows.map((e) => {
          if (e.error) return `<tr><td>${name(e)}</td><td colspan="${periods.length + 2}" class="td-neg td-small">${esc(e.error)}</td><td class="num">${removeBtn(e)}</td></tr>`;
          return `<tr>
            <td>${name(e)}${lev(e) ? `<div class="td-note">${esc(lev(e).trim())}</div>` : ''}</td>
            ${periods.map((n) => `<td class="num">${gapCell(e, e.periods?.[n])}</td>`).join('')}
            <td class="num">${e.own && !e.reference ? `<span class="${cls(e.own.diff)}">${esc(signed(e.own.diff))}/${esc(tr('yr', 'an'))}</span><div class="td-note">${esc(tr(`since ${day(e.own.start)}`, `depuis le ${day(e.own.start)}`))}</div>` : `<span class="td-note">${esc(tr(`since ${day(e.first)}`, `depuis le ${day(e.first)}`))}</span>`}</td>
            <td class="num">${e.reference ? '—' : esc(te(e))}</td>
            <td class="num td-actions">${useBtn(e)} ${removeBtn(e)}</td>
          </tr>`;
        }).join('')}</tbody></table></div>`
      : '';
  }

  const withYears = ok.filter((e) => e.own?.yearly?.length && !e.reference);
  const yearsList = [...new Set(withYears.flatMap((e) => e.own.yearly.map((y) => y.year)))].sort((a, b) => b - a);
  const yearly = yearsList.length
    ? `<details class="extra td-years"><summary>${esc(tr('Gap year by year', 'Écart année par année'))}</summary>
      <div class="table-wrap"><table class="td-table"><thead><tr><th>${esc(tr('Year', 'Année'))}</th>${withYears.map((e) => `<th class="num">${esc(e.label)}</th>`).join('')}</tr></thead>
      <tbody>${yearsList.map((y) => `<tr><td>${y}</td>${withYears.map((e) => {
        const x = e.own.yearly.find((v) => v.year === y);
        return `<td class="num ${x ? cls(x.diff) : ''}">${x ? `${esc(signed(x.diff))}${x.partial ? '*' : ''}` : '—'}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="td-note">${esc(tr('Each cell: ETF return minus index return over the calendar year. * partial year (launch, or current year).', 'Chaque case : rendement de l’ETF moins celui de l’indice sur l’année civile. * année partielle (lancement, ou année en cours).'))}</p></details>`
    : '';

  const hiddenList = r.hidden?.length
    ? `<details class="extra td-hidden"><summary>${esc(tr(`Hidden ETFs (${r.hidden.length})`, `ETF masqués (${r.hidden.length})`))}</summary>
      ${r.hidden.map((h) => `<div class="td-hidden-row"><span>${esc(h.label)} <span class="td-note">${esc(h.isin)}</span></span> <button type="button" class="td-link" data-td-show="${esc(h.isin)}" ${busy ? 'disabled' : ''}>${esc(tr('Show again', 'Réafficher'))}</button></div>`).join('')}</details>`
    : '';
  const chart = withYears.length ? `<div class="td-chart"><canvas id="${mobile ? 'm-td-chart' : 'td-chart'}" aria-label="${esc(tr('Cumulative gap vs the index since launch', 'Écart cumulé face à l’indice depuis le lancement'))}"></canvas></div>` : '';
  const add = `<form class="td-add" data-td-add>
      <input name="td-isin" placeholder="${esc(tr('ISIN, e.g. IE00B4L5Y983', 'ISIN, ex. IE00B4L5Y983'))}" maxlength="12" autocomplete="off" aria-label="ISIN" required>
      <select name="td-lev" aria-label="${esc(tr('Leverage', 'Levier'))}"><option value="1">×1</option><option value="2">×2</option><option value="3">×3</option></select>
      <button type="submit" class="${mobile ? 'btn' : 'btn-secondary'}" ${busy ? 'disabled' : ''}>${esc(busy ? tr('Adding…', 'Ajout…') : tr('+ Add an ETF', '+ Ajouter un ETF'))}</button>
    </form>`;
  return `${title}
    <p class="td-note">${esc(intro(r))}</p>
    ${r.warnings.map((w) => `<div class="td-warn">${esc(w)}</div>`).join('')}
    ${error ? `<div class="td-err">${esc(error)}</div>` : ''}
    ${message ? `<div class="td-info">${esc(message)}</div>` : ''}
    ${body}
    ${chart}
    ${yearly}
    ${hiddenList}
    ${add}
    ${r.benchmark && ok.some((e) => !e.reference) ? `<p class="td-note">${esc(tr('Negative gap: the ETF did worse than its index. Each ETF is measured over its own periods, so two ETFs compare in the same column. The backtest uses the opposite of the 5-year gap (or the longest available), as a yearly cost.', 'Écart négatif : l’ETF a fait moins bien que son indice. Chaque ETF est mesuré sur ses propres périodes : deux ETF se comparent dans la même colonne. Le backtest utilise l’opposé de l’écart sur 5 ans (ou la plus longue période disponible), comme un coût annuel.'))}</p>` : ''}`;
}

/** Courbe de l'écart cumulé de chaque ETF face à l'indice (ou à la référence). */
export function drawTrackingChart(canvas, r) {
  if (!canvas || typeof Chart === 'undefined') return null;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const palette = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8'].map((v, i) => css(v) || ['#6885f6', '#e09145', '#3fb68b', '#c95ab4', '#d6b23c', '#4fb3c9', '#e0607e', '#8d7be0'][i]);
  const rows = r.etfs.filter((e) => e.own?.grid && !e.reference);
  const datasets = rows.map((e, i) => ({
    label: e.label,
    data: e.own.grid.map((d, j) => ({ x: Date.parse(`${d}T00:00:00Z`), y: e.own.gap[j] })),
    borderColor: palette[i % palette.length],
    backgroundColor: palette[i % palette.length],
    borderWidth: 2,
    pointRadius: 0,
    tension: 0.2,
  }));
  const xs = datasets.flatMap((d) => d.data.map((p) => p.x));
  const muted = css('--text-3') || '#888';
  const grid = css('--border') || 'rgba(128,128,128,.2)';
  return new Chart(canvas, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: rows.length > 1, labels: { color: muted, boxWidth: 12 } },
        tooltip: { callbacks: { title: (items) => day(new Date(items[0].parsed.x).toISOString().slice(0, 10)), label: (c) => `${c.dataset.label} : ${signed(c.parsed.y)}` } },
      },
      scales: {
        x: { type: 'linear', min: Math.min(...xs), max: Math.max(...xs), ticks: { color: muted, maxTicksLimit: 6, callback: (v) => new Date(v).getUTCFullYear() }, grid: { color: grid } },
        y: { ticks: { color: muted, callback: (v) => `${num(v, 1)} %` }, grid: { color: grid } },
      },
    },
  });
}
