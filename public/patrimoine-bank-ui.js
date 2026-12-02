// Carte « Comptes bancaires » de l'onglet Réglages : banques liées par open
// banking (Enable Banking), comptes et soldes lus plusieurs fois par jour, rattachement de
// chaque compte à une ligne de Positions, renouvellement de l'accord DSP2.
// Le serveur fait tout le travail (voir src/patrimoine-bank.js).

import { positionKey } from '/patrimoine-ledger.js';
import { askConfirm } from '/confirm-dialog.js';
import { locale, tr } from '/i18n-client.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dateFr = (iso) => (iso ? new Date(iso).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const TYPES = () => ({ CACC: tr('Checking account', 'Compte courant'), SVGS: tr('Savings', 'Épargne'), CARD: tr('Card', 'Carte'), LOAN: tr('Loan', 'Prêt') });

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${tr('Error', 'Erreur')} ${res.status}`);
  return data;
}

/**
 * ctx : { person(), positions(), euro(v, d), reload() }. reload() relit le
 * patrimoine (valeurs des lignes changées par le serveur).
 * Renvoie { renderCard() } : à l'affichage de l'onglet Réglages.
 */
export function initBank(ctx) {
  let s = null;
  let banks = null;
  let busy = false;
  let message = '';
  let error = '';
  let loadedFor = null;

  // Retour de la banque : message affiché une fois, puis adresse nettoyée par la page.
  const params = new URLSearchParams(location.search);
  if (params.get('banque')) message = params.get('banque') === 'renouvele' ? tr('Access renewed: accounts keep their lines.', 'Accès renouvelé : les comptes gardent leurs lignes.') : tr('Bank connected. Link each account to a line below.', 'Banque connectée. Rattacher chaque compte à une ligne ci-dessous.');
  if (params.get('banque_erreur')) error = params.get('banque_erreur');

  const base = () => `/api/patrimoine/${encodeURIComponent(ctx.person())}/bank`;

  async function run(fn, { reload = false } = {}) {
    busy = true;
    error = '';
    render();
    try {
      await fn();
      if (reload) await ctx.reload();
    } catch (e) {
      error = e.message;
    }
    busy = false;
    render();
  }

  function positionOptions(selected) {
    // Lignes en valeur (sans quantité × cours) : comptes, livrets, fonds euros…
    const lines = ctx.positions().filter((p) => !(Number(p.quantity) > 0 && Number(p.price) > 0));
    const opts = lines.map((p) => {
      const k = positionKey(p);
      return `<option value="${esc(k)}" ${k === selected ? 'selected' : ''}>${esc([p.envelope, p.label].filter(Boolean).join(' · '))}</option>`;
    });
    const missing = selected && !lines.some((p) => positionKey(p) === selected);
    return `<option value="">${esc(tr('Not linked', 'Non rattaché'))}</option>${missing ? `<option value="${esc(selected)}" selected>${esc(tr('Line not found (renamed?)', 'Ligne introuvable (renommée ?)'))}</option>` : ''}${opts.join('')}<option value="new">${esc(tr('+ Create a Cash line', '+ Créer une ligne Liquidités'))}</option>`;
  }

  function linkState(l) {
    if (l.status === 'expired') return `<span class="alert-text">${tr('Access expired on', 'Accès expiré le')} ${dateFr(l.validUntil)}</span>`;
    const until = `${tr('access valid until', 'accès valable jusqu’au')} ${dateFr(l.validUntil)}${l.daysLeft <= 14 ? ` (${l.daysLeft} ${tr('d', 'j')})` : ''}`;
    return `${l.daysLeft <= 14 ? `<span class="alert-text">${until}</span>` : until} · ${tr('read on', 'lu le')} ${dateTime(l.syncedAt)}`;
  }

  function render() {
    const box = $('#bank-card');
    if (!box) return;
    if (!s) {
      box.innerHTML = error ? `<p class="small alert-text">${esc(error)}</p>` : `<p class="small muted">${tr('Loading…', 'Chargement…')}</p>`;
      return;
    }
    if (!s.configured) {
      box.innerHTML = `<p class="small">${tr('Open banking is not configured on the server', 'Open banking non configuré sur le serveur')}${s.error ? ` (${esc(s.error)})` : ''}${tr(': it needs the Enable Banking application ID (ENABLE_BANKING_APP_ID) and its private key (ENABLE_BANKING_KEY_FILE). See the README.', ' : il faut l’identifiant de l’application Enable Banking (ENABLE_BANKING_APP_ID) et sa clé privée (ENABLE_BANKING_KEY_FILE). Voir le README.')}</p>`;
      return;
    }
    const links = s.links
      .map((l) => {
        const rows = l.accounts
          .map((a) => `<tr>
            <td><strong>${esc(a.product || a.name || tr('Account', 'Compte'))}</strong>${a.name && a.product && a.name !== a.product ? ` <span class="muted">${esc(a.name)}</span>` : ''}<br><span class="small muted">${esc(TYPES()[a.type] || a.type || '')}${a.iban ? ` · ${esc(a.iban)}` : ''}${a.txSyncedAt ? ` · ${tr('tx', 'op.')} ${dateTime(a.txSyncedAt)}` : ''}</span>${a.error ? `<br><span class="small alert-text">${esc(a.error)}</span>` : ''}${a.txError ? `<br><span class="small muted">${esc(a.txError)}</span>` : ''}</td>
            <td class="num">${a.balance === null ? '—' : esc(ctx.euro(a.balance, 2))}${a.currency && a.currency !== 'EUR' ? ` ${esc(a.currency)}` : ''}<br><span class="small muted">${a.balanceDate ? dateFr(a.balanceDate) : ''}</span></td>
            <td><select data-bank-account="${a.id}" ${busy ? 'disabled' : ''} aria-label="${esc(tr('Positions line', 'Ligne de Positions'))}">${positionOptions(a.position)}</select></td>
            <td class="small"><label class="chk-inline"><input type="checkbox" data-bank-cfg="${a.id}" data-bank-field="syncTx" ${a.syncTx !== false ? 'checked' : ''} ${busy ? 'disabled' : ''}> ${tr('Transactions', 'Opérations')}</label><br><label class="chk-inline"><input type="checkbox" data-bank-cfg="${a.id}" data-bank-field="inBudget" ${a.inBudget !== false ? 'checked' : ''} ${busy ? 'disabled' : ''}> Budget</label></td>
          </tr>`)
          .join('');
        return `<div class="bank-link">
          <div class="push-row"><strong>${esc(l.aspsp)}</strong><span class="small muted">${linkState(l)}</span></div>
          ${l.error && l.status !== 'expired' ? `<p class="small alert-text">${esc(l.error)}</p>` : ''}
          ${rows ? `<div class="table-wrap"><table class="edit-table bank-table"><thead><tr><th>${tr('Account', 'Compte')}</th><th class="num">${tr('Balance', 'Solde')}</th><th>${tr('Positions line', 'Ligne de Positions')}</th><th>Budget</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="small muted">${tr('No account shared by the bank.', 'Aucun compte partagé par la banque.')}</p>`}
          <div class="push-row">
            <button type="button" class="btn-secondary" data-bank-sync="${l.id}" ${busy ? 'disabled' : ''}>${tr('Sync', 'Synchroniser')}</button>
            <button type="button" class="btn-secondary" data-bank-renew="${esc(l.aspsp)}" ${busy ? 'disabled' : ''}>${tr('Renew access', 'Renouveler l’accès')}</button>
            <button type="button" class="link-btn" data-bank-remove="${l.id}" ${busy ? 'disabled' : ''}>${tr('Remove', 'Retirer')}</button>
          </div>
        </div>`;
      })
      .join('');
    const choices = banks ? banks.map((b) => `<option value="${esc(b.name)}">${esc(b.name)}${b.beta ? ' (beta)' : ''}${b.maxDays ? ` · ${b.maxDays} ${tr('d', 'j')}` : ''}</option>`).join('') : '';
    const times = (s.syncTimes || [s.syncTime]);
    box.innerHTML = `<p class="small">${tr(
      `Balances and transactions are read at ${esc(times.join(', '))} (and on every “Sync”). The consent given to the bank lasts 90 to 180 days: an alert warns you 14 days before it ends.`,
      `Soldes et opérations lus à ${esc(times.map((t) => t.replace(':', ' h ').replace(' h 00', ' h')).join(', '))} (et à chaque « Synchroniser »). L’accord donné à la banque dure 90 à 180 jours : une alerte prévient 14 jours avant la fin.`,
    )}</p>
      ${links || `<p class="small muted">${tr('No bank connected.', 'Aucune banque connectée.')}</p>`}
      <h3>${tr('Connect a bank', 'Connecter une banque')}</h3>
      <div class="push-row">
        ${banks ? `<input list="bank-choices" id="bank-choice" placeholder="${esc(tr('Search for a bank…', 'Rechercher une banque…'))}" autocomplete="off" ${busy ? 'disabled' : ''}><datalist id="bank-choices">${choices}</datalist>
        <button type="button" class="btn-secondary" id="bank-connect" ${busy ? 'disabled' : ''}>${tr('Connect', 'Connecter')}</button>` : `<button type="button" class="btn-secondary" id="bank-list" ${busy ? 'disabled' : ''}>${tr('Choose a bank', 'Choisir une banque')}</button>`}
      </div>
      <p class="small muted">${tr('You are redirected to the bank’s website to grant read-only consent, then brought back here.', 'Redirection vers le site de la banque pour donner l’accord en lecture seule, puis retour ici.')}</p>
      ${message ? `<p class="small">${esc(message)}</p>` : ''}
      ${error ? `<p class="small alert-text">${esc(error)}</p>` : ''}`;
  }

  async function connect(aspsp) {
    const r = await api(base(), { op: 'connect', aspsp });
    location.assign(r.url);
  }

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('#bank-card button');
    if (!el) return;
    message = '';
    if (el.id === 'bank-list') return run(async () => (banks = (await api(base(), { op: 'banks' })).banks));
    if (el.id === 'bank-connect') {
      const name = $('#bank-choice')?.value.trim();
      const bank = banks?.find((b) => b.name === name) || banks?.find((b) => b.name.toLowerCase() === name?.toLowerCase());
      if (!bank) {
        error = tr('Choose a bank from the list.', 'Choisir une banque dans la liste.');
        return render();
      }
      return run(() => connect(bank.name));
    }
    if (el.dataset.bankRenew) return run(() => connect(el.dataset.bankRenew));
    if (el.dataset.bankSync) {
      return run(async () => {
        const r = await api(base(), { op: 'sync', linkId: Number(el.dataset.bankSync) });
        s = r.status;
        ctx.onBudgetChanged?.();
        const pl = (n) => (n > 1 ? 's' : '');
        const txPart = r.txInserted ? `, +${r.txInserted} ${tr(`transaction${pl(r.txInserted)}`, `opération${pl(r.txInserted)}`)}` : '';
        message = r.failed.length ? '' : `${tr('Synced', 'Synchronisé')}${r.updated ? `, ${tr(`${r.updated} line${pl(r.updated)} updated`, `${r.updated} ligne${pl(r.updated)} mise${pl(r.updated)} à jour`)}` : ''}${txPart}.`;
        if (r.failed.length) error = r.failed.map((f) => `${f.name || f.bank} : ${f.error}`).join(' ; ');
      }, { reload: true });
    }
    if (el.dataset.bankRemove) {
      const l = s.links.find((x) => x.id === Number(el.dataset.bankRemove));
      if (!(await askConfirm({ title: tr(`Remove ${l?.aspsp || 'this bank'}?`, `Retirer ${l?.aspsp || 'cette banque'} ?`), message: tr('Positions lines and Budget history are kept.', 'Les lignes de Positions et l’historique Budget restent conservés.'), confirmLabel: tr('Remove', 'Retirer'), danger: true }))) return;
      return run(async () => {
        s = await api(base(), { op: 'remove', linkId: l.id });
        ctx.onBudgetChanged?.();
      });
    }
  });

  document.addEventListener('change', (e) => {
    const cfg = e.target.closest('#bank-card input[data-bank-cfg]');
    if (cfg) {
      message = '';
      const field = cfg.dataset.bankField;
      const on = cfg.checked;
      return run(async () => {
        s = await api(base(), { op: 'account-config', account: Number(cfg.dataset.bankCfg), [field]: on });
        ctx.onBudgetChanged?.();
        if (field === 'syncTx' && !on) message = tr('This account’s transactions were deleted and subscriptions recalculated.', 'Opérations de ce compte supprimées et abonnements recalculés.');
      });
    }
    const el = e.target.closest('#bank-card select[data-bank-account]');
    if (!el) return;
    message = '';
    run(async () => (s = await api(base(), { op: 'link', account: Number(el.dataset.bankAccount), position: el.value || null })), { reload: true });
  });

  async function load() {
    try {
      s = await api(base());
      loadedFor = ctx.person();
    } catch (e) {
      s = null;
      error = e.message;
    }
    render();
  }

  return {
    renderCard() {
      if (loadedFor !== ctx.person()) {
        s = null;
        banks = null;
        render();
        load();
      } else render();
    },
  };
}
