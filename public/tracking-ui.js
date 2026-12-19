/* global Chart */
// Écart de suivi réel des ETF d'un indice (frais compris) : carte commune au site et à l'appli
// mobile, affichée sur la fiche de l'indice (Paramètres → Données d'indices). Calcul côté
// serveur : src/tracking-difference.js (GET /api/indices/:key/tracking).
//
// Haut de carte : des mini fiches ETF (les 3 plus gros éligibles au PEA, les 3 plus gros autres, les
// ETF à levier, mes lignes et mes ajouts) qu'on coche pour les comparer. Dessous : l'écart sur la
// plus longue période commune des ETF sélectionnés (total, annualisé, face aux frais), la courbe, puis le
// détail par période et par année.
import { locale, tr } from '/i18n-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const signed = (v, d = 2, unit = ' %') => (Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}${unit}` : '—');
const day = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '—');
const years = (y) => (Number.isFinite(y) ? (y >= 1 ? tr(`${num(y, 1)} yrs`, `${num(y, 1)} ans`) : tr(`${Math.max(1, Math.round(y * 12))} mo`, `${Math.max(1, Math.round(y * 12))} mois`)) : '');
const cls = (v) => (!Number.isFinite(v) ? '' : v >= 0 ? 'td-pos' : 'td-neg');
const SYMBOL = { EUR: '€', USD: '$', GBP: '£', CHF: 'CHF' };
const aumText = (m) => (!Number.isFinite(m) ? '—' : m >= 1000 ? tr(`€${num(m / 1000, 1)}bn`, `${num(m / 1000, 1)} Md€`) : tr(`€${num(m, 0)}m`, `${num(m, 0)} M€`));
const priceText = (v, cur) => (Number.isFinite(v) ? `${num(v, v >= 1000 ? 0 : 2)}${cur ? ` ${SYMBOL[cur] || cur}` : ''}` : '—');
const tickerOf = (e) => e.ticker || /\(([A-Z][A-Z0-9]{1,5})\)\s*$/.exec(e.label || '')?.[1] || (e.symbol && !/^justetf:/.test(e.symbol) ? e.symbol.replace(/\..*$/, '') : '') || e.isin || e.label;
/** Nom sans le ticker entre parenthèses (déjà affiché en tête de fiche). */
const nameOf = (e) => String(e.label || '').replace(/\s*\((?:[A-Z][A-Z0-9]{1,5})(?:\s*\/\s*[A-Z][A-Z0-9]{1,5})*\)\s*$/, '') || e.label;
const FALLBACK = ['#6885f6', '#e09145', '#3fb68b', '#c95ab4', '#d6b23c', '#4fb3c9', '#e0607e', '#8d7be0'];
const palette = () => {
  const css = (n) => (typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement).getPropertyValue(n).trim() : '');
  return FALLBACK.map((c, i) => css(`--series-${i + 1}`) || c);
};
/** Couleur de chaque ETF coché : la même sur sa fiche, dans le résumé et sur la courbe. */
const colors = (ids) => {
  const p = palette();
  return new Map((ids || []).map((id, i) => [id, p[i % p.length]]));
};

/**
 * Écart de suivi à reporter dans le backtest (coût, %/an) : sur 5 ans (frais récents), sinon 3 ans,
 * sinon depuis le lancement s'il a au moins un an, sinon ce qu'il y a.
 */
export function backtestTd(row) {
  const p = row?.periods || {};
  const pick = p[5] || p[3] || (row?.own?.years >= 1 ? row.own : null) || p[1] || row?.own;
  return Number.isFinite(pick?.drag) ? Math.round(pick.drag * 100) / 100 : null;
}
export const tdKey = (indexKey, leverage) => `${indexKey}|${Number(leverage) || 1}`;

export async function loadTracking(api, indexKey, person, selected = null) {
  const qs = new URLSearchParams(person ? { person } : {});
  if (selected?.length) qs.set('selected', selected.join(','));
  return api(`/api/indices/${encodeURIComponent(indexKey)}/tracking?${qs}`);
}

const periodLabel = (n) => (n === 1 ? tr('1 yr', '1 an') : tr(`${n} yrs`, `${n} ans`));
const levNote = (r, e) => {
  if (e.leverage === 1 || !r.benchmark) return '';
  return e.leverageBase === 'USD'
    ? tr(`vs ${r.benchmark.label} ×${e.leverage} daily, in dollars, converted to euros`, `face au ${r.benchmark.label} ×${e.leverage} quotidien en dollars, converti en euros`)
    : tr(`vs ${r.benchmark.label} ×${e.leverage} daily, in euros`, `face au ${r.benchmark.label} ×${e.leverage} quotidien en euros`);
};

function badges(e) {
  const out = [];
  if (e.pea === true) out.push(`<span class="td-tag pea">PEA</span>`);
  if (e.leverage !== 1) out.push(`<span class="td-tag lev">×${e.leverage}</span>`);
  if (e.mine) out.push(`<span class="td-tag mine" title="${esc(e.envelopes?.join(', ') || '')}">${esc(tr('Mine', 'Détenu'))}</span>`);
  else if (e.sold) out.push(`<span class="td-tag">${esc(tr('Sold', 'Vendu'))}</span>`);
  if (e.reference) out.push(`<span class="td-tag">${esc(tr('Reference', 'Référence'))}</span>`);
  return out.join('');
}

/** Mini fiche d'un ETF : un bouton qui le coche ou le décoche. */
function card(e, { selected, color, busy }) {
  const remove = e.extra && !e.mine
    ? `<button type="button" class="td-card-x" data-td-remove="${esc(e.isin)}" ${busy ? 'disabled' : ''} aria-label="${esc(tr(`Remove ${e.label}`, `Retirer ${e.label}`))}" title="${esc(tr('Remove from this list', 'Retirer de la liste'))}">×</button>`
    : '';
  const disabled = !!e.error;
  const ter = Number.isFinite(e.ter) ? `${num(e.ter)} %` : '—';
  return `<div class="td-card-wrap${remove ? ' has-x' : ''}">
    <button type="button" class="td-card${selected ? ' is-sel' : ''}${disabled ? ' is-off' : ''}" data-td-toggle="${esc(e.id)}" aria-pressed="${selected}" ${disabled || busy ? 'disabled' : ''}${selected && color ? ` style="--td-c:${esc(color)}"` : ''}>
      <span class="td-c-id"><b class="td-tk">${esc(tickerOf(e))}</b><span class="td-badges">${badges(e)}</span></span>
      <span class="td-c-name"><span class="td-card-name" title="${esc(e.label)}">${esc(nameOf(e))}</span><span class="td-card-isin">${esc(e.isin || e.symbol || '')}</span></span>
      ${disabled
        ? `<span class="td-c-err">${esc(e.error)}</span>`
        : `<span class="td-c-v">${esc(aumText(e.aum))}</span><span class="td-c-v">${esc(priceText(e.price, e.currency))}</span><span class="td-c-v">${esc(ter)}</span>`}
    </button>${remove}
  </div>`;
}

/** Fenêtre d'ajout : les autres ETF de l'indice (liste et justETF), recherche, ou un ISIN au choix. */
function pickerHtml(r, picker, { busy, mobile }) {
  const q = (picker.query || '').trim().toLowerCase();
  const inList = new Set(r.etfs.map((e) => e.isin).filter(Boolean));
  const shownIds = new Set(r.etfs.filter((e) => e.featured).map((e) => e.isin));
  const listed = r.etfs.filter((e) => !e.featured && e.isin).map((e) => ({ isin: e.isin, name: nameOf(e), ticker: tickerOf(e), aum: e.aum, ter: e.ter, pea: e.pea, leverage: e.leverage }));
  const more = (picker.data?.etfs || []).filter((x) => !inList.has(x.isin)).map((x) => ({ isin: x.isin, name: x.name, aum: x.aum, ter: x.ter, distribution: x.distribution, leverage: /\b(2x|x2|leveraged|levier)\b/i.test(x.name) ? 2 : 1 }));
  const all = [...listed, ...more].filter((x) => !shownIds.has(x.isin));
  const hay = (x) => `${x.name} ${x.isin} ${x.ticker || ''}`.toLowerCase();
  const rows = all.slice(0, 150).map((x) => `<li class="td-pk-row" data-td-hay="${esc(hay(x))}"${q && !hay(x).includes(q) ? ' hidden' : ''}>
      <span class="td-pk-main"><b>${esc(x.name)}</b><span class="td-note">${esc([x.ticker, x.isin, Number.isFinite(x.aum) ? aumText(x.aum) : '', Number.isFinite(x.ter) ? `${num(x.ter)} %` : '', x.pea === true ? 'PEA' : '', x.leverage !== 1 ? `×${x.leverage}` : ''].filter(Boolean).join(' · '))}</span></span>
      <button type="button" class="td-link" data-td-add-isin="${esc(x.isin)}" data-td-add-lev="${x.leverage || 1}" ${busy ? 'disabled' : ''}>${esc(tr('Add', 'Ajouter'))}</button>
    </li>`).join('');
  const status = picker.loading
    ? `<p class="td-note">${esc(tr('Loading the ETFs of this index…', 'Chargement des ETF de l’indice…'))}</p>`
    : picker.error
      ? `<p class="td-note">${esc(tr('Full list unavailable right now: add an ISIN below.', 'Liste complète indisponible pour l’instant : ajoutez un ISIN ci-dessous.'))}</p>`
      : '';
  return `<div class="td-picker">
    <input type="search" class="td-pk-q" data-td-query value="${esc(picker.query || '')}" placeholder="${esc(tr('Search by name, ticker or ISIN', 'Rechercher par nom, ticker ou ISIN'))}" aria-label="${esc(tr('Search an ETF', 'Rechercher un ETF'))}" autocomplete="off">
    ${status}
    ${rows ? `<ul class="td-pk-list">${rows}</ul><p class="td-note" data-td-nohit hidden>${esc(tr('No ETF matches: enter its ISIN below.', 'Aucun ETF ne correspond : saisissez son ISIN ci-dessous.'))}</p>` : !picker.loading ? `<p class="td-note">${esc(tr('Every known ETF of this index is already shown.', 'Tous les ETF connus de cet indice sont déjà affichés.'))}</p>` : ''}
    ${picker.data?.source ? `<p class="td-note">${esc(tr('List: justETF, by assets under management.', 'Liste : justETF, par encours.'))}</p>` : ''}
    <form class="td-add" data-td-add>
      <input name="td-isin" placeholder="${esc(tr('Other ISIN, e.g. IE00B4L5Y983', 'Autre ISIN, ex. IE00B4L5Y983'))}" maxlength="12" autocomplete="off" aria-label="ISIN" required>
      <select name="td-lev" aria-label="${esc(tr('Leverage', 'Levier'))}"><option value="1">×1</option><option value="2">×2</option><option value="3">×3</option></select>
      <button type="submit" class="${mobile ? 'btn' : 'btn-secondary'}" ${busy ? 'disabled' : ''}>${esc(busy ? tr('Adding…', 'Ajout…') : tr('Add', 'Ajouter'))}</button>
    </form>
  </div>`;
}

/** Résumé de la comparaison : écart total sur la période commune, annualisé, et face aux frais. */
function summaryHtml(r, color, { mobile }) {
  const s = r.selection;
  if (!s?.rows?.length) return s?.error ? `<div class="td-warn">${esc(s.error)}</div>` : '';
  const byId = new Map(r.etfs.map((e) => [e.id, e]));
  const items = s.rows.map((x) => ({ x, e: byId.get(x.id) })).filter((v) => v.e);
  const beyond = (x, e) => (Number.isFinite(x.diff) && Number.isFinite(e.ter) ? x.diff + e.ter : null);
  const head = `<p class="td-period"><b>${esc(tr(`${day(s.start)} → ${day(s.end)}`, `Du ${day(s.start)} au ${day(s.end)}`))}</b> · ${esc(years(s.years))} · <span class="td-note">${esc(items.length > 1 ? tr('longest period shared by the selected ETFs', 'plus longue période commune des ETF sélectionnés') : tr('since the first common date with the index', 'depuis la première date commune avec l’indice'))}</span></p>`;
  const short = s.years < 0.5 ? `<p class="td-note">${esc(tr('Under 6 months: only the total gap is meaningful.', 'Moins de 6 mois : seul l’écart total a du sens.'))}</p>` : '';
  const beyondTitle = tr('Annual gap + fees: what the fund lost (or gained, e.g. securities lending) beyond its stated fees.', 'Écart annuel + frais : ce que le fonds a perdu (ou gagné, prêt de titres par ex.) en plus de ses frais affichés.');
  const ref = r.relative ? items.find((v) => v.x.reference) : null;
  const vs = r.benchmark ? tr(`vs ${r.benchmark.label}`, `face au ${r.benchmark.label}`) : ref ? tr(`vs ${tickerOf(ref.e)}`, `face à ${tickerOf(ref.e)}`) : '';
  if (items.length === 1 && !items[0].x.reference) {
    const { x, e } = items[0];
    const b = beyond(x, e);
    return `${head}${short}
      <div class="td-kpis" style="--td-c:${esc(color.get(e.id) || '')}">
        <div class="td-kpi"><span>${esc(tr('Total gap', 'Écart total'))}</span><b class="${cls(x.gapTotal)}">${esc(signed(x.gapTotal))}</b><em>${esc(vs)}</em></div>
        <div class="td-kpi"><span>${esc(tr('Per year', 'Par an'))}</span><b class="${cls(x.diff)}">${esc(signed(x.diff))}</b><em>${esc(tr(`ETF ${signed(x.annual)}, index ${signed(x.indexAnnual)}`, `ETF ${signed(x.annual)}, indice ${signed(x.indexAnnual)}`))}</em></div>
        <div class="td-kpi"><span>${esc(tr('Fees', 'Frais'))}</span><b>${Number.isFinite(e.ter) ? `${esc(num(e.ter))} %` : '—'}</b><em>${esc(tr('per year (TER)', 'par an (TER)'))}</em></div>
        <div class="td-kpi" title="${esc(beyondTitle)}"><span>${esc(tr('Beyond fees', 'Hors frais'))}</span><b class="${cls(b)}">${esc(signed(b))}</b><em>${esc(b === null ? '' : b >= 0 ? tr('better than its fees', 'mieux que ses frais') : tr('worse than its fees', 'pire que ses frais'))}</em></div>
      </div>
      ${levNote(r, e) ? `<p class="td-note">${esc(tickerOf(e))} ${esc(levNote(r, e))}.</p>` : ''}`;
  }
  const levs = items.filter((v) => levNote(r, v.e));
  return `${head}${short}
    <div class="table-wrap"><table class="td-table td-sum">
      <thead><tr><th>ETF</th><th class="num">${esc(tr('Total gap', 'Écart total'))}</th><th class="num">${esc(tr('Per year', 'Par an'))}</th><th class="num">${esc(tr('Fees', 'Frais'))}</th><th class="num" title="${esc(beyondTitle)}">${esc(tr('Beyond fees', 'Hors frais'))}</th>${mobile ? '' : `<th class="num" title="${esc(tr('Volatility of the monthly gap, annualised', 'Volatilité de l’écart mensuel, annualisée'))}">${esc(tr('Tracking error', 'Tracking error'))}</th>`}</tr></thead>
      <tbody>${items.map(({ x, e }) => {
        const dot = `<span class="td-dot" style="background:${esc(color.get(e.id) || '')}"></span>`;
        if (x.reference) return `<tr><td>${dot}<b>${esc(tickerOf(e))}</b> <span class="td-note">${esc(tr('reference', 'référence'))}</span></td><td class="num">—</td><td class="num">—</td><td class="num">${Number.isFinite(e.ter) ? `${esc(num(e.ter))} %` : '—'}</td><td class="num">—</td>${mobile ? '' : '<td class="num">—</td>'}</tr>`;
        const b = beyond(x, e);
        return `<tr>
          <td>${dot}<b>${esc(tickerOf(e))}</b>${e.leverage !== 1 ? ` <span class="td-tag lev">×${e.leverage}</span>` : ''}</td>
          <td class="num"><b class="${cls(x.gapTotal)}">${esc(signed(x.gapTotal))}</b></td>
          <td class="num ${cls(x.diff)}">${esc(signed(x.diff))}</td>
          <td class="num">${Number.isFinite(e.ter) ? `${esc(num(e.ter))} %` : '—'}</td>
          <td class="num ${cls(b)}">${esc(signed(b))}</td>
          ${mobile ? '' : `<td class="num">${x.trackingError != null ? `${esc(num(x.trackingError))} %` : '—'}</td>`}
        </tr>`;
      }).join('')}</tbody></table></div>
    <p class="td-note">${esc(vs ? `${tr('Gaps', 'Écarts')} ${vs}. ` : '')}${levs.map((v) => `${tickerOf(v.e)} ${levNote(r, v.e)}.`).join(' ')}</p>`;
}

/** Contenu de la carte (sans le conteneur). */
export function trackingHtml(r, { mobile = false, busy = false, error = '', loading = false, usedTd = {}, canUse = true, message = '', picker = null } = {}) {
  const titleText = esc(tr('ETFs tracking this index: real gap, fees included', 'ETF qui répliquent l’indice : écart réel, frais compris'));
  const title = mobile ? `<h3 class="sub-h td-title">${titleText}</h3>` : `<h2 class="td-title">${titleText}</h2>`;
  if (!r) {
    return `${title}${loading ? `<p class="td-note">${esc(tr('Loading price histories…', 'Chargement des historiques de cours…'))}</p>` : ''}${error ? `<div class="td-err">${esc(error)}</div>` : ''}`;
  }
  const sel = new Set(r.selection?.ids || []);
  const color = colors(r.selection?.ids);
  // Sans historique de cours : pas de fiche (sauf un ETF que j'ai ajouté, pour pouvoir le retirer).
  const featured = r.etfs.filter((e) => e.featured && (!e.error || e.extra));
  const missing = r.etfs.filter((e) => e.featured && e.error && !e.extra).length;
  const intro = r.benchmark && r.leveraged
    ? tr(`Each ETF vs the ${r.benchmark.label} ×${r.leveraged.leverage} daily, rebuilt day by day from the ${r.benchmark.label} net (MSCI does not publish its leveraged index levels for free), financing cost deducted. Select the ETFs to compare.`, `Chaque ETF face au ${r.benchmark.label} ×${r.leveraged.leverage} quotidien, reconstitué jour par jour à partir du ${r.benchmark.label} net (MSCI ne publie pas gratuitement les niveaux de ses indices à levier), coût de financement déduit. Sélectionnez les ETF à comparer.`)
    : r.benchmark
    ? tr(`Each ETF vs the ${r.benchmark.label} net, in euros, dividends reinvested. Select the ETFs to compare.`, `Chaque ETF face au ${r.benchmark.label} net, en euros, dividendes réinvestis. Sélectionnez les ETF à comparer.`)
    : tr('No series for this index: the ETFs are compared with the reference. Select the ETFs to compare.', 'Pas de série pour cet indice : les ETF sont comparés à la référence. Sélectionnez les ETF à comparer.');
  const group = (label, list) => (list.length
    ? `<div class="td-group"><div class="td-group-h"><span>${esc(label)}</span><span class="td-c-v">${esc(tr('AUM', 'Encours'))}</span><span class="td-c-v">${esc(tr('Price', 'Part'))}</span><span class="td-c-v">${esc(tr('Fees', 'Frais'))}</span></div><div class="td-cards">${list.map((e) => card(e, { selected: sel.has(e.id), color: color.get(e.id), busy })).join('')}</div></div>`
    : '');
  const pea = featured.filter((e) => e.pea === true);
  const other = featured.filter((e) => e.pea !== true);
  const cards = featured.length
    ? `${group(tr('PEA eligible', 'Éligibles au PEA'), pea)}${group(pea.length ? tr('Not PEA eligible', 'Hors PEA') : tr('ETFs', 'ETF'), other)}`
    : `<p class="td-note">${esc(missing ? tr('No price history for the ETFs of this index yet: add another one below.', 'Pas encore d’historique de cours pour les ETF de cet indice : ajoutez-en un autre ci-dessous.') : tr('No ETF yet: add one below.', 'Aucun ETF pour l’instant : ajoutez-en un ci-dessous.'))}</p>`;
  const addBtn = `<button type="button" class="td-add-btn" data-td-picker aria-expanded="${!!picker?.open}">${esc(picker?.open ? tr('Close', 'Fermer') : tr('+ Add an ETF', '+ Ajouter un ETF'))}</button>`;

  // Détail : écart annualisé sur 1/3/5/10 ans et depuis le lancement, de chaque ETF affiché.
  const periods = r.periods || [1, 3, 5, 10];
  const detailRows = featured.filter((e) => !e.error && !e.reference && (e.own || Object.keys(e.periods || {}).length));
  const useBtn = (e) => {
    if (!canUse || !r.benchmark) return '';
    const td = backtestTd(e);
    if (td === null) return '';
    const used = usedTd[tdKey(r.benchmarkKey || r.indexKey, e.leverage)];
    return used !== undefined && used !== null && Math.abs(used - td) < 0.005
      ? `<span class="td-used">${esc(tr('In the backtest', 'Dans le backtest'))}</span>`
      : `<button type="button" class="td-link" data-td-use="${esc(e.id)}" title="${esc(tr(`Backtest tracking difference for ${r.benchmark.label} ×${e.leverage}: ${num(td)} %/yr`, `Écart de suivi du backtest pour ${r.benchmark.label} ×${e.leverage} : ${num(td)} %/an`))}">${esc(tr('Use in the backtest', 'Utiliser dans le backtest'))}</button>`;
  };
  const cell = (p) => (p ? `<span class="${cls(p.diff)}" title="${esc(tr(`ETF ${signed(p.annual)}/yr, index ${signed(p.indexAnnual)}/yr, from ${day(p.start)}`, `ETF ${signed(p.annual)}/an, indice ${signed(p.indexAnnual)}/an, depuis le ${day(p.start)}`))}">${esc(signed(p.diff))}</span>` : '<span class="td-note">—</span>');
  const periodsTable = detailRows.length
    ? `<details class="td-more"><summary>${esc(tr('Gap per year over 1, 3, 5, 10 years and since launch', 'Écart par an sur 1, 3, 5, 10 ans et depuis le lancement'))}</summary>
      <div class="table-wrap"><table class="td-table">
        <thead><tr><th>ETF</th>${periods.map((n) => `<th class="num">${esc(periodLabel(n))}</th>`).join('')}<th class="num">${esc(tr('Since launch', 'Lancement'))}</th>${canUse && r.benchmark ? '<th></th>' : ''}</tr></thead>
        <tbody>${detailRows.map((e) => `<tr>
          <td><b>${esc(tickerOf(e))}</b>${e.leverage !== 1 ? ` <span class="td-tag lev">×${e.leverage}</span>` : ''}</td>
          ${periods.map((n) => `<td class="num">${cell(e.periods?.[n])}</td>`).join('')}
          <td class="num">${e.own ? `${cell(e.own)}<div class="td-note">${esc(day(e.own.start))}</div>` : '—'}</td>
          ${canUse && r.benchmark ? `<td class="num">${useBtn(e)}</td>` : ''}
        </tr>`).join('')}</tbody></table></div>
      <p class="td-note">${esc(tr('Each ETF over its own periods, to the last common date. The backtest uses the 5-year gap (else 3 years, else since launch) as a yearly cost.', 'Chaque ETF sur ses propres périodes, jusqu’à la dernière date commune. Le backtest reprend l’écart sur 5 ans (sinon 3 ans, sinon depuis le lancement) comme coût annuel.'))}</p>
    </details>`
    : '';

  // Année par année, sur la période commune des ETF cochés.
  const byId = new Map(r.etfs.map((e) => [e.id, e]));
  const withYears = (r.selection?.rows || []).filter((x) => x.yearly?.length);
  const yearsList = [...new Set(withYears.flatMap((x) => x.yearly.map((y) => y.year)))].sort((a, b) => b - a);
  const yearly = yearsList.length
    ? `<details class="td-more"><summary>${esc(tr('Year by year', 'Année par année'))}</summary>
      <div class="table-wrap"><table class="td-table"><thead><tr><th>${esc(tr('Year', 'Année'))}</th>${withYears.map((x) => `<th class="num">${esc(tickerOf(byId.get(x.id) || {}))}</th>`).join('')}</tr></thead>
      <tbody>${yearsList.map((y) => `<tr><td>${y}</td>${withYears.map((x) => {
        const v = x.yearly.find((q) => q.year === y);
        return `<td class="num ${v ? cls(v.diff) : ''}">${v ? `${esc(signed(v.diff))}${v.partial ? '*' : ''}` : '—'}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="td-note">${esc(tr('ETF return minus index return over the calendar year. * partial year.', 'Rendement de l’ETF moins celui de l’indice sur l’année civile. * année partielle.'))}</p></details>`
    : '';

  const hasCurve = (r.selection?.rows || []).some((x) => x.grid?.length > 1);
  const chart = hasCurve ? `<div class="td-chart"><canvas id="${mobile ? 'm-td-chart' : 'td-chart'}" aria-label="${esc(tr('Cumulative gap vs the index over the common period', 'Écart cumulé face à l’indice sur la période commune'))}"></canvas></div>` : '';
  const updating = loading ? `<span class="td-note td-updating">${esc(tr('Updating…', 'Mise à jour…'))}</span>` : '';

  return `${title}
    <p class="td-note">${esc(intro)} ${updating}</p>
    ${r.warnings.map((w) => `<div class="td-warn">${esc(w)}</div>`).join('')}
    ${error ? `<div class="td-err">${esc(error)}</div>` : ''}
    ${message ? `<div class="td-info">${esc(message)}</div>` : ''}
    ${cards}
    ${addBtn}
    ${picker?.open ? pickerHtml(r, picker, { busy, mobile }) : ''}
    <div class="td-compare">
      ${summaryHtml(r, color, { mobile })}
      ${chart}
    </div>
    ${periodsTable}
    ${yearly}`;
}

/** Courbe de l'écart cumulé des ETF cochés, sur leur période commune. */
export function drawTrackingChart(canvas, r) {
  if (!canvas || typeof Chart === 'undefined' || !r?.selection?.rows?.length) return null;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const color = colors(r.selection.ids);
  const byId = new Map(r.etfs.map((e) => [e.id, e]));
  const rows = r.selection.rows.filter((x) => x.grid?.length > 1);
  const datasets = rows.map((x) => ({
    label: tickerOf(byId.get(x.id) || { label: x.id }),
    data: x.grid.map((d, j) => ({ x: Date.parse(`${d}T00:00:00Z`), y: x.gap[j] })),
    borderColor: color.get(x.id),
    backgroundColor: color.get(x.id),
    borderWidth: 2,
    pointRadius: 0,
    tension: 0.2,
  }));
  const xs = datasets.flatMap((d) => d.data.map((p) => p.x));
  const span = (Math.max(...xs) - Math.min(...xs)) / (365.25 * 86400000);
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
        legend: { display: false },
        tooltip: { callbacks: { title: (items) => day(new Date(items[0].parsed.x).toISOString().slice(0, 10)), label: (c) => `${c.dataset.label} : ${signed(c.parsed.y)}` } },
      },
      scales: {
        x: {
          type: 'linear',
          min: Math.min(...xs),
          max: Math.max(...xs),
          ticks: {
            color: muted,
            maxTicksLimit: 6,
            callback: (v) => (span < 2 ? new Date(v).toLocaleDateString(locale(), { month: 'short', year: '2-digit', timeZone: 'UTC' }) : new Date(v).getUTCFullYear()),
          },
          grid: { color: grid },
        },
        y: { ticks: { color: muted, callback: (v) => `${num(v, 1)} %` }, grid: { color: (c) => (c.tick?.value === 0 ? muted : grid) } },
      },
    },
  });
}

/**
 * Branche les actions de la carte (site et appli). `st` est l'état de la carte
 * ({ key, data, selected, picker, busy, error, message }) ; `render()` redessine, `reload()` recharge.
 */
export function bindTracking(box, { api, st, render, reload, useInBacktest = null, onUse = null }) {
  if (!box) return;
  const k = st.key;
  const call = async (body) => {
    st.busy = true;
    st.error = '';
    render();
    try {
      await api(`/api/indices/${encodeURIComponent(k)}/tracking`, body);
      return true;
    } catch (err) {
      st.error = err.message;
      return false;
    } finally {
      st.busy = false;
    }
  };
  for (const b of box.querySelectorAll('[data-td-toggle]')) {
    b.addEventListener('click', () => {
      const id = b.dataset.tdToggle;
      const cur = st.data?.selection?.ids || [];
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      if (!next.length) return; // au moins un ETF coché
      st.selected = next;
      // Coche visible tout de suite, chiffres à la réponse.
      if (st.data?.selection) st.data.selection = { ...st.data.selection, ids: next };
      reload();
    });
  }
  box.querySelector('[data-td-picker]')?.addEventListener('click', async () => {
    st.picker = { ...(st.picker || {}), open: !st.picker?.open };
    render();
    if (st.picker.open && !st.picker.data && !st.picker.loading) {
      st.picker.loading = true;
      render();
      try {
        st.picker.data = await api(`/api/indices/${encodeURIComponent(k)}/tracking-universe`);
      } catch {
        st.picker.error = true;
      }
      st.picker.loading = false;
      if (st.key === k) render();
    }
  });
  const q = box.querySelector('[data-td-query]');
  // Filtre sur place (sans redessiner : le clavier du téléphone resterait ouvert).
  q?.addEventListener('input', () => {
    st.picker.query = q.value;
    const needle = q.value.trim().toLowerCase();
    let shown = 0;
    for (const li of box.querySelectorAll('[data-td-hay]')) {
      li.hidden = !!needle && !li.dataset.tdHay.includes(needle);
      if (!li.hidden) shown++;
    }
    const none = box.querySelector('[data-td-nohit]');
    if (none) none.hidden = shown > 0;
  });
  const add = async (isin, leverage) => {
    if (await call({ op: 'add', isin, leverage })) {
      st.selected = [...new Set([...(st.data?.selection?.ids || []), isin])];
      st.picker = { ...(st.picker || {}), open: false, query: '' };
      reload();
    } else render();
  };
  for (const b of box.querySelectorAll('[data-td-add-isin]')) b.addEventListener('click', () => add(b.dataset.tdAddIsin, Number(b.dataset.tdAddLev) || 1));
  box.querySelector('[data-td-add]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    add(f.elements['td-isin'].value.trim().toUpperCase(), Number(f.elements['td-lev'].value) || 1);
  });
  for (const b of box.querySelectorAll('[data-td-remove]')) {
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const isin = b.dataset.tdRemove;
      if (await call({ op: 'remove', isin })) {
        st.selected = (st.data?.selection?.ids || []).filter((x) => x !== isin);
        if (!st.selected.length) st.selected = null;
        reload();
      } else render();
    });
  }
  for (const b of box.querySelectorAll('[data-td-use]')) {
    b.addEventListener('click', () => {
      const r = st.data;
      const row = r?.etfs.find((x) => x.id === b.dataset.tdUse);
      const td = backtestTd(row);
      if (!row || td === null || !useInBacktest) return;
      useInBacktest(tdKey(r.benchmarkKey || r.indexKey, row.leverage), td);
      st.message = tr(`The backtest now uses ${td.toLocaleString(locale())} %/yr for ${r.benchmark.label} ×${row.leverage} (strategy “My target”).`, `Le backtest utilise maintenant ${td.toLocaleString(locale())} %/an pour ${r.benchmark.label} ×${row.leverage} (stratégie « Ma cible »).`);
      onUse?.();
      render();
    });
  }
}
