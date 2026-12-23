// Personal & Tax Profile card in Settings.

import {
  deriveProfile,
  HOUSEHOLD_LABELS,
  RISK_PROFILE_LABELS,
  SAFETY_AVERAGES,
  safetyNetAverage,
  safetyNetBasis,
  TMI_VALUES,
} from '/patrimoine-indicators.js';
import { isPrecaution } from '/patrimoine-model.js';
import { labelHousehold, labelRiskProfile, tr } from '/i18n-client.js';
import { safetyAccountsHtml, SAFETY_BASIS_LABELS } from '/safety-net-ui.js';

const $ = (sel, root = document) => root.querySelector(sel);

export function initIndicators(ctx) {
  const { esc } = ctx;
  const st = { profileSaved: '' };

  function renderProfileCard() {
    const box = $('#profile-card');
    if (!box) return;
    const p = ctx.settings()?.profile || {};
    const derived = deriveProfile(p, ctx.settings()?.rente || {});
    const notSet = tr('Not set', 'Non renseigné');
    const tmiOpts = `<option value="">${esc(notSet)}</option>${TMI_VALUES.map((v) => `<option value="${v}" ${Number(p.tmi) === v && p.tmi !== null && p.tmi !== '' ? 'selected' : ''}>${v}%</option>`).join('')}`;
    const hhOpts = `<option value="">${esc(notSet)}</option>${Object.keys(HOUSEHOLD_LABELS).map((k) => `<option value="${k}" ${p.household === k ? 'selected' : ''}>${esc(labelHousehold(k))}</option>`).join('')}`;
    const riskOpts = `<option value="">${esc(notSet)}</option>${Object.keys(RISK_PROFILE_LABELS).map((k) => `<option value="${k}" ${p.riskProfile === k ? 'selected' : ''}>${esc(labelRiskProfile(k))}</option>`).join('')}`;

    box.innerHTML = `<p class="small muted">${esc(tr('Stored locally in your SQLite database (tax profile, income, and safety net target). All fields are optional.', 'Ces données restent locales dans votre base SQLite (situation fiscale, revenus et profil de risque). Aucun champ n’est obligatoire.'))}</p>
      <form id="profile-form" class="param-grid">
        <label>${esc(tr('Birth date', 'Date de naissance'))} <input type="date" name="birthDate" value="${esc(p.birthDate || '')}"></label>
        <label>${esc(tr('Household', 'Foyer fiscal'))} <select name="household">${hhOpts}</select></label>
        <label>${esc(tr('Tax shares (FR)', 'Parts fiscales'))} <input type="number" step="0.25" min="1" max="12" name="taxParts" value="${p.taxParts ?? ''}"></label>
        <label>${esc(tr('Dependents', 'Personnes à charge'))} <input type="number" step="1" min="0" max="15" name="dependents" value="${p.dependents ?? ''}"></label>
        <label>${esc(tr('Marginal tax rate (%)', 'TMI (%)'))} <select name="tmi">${tmiOpts}</select></label>
        <label>${esc(tr('Annual gross income (€)', 'Revenu brut annuel (€)'))} <input type="number" step="100" min="0" class="money" name="annualGrossIncome" value="${p.annualGrossIncome ?? ''}"></label>
        <label>${esc(tr('Monthly net before tax (€)', 'Net mensuel avant impôt (€)'))} <input type="number" step="10" min="0" class="money" name="monthlyNetBeforeTax" value="${p.monthlyNetBeforeTax ?? ''}"></label>
        <label>${esc(tr('Withholding tax rate (%)', 'Taux PAS (%)'))} <input type="number" step="0.1" min="0" max="60" name="withholdingRatePct" value="${p.withholdingRatePct ?? ''}"></label>
        <label>${esc(tr('Target retirement age', 'Âge cible retraite'))} <input type="number" step="1" min="40" max="85" name="retirementAge" value="${p.retirementAge ?? ''}"></label>
        <label>${esc(tr('Risk profile', 'Profil de risque'))} <select name="riskProfile">${riskOpts}</select></label>
        <h3 class="profile-sub" id="profile-safety">${esc(tr('Safety net', 'Matelas de sécurité'))}</h3>
        <div class="profile-sub"><p class="small muted">${esc(tr('Accounts that hold your emergency savings:', 'Comptes qui forment votre épargne de précaution :'))}</p>${safetyAccountsHtml(ctx.positions(), { euro: (v) => ctx.euro(v, 0), attr: 'data-sn-acc' })}</div>
        <label>${esc(tr('Target (months)', 'Cible (mois)'))} <input type="number" step="1" min="1" max="36" name="safetyNetMonths" value="${p.safetyNetMonths ?? 6}"></label>
        <label>${esc(tr('Spending taken into account', 'Dépenses prises en compte'))} <select name="safetyNetBasis">${SAFETY_BASIS_LABELS().map(([v, l]) => `<option value="${v}" ${safetyNetBasis(p) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>${esc(tr('Average over', 'Moyenne sur'))} <select name="safetyNetAverage">${SAFETY_AVERAGES.map((n) => `<option value="${n}" ${safetyNetAverage(p) === n ? 'selected' : ''}>${n} ${esc(tr('complete months', 'mois complets'))}</option>`).join('')}</select></label>
        <label>${esc(tr('Fixed amount (€/mo)', 'Montant fixe (€/mois)'))} <input type="number" step="10" min="0" class="money" name="monthlyEssentialOverride" value="${p.monthlyEssentialOverride ?? ''}"></label>
        <p class="small muted profile-sub">${esc(tr('Spending comes from the Budget page, except savings, investments and internal transfers. A fixed amount replaces it.', 'Les dépenses viennent du Budget, hors épargne, investissement et virements internes. Un montant fixe les remplace.'))}</p>
        <div class="profile-actions">
          <button type="submit" class="btn-primary">${esc(tr('Save profile', 'Enregistrer le profil'))}</button>
          ${derived?.monthlyNetIncome !== null && derived?.monthlyNetIncome !== undefined ? `<span class="small muted">${esc(tr('Estimated net after tax:', 'Net après impôt calculé :'))} <strong>${esc(ctx.euro(derived.monthlyNetIncome, 0))}/${esc(tr('mo', 'mois'))}</strong>${derived.age !== null ? ` · ${derived.age} ${esc(tr('yrs', 'ans'))}` : ''}</span>` : ''}
          ${st.profileSaved ? `<span class="small pos">${esc(st.profileSaved)}</span>` : ''}
        </div>
      </form>`;
  }

  const optN = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

  // Montant fixe saisi : c'est lui qui sert, sans avoir à changer aussi la liste.
  document.addEventListener('input', (e) => {
    const form = e.target.closest?.('#profile-form');
    if (form && e.target.name === 'monthlyEssentialOverride' && Number(e.target.value) > 0) form.elements.safetyNetBasis.value = 'manual';
  });

  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'profile-form') return;
    e.preventDefault();
    const fd = new FormData(e.target);
    ctx.settings().profile = {
      birthDate: fd.get('birthDate') || null,
      household: fd.get('household') || null,
      taxParts: optN(fd.get('taxParts')),
      dependents: optN(fd.get('dependents')),
      tmi: optN(fd.get('tmi')),
      annualGrossIncome: optN(fd.get('annualGrossIncome')),
      monthlyNetBeforeTax: optN(fd.get('monthlyNetBeforeTax')),
      withholdingRatePct: optN(fd.get('withholdingRatePct')),
      retirementAge: optN(fd.get('retirementAge')),
      riskProfile: fd.get('riskProfile') || null,
      safetyNetMonths: optN(fd.get('safetyNetMonths')) ?? 6,
      monthlyEssentialOverride: optN(fd.get('monthlyEssentialOverride')),
      safetyNetBasis: fd.get('safetyNetBasis') || null,
      safetyNetAverage: optN(fd.get('safetyNetAverage')) ?? 6,
    };
    let ticked = false;
    for (const box of e.target.querySelectorAll('[data-sn-acc]')) {
      const p = ctx.positions()[Number(box.dataset.snAcc)];
      if (!p || isPrecaution(p) === box.checked) continue;
      p.precaution = box.checked;
      ticked = true;
    }
    if (ticked) ctx.savePositions();
    ctx.saveSettings();
    st.profileSaved = tr('Profile saved.', 'Profil enregistré.');
    renderProfileCard();
  });

  return {
    renderProfileCard,
    reset() {
      st.profileSaved = '';
    },
  };
}
