// Calendrier des abonnements (Budget > Abos), partagé par le site /patrimoine et l'appli /app.
// Le calcul (échéances, salaire, abonnements hors du mois) vient de subscriptionCalendar (budget-model.js) ;
// ce module ne fait que le rendu HTML. Les classes CSS sont .subcal-* (patrimoine.css et mobile.css).

import { debitDate, estimateSalaryDate, subscriptionCalendar } from '/budget-model.js';
import { merchantLogoHtml } from '/merchant-logos.js';
import { locale, tr } from '/i18n-client.js';

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ucfirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const monthTitle = (ym) => ucfirst(new Date(`${ym}-01T12:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }));
const dayTitle = (iso) => ucfirst(new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }));
const shortDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'short', timeZone: 'UTC' });
const weekdays = () => {
  // 7 décembre 2026 = lundi.
  return Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2026, 11, 7 + i, 12)).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' }).replace('.', ''));
};

/** Logo de l'organisme, sinon pictogramme de la catégorie. */
export function subscriptionLogo(item, catLogo, cls = 'logo', { recurring = false } = {}) {
  return merchantLogoHtml(item, { cls, fallback: catLogo(item.categoryId, { recurring, cls }) });
}

/** Jour sélectionné par défaut : aujourd'hui dans le mois courant, sinon le premier jour avec un prélèvement. */
function defaultDay(cal) {
  const cells = cal.weeks.flat().filter((c) => c.inMonth);
  return (cells.find((c) => c.isToday) || cells.find((c) => c.items.length || c.salary) || cells[0])?.date || null;
}

/**
 * HTML du calendrier + détail du jour + abonnements hors du mois.
 * opts : { recurring (réponse /budget/recurring), yearMonth, selectedDay, today, euro(n, dec), catLogo(catId, opts),
 *          maxLogos (pastilles par case), showAmounts (montant du jour dans la case), openAttr (attribut pour ouvrir un abonnement) }
 */
export function subscriptionCalendarHtml({
  recurring, yearMonth, selectedDay = null, today, euro, catLogo, maxLogos = 2, showAmounts = false, openAttr = null, cadenceLabel = (c) => c,
}) {
  const esc = escHtml;
  const cal = subscriptionCalendar({ items: recurring?.items || [], salary: recurring?.salary || null, yearMonth, today });
  const ym = cal.yearMonth;
  const sel = selectedDay && selectedDay.slice(0, 7) === ym ? selectedDay : defaultDay(cal);
  const logo = (x, cls = 'logo') => subscriptionLogo(x, catLogo, cls);
  const openA = (id) => (openAttr ? ` ${openAttr}="${esc(id)}"` : '');

  const cellHtml = (c) => {
    const classes = ['subcal-cell'];
    if (!c.inMonth) classes.push('out');
    if (c.isToday) classes.push('today');
    if (c.isPast && !c.isToday) classes.push('past');
    if (c.salary) classes.push(`salary salary-${c.salary}`);
    if (c.date === sel && c.inMonth) classes.push('sel');
    if (c.items.length) classes.push('has-items');
    const room = c.salary ? maxLogos - 1 : maxLogos;
    const shown = c.items.slice(0, c.items.length > room ? Math.max(1, room - 1) : room);
    const more = c.items.length - shown.length;
    const label = [
      dayTitle(c.date),
      ...c.items.map((x) => `${x.label} ${euro(x.amount, 2)}`),
      c.salary ? (c.salary === 'received' ? tr('payday', 'salaire reçu') : tr('expected payday', 'salaire estimé')) : '',
    ].filter(Boolean).join(' · ');
    const inner = `<span class="subcal-num">${c.day}</span>
      ${c.inMonth && (c.items.length || c.salary) ? `<span class="subcal-logos">${c.salary ? `<span class="subcal-pay" title="${esc(c.salary === 'received' ? tr('Salary received', 'Salaire reçu') : tr('Expected payday', 'Salaire estimé'))}">€</span>` : ''}${shown.map((x) => `<span class="subcal-lg st-${esc(x.state)}">${logo(x, 'logo sm')}</span>`).join('')}${more > 0 ? `<span class="subcal-more">+${more}</span>` : ''}</span>` : ''}
      ${showAmounts && c.inMonth && (c.expense || c.income) ? `<span class="subcal-amt${c.income && !c.expense ? ' pos' : ''}">${c.expense ? esc(euro(c.expense, 0)) : `+${esc(euro(c.income, 0))}`}</span>` : ''}`;
    return c.inMonth
      ? `<button type="button" class="${classes.join(' ')}" data-subcal-day="${c.date}" aria-label="${esc(label)}"${c.date === sel ? ' aria-pressed="true"' : ''}>${inner}</button>`
      : `<div class="${classes.join(' ')}" aria-hidden="true">${inner}</div>`;
  };

  const selCell = cal.weeks.flat().find((c) => c.date === sel);
  const stateTxt = (s) => (s === 'paid' ? tr('Debited', 'Prélevé') : s === 'late' ? tr('Late', 'En retard') : tr('Upcoming', 'À venir'));
  const detailRows = selCell ? [
    ...(selCell.salary ? [`<div class="subcal-row salary"><span class="subcal-pay-lg">€</span><span class="subcal-row-l"><b>${esc(selCell.salary === 'received' ? tr('Salary received', 'Salaire reçu') : tr('Expected payday', 'Salaire estimé'))}</b><small>${esc(selCell.salary === 'received' ? tr('Credited this day', 'Versé ce jour-là') : tr('Based on previous months', 'D’après les mois précédents'))}</small></span></div>`] : []),
    ...selCell.items.map((x) => `<${openAttr ? 'button type="button"' : 'div'} class="subcal-row"${openA(x.id)}>
        ${logo(x)}
        <span class="subcal-row-l"><b>${esc(x.label)}</b><small>${esc(cadenceLabel(x.cadence))} · <span class="st-${esc(x.state)}">${esc(stateTxt(x.state))}</span></small></span>
        <span class="subcal-row-r ${x.direction === 'income' ? 'pos' : ''}">${x.direction === 'income' ? '+' : ''}${esc(euro(x.amount, 2))}</span>
      </${openAttr ? 'button' : 'div'}>`),
  ] : [];

  const nextSalary = recurring?.salary?.next;
  const head = `<div class="subcal-head">
      <button type="button" class="subcal-nav" data-subcal-nav="-1" aria-label="${esc(tr('Previous month', 'Mois précédent'))}">‹</button>
      <div class="subcal-title">
        <strong>${esc(monthTitle(ym))}</strong>
        <small>${esc(tr(`${euro(cal.expenseTotal, 0)} this month`, `${euro(cal.expenseTotal, 0)} ce mois-ci`))}${cal.remainingExpense > 0 && cal.remainingExpense < cal.expenseTotal ? ` · ${esc(tr(`${euro(cal.remainingExpense, 0)} to come`, `${euro(cal.remainingExpense, 0)} à venir`))}` : ''}</small>
      </div>
      ${cal.isCurrentMonth ? '<span class="subcal-nav-sp"></span>' : `<button type="button" class="subcal-today" data-subcal-nav="0">${esc(tr('Today', 'Aujourd’hui'))}</button>`}
      <button type="button" class="subcal-nav" data-subcal-nav="1" aria-label="${esc(tr('Next month', 'Mois suivant'))}">›</button>
    </div>`;

  const legend = `<div class="subcal-legend">
      <span><i class="lg-today"></i>${esc(tr('Today', 'Aujourd’hui'))}</span>
      ${nextSalary ? `<span><i class="lg-pay">€</i>${esc(tr(`Next salary ≈ ${shortDate(nextSalary)}`, `Prochain salaire ≈ ${shortDate(nextSalary)}`))}</span>` : `<span class="muted">${esc(tr('No salary detected yet', 'Aucun salaire détecté'))}</span>`}
    </div>`;

  const off = cal.offMonth;
  const offHtml = off.length ? `<div class="subcal-off">
      <h3>${esc(tr('Not billed this month', 'Pas de prélèvement ce mois-ci'))} <span class="muted">(${off.length})</span></h3>
      <div class="subcal-off-list">${off.map((x) => `<${openAttr ? 'button type="button"' : 'div'} class="subcal-row"${openA(x.id)}>
        ${logo(x)}
        <span class="subcal-row-l"><b>${esc(x.label)}</b><small>${esc(cadenceLabel(x.cadence))}${x.nextDueDate ? ` · ${esc(tr('next', 'prochain'))} ${esc(shortDate(debitDate(x)))}` : ''}</small></span>
        <span class="subcal-row-r">${esc(euro(x.amount, 2))}<small>${esc(euro(x.monthlyEquivalent ?? x.amount, 2))}/${esc(tr('mo', 'mois'))}</small></span>
      </${openAttr ? 'button' : 'div'}>`).join('')}</div>
    </div>` : '';

  return `<div class="subcal" data-subcal data-subcal-month="${ym}">
      ${head}
      ${legend}
      <div class="subcal-grid" role="grid">
        ${weekdays().map((w) => `<div class="subcal-wd">${esc(w)}</div>`).join('')}
        ${cal.weeks.flat().map(cellHtml).join('')}
      </div>
      ${selCell ? `<div class="subcal-detail">
        <div class="subcal-detail-h">${esc(dayTitle(selCell.date))}${selCell.expense ? ` <span class="muted">· ${esc(euro(selCell.expense, 2))}</span>` : ''}</div>
        ${detailRows.length ? detailRows.join('') : `<p class="subcal-empty muted">${esc(tr('Nothing billed this day.', 'Aucun prélèvement ce jour-là.'))}</p>`}
      </div>` : ''}
    </div>
    ${offHtml}`;
}

export { estimateSalaryDate };
