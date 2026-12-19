// Settings page for the Wealth Lens mobile app (gear icon):
// appearance & language, quotes, open banking, notifications, monthly report,
// mobile widget, alert thresholds, AI access (MCP), accounts/brokers/logos,
// profiles CRUD, projection, and backup/import.
import { ACCOUNT_KINDS, accountList, FEE_KINDS, FEE_PERIODS, positionKey } from '/patrimoine-ledger.js';
import { envelopeLogo, INSTITUTION_LIST, logoHtml } from '/brand-logos.js';
import {
  $, api, base, chev, clearPeopleCache, confirmTap, ANDROID_PACKAGE, DEFAULT_PERSON, PEOPLE, PERSON, PERSON_NAME,
  switchPerson, dateTime, dayText, deName, esc, euro, getLang, hooks, labelAccountKind, labelCountry, locale, num,
  onSheetRender, openSheet, pct, plural, refreshSheet, save, seg, setLang, sheetOpen, state, t, toast, tr,
} from '/mobile-core.js';
import { labelMcpScope, labelSector } from '/i18n-client.js';
import { drawLensDonuts, lensDonutsHtml, updateLensCompanyCard } from '/lens-donut.js';
import { projectionSheet } from '/mobile-avenir.js';
import { bindTracking, drawTrackingChart, loadTracking, trackingHtml } from '/tracking-ui.js';
import { profileSheet } from '/mobile-indicators.js';
import {
  createMobileUpdatesClient, detectMobileBrowser, dismissAppInstallBanner, isAppInstallDismissed,
  mobileAppInstallInfo, reloadFreshApp, renderChangelogHtml, waitForRestart,
} from '/updates-ui.js';

const updatesClient = createMobileUpdatesClient();

const local = {
  widgetKey: null, widget: null, widgetDetail: null, widgetMsg: '', widgetBusy: false,
  bank: null, bankError: '', bankBusy: false, bankMessage: '', banks: null,
  push: { subscribed: false, people: [], endpoint: null, error: null, busy: false }, pushLoaded: false,
  report: null, reportMsg: '', reportBusy: false,
  account: null,
  customLogos: null, customLogosLoaded: false, logoMsg: '', logoBusy: false,
  profilesBusy: false, profilesErr: '',
  mcp: null, mcpError: '', mcpBusy: false, mcpToken: null,
  auth: null, authError: '', authOk: '', authBusy: false,
  updates: null, updatesBusy: false, updatesMsg: '', updatesErr: '',
  indices: null, indicesCadence: 'daily', indicesErr: '', indicesBusy: false,
  idxKey: null, idxDetail: null, idxLoading: false, idxSyncing: false, idxWatchBusy: false,
  idxErr: '', idxMsg: '', idxLogos: null, idxOpen: {}, idxFilter: {}, idxSearchOpen: false, idxGeo: 'country',
  idxRebDate: null, idxRebDetail: null, idxRebLoading: false,
  idxFundDate: null, idxFundDetail: null, idxFundLoading: false,
  idxTd: { key: null, data: null, loading: false, error: '', busy: false, message: '', open: false, scroll: false }, idxTdChart: null, idxTdPick: false,
  idxCmpA: 'msci_world', idxCmpB: 'sp500', idxCmpData: null, idxCmpLoading: false, idxCmpErr: '', idxCmpTab: 'companies', idxCmpQuery: '',
};

// ------------------------------------------------------------------ page

function themeChoice() {
  const tMode = document.documentElement.dataset.theme;
  return tMode === 'light' || tMode === 'dark' ? tMode : 'auto';
}

const row = (open, title, sub, icon = '') => `<button type="button" class="mrow" data-rg-open="${open}">${icon ? `<span class="mi" aria-hidden="true">${icon}</span>` : ''}<span class="mt">${title}${sub ? `<small>${sub}</small>` : ''}</span>${chev}</button>`;
const ICON = (d) => `<svg viewBox="0 0 22 22">${d}</svg>`;

export function render() {
  if (!local.bank && !local.bankError) loadBank();
  if (!local.pushLoaded) loadPush();
  if (!local.auth && !local.authError) loadAuth();
  const own = PERSON === DEFAULT_PERSON;
  if (own && !local.report) loadReport();
  if (own && !local.widget) loadWidget();
  const d = state.data;
  const at = d.pricesAt;
  const accounts = accountList({ positions: d.positions, movements: d.movements || [], accounts: d.accounts || [] });
  const b = local.bank;
  const bankSub = !b ? t('loading') : !b.configured ? tr('Not configured on server', 'Non configuré sur le serveur') : b.links.length
    ? `${b.links.map((l) => l.aspsp).join(', ')}${b.links.some((l) => l.status === 'expired' || l.daysLeft <= 14) ? tr(' · renewal needed', ' · accès à renouveler') : ''}`
    : tr('No bank connected', 'Aucune banque connectée');
  const a = d.settings.alerts || {};
  const prof = d.settings.profile || {};
  const profSub = [
    prof.tmi !== null && prof.tmi !== undefined ? `${tr('Tax bracket', 'TMI')} ${prof.tmi}\u00A0%` : '',
    prof.safetyNetMonths ? `${tr('Safety net', 'Matelas')} ${prof.safetyNetMonths} ${tr('mo', 'mois')}` : '',
  ].filter(Boolean).join(' · ') || tr('Tax rate, income, safety net', 'TMI, revenus, matelas de sécurité');
  const r = local.report;
  const profilesSub = `${PEOPLE.length} ${tr(PEOPLE.length > 1 ? 'profiles' : 'profile', PEOPLE.length > 1 ? 'profils' : 'profil')} · ${esc(PERSON_NAME || '—')}`;
  const au = local.auth;
  const totpTag = au?.totp?.enabled || au?.totpEnabled ? ' + 2FA' : '';
  const authSub = !au ? t('loading') : au.enabled
    ? (au.source === 'env'
      ? tr(`Locked via server .env${totpTag}`, `Verrouillé via .env serveur${totpTag}`)
      : tr(`Password${totpTag} active · ${(au.sessions || []).length} session(s)`, `Mot de passe${totpTag} actif · ${(au.sessions || []).length} session(s)`))
    : au.cfAccess ? tr('Protected by Cloudflare Access', 'Protégé par Cloudflare Access')
      : au.exposedWithoutAuth ? tr('Warning: exposed without password', 'Attention : exposé sans mot de passe')
        : tr('Open (local access)', 'Ouvert (accès local)');

  $('#main').innerHTML = `<section class="screen">
    ${au?.exposedWithoutAuth ? `<div class="card" style="border-color:rgba(217,119,6,.55);margin-bottom:14px">
      <p class="small"><b>${esc(tr('Instance exposed without password', 'Instance exposée sans mot de passe'))}</b></p>
      <p class="note" style="margin-top:4px">${esc(tr('PUBLIC_HOSTS is set without built-in password or Cloudflare Access.', 'PUBLIC_HOSTS est défini sans mot de passe intégré ni Cloudflare Access.'))}</p>
      <button type="button" class="btn block primary" style="margin-top:8px" data-rg-open="security">${esc(tr('Set a password', 'Définir un mot de passe'))}</button>
    </div>` : ''}
    <h2>${esc(tr('Appearance', 'Apparence'))}</h2>
    <div class="card">
      <div class="field first">${esc(tr('Theme', 'Thème'))}${seg('data-theme-set', [['auto', tr('System', 'Système')], ['light', tr('Light', 'Clair')], ['dark', tr('Dark', 'Sombre')]], themeChoice())}</div>
      <div class="field">${esc(tr('Language', 'Langue'))}${seg('data-lang-set', [['en', 'English'], ['fr', 'Français']], getLang())}</div>
    </div>
    <h2>${esc(tr('Quotes', 'Cours'))}</h2>
    <div class="card">
      <div class="srow first"><span>${esc(tr('Last update', 'Derniers cours'))}</span><b>${at ? dateTime(at) : esc(tr('never updated', 'jamais mis à jour'))}</b></div>
      <button type="button" class="btn block primary" data-refresh>${esc(tr('Refresh quotes', 'Mettre à jour les cours'))}</button>
      <p class="note">${esc(tr('Quotes also refresh automatically when opening the app (at most every 10 minutes during trading hours) and each evening at market close.', 'Les cours se mettent aussi à jour seuls à l’ouverture de l’appli (au plus toutes les 10 minutes en bourse) et chaque soir à la clôture.'))}</p>
    </div>
    ${bankCard()}
    <h2>${esc(tr('Tracking & Integrations', 'Suivi'))}</h2>
    <div class="menu card flush">
      ${row('security', esc(tr('Security & Password', 'Sécurité & Mot de passe')), esc(authSub), ICON('<rect x="4" y="10" width="14" height="9" rx="2"/><path d="M7 10V7a4 4 0 0 1 8 0v3"/>'))}
      ${isNativeApp() ? `<a class="mrow" href="wealth-lens://server" style="text-decoration:none;color:inherit"><span class="mi" aria-hidden="true">${ICON('<circle cx="11" cy="11" r="8"/><path d="M3 11h16M11 3a12 12 0 0 1 0 16M11 3a12 12 0 0 0 0 16"/>')}</span><span class="mt">${esc(tr('Server URL', 'URL du serveur'))}<small>${esc(location.origin)}</small></span>${chev}</a>` : ''}
      ${row('bank', esc(tr('Bank accounts', 'Comptes bancaires')), esc(bankSub), ICON('<rect x="3" y="8" width="16" height="10" rx="1.5"/><path d="M2 8l9-5 9 5"/><path d="M7 11v4M11 11v4M15 11v4"/>'))}
      ${row('push', esc(tr('Notifications', 'Notifications')), local.push.subscribed ? esc(tr('Enabled on this device', 'Activées sur ce téléphone')) : esc(tr('Disabled on this device', 'Désactivées sur ce téléphone')), ICON('<path d="M6 9a5 5 0 0 1 10 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M9.5 18a1.6 1.6 0 0 0 3 0"/>'))}
      ${own ? row('report', esc(tr('Monthly email report', 'Bilan mensuel par email')), !r ? t('loading') : !r.configured ? esc(tr('SMTP not configured', 'Envoi non configuré')) : r.enabled ? `${tr('1st of each month', 'Le 1<sup>er</sup> du mois')} · ${esc(r.to)}` : esc(tr('Disabled', 'Désactivé')), ICON('<rect x="3" y="5" width="16" height="12" rx="2"/><path d="M3 7l8 5 8-5"/>')) : ''}
      ${own ? row('widget', esc(tr('Mobile widget', 'Widget mobile')), !local.widget || local.widget.loading ? t('loading') : local.widget.linked ? `${esc(tr('Paired', 'Relié le'))} ${dateTime(local.widget.createdAt)}${local.widget.lastUsedAt ? ` · ${esc(tr('read', 'lu'))} ${dateTime(local.widget.lastUsedAt)}` : ''}` : esc(tr('Not paired', 'Non relié')), ICON('<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="12" y="3" width="7" height="7" rx="2"/><rect x="3" y="12" width="16" height="7" rx="2"/>')) : ''}
      ${row('thresholds', esc(tr('Alert thresholds', 'Seuils d’alerte')), a.enabled === false ? esc(tr('Alerts disabled', 'Alertes désactivées')) : `${esc(tr('Session', 'Séance'))} −${a.dayDrop ?? '—'}\u00A0%, ${esc(tr('drawdown', 'plus haut'))} −${a.drawdown ?? '—'}\u00A0%, ${esc(tr('line', 'ligne'))} −${a.lineDrop ?? '—'}\u00A0%`, ICON('<path d="M11 3l9 16H2z"/><path d="M11 9v4M11 16v.5"/>'))}
      ${row('mcp', esc(tr('AI Access (MCP)', 'Accès IA (MCP)')), esc(tr('Read access, write scopes, Bearer keys & audit', 'Lecture, scopes d’écriture, clés Bearer et audit')), ICON('<rect x="4" y="6" width="14" height="11" rx="2"/><path d="M8 6V4h6v2M9 11h.01M13 11h.01M8 14h6"/>'))}
      ${row('indices', esc(t('indicesDataTitle')), esc(tr('Sources, sync dates, composition donuts & rebalances', 'Sources, dates de synchro, donuts et rebalancements')), ICON('<circle cx="11" cy="11" r="8"/><path d="M11 3v8l6 3"/>'))}
      ${row('updates', esc(tr('Updates & Version', 'Mises à jour & Version')), esc(updatesRowSub()), ICON('<path d="M11 3v10"/><path d="M7 9l4 4 4-4"/><path d="M4 17h14"/>'))}
    </div>
    <h2>${esc(tr('Wealth & Portfolio', 'Patrimoine'))}</h2>
    <div class="menu card flush">
      ${row('profiles', esc(tr('Profiles', 'Profils')), profilesSub, ICON('<circle cx="8.5" cy="7.5" r="3"/><path d="M3 18a5.5 5.5 0 0 1 11 0"/><circle cx="15.5" cy="8.5" r="2.5"/><path d="M14 18a4.5 4.5 0 0 1 5-4.4"/>'))}
      ${row('profile', esc(tr('Personal & tax profile', 'Profil personnel & fiscal')), esc(profSub), ICON('<circle cx="11" cy="7" r="4"/><path d="M4 19a7 7 0 0 1 14 0"/>'))}
      ${row('accounts', esc(tr('Accounts & Brokers', 'Enveloppes & Courtiers')), `${plural(accounts.length, tr('account', 'enveloppe'), tr('accounts', 'enveloppes'))} · ${esc(tr('broker, logo, fees, tax', 'courtier, logo, frais, ouverture'))}`, ICON('<path d="M3 7h16v11H3z"/><path d="M3 7l2-3h12l2 3"/><path d="M9 11h4"/>'))}
      ${row('projection', esc(tr('Projection & contributions', 'Projection et apports')), `${esc(tr('Contribution', 'Apport'))} ${euro(d.settings.projection.contributions?.[0]?.monthly ?? 0)}/${esc(tr('mo', 'mois'))} · ${esc(tr('goal', 'objectif'))} ${esc(d.settings.projection.goalLabel || d.settings.projection.goalMonth || '—')}`, ICON('<path d="M3 18l5-6 4 3 7-9"/><path d="M15 6h4v4"/>'))}
    </div>
    <h2>${esc(tr('Data & Backup', 'Données'))}</h2>
    <div class="card">
      <a class="btn block" href="/api/patrimoine-export" download="wealth-lens-backup.json">${esc(tr('Export backup (JSON)', 'Exporter une sauvegarde (JSON)'))}</a>
      <label class="btn block" style="text-align:center;cursor:pointer">${esc(tr('Import backup (JSON)', 'Importer une sauvegarde (JSON)'))}<input type="file" accept="application/json,.json" id="m-import-json" hidden></label>
      <button type="button" class="btn block" data-clear-cache>${esc(tr('Clear cache & reload app', 'Vider le cache et recharger l’appli'))}</button>
      <p class="note">${esc(tr('All profiles are included in the JSON backup. Keep it in a safe place.', 'Tous les profils sont inclus dans la sauvegarde JSON. À garder en lieu sûr.'))}</p>
    </div>
    ${PEOPLE.length > 1 ? `<h2>${esc(tr('Active profile', 'Profil affiché'))}</h2>
    <div class="card">
      <div class="field first">${esc(tr('Profile', 'Profil'))}${seg('data-person-set', PEOPLE.map((p) => [p.id, p.name]), PERSON)}</div>
      <p class="note">${own
        ? esc(tr('The app always opens on this default profile.', 'L’appli s’ouvre toujours sur ce profil par défaut.'))
        : esc(tr(`Viewing ${PERSON_NAME}. Next launch returns to ${DEFAULT_NAME}.`, `Vous regardez le patrimoine ${deName(PERSON_NAME)}. L’appli revient sur celui ${deName(DEFAULT_NAME)} au prochain lancement.`))}</p>
    </div>` : ''}
  </section>`;
}

// ------------------------------------------------------------------ profiles

function profilesSheet() {
  const busy = local.profilesBusy ? 'disabled' : '';
  return `<h3>${esc(tr('Profiles', 'Profils'))}</h3>
    <div class="sub">${esc(tr('Create, rename, switch, set default, or delete profiles.', 'Créez, renommez, changez le profil par défaut ou supprimez des profils.'))}</div>
    ${local.profilesErr ? `<p class="errmsg">${esc(local.profilesErr)}</p>` : ''}
    ${PEOPLE.map((p) => {
      const isDef = p.id === DEFAULT_PERSON;
      const isCur = p.id === PERSON;
      return `<div class="bank" style="padding:10px 12px;margin-bottom:10px">
        <div class="bank-h">
          <b>${esc(p.name)}${isDef ? ` <span class="badge">${esc(tr('Default', 'Par défaut'))}</span>` : ''}${isCur ? ` <small class="pos">· ${esc(tr('active', 'actif'))}</small>` : ''}</b>
          <small class="muted">${esc(p.id)}</small>
        </div>
        <div class="btn-row" style="margin-top:8px;flex-wrap:wrap;gap:6px">
          ${!isCur ? `<button type="button" class="btn" data-person-set="${esc(p.id)}" ${busy}>${esc(tr('Open', 'Ouvrir'))}</button>` : ''}
          ${!isDef ? `<button type="button" class="btn" data-prof-default="${esc(p.id)}" ${busy}>${esc(tr('Set default', 'Par défaut'))}</button>` : ''}
          <button type="button" class="btn" data-prof-rename="${esc(p.id)}" data-prof-name="${esc(p.name)}" ${busy}>${esc(tr('Rename', 'Renommer'))}</button>
          <button type="button" class="btn ghost neg" data-prof-delete="${esc(p.id)}" data-prof-name="${esc(p.name)}" ${busy}>${esc(tr('Delete', 'Supprimer'))}</button>
        </div>
      </div>`;
    }).join('')}
    <h3 class="sub-h">${esc(tr('Add a profile', 'Ajouter un profil'))}</h3>
    <label class="field first">${esc(tr('Profile name', 'Nom du profil'))}<input id="m-prof-new" name="m-prof-new" placeholder="${esc(tr('e.g. Alex, Household…', 'Ex. Alex, Foyer…'))}" autocomplete="off" ${busy}></label>
    <button type="button" class="btn block primary" data-prof-create ${busy}>${esc(tr('Create profile', 'Créer le profil'))}</button>`;
}

async function runProfileOp(fn) {
  local.profilesBusy = true;
  local.profilesErr = '';
  refreshSheet();
  try {
    await fn();
  } catch (e) {
    local.profilesErr = e.message;
    local.profilesBusy = false;
    refreshSheet();
  }
}

// ------------------------------------------------------------------ bank accounts

const syncTimesText = (s) => (s.syncTimes || [s.syncTime]).filter(Boolean).map((tm) => (getLang() === 'fr' ? tm.replace(/^0/, '').replace(':', ' h ').replace(' h 00', ' h') : tm)).join(', ');

function bankCard() {
  const s = local.bank;
  if (!s?.configured || !s.links.length) return '';
  const last = s.links.map((l) => l.syncedAt).filter(Boolean).sort().at(-1);
  const busy = local.bankBusy ? 'disabled' : '';
  const sheetMsg = sheetOpen() ? '' : `${local.bankMessage ? `<p class="okmsg">${esc(local.bankMessage)}</p>` : ''}${local.bankError ? `<p class="errmsg">${esc(local.bankError)}</p>` : ''}`;
  return `<h2>${esc(tr('Banks', 'Banques'))}</h2>
    <div class="card">
      <div class="srow first"><span>${esc(tr('Last sync', 'Dernière lecture'))}</span><b>${last ? dateTime(last) : esc(tr('never', 'jamais'))}</b></div>
      <button type="button" class="btn block primary" data-bank-sync-all ${busy}>${local.bankBusy ? esc(tr('Syncing…', 'Synchronisation…')) : esc(tr('Sync now', 'Synchroniser maintenant'))}</button>
      ${sheetMsg}
      <p class="note">${esc(tr(
        `Balances and transactions from ${s.links.map((l) => l.aspsp).join(' and ')}. Also synced automatically at ${syncTimesText(s)}.`,
        `Soldes et opérations de ${s.links.map((l) => l.aspsp).join(' et ')}. Lus aussi seuls à ${syncTimesText(s)}.`,
      ))}</p>
    </div>`;
}

const TYPES = {
  CACC: tr('Checking', 'Compte courant'),
  SVGS: tr('Savings', 'Épargne'),
  CARD: tr('Card', 'Carte'),
  LOAN: tr('Loan', 'Prêt'),
};
const bankBase = () => `${base()}/bank`;

async function loadBank() {
  try {
    local.bank = await api(bankBase());
    local.bankError = '';
  } catch (e) {
    local.bankError = e.message;
  }
  if (state.tab === 'reglages' && !sheetOpen()) hooks.render();
  refreshSheet();
}

export function bankReturned(ok, error) {
  local.bankMessage = ok
    ? (ok === 'renouvele'
      ? tr('Access renewed: accounts keep their linked positions.', 'Accès renouvelé : les comptes gardent leurs lignes.')
      : tr('Bank connected. Link each account to a position below.', 'Banque connectée. Rattachez chaque compte à une ligne ci-dessous.'))
    : '';
  local.bankError = error || '';
  setTimeout(() => openSheet(bankSheet), 400);
}

function bankRefresh() {
  if (sheetOpen()) refreshSheet();
  else if (state.tab === 'reglages') hooks.render();
}

async function bankRun(fn, reload = false) {
  local.bankBusy = true;
  local.bankError = '';
  bankRefresh();
  try {
    await fn();
    if (reload) await hooks.reload();
  } catch (e) {
    local.bankError = e.message;
  }
  local.bankBusy = false;
  bankRefresh();
}

function positionOptions(selected) {
  const lines = state.data.positions.filter((p) => !(Number(p.quantity) > 0 && Number(p.price) > 0));
  const opts = lines.map((p) => {
    const k = positionKey(p);
    return `<option value="${esc(k)}" ${k === selected ? 'selected' : ''}>${esc([p.envelope, p.label].filter(Boolean).join(' · '))}</option>`;
  });
  const missing = selected && !lines.some((p) => positionKey(p) === selected);
  return `<option value="">${esc(tr('Unlinked', 'Non rattaché'))}</option>${missing ? `<option value="${esc(selected)}" selected>${esc(tr('Line not found (renamed?)', 'Ligne introuvable (renommée ?)'))}</option>` : ''}${opts.join('')}<option value="new">${esc(tr('+ Create a Cash position', '+ Créer une ligne Liquidités'))}</option>`;
}

function bankSheet() {
  const s = local.bank;
  const busy = local.bankBusy ? 'disabled' : '';
  const msg = `${local.bankMessage ? `<p class="okmsg">${esc(local.bankMessage)}</p>` : ''}${local.bankError ? `<p class="errmsg">${esc(local.bankError)}</p>` : ''}`;
  if (!s) return `<h3>${esc(tr('Bank accounts', 'Comptes bancaires'))}</h3>${msg || `<p class="empty">${esc(t('loading'))}</p>`}`;
  if (!s.configured) return `<h3>${esc(tr('Bank accounts', 'Comptes bancaires'))}</h3><p class="sub">${esc(tr('Open banking is not configured on the server', 'Open banking non configuré sur le serveur'))}${s.error ? ` (${esc(s.error)})` : ''}.</p>`;
  const links = s.links.map((l) => {
    const until = l.status === 'expired'
      ? `<span class="neg">${esc(tr('Access expired on', 'Accès expiré le'))} ${dayText(l.validUntil?.slice(0, 10))}</span>`
      : `<span class="${l.daysLeft <= 14 ? 'neg' : ''}">${esc(tr('Valid until', 'Accès jusqu’au'))} ${dayText(l.validUntil?.slice(0, 10))}${l.daysLeft <= 14 ? ` (${l.daysLeft} d)` : ''}</span>`;
    return `<div class="bank">
      <div class="bank-h"><b>${esc(l.aspsp)}</b><small>${until} · ${esc(tr('read', 'lu le'))} ${l.syncedAt ? dateTime(l.syncedAt) : '—'}</small></div>
      ${l.error && l.status !== 'expired' ? `<p class="errmsg">${esc(l.error)}</p>` : ''}
      ${l.accounts.map((a) => `<div class="bank-acc">
        <div class="t"><span><b>${esc(a.product || a.name || tr('Account', 'Compte'))}</b><small>${esc(TYPES[a.type] || a.type || '')}${a.iban ? ` · ${esc(a.iban)}` : ''}${a.txSyncedAt ? ` · tx ${dateTime(a.txSyncedAt)}` : ''}</small></span>
          <span class="v">${a.balance === null ? '—' : euro(a.balance, 2)}<small>${a.balanceDate ? dayText(a.balanceDate) : ''}</small></span></div>
        ${a.error ? `<p class="errmsg">${esc(a.error)}</p>` : ''}
        ${a.txError ? `<p class="note">${esc(a.txError)}</p>` : ''}
        <label class="field">${esc(tr('Linked position', 'Ligne de Positions'))}<select id="rg-bank-pos-${a.id}" name="rg-bank-pos-${a.id}" data-bank-account="${a.id}" ${busy}>${positionOptions(a.position)}</select></label>
        <div class="btn-row" style="gap:12px;margin-top:6px">
          <label class="chk-inline"><input id="rg-bank-tx-${a.id}" name="rg-bank-tx-${a.id}" type="checkbox" data-bank-cfg="${a.id}" data-bank-field="syncTx" ${a.syncTx !== false ? 'checked' : ''} ${busy}> ${esc(tr('Transactions', 'Opérations'))}</label>
          <label class="chk-inline"><input id="rg-bank-bg-${a.id}" name="rg-bank-bg-${a.id}" type="checkbox" data-bank-cfg="${a.id}" data-bank-field="inBudget" ${a.inBudget !== false ? 'checked' : ''} ${busy}> Budget</label>
        </div>
      </div>`).join('') || `<p class="empty">${esc(tr('No accounts shared by the bank.', 'Aucun compte partagé par la banque.'))}</p>`}
      <div class="btn-row">
        <button type="button" class="btn" data-bank-sync="${l.id}" ${busy}>${esc(tr('Sync', 'Synchroniser'))}</button>
        <button type="button" class="btn" data-bank-renew="${esc(l.aspsp)}" ${busy}>${esc(tr('Renew', 'Renouveler'))}</button>
        <button type="button" class="btn ghost" data-bank-remove="${l.id}" ${busy}>${esc(tr('Remove', 'Retirer'))}</button>
      </div></div>`;
  }).join('');
  const choices = local.banks ? local.banks.map((x) => `<option value="${esc(x.name)}">${esc(x.name)}${x.beta ? ' (beta)' : ''}</option>`).join('') : '';
  return `<h3>${esc(tr('Bank accounts', 'Comptes bancaires'))}</h3><div class="sub">${esc(tr(`Synced automatically at ${syncTimesText(s)}. Bank consent lasts 90–180 days.`, `Soldes et opérations lus à ${syncTimesText(s)}. L’accord donné à la banque dure 90 à 180 jours.`))}</div>
    ${msg}
    ${links || `<p class="empty" style="margin-top:12px">${esc(tr('No bank connected.', 'Aucune banque connectée.'))}</p>`}
    <h2>${esc(tr('Connect a bank', 'Connecter une banque'))}</h2>
    ${local.banks
      ? `<label class="field first"><input list="bank-choices" id="bank-choice" placeholder="${esc(tr('Search a bank…', 'Rechercher une banque…'))}" autocomplete="off" ${busy}><datalist id="bank-choices">${choices}</datalist></label>
         <button type="button" class="btn block primary" data-bank-connect ${busy}>${esc(tr('Connect', 'Connecter'))}</button>`
      : `<button type="button" class="btn block" data-bank-list ${busy}>${esc(tr('Choose a bank', 'Choisir une banque'))}</button>`}
    <p class="note">${esc(tr('Opens your bank site for read-only PSD2 authorization, then returns here.', 'Le site de la banque s’ouvre pour donner l’accord en lecture seule, puis l’appli revient ici.'))}</p>`;
}

async function bankConnect(aspsp) {
  const r = await api(bankBase(), { op: 'connect', aspsp });
  document.cookie = 'patrimoine_retour=app; path=/; max-age=1800; samesite=lax; secure';
  location.assign(r.url);
}

// ------------------------------------------------------------------ notifications

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const c = await caches.open('patrimoine-flags');
    await c.put('/__patrimoine-app', new Response('1'));
  } catch {}
}

async function loadPush() {
  local.pushLoaded = true;
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) local.push = { ...local.push, ...(await api('/api/push/status', { endpoint: sub.endpoint })), endpoint: sub.endpoint };
  } catch (e) {
    local.push.error = e.message;
  }
  if (state.tab === 'reglages' && !sheetOpen()) hooks.render();
  refreshSheet();
}

async function pushBusy(fn) {
  local.push.busy = true;
  local.push.error = null;
  refreshSheet();
  try {
    await fn();
  } catch (e) {
    local.push.error = e.message;
  }
  local.push.busy = false;
  refreshSheet();
}

async function subscribe() {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error(tr('Permission denied: notifications stay disabled.', 'Autorisation refusée : les notifications restent désactivées.'));
    const { publicKey } = await api('/api/push');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
  }
  const people = [...new Set([...(local.push.people || []), DEFAULT_PERSON, PERSON].filter(Boolean))];
  local.push = { ...local.push, ...(await api('/api/push/subscribe', { subscription: sub.toJSON(), people, label: 'Wealth Lens Mobile' })), endpoint: sub.endpoint };
}

async function unsubscribe() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = reg && (await reg.pushManager.getSubscription());
  if (sub) {
    await api('/api/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  local.push = { ...local.push, subscribed: false, people: [], endpoint: null };
}

function pushSheet() {
  const p = local.push;
  if (!pushSupported()) return `<h3>${esc(tr('Notifications', 'Notifications'))}</h3><p class="sub">${esc(tr('This browser/device does not support Web Push notifications.', 'Ce téléphone ne gère pas les notifications de l’appli.'))}</p>`;
  const denied = Notification.permission === 'denied';
  return `<h3>${esc(tr('Notifications', 'Notifications'))}</h3><div class="sub">${esc(tr('One push per new alert (checked each trading day after market close). Tapping opens Alerts & Advice.', 'Une notification à chaque nouvelle alerte (vérifiées chaque jour de bourse après la clôture). La toucher ouvre la page Conseils de l’appli.'))}</div>
    <div class="srow"><span>${esc(tr('On this device', 'Sur ce téléphone'))}</span><b class="${p.subscribed ? 'pos' : ''}">${p.subscribed ? esc(tr('Enabled', 'Activées')) : esc(tr('Disabled', 'Désactivées'))}</b></div>
    <button type="button" class="btn block ${p.subscribed ? '' : 'primary'}" data-push-toggle ${p.busy || denied ? 'disabled' : ''}>${p.subscribed ? esc(tr('Disable', 'Désactiver')) : esc(tr('Enable notifications', 'Activer les notifications'))}</button>
    ${p.subscribed ? `<button type="button" class="btn block" data-push-test ${p.busy ? 'disabled' : ''}>${esc(tr('Send test notification', 'Envoyer un essai'))}</button>` : ''}
    ${p.subscribed && PERSON !== DEFAULT_PERSON ? toggle('data-push-person', (p.people || []).includes(PERSON), esc(tr(`Alerts for ${PERSON_NAME}`, `Alertes de ${PERSON_NAME}`)), esc(tr(`Also deliver alerts for ${PERSON_NAME} to this device.`, `Les alertes du patrimoine de ${PERSON_NAME} arrivent aussi sur ce téléphone.`))) : ''}
    ${toggle('data-alert-setting="tasks"', state.data.settings.alerts?.tasks !== false, esc(tr('Task reminders', 'Rappels des tâches')), esc(tr('A week before a dated task is due, yearly ones included.', 'Une semaine avant l’échéance d’une tâche datée, tâches annuelles comprises.')))}
    ${toggle('data-alert-setting="closeSummary"', !!state.data.settings.alerts?.closeSummary, esc(tr('Market close recap', 'Récapitulatif de la séance')), esc(tr('Around 17:40 CET on trading days: daily % move of each quoted line, without amounts.', 'Vers 17 h 40 chaque jour de bourse : variation du jour en % de chaque ligne cotée, sans montant.')))}
    ${denied ? `<p class="errmsg">${esc(tr('Notifications blocked: enable them in your device settings for Wealth Lens.', 'Notifications bloquées : autorisez-les dans les réglages de l’appli Wealth Lens.'))}</p>` : ''}
    ${p.error ? `<p class="errmsg">${esc(p.error)}</p>` : ''}`;
}

// ------------------------------------------------------------------ monthly report

const monthLabel = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric' });
const previousMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

async function loadReport() {
  local.report = { loading: true };
  try {
    local.report = await api(`${base()}/report`);
  } catch (e) {
    local.report = { error: e.message };
  }
  if (state.tab === 'reglages' && !sheetOpen()) hooks.render();
  refreshSheet();
}

function reportSheet() {
  const s = local.report;
  if (!s || s.loading) return `<h3>${esc(tr('Monthly report', 'Bilan mensuel'))}</h3><p class="empty">${esc(t('loading'))}</p>`;
  if (s.error) return `<h3>${esc(tr('Monthly report', 'Bilan mensuel'))}</h3><p class="errmsg">${esc(s.error)}</p>`;
  const last = s.sends?.[0];
  const month = previousMonth();
  return `<h3>${esc(tr('Monthly email report', 'Bilan mensuel par email'))}</h3>
    <div class="sub">${!s.configured
      ? esc(tr('SMTP sending is not configured on the server.', 'Envoi non configuré sur le serveur (adresse et compte SMTP).'))
      : s.enabled
        ? tr(`Sent on the 1st of each month around 08:00 to ${esc(s.to)}.`, `Envoyé le 1<sup>er</sup> de chaque mois vers 8 h à ${esc(s.to)}.`)
        : esc(tr('Automatic monthly report disabled for this profile.', 'Pas de bilan automatique pour ce patrimoine.'))}</div>
    ${last ? `<div class="srow"><span>${esc(tr('Last sent', 'Dernier envoi'))}</span><b>${esc(monthLabel(last.month))} · ${dateTime(last.sentAt)}</b></div>` : ''}
    ${s.configured ? `<button type="button" class="btn block primary" data-report-send ${local.reportBusy ? 'disabled' : ''}>${esc(tr(`Send ${monthLabel(month)} report`, `Envoyer le bilan de ${monthLabel(month)}`))}</button>` : ''}
    ${local.reportMsg ? `<p class="okmsg">${esc(local.reportMsg)}</p>` : ''}`;
}

// ------------------------------------------------------------------ mobile widget

async function loadWidget() {
  local.widget = { loading: true };
  try {
    local.widget = await api(`${base()}/widget`);
  } catch (e) {
    local.widget = { error: e.message };
  }
  try {
    local.widgetDetail = (await api(`${base()}/today?detail=1`)).detail || [];
  } catch {
    local.widgetDetail = null;
  }
  if (state.tab === 'reglages' && !sheetOpen()) hooks.render();
  refreshSheet();
}

const isNativeApp = () => /WealthLensApp\//.test(navigator.userAgent || '');
const widgetDirectLink = (key) => `wealth-lens-widget://link?k=${encodeURIComponent(key)}&s=${encodeURIComponent(location.origin)}`;
const widgetIntentLink = (key) => `intent://link?k=${encodeURIComponent(key)}&s=${encodeURIComponent(location.origin)}#Intent;scheme=wealth-lens-widget;${ANDROID_PACKAGE ? `package=${ANDROID_PACKAGE};` : ''}end`;
const isAndroidUa = () => /Android/i.test(navigator.userAgent || '');
const widgetLink = (key) => (!isNativeApp() && isAndroidUa() ? widgetIntentLink(key) : widgetDirectLink(key));
const DEFAULT_NAME = PEOPLE.find((p) => p.id === DEFAULT_PERSON)?.name || DEFAULT_PERSON || '';

const unit = (v) => (v > 0 ? `${v.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: v < 10 ? 4 : 2 })} €` : '—');
const signedPct = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

function widgetDetailHtml() {
  const list = local.widgetDetail;
  if (!list || !list.length) return '';
  return `<h3 class="sub-h">${esc(tr('Quotes used', 'Cours utilisés'))}</h3>
    ${list.map((l) => `<div class="srow"><span>${esc(l.label || l.name)}<small>${esc([l.envelope, l.symbol || tr('symbol matched via ISIN', 'symbole trouvé par l’ISIN')].filter(Boolean).join(' · '))}<br>${l.price ? `${esc(tr('last', 'dernier'))} ${unit(l.price)} · ${esc(tr('ref', 'référence'))} ${unit(l.prev)}${l.date ? ` · ${esc(dayText(l.date))}` : ''}` : esc(l.reason || '')}</small></span><b class="${l.change > 0 ? 'pos' : l.change < 0 ? 'neg' : ''}">${l.change === null ? '—' : signedPct(l.change)}</b></div>`).join('')}
    <p class="note flush">${esc(tr('Reference: previous close for ETFs/stocks, 24h ago for crypto.', 'Référence : clôture de la veille pour les ETF, cours d’il y a 24 h pour les cryptos.'))}</p>`;
}

function widgetSheet() {
  const w = local.widget || {};
  return `<h3>${esc(tr('Mobile widget', 'Widget mobile'))}</h3><div class="sub">${esc(tr('Home-screen "Today" widget: daily % change of quoted holdings (ETFs, crypto), with zero euro amounts. Refreshes ~every 15 min or on tap.', 'Widget « Aujourd’hui » de l’écran d’accueil : variation du jour en % des lignes cotées (ETF, cryptos), sans aucun montant. Mise à jour toutes les 15 minutes environ, ou en touchant ↻.'))}</div>
    <div class="srow"><span>${esc(tr('Status', 'État'))}</span><b class="${w.linked ? 'pos' : ''}">${w.loading ? esc(t('loading')) : w.linked ? esc(tr('Paired', 'Relié')) : esc(tr('Not paired', 'Non relié'))}</b></div>
    ${w.linked && w.lastUsedAt ? `<div class="srow"><span>${esc(tr('Last read', 'Dernière lecture'))}</span><b>${dateTime(w.lastUsedAt)}</b></div>` : ''}
    <button type="button" class="btn block primary" data-widget-link ${local.widgetBusy ? 'disabled' : ''}>${w.linked ? esc(tr('Re-pair widget', 'Relier à nouveau')) : esc(tr('Pair widget', 'Relier le widget'))}</button>
    ${local.widgetKey ? `<a class="btn block" href="${esc(widgetLink(local.widgetKey))}">${esc(tr('Send key to widget', 'Envoyer la clé au widget'))}</a>
      <button type="button" class="btn block" data-widget-copy>${esc(tr('Copy pairing link', 'Copier le lien d’appairage'))}</button>` : ''}
    ${w.linked ? `<button type="button" class="btn block ghost" data-widget-revoke ${local.widgetBusy ? 'disabled' : ''}>${esc(tr('Unpair (widget stops receiving data)', 'Délier (le widget ne reçoit plus rien)'))}</button>` : ''}
    ${local.widgetMsg ? `<p class="${local.widgetMsg.startsWith('Error') || local.widgetMsg.startsWith('Échec') ? 'errmsg' : 'okmsg'}">${esc(local.widgetMsg)}</p>` : ''}
    <p class="note flush">${esc(tr('Add the widget: long-press home screen › Widgets › Wealth Lens. Then tap "Pair widget" here. A new pairing replaces the previous key.', 'Ajouter le widget : appui long sur l’écran d’accueil › Widgets › Wealth Lens. Puis « Relier le widget » ici. Une nouvelle liaison remplace l’ancienne clé.'))}</p>
    ${widgetDetailHtml()}`;
}

async function widgetRun(fn) {
  local.widgetBusy = true;
  local.widgetMsg = '';
  refreshSheet();
  try {
    await fn();
  } catch (e) {
    local.widgetMsg = `${tr('Error', 'Échec')} : ${e.message}`;
  }
  local.widgetBusy = false;
  refreshSheet();
}

// ------------------------------------------------------------------ thresholds

const THRESHOLDS = [
  ['dayDrop', tr('Portfolio single-session drop', 'Baisse du portefeuille sur une séance'), '%', 0.5],
  ['drawdown', tr('Drawdown from peak', 'Baisse depuis le plus haut'), '%', 1],
  ['drawdownDays', tr('… over the last', '… sur les derniers'), tr('days', 'jours'), 1],
  ['lineDrop', tr('Single holding daily drop', 'Baisse d’une ligne sur une séance'), '%', 1],
  ['drift', tr('Target drift (without band)', 'Écart à la cible (cibles sans seuils)'), 'pts', 0.5],
  ['staleDays', tr('Quotes older than', 'Cours non mis à jour depuis'), tr('days', 'jours'), 1],
];

const toggle = (attr, on, label, sub = '') => {
  const id = `rg-tog-${attr.replace(/[^a-z0-9]+/gi, '-')}`;
  return `<label class="switch-row"><span>${label}${sub ? `<small>${sub}</small>` : ''}</span><input id="${id}" name="${id}" type="checkbox" class="switch" ${attr} ${on ? 'checked' : ''}></label>`;
};

function thresholdsSheet() {
  const a = state.data.settings.alerts || {};
  return `<h3>${esc(tr('Alert thresholds', 'Seuils d’alerte'))}</h3><div class="sub">${esc(tr('Leave blank to disable. Drops are measured on closing prices (excluding deposits/sales).', 'Champ vide : alerte désactivée. Les baisses sont mesurées sur les cours de clôture (apports et ventes exclus).'))}</div>
    ${toggle('data-alert-setting="enabled"', a.enabled !== false, esc(tr('Alerts enabled', 'Alertes actives')))}
    ${toggle('data-alert-setting="rules"', a.rules !== false, esc(tr('Allocation rules', 'Règles d’allocation')), esc(tr('Low/high bands configured in Allocation', 'Seuils bas et haut réglés dans Allocation')))}
    ${toggle('data-alert-setting="emailRules"', a.emailRules !== false, esc(tr('Email on band breach', 'Email si une cible sort de sa fourchette')), esc(tr('Sent once when the alert opens, to the monthly report email.', 'Envoyé à l’adresse du bilan mensuel, une fois à l’ouverture de l’alerte.')))}
    ${toggle('data-alert-setting="closeSummary"', !!a.closeSummary, esc(tr('Market close summary push', 'Récapitulatif de séance')), esc(tr('Daily % moves after market close, without amounts.', 'Variation du jour en % après la clôture, sans montant.')))}
    ${THRESHOLDS.map(([k, label, u, step]) => `<label class="srow"><span>${esc(label)}</span><span class="unit"><input id="rg-alert-${k}" name="rg-alert-${k}" type="number" inputmode="decimal" min="0" step="${step}" value="${a[k] ?? ''}" placeholder="off" data-alert-setting="${k}">${esc(u)}</span></label>`).join('')}`;
}

// ------------------------------------------------------------------ accounts / brokers / logos

const accountsOf = () => accountList({ positions: state.data.positions, movements: state.data.movements || [], accounts: state.data.accounts || [] });

async function ensureCustomLogos() {
  if (local.customLogosLoaded) return;
  local.customLogosLoaded = true;
  try {
    const r = await api('/api/logos/custom');
    local.customLogos = r.logos || [];
    refreshSheet();
  } catch {
    local.customLogos = [];
  }
}

function accountsSheet() {
  ensureCustomLogos();
  const list = accountsOf();
  return `<h3>${esc(tr('Accounts & Brokers', 'Enveloppes & Courtiers'))}</h3><div class="sub">${esc(tr('Broker, custom logo, opening date (tax rules), prior contributions, management fees.', 'Courtier, logo personnalisé, date d’ouverture (avantage fiscal), versements avant journal, frais de gestion.'))}</div>
    <div class="menu">${list.map((a) => `<button type="button" class="mrow" data-rg-account="${esc(a.name)}">${logoHtml(envelopeLogo(a.name, list), a.name)}<span class="mt">${esc(a.name)}<small>${esc([labelAccountKind(a.kind), a.broker, a.opened ? `${tr('opened', 'ouverte le')} ${dayText(a.opened)}` : ''].filter(Boolean).join(' · '))}</small></span>${chev}</button>`).join('') || `<p class="empty">${esc(tr('No accounts yet.', 'Aucune enveloppe.'))}</p>`}</div>`;
}

function accountSheet() {
  ensureCustomLogos();
  const list = accountsOf();
  const a = list.find((x) => x.name === local.account);
  if (!a) return `<p class="empty">${esc(tr('Account not found.', 'Enveloppe introuvable.'))}</p>`;
  const withContrib = ['PEA', 'PEA-PME', 'AV', 'PEE', 'PER'].includes(a.kind);
  const customLogos = local.customLogos || [];
  const builtIn = INSTITUTION_LIST.map((b) => `<option value="${esc(b.id)}"${a.logo === b.id ? ' selected' : ''}>${esc(b.label)}</option>`).join('');
  const uploaded = customLogos.map((c) => `<option value="${esc(c.id)}"${a.logo === c.id ? ' selected' : ''}>★ ${esc(c.label)}</option>`).join('');
  return `<button type="button" class="back-link" data-rg-open="accounts">‹ ${esc(tr('Accounts', 'Enveloppes'))}</button>
    <h3 class="with-logo">${logoHtml(envelopeLogo(a.name, list), a.name, 'logo lg')}${esc(a.name)}</h3>
    <label class="field">${esc(tr('Account wrapper / type', 'Type'))}<select id="rg-acc-kind" name="rg-acc-kind" data-account-field="kind">${Object.entries(ACCOUNT_KINDS).map(([k]) => `<option value="${k}" ${k === a.kind ? 'selected' : ''}>${esc(labelAccountKind(k))}</option>`).join('')}</select></label>
    <label class="field">${esc(t('brokerLabel'))}<input id="rg-acc-broker" name="rg-acc-broker" type="text" list="m-broker-list" placeholder="${esc(t('brokerPlaceholder'))}" data-account-field="broker" value="${esc(a.broker || '')}"><datalist id="m-broker-list">${INSTITUTION_LIST.map((b) => `<option value="${esc(b.label)}">`).join('')}</datalist></label>
    <label class="field">${esc(t('customLogoLabel'))}<select id="rg-acc-logo" name="rg-acc-logo" data-account-field="logo">
      <option value="">${esc(t('customLogoNone'))}</option>
      ${uploaded ? `<optgroup label="${esc(tr('Custom logos', 'Logos personnalisés'))}">${uploaded}</optgroup>` : ''}
      <optgroup label="${esc(tr('Built-in institutions', 'Établissements intégrés'))}">${builtIn}</optgroup>
    </select></label>
    <label class="btn block" style="text-align:center;cursor:pointer;margin-top:6px">${local.logoBusy ? esc(t('loading')) : esc(tr('+ Upload custom logo (PNG/SVG/WebP)', '+ Importer un logo personnalisé (PNG/SVG/WebP)'))}<input type="file" id="m-custom-logo-file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden></label>
    ${local.logoMsg ? `<p class="${local.logoMsg.startsWith('Error') ? 'errmsg' : 'okmsg'}">${esc(local.logoMsg)}</p>` : ''}
    <label class="field">${esc(tr('Opening date (or first deposit)', 'Date d’ouverture (ou premier versement)'))}<input id="rg-acc-opened" name="rg-acc-opened" type="date" data-account-field="opened" value="${a.opened || ''}"></label>
    ${withContrib ? `<label class="field">${esc(tr('Prior contributions before ledger (€)', 'Versements avant le journal (€)'))}<input id="rg-acc-contributions" name="rg-acc-contributions" type="number" inputmode="decimal" step="any" min="0" data-account-field="contributions" value="${a.contributions ?? ''}"></label>` : ''}
    ${FEE_KINDS.includes(a.kind) ? `<label class="field">${esc(tr('Management fee (%/yr)', 'Frais de gestion (%/an)'))}<input id="rg-acc-fee" name="rg-acc-fee" type="number" inputmode="decimal" step="0.01" min="0" max="10" data-account-field="fee" value="${a.fee ?? ''}"></label>
      <div class="field">${esc(tr('Fee billing', 'Prélevés'))}${seg('data-account-period', Object.entries(FEE_PERIODS), a.feePeriod || 'mois')}</div>` : ''}
    ${toggle('data-account-field="perfHeldOnly"', !!a.perfHeldOnly, esc(tr('Currently held assets only', 'Supports actuels seulement')), esc(tr('Performance excludes fully sold holdings in this account; ledger and tax stay complete.', 'La performance ignore les supports entièrement vendus de l’enveloppe ; journal et fiscalité restent complets.')))}`;
}

function updateAccount(field, value) {
  const list = accountsOf();
  const a = list.find((x) => x.name === local.account);
  if (!a) return;
  a[field] = value;
  a.saved = true;
  const saved = new Set((state.data.accounts || []).map((x) => x.name));
  state.data.accounts = list
    .filter((x) => x.saved || saved.has(x.name))
    .map(({ name, kind, opened, contributions, fee, feePeriod, perfHeldOnly, broker, logo }) => ({
      name, kind, opened, contributions, fee, feePeriod, perfHeldOnly, broker: broker || null, logo: logo || null,
    }));
  save('accounts', field === 'kind' || field === 'logo' ? 0 : 700);
}

// ------------------------------------------------------------------ AI Access (MCP)

const MCP_SCOPES = ['budget:write', 'suivi:write', 'portefeuille:write', 'sync:trigger'];
const mcpBase = () => `${base()}/mcp`;

async function loadMcp() {
  try {
    local.mcp = await api(mcpBase());
    local.mcpError = '';
  } catch (e) {
    local.mcpError = e.message;
  }
  refreshSheet();
}

async function mcpRun(fn) {
  local.mcpBusy = true;
  local.mcpError = '';
  refreshSheet();
  try {
    await fn();
  } catch (e) {
    local.mcpError = e.message;
  }
  local.mcpBusy = false;
  refreshSheet();
}

function mcpSheet() {
  const s = local.mcp;
  if (!s && !local.mcpError) {
    loadMcp();
    return `<h3>${esc(tr('AI Access (MCP)', 'Accès IA (MCP)'))}</h3><p class="empty">${esc(t('loading'))}</p>`;
  }
  if (!s) return `<h3>${esc(tr('AI Access (MCP)', 'Accès IA (MCP)'))}</h3><p class="errmsg">${esc(local.mcpError)}</p>`;
  const busy = local.mcpBusy ? 'disabled' : '';
  const labels = s.scopeLabels || {};
  return `<h3>${esc(tr('AI Access (MCP)', 'Accès IA (MCP)'))}</h3>
    ${local.mcpError ? `<p class="errmsg">${esc(local.mcpError)}</p>` : ''}
    <p class="note">${s.serverEnabled
      ? `${esc(tr('Write access enabled on server:', 'Écriture autorisée côté serveur :'))} ${esc(s.serverScopes.join(', '))}.`
      : esc(tr('Server is read-only (MCP_WRITE_ENABLED not set).', 'Serveur en lecture seule (MCP_WRITE_ENABLED non activé).'))}</p>
    ${MCP_SCOPES.map((sc) => {
      const ok = s.serverEnabled && s.serverScopes.includes(sc);
      const id = `rg-mcp-${sc.replace(/[^a-z0-9]+/gi, '-')}`;
      return `<label class="switch-row ${ok ? '' : 'muted'}"><span><b>${esc(sc)}</b><small>${esc(labelMcpScope(sc, labels[sc]))}</small></span><input id="${id}" name="${id}" type="checkbox" class="switch" data-mcp-scope="${sc}" ${s.uiScopes?.[sc] ? 'checked' : ''} ${!ok || local.mcpBusy ? 'disabled' : ''}></label>`;
    }).join('')}
    <h3 class="sub-h">${esc(tr('OAuth 2.1 AI clients', 'Clients IA OAuth 2.1'))}</h3>
    ${(s.oauthGrants || []).length
      ? s.oauthGrants.map((g) => `<div class="srow"><span><b>${esc(g.clientName)}</b><small class="muted"> · ${esc((g.scopes || []).join(', '))}</small></span><button type="button" class="link small neg" data-mcp-revoke-oauth="${esc(g.familyId)}" ${busy}>${esc(tr('Revoke', 'Révoquer'))}</button></div>`).join('')
      : `<p class="note">${esc(tr('Connect Claude.ai or ChatGPT directly to /mcp via built-in OAuth 2.1.', 'Connectez Claude.ai ou ChatGPT directement sur /mcp via OAuth 2.1 intégré.'))}</p>`}
    <h3 class="sub-h">${esc(tr('Bearer keys', 'Clés Bearer'))} (<code>/mcp</code>)</h3>
    ${local.mcpToken ? `<div class="card"><p class="small"><b>${esc(tr('Key created (shown once):', 'Clé créée (affichée une fois) :'))}</b></p><p class="small" style="word-break:break-all;margin-top:4px"><code>${esc(local.mcpToken)}</code></p><button type="button" class="btn block" data-mcp-copy>${esc(tr('Copy key', 'Copier la clé'))}</button></div>` : ''}
    <div class="field"><label for="m-mcp-keyname">${esc(tr('New key name', 'Nouvelle clé'))}</label><input id="m-mcp-keyname" name="m-mcp-keyname" placeholder="Claude Mobile, Claude Code…"></div>
    <button type="button" class="btn block" data-mcp-create ${busy}>${esc(tr('Create read-only key', 'Créer une clé lecture seule'))}</button>
    ${(s.keys || []).map((k) => `<div class="srow"><span><b>${esc(k.name)}</b> <small class="muted">wlm_${esc(k.prefix)}_…</small></span>${k.active ? `<button type="button" class="link small neg" data-mcp-revoke="${k.id}" ${busy}>${esc(tr('Revoke', 'Révoquer'))}</button>` : `<small class="muted">${esc(tr('Revoked', 'Révoquée'))}</small>`}</div>`).join('')}
    ${(s.audit || []).length ? `<h3 class="sub-h">${esc(tr('Recent audit', 'Audit récent'))} (${s.audit.length})</h3>${s.audit.slice(0, 8).map((a) => `<div class="srow"><span><code>${esc(a.tool)}</code><small class="muted"> · ${dateTime(a.ts)}</small></span><b class="${a.ok ? 'pos' : 'neg'}">${a.ok ? 'OK' : esc(tr('Denied', 'Refusé'))}</b></div>`).join('')}` : ''}`;
}

// ------------------------------------------------------------------ security & password

async function loadAuth() {
  try {
    local.auth = await api('/api/auth/status', undefined, { fresh: true });
    local.authError = '';
  } catch (e) {
    local.authError = e.message;
  }
  if (state.tab === 'reglages') hooks.render();
  refreshSheet();
}

async function authRun(fn) {
  local.authBusy = true;
  local.authError = '';
  local.authOk = '';
  refreshSheet();
  try {
    await fn();
  } catch (e) {
    local.authError = e.message;
  }
  local.authBusy = false;
  refreshSheet();
  if (state.tab === 'reglages') hooks.render();
}

async function signOutMobile() {
  try {
    clearPeopleCache();
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('patrimoine-app-data-')) localStorage.removeItem(k);
    }
  } catch {}
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'logout' });
  } catch {}
  try {
    await api('/api/auth/logout', {});
  } catch {}
  location.replace('/login?next=/app');
}

function securitySheet() {
  const s = local.auth;
  if (!s && !local.authError) {
    loadAuth();
    return `<h3>${esc(tr('Security & Password', 'Sécurité & Mot de passe'))}</h3><p class="empty">${esc(t('loading'))}</p>`;
  }
  if (!s) return `<h3>${esc(tr('Security & Password', 'Sécurité & Mot de passe'))}</h3><p class="errmsg">${esc(local.authError)}</p>`;
  const busy = local.authBusy ? 'disabled' : '';
  const sessions = Array.isArray(s.sessions) ? s.sessions : [];
  const hasOthers = sessions.some((x) => !x.current);

  let pwBlock = '';
  if (!s.enabled) {
    pwBlock = `<p class="note">${esc(tr(
      'Lock Wealth Lens with a master password (scrypt-hashed in SQLite) and persistent HttpOnly session cookies.',
      'Verrouillez Wealth Lens avec un mot de passe maître (haché scrypt en SQLite) et des sessions persistantes HttpOnly.',
    ))}</p>
      <label class="field first">${esc(tr('New password (min 8 chars)', 'Nouveau mot de passe (8 car. min.)'))}<input type="password" id="m-auth-new" autocomplete="new-password" minlength="8" ${busy}></label>
      <label class="field">${esc(tr('Confirm password', 'Confirmer le mot de passe'))}<input type="password" id="m-auth-confirm" autocomplete="new-password" minlength="8" ${busy}></label>
      <button type="button" class="btn block primary" data-auth-enable ${busy}>${esc(tr('Enable password', 'Activer le mot de passe'))}</button>`;
  } else if (s.source === 'env') {
    pwBlock = `<p class="note">${esc(tr(
      'Password is managed on the server via WEALTH_LENS_PASSWORD / WEALTH_LENS_PASSWORD_HASH.',
      'Le mot de passe est géré sur le serveur via WEALTH_LENS_PASSWORD / WEALTH_LENS_PASSWORD_HASH.',
    ))}</p>`;
  } else {
    pwBlock = `<h3 class="sub-h">${esc(tr('Change password', 'Changer le mot de passe'))}</h3>
      <label class="field first">${esc(tr('Current password', 'Mot de passe actuel'))}<input type="password" id="m-auth-cur" autocomplete="current-password" ${busy}></label>
      <label class="field">${esc(tr('New password (min 8 chars)', 'Nouveau mot de passe (8 car. min.)'))}<input type="password" id="m-auth-new" autocomplete="new-password" minlength="8" ${busy}></label>
      <label class="field">${esc(tr('Confirm new password', 'Confirmer'))}<input type="password" id="m-auth-confirm" autocomplete="new-password" minlength="8" ${busy}></label>
      <button type="button" class="btn block primary" data-auth-change ${busy}>${esc(tr('Update password', 'Mettre à jour'))}</button>
      <button type="button" class="btn block ghost neg" style="margin-top:8px" data-auth-disable ${busy}>${esc(tr('Disable password protection', 'Désactiver le mot de passe'))}</button>`;
  }

  let totpBlock = '';
  if (s.enabled) {
    const totpOn = Boolean(s.totp?.enabled);
    const rem = Number(s.totp?.recoveryRemaining ?? 0);
    const recBox = Array.isArray(local.totpRecovery) && local.totpRecovery.length
      ? `<div class="m-recovery-box">
          <b>${esc(tr('Save your single-use recovery codes', 'Enregistrez vos codes de secours'))}</b>
          <p class="note" style="margin-top:4px">${esc(tr('Shown only once. Store them in your password manager.', 'Affichés une seule fois. Enregistrez-les dans votre gestionnaire de mots de passe.'))}</p>
          <div class="m-recovery-grid">${local.totpRecovery.map((c) => `<code>${esc(c)}</code>`).join('')}</div>
          <div class="btn-row" style="gap:8px">
            <button type="button" class="btn" style="flex:1" data-m-totp-copy-rec>${esc(tr('Copy all', 'Tout copier'))}</button>
            <button type="button" class="btn primary" style="flex:1" data-m-totp-done-rec>${esc(tr('Saved', 'C’est noté'))}</button>
          </div>
        </div>`
      : '';
    if (local.totpSetup) {
      totpBlock = `<h3 class="sub-h">${esc(tr('Two-Factor Authentication (2FA)', 'Double authentification (2FA)'))}</h3>
        <div class="m-totp-qr-wrap"><div class="m-totp-qr">${local.totpSetup.qrSvg}</div></div>
        <p class="note">${esc(tr('Scan this QR code or copy the key into Apple Passwords, Bitwarden, 1Password, or Google Authenticator:', 'Scannez ce QR code ou copiez la clé dans Mots de passe Apple, Bitwarden, 1Password ou Google Authenticator :'))}</p>
        <code class="m-totp-secret">${esc(local.totpSetup.formattedSecret || local.totpSetup.secret)}</code>
        <button type="button" class="btn block" data-m-totp-copy-sec>${esc(tr('Copy secret key', 'Copier la clé secrète'))}</button>
        <label class="field">${esc(tr('6-digit verification code', 'Code à 6 chiffres'))}<input type="text" id="m-totp-code" inputmode="numeric" autocomplete="one-time-code" placeholder="000000" maxlength="10" ${busy}></label>
        <div class="btn-row" style="gap:8px;margin-top:8px">
          <button type="button" class="btn primary" style="flex:1" data-m-totp-confirm ${busy}>${esc(tr('Verify & Enable', 'Vérifier et activer'))}</button>
          <button type="button" class="btn" data-m-totp-cancel ${busy}>${esc(tr('Cancel', 'Annuler'))}</button>
        </div>`;
    } else if (totpOn) {
      totpBlock = `<h3 class="sub-h">${esc(tr('Two-Factor Authentication (2FA)', 'Double authentification (2FA)'))}</h3>
        ${recBox}
        <div class="srow first"><span>${esc(tr('Status', 'Statut'))}</span><b class="pos">${esc(tr('Active (TOTP)', 'Active (TOTP)'))}</b></div>
        <div class="srow"><span>${esc(tr('Recovery codes left', 'Codes de secours'))}</span><b>${rem} / 8</b></div>
        <label class="field">${esc(tr('Current password (to regenerate or disable)', 'Mot de passe actuel (pour régénérer ou désactiver)'))}<input type="password" id="m-totp-pw" autocomplete="current-password" ${busy}></label>
        <div class="btn-row" style="gap:8px;margin-top:8px">
          <button type="button" class="btn" style="flex:1" data-m-totp-regen ${busy}>${esc(tr('New codes', 'Nouveaux codes'))}</button>
          <button type="button" class="btn ghost neg" style="flex:1" data-m-totp-disable ${busy}>${esc(tr('Disable 2FA', 'Désactiver 2FA'))}</button>
        </div>
        <p class="note">${esc(tr('Emergency CLI reset: node src/cli.js reset-2fa', 'Reset d’urgence CLI : node src/cli.js reset-2fa'))}</p>`;
    } else {
      totpBlock = `<h3 class="sub-h">${esc(tr('Two-Factor Authentication (2FA)', 'Double authentification (2FA)'))}</h3>
        ${recBox}
        <p class="note">${esc(tr('Require a 6-digit authenticator code at sign-in (works 100% offline with 8 recovery codes).', 'Exige un code à 6 chiffres à la connexion (100 % hors-ligne avec 8 codes de secours).'))}</p>
        <button type="button" class="btn block primary" data-m-totp-start ${busy}>${esc(tr('Enable 2FA (TOTP)', 'Activer la 2FA (TOTP)'))}</button>`;
    }
  }

  return `<h3>${esc(tr('Security & Password', 'Sécurité & Mot de passe'))}</h3>
    ${local.authError ? `<p class="errmsg">${esc(local.authError)}</p>` : ''}
    ${local.authOk ? `<p class="okmsg">${esc(local.authOk)}</p>` : ''}
    ${pwBlock}
    ${totpBlock}
    ${s.enabled ? `<h3 class="sub-h">${esc(tr(`Active sessions (${sessions.length})`, `Sessions actives (${sessions.length})`))}</h3>
      ${sessions.map((sess) => `<div class="srow">
        <span><b>${esc(sess.device)}</b>${sess.current ? ` <span class="badge">${esc(tr('This device', 'Cet appareil'))}</span>` : ''}<small class="muted"> · ${dateTime(sess.lastSeenAt)}</small></span>
        ${sess.current ? '' : `<button type="button" class="link small neg" data-m-auth-revoke="${esc(sess.id)}" ${busy}>${esc(tr('Revoke', 'Révoquer'))}</button>`}
      </div>`).join('')}
      ${hasOthers ? `<button type="button" class="btn block" style="margin-top:10px" data-m-auth-revoke-others ${busy}>${esc(tr('Sign out other devices', 'Déconnecter les autres appareils'))}</button>` : ''}
      <button type="button" class="btn block ghost neg" style="margin-top:8px" data-m-auth-signout ${busy}>${esc(tr('Sign out', 'Se déconnecter'))}</button>` : ''}`;
}

// ------------------------------------------------------------------ events

// ------------------------------------------------------------------ updates

function updatesRowSub() {
  const u = local.updates;
  if (!u) return tr('Check for server & app updates', 'Vérifier les mises à jour');
  const s = u.server;
  if (u.mobile?.updateAvailable) return tr(`App v${u.mobile.currentVersion} → v${u.mobile.latestVersion} available`, `Appli v${u.mobile.currentVersion} → v${u.mobile.latestVersion} dispo`);
  if (s?.updateAvailable) return tr(`v${s.currentVersion} → v${s.latestVersion} available`, `v${s.currentVersion} → v${s.latestVersion} disponible`);
  if (u.frontend?.updateAvailable) return tr(`v${s.currentVersion} · reload ready`, `v${s.currentVersion} · rechargement prêt`);
  return `v${s?.currentVersion || '1.0.0'} · ${tr('Up to date', 'À jour')}`;
}

const PHONE_ICO = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="10" height="16" rx="2"/><line x1="9" y1="15" x2="11" y2="15"/></svg>';

function renderMobileUpdateBanner() {
  const el = $('#m-update-banner');
  if (!el) return;
  const u = local.updates;
  if (!u || !u.anyUpdate || updatesClient.isDismissed(u)) {
    const inst = mobileAppInstallInfo(u);
    if (inst && !isAppInstallDismissed()) {
      const isAndroid = inst.platform === 'android';
      const txt = isAndroid
        ? tr('Install Android app', 'Installer l’appli Android')
        : tr('Install Wealth Lens on iOS', 'Installer Wealth Lens sur iOS');
      const action = isAndroid
        ? `<a class="m-upd-btn primary" href="${esc(inst.url)}" target="_blank" rel="noopener noreferrer" data-m-install-dl>${esc(inst.hasDirectAsset ? 'APK' : 'APK ↗')}</a>`
        : `<button type="button" class="m-upd-btn primary" data-m-install-open>${esc(tr('Install', 'Installer'))}</button>`;
      el.hidden = false;
      el.innerHTML = `<span class="m-upd-ico" aria-hidden="true">${PHONE_ICO}</span>
        <button type="button" class="m-upd-txt" data-m-install-open>${esc(txt)}</button>
        ${action}
        <button type="button" class="m-upd-x" data-m-install-dismiss aria-label="${esc(tr('Dismiss', 'Masquer'))}">✕</button>`;
      return;
    }
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const s = u.server;
  let txt = '';
  let action = '';
  if (u.frontend?.updateAvailable) {
    txt = tr(`Interface v${s.currentVersion} ready`, `Interface v${s.currentVersion} prête`);
    action = `<button type="button" class="m-upd-btn primary" data-m-upd-reload>${esc(tr('Reload', 'Recharger'))}</button>`;
  } else if (u.mobile?.updateAvailable) {
    txt = tr(`App v${u.mobile.latestVersion} available`, `Appli v${u.mobile.latestVersion} dispo`);
    action = u.mobile.downloadUrl
      ? `<a class="m-upd-btn primary" href="${esc(u.mobile.downloadUrl)}" target="_blank" rel="noopener noreferrer">${esc(u.mobile.platform === 'android' ? tr('APK', 'APK') : tr('Get', 'Télécharger'))}</a>`
      : `<button type="button" class="m-upd-btn primary" data-m-upd-open>${esc(tr('Details', 'Voir'))}</button>`;
  } else if (s?.updateAvailable) {
    txt = tr(`v${s.latestVersion} available`, `v${s.latestVersion} disponible`);
    action = `<button type="button" class="m-upd-btn primary" data-m-upd-open>${esc(s.canOneClick ? tr('Update', 'Mettre à jour') : tr('Changelog', 'Nouveautés'))}</button>`;
  }
  el.hidden = false;
  el.innerHTML = `<span class="m-upd-dot" aria-hidden="true"></span>
    <button type="button" class="m-upd-txt" data-m-upd-open>${esc(txt)}</button>
    ${action}
    <button type="button" class="m-upd-x" data-m-upd-dismiss aria-label="${esc(tr('Dismiss', 'Masquer'))}">✕</button>`;
}

function mobileAppInstallSheet() {
  const u = local.updates;
  const rel = u?.release || null;
  const releasesUrl = u?.releasesUrl || 'https://github.com/Misterbural/wealth-lens/releases';
  const detected = detectMobileBrowser() || (isAndroidUa() ? 'android' : /iPhone|iPad|iPod/i.test(navigator.userAgent || '') ? 'ios' : 'android');
  const serverOrigin = location.origin;

  if (detected === 'ios') {
    const ipaUrl = rel?.iosIpaUrl || rel?.url || releasesUrl;
    const ipaLabel = rel?.iosIpaUrl && rel?.version
      ? tr(`Download iOS IPA (v${rel.version}) · exp.`, `Télécharger l’IPA iOS (v${rel.version}) · exp.`)
      : tr('iOS IPA on GitHub Releases (exp.) ↗', 'IPA iOS sur GitHub Releases (exp.) ↗');
    return `<h3>${esc(tr('Install on iPhone / iPad', 'Installer sur iPhone / iPad'))}</h3>
      <div class="sub">${esc(tr('Use the recommended Safari web app (PWA) or sideload the experimental native iOS build from GitHub.', 'Utilisez l’application web Safari (PWA, recommandée) ou installez le paquet iOS natif expérimental depuis GitHub.'))}</div>
      <div class="m-install-opt">
        <div class="m-install-head">
          <b>${esc(tr('Safari Web App (PWA)', 'Appli Web Safari (PWA)'))}</b>
          <span class="m-install-pill rec">${esc(tr('Recommended', 'Recommandé'))}</span>
        </div>
        <p class="note flush">${esc(tr('In Safari, tap Share (↑) › Add to Home Screen. Full-screen app with Face ID / iCloud Keychain autofill, Web Push alerts, and automatic updates.', 'Dans Safari, touchez Partager (↑) › Sur l’écran d’accueil. Appli plein écran avec remplissage Face ID / Trousseau iCloud, notifications push et mises à jour automatiques.'))}</p>
      </div>
      <div class="m-install-opt">
        <div class="m-install-head">
          <b>${esc(tr('Native iOS App (.ipa)', 'Appli iOS native (.ipa)'))}</b>
          <span class="m-install-pill exp">${esc(tr('Experimental', 'Expérimental'))}</span>
        </div>
        <p class="note flush">${esc(tr('Unsigned .ipa built by GitHub Actions — untested on physical Apple devices. Requires sideloading via AltStore, SideStore, or Xcode.', 'Paquet .ipa non signé compilé par GitHub Actions — non testé sur appareil Apple physique. Nécessite un sideloading via AltStore, SideStore ou Xcode.'))}</p>
        <a class="btn block primary" style="margin-top:10px" href="${esc(ipaUrl)}" target="_blank" rel="noopener noreferrer" data-m-install-ipa>${esc(ipaLabel)}</a>
      </div>
      <div class="m-install-opt">
        <div class="m-install-head"><b>${esc(tr('Your server URL', 'URL de votre serveur'))}</b></div>
        <div class="m-install-url"><code>${esc(serverOrigin)}</code></div>
        <button type="button" class="btn block" style="margin-top:8px" data-m-install-copy-url>${esc(tr('Copy server URL', 'Copier l’URL du serveur'))}</button>
      </div>`;
  }

  const apkUrl = rel?.androidApkUrl || rel?.url || releasesUrl;
  const apkLabel = rel?.androidApkUrl && rel?.version
    ? tr(`Download Android APK (v${rel.version})`, `Télécharger l’APK Android (v${rel.version})`)
    : tr('Download APK from GitHub Releases ↗', 'Télécharger l’APK sur GitHub ↗');
  return `<h3>${esc(tr('Android App (APK)', 'Application Android (APK)'))}</h3>
    <div class="sub">${esc(tr('Universal Wealth Lens app with native home-screen widget and direct connection to your server.', 'Application universelle Wealth Lens avec widget natif sur l’écran d’accueil et connexion directe à votre serveur.'))}</div>
    <a class="btn block primary" href="${esc(apkUrl)}" target="_blank" rel="noopener noreferrer" data-m-install-dl>${esc(apkLabel)}</a>
    <a class="btn block" href="${esc(releasesUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('All GitHub Releases ↗', 'Toutes les releases GitHub ↗'))}</a>
    <div class="m-install-opt">
      <div class="m-install-head"><b>${esc(tr('First launch: enter your server URL', 'Premier lancement : saisissez l’URL du serveur'))}</b></div>
      <div class="m-install-url"><code>${esc(serverOrigin)}</code></div>
      <button type="button" class="btn block" style="margin-top:8px" data-m-install-copy-url>${esc(tr('Copy server URL', 'Copier l’URL du serveur'))}</button>
    </div>
    <p class="note">${esc(tr('Tip: you can also install this page as a lightweight PWA from Chrome’s menu (⋮ › Install app).', 'Astuce : vous pouvez aussi installer cette page en PWA légère depuis le menu Chrome (⋮ › Installer l’application).'))}</p>`;
}

export async function initUpdates(force = false) {
  renderMobileUpdateBanner();
  const st = await updatesClient.load(force);
  if (st) {
    local.updates = st;
    if (state.tab === 'reglages' && !sheetOpen()) hooks.render();
    refreshSheet();
  }
  renderMobileUpdateBanner();
  return st;
}

export function checkUpdatesOnResume() {
  if (Date.now() - updatesClient.lastFetchAt() > 15 * 60_000) initUpdates(false).catch(() => {});
}

function updatesSheet() {
  const u = local.updates;
  if (!u) return `<h3>${esc(tr('Updates & Version', 'Mises à jour & Version'))}</h3><p class="empty">${esc(t('loading'))}</p>`;
  const s = u.server;
  const rel = u.release;
  const mob = u.mobile;
  const busy = local.updatesBusy ? 'disabled' : '';
  const showInstallBtn = !mob && (isAndroidUa() || /iPhone|iPad|iPod/i.test(navigator.userAgent || '') || Boolean(rel?.androidApkUrl || rel?.iosIpaUrl));
  return `<h3>${esc(tr('Updates & Version', 'Mises à jour & Version'))}</h3>
    <div class="sub">${esc(updatesClient.modeLabel(s.mode))}</div>
    <div class="srow"><span>${esc(tr('Server version', 'Version serveur'))}</span><b>v${esc(s.currentVersion)}</b></div>
    <div class="srow"><span>${esc(tr('Latest release', 'Dernière version'))}</span><b class="${s.updateAvailable ? 'pos' : ''}">${s.latestVersion ? `v${esc(s.latestVersion)}` : esc(tr('No release yet', 'Aucune release'))}</b></div>
    ${mob ? `<div class="srow"><span>${esc(tr('Mobile app', 'Application mobile'))}</span><b class="${mob.updateAvailable ? 'pos' : ''}">v${esc(mob.currentVersion)}${mob.updateAvailable ? ` → v${esc(mob.latestVersion)}` : ''}</b></div>` : ''}
    <div class="srow"><span>${esc(tr('Last checked', 'Dernière vérif.'))}</span><b>${esc(updatesClient.fmtDateTime(u.checkedAt))}</b></div>
    ${u.error ? `<p class="errmsg">${esc(u.error)}</p>` : ''}
    ${local.updatesMsg ? `<p class="okmsg">${esc(local.updatesMsg)}</p>` : ''}
    ${local.updatesErr ? `<p class="errmsg">${esc(local.updatesErr)}</p>` : ''}
    ${u.frontend?.updateAvailable ? `<button type="button" class="btn block primary" data-m-upd-reload>${esc(tr('Reload interface now', 'Recharger l’interface'))}</button>` : ''}
    ${mob?.updateAvailable && mob.downloadUrl ? `<a class="btn block primary" href="${esc(mob.downloadUrl)}" target="_blank" rel="noopener noreferrer">${esc(mob.platform === 'android' ? tr(`Download Android APK (v${mob.latestVersion})`, `Télécharger l’APK Android (v${mob.latestVersion})`) : tr(`Download iOS IPA (v${mob.latestVersion})`, `Télécharger l’IPA iOS (v${mob.latestVersion})`))}</a>` : ''}
    ${s.updateAvailable && s.canOneClick ? `<button type="button" class="btn block primary" data-m-upd-apply ${busy}>${esc(local.updatesBusy ? tr('Updating server…', 'Mise à jour en cours…') : tr(`Update server to v${s.latestVersion}`, `Mettre à jour vers v${s.latestVersion}`))}</button>` : ''}
    ${!s.canOneClick && s.updateAvailable ? `<div class="m-upd-cmd"><code>${esc(s.updateCommand)}</code><button type="button" class="btn" data-m-upd-copy="${esc(s.updateCommand)}">${esc(tr('Copy', 'Copier'))}</button></div>` : ''}
    ${showInstallBtn ? `<button type="button" class="btn block" data-m-install-open>${esc(tr('Install mobile app (Android / iOS)', 'Installer l’application mobile (Android / iOS)'))}</button>` : ''}
    <div class="btn-row" style="margin-top:10px">
      <button type="button" class="btn" data-m-upd-check ${busy}>${esc(local.updatesBusy ? tr('Checking…', 'Vérification…') : tr('Check now', 'Vérifier'))}</button>
      <a class="btn" href="${esc(rel?.url || u.releasesUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('GitHub Releases ↗', 'Releases ↗'))}</a>
    </div>
    ${rel?.changelog ? `<h3 class="sub-h">${esc(tr(`Changelog · ${rel.tagName}`, `Nouveautés · ${rel.tagName}`))}</h3>
      <div class="m-upd-changelog">${renderChangelogHtml(rel.changelog)}</div>` : ''}`;
}

// ------------------------------------------------------------------ index data & composition

const M_IDX_UNKNOWN = 'Non renseigné';
const M_IDX_GROUP = 'm-idx-detail';
const M_IDX_PREFIX = 'm-idx-lens';

function mIdxSourceBadge(kind) {
  if (kind === 'report') return { cls: 'report', label: tr('Active fund', 'Fonds actif') };
  if (kind === 'official') return { cls: 'official', label: tr('Official', 'Officiel') };
  if (kind === 'msci') return { cls: 'msci', label: 'MSCI' };
  return { cls: 'etf', label: tr('Physical ETF', 'ETF physique') };
}

function mIdxCadenceLabel(c) {
  if (c === 'monthly') return t('rebalancesCadenceMonthly');
  if (c === 'daily') return t('rebalancesCadenceDaily');
  return t('rebalancesCadenceBimonthly');
}

function mIdxSyncText(iso) {
  if (!iso) return tr('Not synced yet', 'Non synchronisé');
  if (/T00:00:00(\.000)?Z$/.test(String(iso))) return dayText(String(iso).slice(0, 10));
  return dateTime(iso);
}

function mBuildIdxCur(comp) {
  if (!comp?.companies?.length) return null;
  return {
    total: 100,
    companies: comp.companies.map((c) => ({
      company: c.company,
      pct: c.pct,
      amount: c.pct,
      country: c.country || M_IDX_UNKNOWN,
      sector: c.sector || M_IDX_UNKNOWN,
    })),
    by: {
      company: comp.companies.map((c) => ({ label: c.company, pct: c.pct, amount: c.pct })),
      country: (comp.byCountry || []).map((g) => ({ label: g.label, pct: g.pct, amount: g.pct })),
      sector: (comp.bySector || []).map((g) => ({ label: g.label, pct: g.pct, amount: g.pct })),
    },
  };
}

async function loadMobileIndices() {
  local.indicesBusy = true;
  local.indicesErr = '';
  if (sheetOpen()) refreshSheet();
  try {
    const r = await api('/api/indices');
    local.indices = r.indices || [];
    local.indicesCadence = r.cadence || 'daily';
  } catch (e) {
    local.indicesErr = e.message;
  } finally {
    local.indicesBusy = false;
    if (sheetOpen()) refreshSheet();
  }
}

let mTdSeq = 0;
async function loadMobileTd(key, { keep = false } = {}) {
  local.idxTd = { ...local.idxTd, key, data: keep ? local.idxTd.data : null, error: '', message: keep ? local.idxTd.message : '', selected: keep ? local.idxTd.selected : null, picker: keep ? local.idxTd.picker : null, loading: true };
  const seq = ++mTdSeq;
  if (keep && sheetOpen() && local.idxKey === key) refreshSheet();
  try {
    const data = await loadTracking(api, key, PERSON, local.idxTd.selected);
    if (local.idxTd.key === key && seq === mTdSeq) local.idxTd.data = data;
  } catch (e) {
    if (local.idxTd.key === key && seq === mTdSeq) local.idxTd.error = e.message;
  } finally {
    if (local.idxTd.key === key && seq === mTdSeq) {
      local.idxTd.loading = false;
      if (sheetOpen() && local.idxKey === key) refreshSheet();
    }
  }
}

function mobileTdHtml() {
  const d = local.idxTd;
  return `<div class="m-td" id="m-td">${trackingHtml(d.data, { mobile: true, loading: d.loading, error: d.error, busy: d.busy, message: d.message, picker: d.picker, usedTd: state.data?.settings?.backtestTd || {}, canUse: !!state.data })}</div>`;
}

// Fond de fiche (rebalancement, rapport du gérant) chargé après l'affichage, sans bloquer l'ouverture.
function mLoadIdxBackground(key, url, field) {
  const date = local[`${field}Date`];
  api(url).catch(() => null).then((v) => {
    if (local.idxKey !== key || local[`${field}Date`] !== date) return;
    local[`${field}Detail`] = v;
    local[`${field}Loading`] = false;
    if (sheetOpen()) refreshSheet();
  });
}

async function openMobileIndexDetail(key, { tracking = false } = {}) {
  // La carte des ETF reste fermée (et non chargée) tant qu'on ne l'ouvre pas.
  mTdSeq++;
  local.idxTd = { ...local.idxTd, key: null, data: null, error: '', message: '', selected: null, picker: null, loading: false, open: tracking, scroll: tracking };
  if (tracking) loadMobileTd(key);
  local.idxKey = key;
  local.idxDetail = null;
  local.idxLoading = true;
  local.idxErr = '';
  local.idxMsg = '';
  local.idxOpen = {};
  local.idxFilter = {};
  local.idxSearchOpen = false;
  local.idxRebDate = null;
  local.idxRebDetail = null;
  local.idxFundDate = null;
  local.idxFundDetail = null;
  openSheet(indexDetailSheet);
  try {
    const [detail, logos] = await Promise.all([
      api(`/api/indices/${encodeURIComponent(key)}`),
      local.idxLogos || import('/company-logos.js').catch(() => null),
    ]);
    if (local.idxKey !== key) return;
    local.idxDetail = detail;
    local.idxLogos = logos;
    if (detail.rebalance?.events?.[0]) {
      local.idxRebDate = detail.rebalance.events[0].after;
      local.idxRebLoading = true;
      mLoadIdxBackground(key, `/api/rebalances/detail?${new URLSearchParams({ indice: key, date: local.idxRebDate })}`, 'idxReb');
    }
    const latestFundRep = detail.kind === 'active' ? (detail.fundHistory?.reports || []).find((r) => !r.first) : null;
    if (latestFundRep) {
      local.idxFundDate = latestFundRep.asOf;
      local.idxFundLoading = true;
      mLoadIdxBackground(key, `/api/indices/${encodeURIComponent(key)}/history?${new URLSearchParams({ date: latestFundRep.asOf })}`, 'idxFund');
    }
  } catch (e) {
    local.idxErr = e.message;
  } finally {
    if (local.idxKey === key) {
      local.idxLoading = false;
      if (sheetOpen()) refreshSheet();
    }
  }
}

function indicesSheet() {
  const list = local.indices;
  return `<h3>${esc(t('indicesDataTitle'))}</h3>
    <div class="sub">${esc(mIdxCadenceLabel(local.indicesCadence))} · ${esc(tr('Tap an index to inspect its source, sync date, composition donuts, and rebalances.', 'Touchez un indice pour voir sa source, date de synchro, donuts et rebalancements.'))}</div>
    <button type="button" class="btn block primary" style="margin-top:8px" data-m-idx-compare="">⇄ ${esc(tr('Compare two indices', 'Comparer deux indices'))}</button>
    <button type="button" class="btn block" style="margin-top:6px" data-m-td-pick aria-expanded="${local.idxTdPick}">⇄ ${esc(tr('Compare ETFs', 'Comparer des ETF'))}</button>
    ${local.idxTdPick ? `<p class="note" style="margin-top:6px">${esc(tr('Which index do the ETFs track?', 'Quel indice répliquent les ETF ?'))}</p><div class="menu card flush">${(local.indices || []).map((ix) => `<button type="button" class="mrow" data-m-td-open="${esc(ix.key)}"><span class="mt">${esc(ix.label)}</span>${chev}</button>`).join('')}</div>` : ''}
    ${local.indicesErr ? `<p class="errmsg">${esc(local.indicesErr)}</p>` : ''}
    ${local.indicesBusy && !list ? `<p class="note">${esc(t('loading'))}</p>` : ''}
    ${(list || []).length ? `<div class="menu card flush" style="margin-top:8px">${list.map((ix) => {
      const b = mIdxSourceBadge(ix.activeSource?.kind);
      const syncTxt = ix.syncedAt ? `${tr('Synced', 'Synchro')} ${mIdxSyncText(ix.syncedAt)}` : tr('Not synced', 'Non synchronisé');
      const rebTxt = ix.rebalance?.watched
        ? (ix.rebalance.eventsCount > 0 ? tr(`${ix.rebalance.eventsCount} reb.`, `${ix.rebalance.eventsCount} reb.`) : tr('Watched', 'Suivi'))
        : ix.kind === 'active' && ix.reportsCount > 0
          ? tr(`${ix.reportsCount} rep.`, `${ix.reportsCount} rap.`)
          : '';
      const subLine = `${b.label} · ${ix.activeSource?.label || '—'} · ${syncTxt}${rebTxt ? ` · ${rebTxt}` : ''}`;
      return `<button type="button" class="mrow" data-m-idx-open="${esc(ix.key)}">
        <span class="mt">${esc(ix.label)}<small>${esc(subLine)}</small></span>${chev}
      </button>`;
    }).join('')}</div>` : ''}
    <div class="btn-row" style="margin-top:10px">
      <button type="button" class="btn block" data-m-idx-list-refresh ${local.indicesBusy ? 'disabled' : ''}>${esc(t('refresh'))}</button>
    </div>`;
}

let mIdxCmpReqId = 0;

function mDefaultCompareOther(aKey) {
  const list = local.indices || [];
  const pref = aKey === 'sp500' ? ['msci_world', 'msci_acwi', 'nasdaq100'] : ['sp500', 'msci_world', 'msci_acwi'];
  for (const k of pref) {
    if (k !== aKey && (!list.length || list.some((x) => x.key === k))) return k;
  }
  return list.find((x) => x.key !== aKey)?.key || (aKey === 'sp500' ? 'msci_world' : 'sp500');
}

function mPts(v, d = 1) {
  const n = Number(v) || 0;
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d })} pt`;
}

async function openMobileIndexCompare(keyA, keyB) {
  let kA = String(keyA || '').trim();
  let kB = String(keyB || '').trim();
  if (!kA) kA = local.indices?.[0]?.key || 'msci_world';
  if (!kB || kB === kA) kB = mDefaultCompareOther(kA);
  const reqId = ++mIdxCmpReqId;
  local.idxKey = null;
  local.idxCmpA = kA;
  local.idxCmpB = kB;
  local.idxCmpData = null;
  local.idxCmpLoading = true;
  local.idxCmpErr = '';
  local.idxCmpQuery = '';
  openSheet(indexCompareSheet);
  try {
    const qs = new URLSearchParams({ a: kA, b: kB });
    const [cmpRes, listRes] = await Promise.all([
      api(`/api/indices/compare?${qs}`),
      local.indices?.length ? Promise.resolve(null) : api('/api/indices').catch(() => null),
    ]);
    if (reqId !== mIdxCmpReqId) return;
    if (listRes?.indices) {
      local.indices = listRes.indices;
      local.indicesCadence = listRes.cadence || local.indicesCadence;
    }
    local.idxCmpData = cmpRes;
  } catch (e) {
    if (reqId !== mIdxCmpReqId) return;
    local.idxCmpErr = e.message;
  } finally {
    if (reqId === mIdxCmpReqId) {
      local.idxCmpLoading = false;
      if (sheetOpen()) refreshSheet();
    }
  }
}

function mIdxCmpOptions(selectedKey, fallbackLabel) {
  const list = local.indices || [];
  const hasSel = list.some((x) => x.key === selectedKey);
  const opts = hasSel || !selectedKey ? list : [{ key: selectedKey, label: fallbackLabel || selectedKey }, ...list];
  return opts.map((ix) => `<option value="${esc(ix.key)}"${ix.key === selectedKey ? ' selected' : ''}>${esc(ix.label)}</option>`).join('');
}

function mRenderIdxCmpRows(c) {
  const tab = local.idxCmpTab;
  const isCompany = tab === 'companies' || tab === 'onlyA' || tab === 'onlyB';
  const raw = tab === 'onlyA'
    ? c.onlyACompanies || []
    : tab === 'onlyB'
      ? c.onlyBCompanies || []
      : tab === 'country'
        ? c.byCountry || []
        : tab === 'zone'
          ? c.byZone || []
          : tab === 'sector'
            ? c.bySector || []
            : c.companies || [];
  const q = (local.idxCmpQuery || '').trim().toLowerCase();
  const rows = raw
    .map((r) => {
      const display = isCompany ? r.company : tab === 'sector' ? labelSector(r.label) : labelCountry(r.label);
      const tks = Array.isArray(r.tickers)
        ? r.tickers
        : typeof r.tickers === 'string'
          ? r.tickers.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      const sub = isCompany
        ? [tks[0], r.country && r.country !== M_IDX_UNKNOWN ? labelCountry(r.country) : '', r.sector && r.sector !== M_IDX_UNKNOWN ? labelSector(r.sector) : '']
            .filter(Boolean)
            .join(' · ')
        : '';
      return {
        display,
        sub,
        aPct: Number(r.aPct) || 0,
        bPct: Number(r.bPct) || 0,
        diffPct: Number(r.diffPct) || 0,
        qText: `${display} ${sub} ${tks.join(' ')}`.toLowerCase(),
      };
    })
    .filter((r) => (!q || r.qText.includes(q)))
    .sort((x, y) => Math.abs(y.diffPct) - Math.abs(x.diffPct) || Math.max(y.aPct, y.bPct) - Math.max(x.aPct, x.bPct));

  const shown = rows.slice(0, 80);
  if (!shown.length) return `<p class="note">${esc(tr('No matching rows.', 'Aucun résultat.'))}</p>`;
  return shown
    .map((r) => {
      const cls = r.diffPct > 0.005 ? 'pos' : r.diffPct < -0.005 ? 'neg' : '';
      return `<div class="m-idx-cmp-item">
        <div class="m-idx-cmp-left">
          <b>${esc(r.display)}</b>
          ${r.sub ? `<small>${esc(r.sub)}</small>` : ''}
        </div>
        <div class="m-idx-cmp-right">
          <b class="${cls}">${esc(mPts(r.diffPct, 2))}</b>
          <small>A ${r.aPct > 0 ? esc(pct(r.aPct, 2)) : '—'} · B ${r.bPct > 0 ? esc(pct(r.bPct, 2)) : '—'}</small>
        </div>
      </div>`;
    })
    .join('');
}

function indexCompareSheet() {
  const c = local.idxCmpData;
  const labelA = c?.a?.label || local.indices?.find((x) => x.key === local.idxCmpA)?.label || local.idxCmpA;
  const labelB = c?.b?.label || local.indices?.find((x) => x.key === local.idxCmpB)?.label || local.idxCmpB;
  const tabs = c
    ? [
        ['companies', `${tr('Companies', 'Sociétés')} (${(c.companies || []).length})`],
        ['onlyA', `${tr('Only A', 'Uniq. A')} (${c.onlyA?.count || 0})`],
        ['onlyB', `${tr('Only B', 'Uniq. B')} (${c.onlyB?.count || 0})`],
        ['country', `${tr('Countries', 'Pays')} (${(c.byCountry || []).length})`],
        ['zone', `${tr('Zones', 'Zones')} (${(c.byZone || []).length})`],
        ['sector', `${tr('Sectors', 'Secteurs')} (${(c.bySector || []).length})`],
      ]
    : [];

  let body = '';
  if (local.idxCmpLoading) {
    body = `<p class="note" style="margin-top:10px">${esc(tr('Comparing compositions…', 'Comparaison des compositions…'))}</p>`;
  } else if (local.idxCmpErr) {
    body = `<p class="errmsg" style="margin-top:10px">${esc(local.idxCmpErr)}</p>`;
  } else if (c) {
    const ovWidth = Math.min(100, Math.max(0, Number(c.overlapPct) || 0));
    const chips = (c.topDifferences || [])
      .slice(0, 6)
      .map((d) => {
        const lbl = d.kind === 'country' ? labelCountry(d.label) : d.kind === 'sector' ? labelSector(d.label) : d.label;
        const cls = d.diffPct > 0 ? 'pos' : 'neg';
        return `<span class="m-idx-diff-chip"><b>${esc(lbl)}</b><span class="${cls}">${esc(mPts(d.diffPct, 1))}</span></span>`;
      })
      .join('');
    body = `<div class="bank" style="margin-top:10px">
        <div class="srow first"><span><span class="m-idx-tag a">A</span> ${esc(c.a.label)}</span><b style="text-align:right;max-width:58%">${esc(c.a.source?.usedLabel || '—')}</b></div>
        <div class="srow"><span>${esc(tr('Sync · lines', 'Synchro · lignes'))}</span><b>${esc(mIdxSyncText(c.a.source?.syncedAt))} · ${Number(c.a.count || 0).toLocaleString(locale())}</b></div>
        <div class="srow"><span><span class="m-idx-tag b">B</span> ${esc(c.b.label)}</span><b style="text-align:right;max-width:58%">${esc(c.b.source?.usedLabel || '—')}</b></div>
        <div class="srow"><span>${esc(tr('Sync · lines', 'Synchro · lignes'))}</span><b>${esc(mIdxSyncText(c.b.source?.syncedAt))} · ${Number(c.b.count || 0).toLocaleString(locale())}</b></div>
      </div>
      <div class="m-idx-ov-wrap">
        <div class="m-idx-ov-head">
          <b>${esc(tr('Overlap', 'Chevauchement'))} ${esc(pct(c.overlapPct, 1))}</b>
          <span class="note" style="margin:0">${esc(tr('Active share', 'Part active'))} ${esc(pct(c.activeSharePct, 1))}</span>
        </div>
        <div class="m-idx-ov-bar"><div class="m-idx-ov-fill" style="width:${ovWidth.toFixed(2)}%"></div></div>
      </div>
      <div class="m-idx-cmp-kpis">
        <div class="m-idx-cmp-kpi"><span>${esc(tr('Overlap', 'Chevauchement'))}</span><b>${esc(pct(c.overlapPct, 1))}</b><small>${esc(tr('Divergence', 'Divergence'))} ${esc(pct(c.activeSharePct, 1))}</small></div>
        <div class="m-idx-cmp-kpi"><span>${esc(tr('Common', 'Communes'))}</span><b>${Number(c.common || 0).toLocaleString(locale())}</b><small>${esc(`${pct(c.aInB, 0)} A · ${pct(c.bInA, 0)} B`)}</small></div>
        <div class="m-idx-cmp-kpi"><span>${esc(tr('Only A', 'Uniq. A'))}</span><b>${Number(c.onlyA?.count || 0).toLocaleString(locale())}</b><small>${esc(pct(c.onlyA?.pct || 0, 1))}</small></div>
        <div class="m-idx-cmp-kpi"><span>${esc(tr('Only B', 'Uniq. B'))}</span><b>${Number(c.onlyB?.count || 0).toLocaleString(locale())}</b><small>${esc(pct(c.onlyB?.pct || 0, 1))}</small></div>
      </div>
      ${chips ? `<h3 class="sub-h">${esc(tr('Top differences (A − B)', 'Principales différences (A − B)'))}</h3><div class="m-idx-diff-chips">${chips}</div>` : ''}
      <div class="m-idx-cmp-tabs">${tabs.map(([id, lbl]) => `<button type="button" class="m-idx-cmp-tab${local.idxCmpTab === id ? ' on' : ''}" data-m-idx-cmptab="${id}">${esc(lbl)}</button>`).join('')}</div>
      <input type="search" id="m-idx-cmp-search" class="m-idx-cmp-search" value="${esc(local.idxCmpQuery)}" placeholder="${esc(tr('Filter…', 'Filtrer…'))}" autocomplete="off">
      <div class="m-idx-cmp-list" id="m-idx-cmp-list">${mRenderIdxCmpRows(c)}</div>`;
  }

  return `<button type="button" class="m-idx-back" data-m-idx-back>← ${esc(tr('All indices', 'Tous les indices'))}</button>
    <h3>${esc(tr('Compare indices', 'Comparer deux indices'))}</h3>
    <div class="m-idx-cmp-pick">
      <div class="m-idx-cmp-row">
        <span class="m-idx-tag a">A</span>
        <select id="m-idx-cmp-a" aria-label="${esc(tr('Index A', 'Indice A'))}">${mIdxCmpOptions(local.idxCmpA, labelA)}</select>
      </div>
      <div class="m-idx-cmp-row">
        <span class="m-idx-tag b">B</span>
        <select id="m-idx-cmp-b" aria-label="${esc(tr('Index B', 'Indice B'))}">${mIdxCmpOptions(local.idxCmpB, labelB)}</select>
      </div>
      <button type="button" class="btn block" data-m-idx-cmp-swap>⇄ ${esc(tr('Swap A ↔ B', 'Inverser A ↔ B'))}</button>
    </div>
    ${body}`;
}

function indexDetailSheet() {
  if (local.idxLoading && !local.idxDetail) {
    return `<button type="button" class="m-idx-back" data-m-idx-back>← ${esc(tr('All indices', 'Tous les indices'))}</button>
      <h3>${esc(tr('Loading index…', 'Chargement de l’indice…'))}</h3>
      <p class="note">${esc(t('loading'))}</p>`;
  }
  const d = local.idxDetail;
  if (!d) {
    return `<button type="button" class="m-idx-back" data-m-idx-back>← ${esc(tr('All indices', 'Tous les indices'))}</button>
      <p class="errmsg">${esc(local.idxErr || tr('Index unavailable.', 'Indice indisponible.'))}</p>`;
  }
  const src = d.source || {};
  const b = mIdxSourceBadge(src.usedKind);
  const reb = d.rebalance || {};
  const cur = mBuildIdxCur(d.composition);
  const busy = local.idxSyncing || local.idxWatchBusy ? 'disabled' : '';
  const errTxt = local.idxErr || d.syncError;
  const rd = local.idxRebDetail;

  const donutsHtml = cur
    ? `<h3 class="sub-h">${esc(tr('Composition', 'Composition'))}</h3>
      <div id="m-idx-donuts">${lensDonutsHtml({
        cur,
        tgt: null,
        withTarget: false,
        expanded: local.idxOpen,
        filter: local.idxFilter,
        searchOpen: local.idxSearchOpen,
        geoMode: local.idxGeo,
        fmt: { pct },
        logos: local.idxLogos,
        prefix: M_IDX_PREFIX,
        group: M_IDX_GROUP,
        shareLabel: tr('of index', 'de l’indice'),
      })}</div>`
    : `<p class="note" style="margin-top:10px">${esc(tr('No composition cached yet. Tap "Synchronize" above to fetch holdings.', 'Aucune composition en cache. Touchez « Synchroniser » ci-dessus.'))}</p>`;

  const evHtml = (reb.events || []).length
    ? `<div class="m-idx-ev-list">${reb.events.map((e) => {
        const active = local.idxRebDate === e.after;
        return `<button type="button" class="m-idx-ev${active ? ' on' : ''}" data-m-idx-reb-date="${esc(e.after)}">
          <b>${esc(e.kind === 'rebalancement' ? t('rebalancesKindRebal') : t('rebalancesKindMinor'))} · ${esc(dayText(e.after))}</b>
          <small>${esc(tr(`${e.entries} in, ${e.exits} out · turnover ${pct(e.turnoverPct, 1)}`, `${e.entries} entrées, ${e.exits} sorties · rotation ${pct(e.turnoverPct, 1)}`))}</small>
        </button>`;
      }).join('')}</div>`
    : '';

  const rdHtml = local.idxRebLoading
    ? `<p class="note">${esc(t('loading'))}</p>`
    : rd
      ? `<div class="bank" style="margin-top:8px">
          <div class="srow first"><span>${esc(tr('Compared', 'Comparaison'))}</span><b>${esc(dayText(rd.before.date))} → ${esc(dayText(rd.after.date))}</b></div>
          <div class="srow"><span>${esc(t('rebalancesCompanies'))}</span><b>${rd.before.count} → ${rd.after.count}</b></div>
          <div class="srow"><span>${esc(t('rebalancesEntries'))} / ${esc(t('rebalancesExits'))}</span><b>+${rd.entries.length} / −${rd.exits.length}</b></div>
          <div class="srow"><span>${esc(t('rebalancesTurnover'))}</span><b>${pct(rd.turnoverPct, 1)}</b></div>
          ${rd.entries.length ? `<p class="note" style="margin-top:6px"><b>${esc(t('rebalancesEntries'))} :</b> ${esc(rd.entries.slice(0, 8).map((x) => `${x.company} (${pct(x.afterPct, 2)})`).join(', '))}${rd.entries.length > 8 ? '…' : ''}</p>` : ''}
          ${rd.exits.length ? `<p class="note" style="margin-top:4px"><b>${esc(t('rebalancesExits'))} :</b> ${esc(rd.exits.slice(0, 8).map((x) => `${x.company} (${pct(x.beforePct, 2)})`).join(', '))}${rd.exits.length > 8 ? '…' : ''}</p>` : ''}
        </div>`
      : '';

  const isActiveFund = d.kind === 'active';
  const fhReports = d.fundHistory?.reports || [];
  const fd = local.idxFundDetail;
  const fhListHtml = isActiveFund && fhReports.length
    ? `<div class="m-idx-ev-list">${fhReports.map((r) => {
        if (r.first) {
          return `<div class="m-idx-ev" style="cursor:default;opacity:0.78"><b>${esc(tr('Initial report', 'Premier rapport'))} · ${esc(dayText(r.asOf))}</b><small>${esc(`${r.count} ${tr('companies', 'sociétés')}${r.investedPct != null ? ` · ${pct(r.investedPct, 1)}` : ''}`)}</small></div>`;
        }
        const active = local.idxFundDate === r.asOf;
        return `<button type="button" class="m-idx-ev${active ? ' on' : ''}" data-m-idx-fund-date="${esc(r.asOf)}">
          <b>${esc(tr('Monthly report', 'Rapport mensuel'))} · ${esc(dayText(r.asOf))}</b>
          <small>${esc(tr(`${r.entries} in, ${r.exits} out · ${r.count} lines`, `${r.entries} entrées, ${r.exits} sorties · ${r.count} lignes`))}</small>
        </button>`;
      }).join('')}</div>`
    : '';
  const fhDetailHtml = !isActiveFund
    ? ''
    : local.idxFundLoading
      ? `<p class="note">${esc(t('loading'))}</p>`
      : fd
        ? `<div class="bank" id="m-idx-fund-diff" style="margin-top:8px">
            <div class="srow first"><span>${esc(tr('Compared', 'Comparaison'))}</span><b>${esc(dayText(fd.before.asOf))} → ${esc(dayText(fd.after.asOf))}</b></div>
            <div class="srow"><span>${esc(t('rebalancesCompanies'))}</span><b>${fd.before.count} → ${fd.after.count}</b></div>
            <div class="srow"><span>${esc(t('rebalancesEntries'))} / ${esc(t('rebalancesExits'))}</span><b>+${(fd.entries || []).length} / −${(fd.exits || []).length}</b></div>
            ${fd.before.investedPct != null && fd.after.investedPct != null ? `<div class="srow"><span>${esc(tr('Invested', 'Taux investi'))}</span><b>${esc(`${pct(fd.before.investedPct, 1)} → ${pct(fd.after.investedPct, 1)}`)}</b></div>` : ''}
            ${fd.after.url ? `<div class="srow"><span>${esc(tr('Official PDF', 'PDF officiel'))}</span><a href="${esc(fd.after.url)}" target="_blank" rel="noopener noreferrer">${esc(tr('Open ↗', 'Ouvrir ↗'))}</a></div>` : ''}
            ${(fd.entries || []).length ? `<p class="note" style="margin-top:6px"><b>${esc(t('rebalancesEntries'))} :</b> ${esc(fd.entries.slice(0, 8).map((x) => (x.weight != null ? `${x.company} (${pct(x.weight, 2)})` : x.company)).join(', '))}${fd.entries.length > 8 ? '…' : ''}</p>` : ''}
            ${(fd.exits || []).length ? `<p class="note" style="margin-top:4px"><b>${esc(t('rebalancesExits'))} :</b> ${esc(fd.exits.slice(0, 8).map((x) => (x.weight != null ? `${x.company} (${pct(x.weight, 2)})` : x.company)).join(', '))}${fd.exits.length > 8 ? '…' : ''}</p>` : ''}
            ${(fd.topChanges || []).length ? `<p class="note" style="margin-top:4px"><b>Top 10 :</b> ${esc(fd.topChanges.slice(0, 5).map((x) => `${x.company} (${x.afterPct != null ? pct(x.afterPct, 1) : '—'}${x.diffPct != null ? ` ${mPts(x.diffPct, 1)}` : ''})`).join(', '))}</p>` : ''}
          </div>`
        : '';

  return `<button type="button" class="m-idx-back" data-m-idx-back>← ${esc(tr('All indices', 'Tous les indices'))}</button>
    <h3>${esc(d.label)} <span class="m-idx-pill ${b.cls}">${esc(b.label)}</span></h3>
    ${d.etfs ? `<div class="sub">${esc(d.etfs)}</div>` : ''}
    ${local.idxMsg ? `<p class="okmsg">${esc(local.idxMsg)}</p>` : ''}
    ${errTxt ? `<p class="errmsg">${esc(errTxt)}</p>` : ''}
    <div class="bank">
      <div class="srow first"><span>${esc(tr('Source used', 'Source utilisée'))}</span><b style="text-align:right;max-width:65%">${esc(src.usedLabel || '—')}</b></div>
      <div class="srow"><span>${esc(tr('Last sync', 'Dernière synchro'))}</span><b>${esc(mIdxSyncText(src.syncedAt))}</b></div>
      <div class="srow"><span>${esc(tr('Companies', 'Sociétés'))}</span><b>${d.composition?.count ? Number(d.composition.count).toLocaleString(locale()) : '—'}</b></div>
      ${isActiveFund
        ? `<div class="srow"><span>${esc(tr('Monthly reports', 'Rapports mensuels'))}</span><b>${esc(String(fhReports.length))}</b></div>`
        : `<div class="srow"><span>${esc(tr('Rebalances', 'Rebalancements'))}</span><b>${reb.watched ? esc(mIdxCadenceLabel(reb.cadence)) : esc(tr('Not watched', 'Non suivi'))}</b></div>`}
      ${src.usedUrl ? `<div class="srow"><span>${esc(tr('Source file', 'Lien source'))}</span><a href="${esc(src.usedUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('Open ↗', 'Ouvrir ↗'))}</a></div>` : ''}
    </div>
    <div class="btn-row" style="margin-top:8px">
      <button type="button" class="btn primary" data-m-idx-sync ${busy}>${esc(local.idxSyncing ? tr('Syncing…', 'Synchro…') : tr('↻ Synchronize', '↻ Synchroniser'))}</button>
      ${reb.canWatch ? `<button type="button" class="btn" data-m-idx-watch ${busy}>${esc(reb.watched ? t('rebalancesRemove') : t('rebalancesAddBtn'))}</button>` : ''}
    </div>
    <button type="button" class="btn block" style="margin-top:6px" data-m-idx-compare="${esc(d.key)}">⇄ ${esc(tr('Compare with another index', 'Comparer avec un autre indice'))}</button>
    ${isActiveFund ? '' : `<button type="button" class="btn block${local.idxTd.open ? ' primary' : ''}" style="margin-top:6px" data-m-idx-td aria-expanded="${local.idxTd.open}">${esc(tr('Tracking ETFs', 'ETF qui répliquent'))}</button>`}
    ${local.idxTd.open ? mobileTdHtml() : ''}
    ${donutsHtml}
    ${isActiveFund
      ? `<h3 class="sub-h">${esc(tr('Monthly manager reports', 'Rapports mensuels du gérant'))}</h3>
        <p class="note">${esc(
          fhReports.length >= 2
            ? tr(`Entries, exits & Top 10 shifts since ${dayText(d.fundHistory.since)}.`, `Entrées, sorties et variations Top 10 depuis le ${dayText(d.fundHistory.since)}.`)
            : tr('Sync at least 2 monthly reports to compare month-over-month changes.', 'Au moins 2 rapports mensuels sont nécessaires pour comparer d’un mois à l’autre.'),
        )}</p>
        ${fhListHtml}
        ${fhDetailHtml}`
      : `<h3 class="sub-h">${esc(tr('Rebalance history', 'Rebalancements'))}</h3>
        <p class="note">${esc(
          d.leveragedOf
            ? tr(`Same companies as ${d.label.replace(/\s*×\d+$/, '')}: its rebalances are on the base index's page.`, `Mêmes sociétés que le ${d.label.replace(/\s*×\d+$/, '')} : ses rebalancements sont sur la fiche de l’indice de base.`)
            : !reb.watched
            ? tr('Enable tracking above to detect constituent entries, exits, and turnover.', 'Activez le suivi ci-dessus pour détecter les entrées, sorties et rotations.')
            : !reb.latest
              ? t('rebalancesPending')
              : !(reb.events || []).length
                ? t('rebalancesNoEvents', { since: dayText(reb.since), count: reb.latest.count, date: dayText(reb.latest.date) })
                : t('rebalancesEventsCount', { since: dayText(reb.since), count: reb.events.length }),
        )}</p>
        ${evHtml}
        ${rdHtml}`}`;
}

onSheetRender((el) => {
  if (el.querySelector('#m-idx-donuts')) {
    drawLensDonuts(M_IDX_GROUP);
  }
  try { local.idxTdChart?.destroy(); } catch {}
  local.idxTdChart = drawTrackingChart(el.querySelector('#m-td-chart'), local.idxTd.data);
  bindTracking(el.querySelector('#m-td'), {
    api,
    st: local.idxTd,
    render: refreshSheet,
    reload: () => loadMobileTd(local.idxTd.key, { keep: true }),
    useInBacktest: state.data
      ? (key, td) => {
        state.data.settings.backtestTd = { ...(state.data.settings.backtestTd || {}), [key]: td };
        save('settings', 0);
      }
      : null,
  });
  if (local.idxTd.scroll && local.idxTd.data && el.querySelector('#m-td')) {
    local.idxTd.scroll = false;
    el.querySelector('#m-td').scrollIntoView?.({ block: 'start' });
  }
});

const SHEETS = {
  security: securitySheet, profiles: profilesSheet, bank: bankSheet, push: pushSheet, report: reportSheet,
  thresholds: thresholdsSheet, accounts: accountsSheet, widget: widgetSheet, mcp: mcpSheet, indices: indicesSheet, updates: updatesSheet,
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('button, a');
  if (!el) return;
  if (el.hasAttribute('data-m-install-open')) {
    return openSheet(mobileAppInstallSheet);
  }
  if (el.hasAttribute('data-m-install-dismiss')) {
    dismissAppInstallBanner();
    renderMobileUpdateBanner();
    return;
  }
  if (el.hasAttribute('data-m-install-copy-url')) {
    navigator.clipboard?.writeText(location.origin).catch(() => {});
    toast(tr('Server URL copied', 'URL du serveur copiée'));
    return;
  }
  if (el.hasAttribute('data-m-upd-open')) {
    if (!local.updates) initUpdates(false);
    return openSheet(updatesSheet);
  }
  if (el.hasAttribute('data-m-upd-dismiss')) {
    updatesClient.dismiss(local.updates);
    renderMobileUpdateBanner();
    return;
  }
  if (el.hasAttribute('data-m-upd-reload')) {
    reloadFreshApp();
    return;
  }
  if (el.hasAttribute('data-m-upd-copy')) {
    navigator.clipboard?.writeText(el.dataset.mUpdCopy || '').catch(() => {});
    toast(tr('Command copied', 'Commande copiée'));
    return;
  }
  if (el.hasAttribute('data-m-upd-check')) {
    local.updatesBusy = true;
    local.updatesMsg = '';
    local.updatesErr = '';
    refreshSheet();
    initUpdates(true).finally(() => {
      local.updatesBusy = false;
      refreshSheet();
    });
    return;
  }
  if (el.hasAttribute('data-m-upd-apply')) {
    local.updatesBusy = true;
    local.updatesErr = '';
    local.updatesMsg = tr('Applying update…', 'Application de la mise à jour…');
    refreshSheet();
    updatesClient.apply()
      .then(async (res) => {
        local.updatesMsg = res.message || tr('Waiting for server restart…', 'En attente du redémarrage…');
        refreshSheet();
        if (res.restarting) {
          const ok = await waitForRestart({ prevBootId: res.prevBootId });
          if (!ok) local.updatesMsg = tr('Update applied. Restart your server or reload.', 'Mise à jour appliquée. Redémarrez le serveur ou rechargez.');
        } else {
          await initUpdates(true);
        }
      })
      .catch((err) => {
        local.updatesErr = err.message;
        local.updatesMsg = '';
      })
      .finally(() => {
        local.updatesBusy = false;
        refreshSheet();
      });
    return;
  }
  if (el.dataset.rgOpen) {
    if (el.dataset.rgOpen === 'projection') return openSheet(projectionSheet);
    if (el.dataset.rgOpen === 'profile') return openSheet(profileSheet);
    if (el.dataset.rgOpen === 'updates') {
      local.updatesErr = '';
      local.updatesMsg = '';
      if (!local.updates) initUpdates(false);
    }
    if (el.dataset.rgOpen === 'mcp') {
      local.mcpToken = null;
      loadMcp();
    }
    if (el.dataset.rgOpen === 'security') {
      local.authError = '';
      local.authOk = '';
      local.totpSetup = null;
      local.totpRecovery = null;
      loadAuth();
    }
    if (el.dataset.rgOpen === 'indices') {
      loadMobileIndices();
    }
    if (el.dataset.rgOpen === 'profiles') local.profilesErr = '';
    return openSheet(SHEETS[el.dataset.rgOpen]);
  }
  // Index Data, per-index detail & comparator sheet actions
  if (el.dataset.mIdxOpen) return openMobileIndexDetail(el.dataset.mIdxOpen);
  if (el.hasAttribute('data-m-idx-compare')) {
    const preA = el.dataset.mIdxCompare || '';
    const items = local.indices || [];
    const defA = preA || (items.some((x) => x.key === 'msci_world') ? 'msci_world' : items[0]?.key || 'msci_world');
    return openMobileIndexCompare(defA, mDefaultCompareOther(defA));
  }
  if (el.hasAttribute('data-m-idx-cmp-swap')) {
    return openMobileIndexCompare(local.idxCmpB, local.idxCmpA);
  }
  if (el.dataset.mIdxCmptab) {
    local.idxCmpTab = el.dataset.mIdxCmptab;
    return refreshSheet();
  }
  if (el.hasAttribute('data-m-td-pick')) {
    local.idxTdPick = !local.idxTdPick;
    return refreshSheet();
  }
  if (el.hasAttribute('data-m-idx-td') && local.idxKey) {
    const k = local.idxKey;
    local.idxTd.open = !local.idxTd.open;
    local.idxTd.scroll = local.idxTd.open;
    if (local.idxTd.open && (local.idxTd.key !== k || (!local.idxTd.data && !local.idxTd.loading))) loadMobileTd(k);
    return refreshSheet();
  }
  if (el.dataset.mTdOpen) return openMobileIndexDetail(el.dataset.mTdOpen, { tracking: true });
  if (el.dataset.mTdMeasure) return openMobileIndexDetail(el.dataset.mTdMeasure, { tracking: true });
  if (el.hasAttribute('data-m-idx-back')) {
    local.idxKey = null;
    loadMobileIndices();
    return openSheet(indicesSheet);
  }
  if (el.hasAttribute('data-m-idx-list-refresh')) return loadMobileIndices();
  if (el.hasAttribute('data-m-idx-sync') && local.idxKey && !local.idxSyncing) {
    const k = local.idxKey;
    local.idxSyncing = true;
    local.idxErr = '';
    local.idxMsg = '';
    refreshSheet();
    api(`/api/indices/${encodeURIComponent(k)}/sync`, {})
      .then(async (updated) => {
        if (local.idxKey !== k) return;
        local.idxDetail = updated;
        if (updated.syncError) local.idxErr = updated.syncError;
        else local.idxMsg = tr(`Synced from ${updated.source?.usedLabel || 'source'}.`, `Synchronisé depuis ${updated.source?.usedLabel || 'la source'}.`);
        const latestFundRep = updated.kind === 'active' ? (updated.fundHistory?.reports || []).find((r) => !r.first) : null;
        if (latestFundRep) {
          local.idxFundDate = latestFundRep.asOf;
          local.idxFundDetail = await api(`/api/indices/${encodeURIComponent(k)}/history?${new URLSearchParams({ date: latestFundRep.asOf })}`).catch(() => null);
        }
      })
      .catch((err) => { local.idxErr = err.message; })
      .finally(() => {
        if (local.idxKey === k) {
          local.idxSyncing = false;
          refreshSheet();
        }
      });
    return;
  }
  if (el.hasAttribute('data-m-idx-watch') && local.idxDetail && !local.idxWatchBusy) {
    const d = local.idxDetail;
    if (d.rebalance?.watched && !confirmTap(el, tr('Confirm stop', 'Confirmer'))) return;
    local.idxWatchBusy = true;
    local.idxErr = '';
    local.idxMsg = '';
    refreshSheet();
    api('/api/rebalances', d.rebalance?.watched ? { op: 'remove', key: d.key } : { op: 'add', key: d.key })
      .then(() => api(`/api/indices/${encodeURIComponent(d.key)}?cached=1`))
      .then((refreshed) => {
        local.idxDetail = refreshed;
        local.idxRebDate = null;
        local.idxRebDetail = null;
        local.idxMsg = refreshed.rebalance?.watched
          ? tr('Rebalance tracking enabled.', 'Suivi des rebalancements activé.')
          : tr('Rebalance tracking disabled.', 'Suivi des rebalancements désactivé.');
      })
      .catch((err) => { local.idxErr = err.message; })
      .finally(() => {
        local.idxWatchBusy = false;
        refreshSheet();
      });
    return;
  }
  if (el.dataset.mIdxRebDate && local.idxDetail) {
    const date = el.dataset.mIdxRebDate;
    local.idxRebDate = date;
    local.idxRebLoading = true;
    local.idxRebDetail = null;
    refreshSheet();
    api(`/api/rebalances/detail?${new URLSearchParams({ indice: local.idxDetail.key, date })}`)
      .then((rd) => { local.idxRebDetail = rd; })
      .catch(() => { local.idxRebDetail = null; })
      .finally(() => {
        local.idxRebLoading = false;
        refreshSheet();
      });
    return;
  }
  if (el.dataset.mIdxFundDate && local.idxDetail) {
    const date = el.dataset.mIdxFundDate;
    local.idxFundDate = date;
    local.idxFundLoading = true;
    local.idxFundDetail = null;
    refreshSheet();
    api(`/api/indices/${encodeURIComponent(local.idxDetail.key)}/history?${new URLSearchParams({ date })}`)
      .then((fd) => { local.idxFundDetail = fd; })
      .catch(() => { local.idxFundDetail = null; })
      .finally(() => {
        local.idxFundLoading = false;
        refreshSheet();
      });
    return;
  }
  if (el.closest?.('#m-idx-donuts')) {
    const cur = mBuildIdxCur(local.idxDetail?.composition);
    if (!cur) return;
    if (el.hasAttribute('data-lens-search-toggle')) {
      const wrap = $(`#${M_IDX_PREFIX}-search-wrap`);
      const input = $(`#${M_IDX_PREFIX}-filter-query`);
      const wasOpen = local.idxSearchOpen || !!(local.idxFilter.query || '');
      local.idxSearchOpen = !wasOpen;
      if (wrap) wrap.hidden = !local.idxSearchOpen;
      el.setAttribute('aria-expanded', String(local.idxSearchOpen));
      if (local.idxSearchOpen) input?.focus();
      else if (local.idxFilter.query) {
        local.idxFilter.query = '';
        if (input) input.value = '';
        updateLensCompanyCard({ cur, tgt: null, withTarget: false, expanded: local.idxOpen, filter: local.idxFilter, fmt: { pct }, logos: local.idxLogos, prefix: M_IDX_PREFIX, group: M_IDX_GROUP, shareLabel: tr('of index', 'de l’indice') });
      }
      return;
    }
    if (el.hasAttribute('data-lens-search-clear')) {
      const input = $(`#${M_IDX_PREFIX}-filter-query`);
      local.idxFilter.query = '';
      if (input) input.value = '';
      updateLensCompanyCard({ cur, tgt: null, withTarget: false, expanded: local.idxOpen, filter: local.idxFilter, fmt: { pct }, logos: local.idxLogos, prefix: M_IDX_PREFIX, group: M_IDX_GROUP, shareLabel: tr('of index', 'de l’indice') });
      input?.focus();
      return;
    }
    if (el.dataset.lensGeo) {
      local.idxGeo = el.dataset.lensGeo === 'zone' ? 'zone' : 'country';
      return refreshSheet();
    }
    if (el.dataset.lensMore) {
      local.idxOpen[el.dataset.lensMore] = Number(el.dataset.lensLevel) || 0;
      return refreshSheet();
    }
  }
  // Security actions
  if (el.hasAttribute('data-auth-enable')) {
    const pw = $('#m-auth-new')?.value || '';
    const cf = $('#m-auth-confirm')?.value || '';
    if (pw !== cf) {
      local.authError = tr('Passwords do not match.', 'Les mots de passe ne correspondent pas.');
      return refreshSheet();
    }
    return authRun(async () => {
      const r = await api('/api/auth/password', { newPassword: pw });
      local.auth = r.status;
      local.authOk = tr('Password protection enabled.', 'Mot de passe activé.');
    });
  }
  if (el.hasAttribute('data-auth-change')) {
    const cur = $('#m-auth-cur')?.value || '';
    const pw = $('#m-auth-new')?.value || '';
    const cf = $('#m-auth-confirm')?.value || '';
    if (pw !== cf) {
      local.authError = tr('New passwords do not match.', 'Les nouveaux mots de passe ne correspondent pas.');
      return refreshSheet();
    }
    return authRun(async () => {
      const r = await api('/api/auth/password', { currentPassword: cur, newPassword: pw });
      local.auth = r.status;
      local.authOk = tr('Password updated.', 'Mot de passe mis à jour.');
    });
  }
  if (el.hasAttribute('data-auth-disable')) {
    const cur = $('#m-auth-cur')?.value || '';
    if (!cur) {
      local.authError = tr('Enter your current password above to disable protection.', 'Saisissez votre mot de passe actuel ci-dessus pour désactiver.');
      return refreshSheet();
    }
    if (!confirmTap(el, tr('Confirm remove', 'Confirmer'))) return;
    return authRun(async () => {
      const r = await api('/api/auth/password', { currentPassword: cur, disable: true });
      local.auth = r.status;
      local.totpSetup = null;
      local.totpRecovery = null;
      local.authOk = tr('Password protection disabled.', 'Mot de passe désactivé.');
    });
  }
  if (el.hasAttribute('data-m-totp-start')) {
    local.totpRecovery = null;
    return authRun(async () => {
      local.totpSetup = await api('/api/auth/totp/setup', {});
    });
  }
  if (el.hasAttribute('data-m-totp-cancel')) {
    local.totpSetup = null;
    local.authError = '';
    return refreshSheet();
  }
  if (el.hasAttribute('data-m-totp-copy-sec') && local.totpSetup?.secret) {
    navigator.clipboard?.writeText(local.totpSetup.secret).then(() => toast(tr('Secret key copied', 'Clé secrète copiée'))).catch(() => {});
    return;
  }
  if (el.hasAttribute('data-m-totp-copy-rec') && local.totpRecovery?.length) {
    navigator.clipboard?.writeText(local.totpRecovery.join('\n')).then(() => toast(tr('Recovery codes copied', 'Codes de secours copiés'))).catch(() => {});
    return;
  }
  if (el.hasAttribute('data-m-totp-done-rec')) {
    local.totpRecovery = null;
    return refreshSheet();
  }
  if (el.hasAttribute('data-m-totp-confirm')) {
    const code = $('#m-totp-code')?.value.trim() || '';
    if (!code) {
      local.authError = tr('Enter the 6-digit code from your authenticator app.', 'Saisissez le code à 6 chiffres.');
      return refreshSheet();
    }
    return authRun(async () => {
      const r = await api('/api/auth/totp/confirm', { code });
      local.auth = r.status;
      local.totpSetup = null;
      local.totpRecovery = r.recoveryCodes || [];
      local.authOk = tr('2FA (TOTP) enabled! Save your recovery codes.', '2FA (TOTP) activée ! Sauvegardez vos codes de secours.');
    });
  }
  if (el.hasAttribute('data-m-totp-regen')) {
    const cur = $('#m-totp-pw')?.value || '';
    if (!cur) {
      local.authError = tr('Enter your current password to regenerate codes.', 'Saisissez votre mot de passe actuel.');
      return refreshSheet();
    }
    return authRun(async () => {
      const r = await api('/api/auth/totp/recovery', { currentPassword: cur });
      local.auth = r.status;
      local.totpRecovery = r.recoveryCodes || [];
      local.authOk = tr('8 new recovery codes generated.', '8 nouveaux codes de secours générés.');
    });
  }
  if (el.hasAttribute('data-m-totp-disable')) {
    const cur = $('#m-totp-pw')?.value || '';
    if (!cur) {
      local.authError = tr('Enter your current password to disable 2FA.', 'Saisissez votre mot de passe actuel pour désactiver la 2FA.');
      return refreshSheet();
    }
    if (!confirmTap(el, tr('Confirm disable', 'Confirmer'))) return;
    return authRun(async () => {
      const r = await api('/api/auth/totp/disable', { currentPassword: cur });
      local.auth = r.status;
      local.totpSetup = null;
      local.totpRecovery = null;
      local.authOk = tr('2FA (TOTP) disabled.', '2FA (TOTP) désactivée.');
    });
  }
  if (el.dataset.mAuthRevoke) {
    return authRun(async () => {
      const r = await api('/api/auth/sessions/revoke', { id: el.dataset.mAuthRevoke });
      if (r.signedOut) return signOutMobile();
      local.auth.sessions = r.sessions || [];
      local.authOk = tr('Session revoked.', 'Session révoquée.');
    });
  }
  if (el.hasAttribute('data-m-auth-revoke-others')) {
    if (!confirmTap(el, tr('Confirm', 'Confirmer'))) return;
    return authRun(async () => {
      const r = await api('/api/auth/sessions/revoke', { others: true });
      local.auth.sessions = r.sessions || [];
      local.authOk = tr('Other sessions signed out.', 'Autres sessions déconnectées.');
    });
  }
  if (el.hasAttribute('data-m-auth-signout')) {
    return signOutMobile();
  }
  if (el.dataset.rgAccount) {
    local.account = el.dataset.rgAccount;
    local.logoMsg = '';
    return openSheet(accountSheet);
  }
  if (el.dataset.personSet) {
    if (el.dataset.personSet !== PERSON) switchPerson(el.dataset.personSet);
    return;
  }
  if (el.dataset.langSet) {
    if (el.dataset.langSet !== getLang()) {
      setLang(el.dataset.langSet);
      location.reload();
    }
    return;
  }
  if (el.dataset.themeSet) {
    const v = el.dataset.themeSet;
    try {
      if (v === 'auto') localStorage.removeItem('theme');
      else localStorage.setItem('theme', v);
    } catch {}
    if (v === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = v;
    return hooks.render();
  }
  // Profiles CRUD
  if (el.hasAttribute('data-prof-create')) {
    const name = $('#m-prof-new')?.value.trim();
    if (!name) return toast(tr('Profile name required', 'Nom du profil requis'));
    return runProfileOp(async () => {
      const r = await api('/api/patrimoine/people', { op: 'create', name });
      clearPeopleCache();
      switchPerson(r.person.id);
    });
  }
  if (el.dataset.profDefault) {
    const id = el.dataset.profDefault;
    return runProfileOp(async () => {
      await api('/api/patrimoine/people', { op: 'set-default', id });
      clearPeopleCache();
      location.reload();
    });
  }
  if (el.dataset.profRename) {
    const id = el.dataset.profRename;
    const current = el.dataset.profName || '';
    const next = prompt(tr('New profile name:', 'Nouveau nom du profil :'), current)?.trim();
    if (!next || next === current) return;
    return runProfileOp(async () => {
      await api('/api/patrimoine/people', { op: 'rename', id, name: next });
      clearPeopleCache();
      location.reload();
    });
  }
  if (el.dataset.profDelete) {
    const id = el.dataset.profDelete;
    const name = el.dataset.profName || id;
    if (!confirmTap(el, tr(`Confirm delete ${name}`, `Confirmer suppression ${name}`))) return;
    return runProfileOp(async () => {
      await api('/api/patrimoine/people', { op: 'delete', id });
      clearPeopleCache();
      location.replace('/app#synthese');
      location.reload();
    });
  }
  if (el.hasAttribute('data-refresh')) {
    el.disabled = true;
    el.textContent = tr('Refreshing quotes…', 'Recherche des cours…');
    return hooks.refreshPrices(false);
  }
  if (el.hasAttribute('data-clear-cache')) {
    el.disabled = true;
    el.textContent = tr('Reloading…', 'Rechargement…');
    (async () => {
      try {
        if ('caches' in window) {
          await caches.delete('wealth-lens-app-shell-v1');
          await caches.delete('patrimoine-app-shell-v1');
        }
        const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : null;
        await reg?.update?.();
      } catch {}
      location.reload();
    })();
    return;
  }
  // AI Access (MCP)
  if (el.hasAttribute('data-mcp-create')) {
    const name = $('#m-mcp-keyname')?.value.trim();
    if (!name) return toast(tr('Key name required', 'Nom de clé requis'));
    return mcpRun(async () => {
      const r = await api(mcpBase(), { op: 'create-key', name, scopes: [] });
      local.mcp = r.status;
      local.mcpToken = r.key.token;
    });
  }
  if (el.hasAttribute('data-mcp-copy') && local.mcpToken) {
    navigator.clipboard?.writeText(local.mcpToken).catch(() => {});
    return toast(tr('Key copied', 'Clé copiée'));
  }
  if (el.dataset.mcpRevokeOauth) {
    if (!confirmTap(el, tr('Confirm', 'Confirmer'))) return;
    return mcpRun(async () => { local.mcp = await api(mcpBase(), { op: 'revoke-oauth', familyId: el.dataset.mcpRevokeOauth }); });
  }
  if (el.dataset.mcpRevoke) {
    if (!confirmTap(el, tr('Confirm', 'Confirmer'))) return;
    return mcpRun(async () => { local.mcp = await api(mcpBase(), { op: 'revoke-key', id: Number(el.dataset.mcpRevoke) }); });
  }
  // Banks
  if (el.hasAttribute('data-bank-list')) return bankRun(async () => (local.banks = (await api(bankBase(), { op: 'banks' })).banks));
  if (el.hasAttribute('data-bank-connect')) {
    const name = $('#bank-choice')?.value.trim();
    const bank = local.banks?.find((b) => b.name === name) || local.banks?.find((b) => b.name.toLowerCase() === name?.toLowerCase());
    if (!bank) {
      local.bankError = tr('Pick a bank from the list.', 'Choisissez une banque dans la liste.');
      return refreshSheet();
    }
    return bankRun(() => bankConnect(bank.name));
  }
  if (el.dataset.bankRenew) return bankRun(() => bankConnect(el.dataset.bankRenew));
  if (el.hasAttribute('data-bank-sync-all')) {
    local.bankMessage = '';
    return bankRun(async () => {
      const r = await api(bankBase(), { op: 'sync' });
      local.bank = r.status;
      hooks.invalidateBudget?.();
      local.bankMessage = r.failed.length ? '' : tr(
        `Banks synced${r.updated ? `, ${r.updated} position(s) updated` : ''}${r.txInserted ? `, ${r.txInserted} new transaction(s)` : ''}.`,
        `Banques lues${r.updated ? `, ${plural(r.updated, 'ligne mise', 'lignes mises')} à jour` : ''}${r.txInserted ? `, ${plural(r.txInserted, 'nouvelle opération', 'nouvelles opérations')}` : ''}.`,
      );
      if (r.failed.length) throw new Error(r.failed.map((f) => `${f.name || f.bank}: ${f.error}`).join(' ; '));
    }, true);
  }
  if (el.dataset.bankSync) {
    local.bankMessage = '';
    return bankRun(async () => {
      const r = await api(bankBase(), { op: 'sync', linkId: Number(el.dataset.bankSync) });
      local.bank = r.status;
      hooks.invalidateBudget?.();
      local.bankMessage = r.failed.length ? '' : tr(
        `Balances synced${r.updated ? `, ${r.updated} position(s) updated` : ''}.`,
        `Soldes lus${r.updated ? `, ${plural(r.updated, 'ligne mise', 'lignes mises')} à jour` : ''}.`,
      );
      if (r.failed.length) throw new Error(r.failed.map((f) => `${f.name || f.bank}: ${f.error}`).join(' ; '));
    }, true);
  }
  if (el.dataset.bankRemove) {
    if (!confirmTap(el, tr('Confirm remove', 'Confirmer le retrait'))) return;
    return bankRun(async () => {
      local.bank = await api(bankBase(), { op: 'remove', linkId: Number(el.dataset.bankRemove) });
      hooks.invalidateBudget?.();
    });
  }
  // Mobile Widget
  if (el.hasAttribute('data-widget-link')) return widgetRun(async () => {
    const r = await api(`${base()}/widget`, { op: 'create' });
    local.widget = { linked: r.linked, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt };
    local.widgetKey = r.key;
    local.widgetMsg = tr(
      'Key generated. If the native app did not open automatically, tap "Send key to widget" or copy the link.',
      'Clé créée. Si l’application n’a pas affiché « Widget relié », touchez « Envoyer la clé au widget ».',
    );
    location.href = widgetLink(r.key);
  });
  if (el.hasAttribute('data-widget-copy') && local.widgetKey) {
    navigator.clipboard?.writeText(widgetDirectLink(local.widgetKey)).catch(() => {});
    return toast(tr('Pairing link copied', 'Lien copié'));
  }
  if (el.hasAttribute('data-widget-revoke')) {
    if (!confirmTap(el, tr('Confirm', 'Confirmer'))) return;
    return widgetRun(async () => {
      local.widget = await api(`${base()}/widget`, { op: 'revoke' });
      local.widgetKey = null;
      local.widgetMsg = tr('Widget unpaired.', 'Widget délié.');
    });
  }
  // Notifications
  if (el.hasAttribute('data-push-toggle')) return pushBusy(() => (local.push.subscribed ? unsubscribe() : subscribe()));
  if (el.hasAttribute('data-push-test')) return pushBusy(async () => {
    await api('/api/push/test', { endpoint: local.push.endpoint });
    toast(tr('Test notification sent', 'Notification d’essai envoyée'));
  });
  // Report
  if (el.hasAttribute('data-report-send')) {
    local.reportBusy = true;
    local.reportMsg = '';
    refreshSheet();
    api(`${base()}/report`, { month: previousMonth() })
      .then((r) => (local.reportMsg = tr(`Sent to ${r.to}.`, `Envoyé à ${r.to}.`)))
      .catch((err) => (local.reportMsg = `${tr('Error', 'Échec')} : ${err.message}`))
      .finally(() => {
        local.reportBusy = false;
        refreshSheet();
      });
    return;
  }
  if (el.dataset.accountPeriod) {
    updateAccount('feePeriod', el.dataset.accountPeriod);
    return refreshSheet();
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'm-import-json') {
    const f = el.files?.[0];
    if (!f) return;
    f.text().then(async (txt) => {
      try {
        const parsed = JSON.parse(txt);
        await api('/api/patrimoine-import', parsed);
        clearPeopleCache();
        toast(tr('Backup imported', 'Sauvegarde importée'));
        setTimeout(() => location.reload(), 400);
      } catch (err) {
        toast(`${tr('Import failed', 'Import impossible')} : ${err.message}`);
      } finally {
        el.value = '';
      }
    });
    return;
  }
  if (el.id === 'm-custom-logo-file') {
    const f = el.files?.[0];
    if (!f) return;
    local.logoBusy = true;
    local.logoMsg = '';
    refreshSheet();
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const baseName = f.name.replace(/\.[^.]+$/, '');
        const r = await api('/api/logos/custom', { op: 'upload', name: baseName, dataUrl: reader.result });
        local.customLogos = r.logos || [];
        updateAccount('logo', r.logo.id);
        local.logoMsg = t('customLogoUploaded', { name: r.logo.label });
      } catch (err) {
        local.logoMsg = `Error: ${err.message}`;
      } finally {
        local.logoBusy = false;
        el.value = '';
        refreshSheet();
      }
    };
    reader.readAsDataURL(f);
    return;
  }
  if (el.matches('[data-mcp-scope]')) {
    const writeScopes = { ...(local.mcp?.uiScopes || {}), [el.dataset.mcpScope]: el.checked };
    return mcpRun(async () => { local.mcp = await api(mcpBase(), { op: 'scopes', writeScopes }); });
  }
  if (el.matches('[data-bank-cfg]')) {
    local.bankMessage = '';
    const field = el.dataset.bankField;
    const on = el.checked;
    return bankRun(async () => {
      local.bank = await api(bankBase(), { op: 'account-config', account: Number(el.dataset.bankCfg), [field]: on });
      hooks.invalidateBudget?.();
      if (field === 'syncTx' && !on) local.bankMessage = tr('Account transactions cleared and recurring bills recalculated.', 'Opérations de ce compte supprimées et abonnements recalculés.');
    });
  }
  if (el.matches('[data-bank-account]')) {
    local.bankMessage = '';
    return bankRun(async () => (local.bank = await api(bankBase(), { op: 'link', account: Number(el.dataset.bankAccount), position: el.value || null })), true);
  }
  if (el.matches('[data-push-person]')) {
    const on = el.checked;
    return pushBusy(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = reg && (await reg.pushManager.getSubscription());
      if (!sub) throw new Error(tr('Notifications disabled on this device.', 'Notifications désactivées sur ce téléphone.'));
      const people = (local.push.people || []).filter((x) => x !== PERSON).concat(on ? [PERSON] : []);
      local.push = { ...local.push, ...(await api('/api/push/subscribe', { subscription: sub.toJSON(), people, label: 'Wealth Lens Mobile' })), endpoint: sub.endpoint };
    });
  }
  if (el.matches('[data-alert-setting]')) {
    const s = state.data.settings;
    s.alerts = { ...(s.alerts || {}) };
    const k = el.dataset.alertSetting;
    s.alerts[k] = el.type === 'checkbox' ? el.checked : el.value === '' ? null : Math.max(0, Number(el.value));
    save('settings', 300);
    return;
  }
  if (el.matches('[data-account-field]')) {
    const f = el.dataset.accountField;
    updateAccount(f, f === 'perfHeldOnly' ? el.checked : f === 'contributions' || f === 'fee' ? num(el.value) : el.value || null);
    if (f === 'kind' || f === 'opened' || f === 'logo' || f === 'broker') refreshSheet();
    return;
  }
  if (el.id === 'm-idx-cmp-a') {
    const nextA = el.value;
    const nextB = nextA === local.idxCmpB ? local.idxCmpA : local.idxCmpB;
    return openMobileIndexCompare(nextA, nextB);
  }
  if (el.id === 'm-idx-cmp-b') {
    const nextB = el.value;
    const nextA = nextB === local.idxCmpA ? local.idxCmpB : local.idxCmpA;
    return openMobileIndexCompare(nextA, nextB);
  }
  if (el.dataset?.lensFilter && el.dataset.lensFilter !== 'query' && el.closest?.('#m-idx-donuts')) {
    local.idxFilter[el.dataset.lensFilter] = el.value;
    refreshSheet();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'm-idx-cmp-search') {
    local.idxCmpQuery = e.target.value;
    const listEl = $('#m-idx-cmp-list');
    if (listEl && local.idxCmpData) listEl.innerHTML = mRenderIdxCmpRows(local.idxCmpData);
    return;
  }
  if (e.target.dataset?.lensFilter !== 'query' || !e.target.closest?.('#m-idx-donuts')) return;
  const cur = mBuildIdxCur(local.idxDetail?.composition);
  if (!cur) return;
  local.idxFilter.query = e.target.value;
  local.idxSearchOpen = true;
  updateLensCompanyCard({
    cur,
    tgt: null,
    withTarget: false,
    expanded: local.idxOpen,
    filter: local.idxFilter,
    fmt: { pct },
    logos: local.idxLogos,
    prefix: M_IDX_PREFIX,
    group: M_IDX_GROUP,
    shareLabel: tr('of index', 'de l’indice'),
  });
});
