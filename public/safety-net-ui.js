// Matelas de sécurité : jauge et textes communs à l'ordinateur (/patrimoine) et au mobile (/app).
// Les chiffres viennent du serveur (GET /api/patrimoine/:id/indicators → safetyNet).

import { locale, tr } from '/i18n-client.js';
import { canBePrecaution, isClosedLine, isPrecaution, positionValue } from '/patrimoine-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v) => Number(v).toLocaleString(locale(), { maximumFractionDigits: 1 });

/** « 6 mois », « 1,5 mois ». */
export const monthsLabel = (v) => `${num(v)} ${tr(v === 1 ? 'month' : 'months', 'mois')}`;

/** État de la jauge : cible atteinte, en bonne voie (au moins la moitié), sinon bas. */
export function safetyState(sn) {
  if (sn?.coverageMonths === null || sn?.coverageMonths === undefined) return 'none';
  if (sn.coverageMonths >= sn.targetMonths) return 'ok';
  return sn.coverageMonths >= sn.targetMonths / 2 ? 'mid' : 'low';
}

/**
 * Jauge : barre remplie jusqu'aux mois couverts, repère à la cible. La cible reste au plus aux deux
 * tiers de la barre pour qu'un matelas supérieur à la cible se voie ; au-delà, l'échelle s'étire.
 */
export function safetyGaugeHtml(sn) {
  const state = safetyState(sn);
  if (state === 'none') return '';
  const scale = Math.max(sn.targetMonths * 1.5, sn.coverageMonths);
  const at = (v) => Math.min(100, Math.max(0, (v / scale) * 100)).toFixed(1);
  const label = tr(`${monthsLabel(sn.coverageMonths)} covered, target ${monthsLabel(sn.targetMonths)}`, `${monthsLabel(sn.coverageMonths)} couverts, cible ${monthsLabel(sn.targetMonths)}`);
  return `<div class="sn-bar ${state}" role="img" aria-label="${esc(label)}"><i class="fill" style="width:${at(sn.coverageMonths)}%"></i><i class="tgt" style="left:${at(sn.targetMonths)}%"></i></div>`;
}

/**
 * Carte commune : mois couverts, cible, jauge et montants comparés. euro : format de la page
 * (montants masqués compris). attrs : attributs du bouton (ouverture du détail). Dépense mensuelle
 * inconnue : invitation à la choisir s'il y a une épargne de sécurité, sinon rien.
 */
export function safetyCardHtml(sn, { euro, attrs = '' }) {
  const head = `<span class="l">${esc(tr('Safety net', 'Matelas de sécurité'))}<span class="go" aria-hidden="true">›</span></span>`;
  if (safetyState(sn) !== 'none' && !(sn.value > 0)) {
    return `<button type="button" class="k sn-card" ${attrs}>${head}<span class="s">${esc(tr('Tick the accounts that hold your emergency savings.', 'Cochez les comptes qui contiennent votre épargne de précaution.'))}</span></button>`;
  }
  if (safetyState(sn) === 'none') {
    if (!(sn?.value > 0)) return '';
    return `<button type="button" class="k sn-card" ${attrs}>${head}<span class="s">${esc(tr(`${euro(sn.value)} saved. Enter your monthly spending to see how long it lasts.`, `${euro(sn.value)} de côté. Indiquez vos dépenses mensuelles pour savoir combien de temps il tiendrait.`))}</span></button>`;
  }
  return `<button type="button" class="k sn-card" ${attrs}>
    ${head}
    <span class="sn-top"><span class="v">${esc(monthsLabel(sn.coverageMonths))}</span><span class="s">${esc(tr(`target ${num(sn.targetMonths)}`, `sur ${num(sn.targetMonths)} visés`))}</span></span>
    ${safetyGaugeHtml(sn)}
    <span class="s">${esc(tr(`${euro(sn.value)} saved · ${euro(sn.monthlyEssential)} spent per month`, `${euro(sn.value)} de côté · ${euro(sn.monthlyEssential)} dépensés par mois`))}</span>
  </button>`;
}

/** Liste à cocher des comptes qui forment l'épargne de précaution. attr : attribut qui porte l'indice du compte. */
export function safetyAccountsHtml(positions, { euro, attr }) {
  const rows = (positions || [])
    .map((p, i) => ({ p, i, v: positionValue(p) }))
    .filter(({ p }) => canBePrecaution(p) && !isClosedLine(p))
    .sort((a, b) => b.v - a.v);
  if (!rows.length) return `<p class="note flush small muted">${esc(tr('No cash account or euro fund outside the long-term portfolio yet.', 'Aucun compte de liquidités ni fonds euros hors du portefeuille long terme.'))}</p>`;
  return `<div class="sn-accounts" role="group" aria-label="${esc(tr('Emergency savings accounts', 'Comptes de l’épargne de précaution'))}">${rows.map(({ p, i, v }) => {
    const env = p.envelope && p.envelope.toLowerCase() !== String(p.label || '').toLowerCase() ? `<small class="muted">${esc(p.envelope)}</small>` : '';
    return `<label class="sn-acc"><input type="checkbox" ${attr}="${i}" ${isPrecaution(p) ? 'checked' : ''}><span class="n">${esc(p.label || tr('Untitled', 'Sans nom'))}${env}</span><span class="a">${esc(euro(v))}</span></label>`;
  }).join('')}</div>`;
}

export const SAFETY_BASIS_LABELS = () => [['all', tr('All', 'Toutes')], ['essential', tr('Essential', 'Essentielles')], ['manual', tr('Fixed amount', 'Montant fixe')]];

/** Phrase qui explique la dépense mensuelle retenue. */
export function safetyBasisNote(sn, basis) {
  if (basis === 'manual') return tr('Your own figure, whatever the Budget page says.', 'Votre propre chiffre, sans tenir compte du Budget.');
  const months = sn?.basis === basis && sn.essentialMonthsCount ? tr(` Averaged over ${sn.essentialMonthsCount} complete months.`, ` Moyenne sur ${sn.essentialMonthsCount} mois complets.`) : '';
  if (sn?.basis === basis && sn.essentialSource === 'none') return tr('At least 2 complete months of Budget transactions are needed.', 'Il faut au moins 2 mois complets d’opérations dans le Budget.');
  if (basis === 'essential') return tr(`Budget categories marked “Essential” only.${months}`, `Seulement les catégories du Budget marquées « Essentielle ».${months}`);
  return tr(`Every Budget expense, except savings, investments and internal transfers.${months}`, `Toutes les dépenses du Budget, hors épargne, investissement et virements internes.${months}`);
}
