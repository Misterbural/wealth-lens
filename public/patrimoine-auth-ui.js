// Security & Authentication settings card for Desktop (/):
// - Instance password enable / change / disable (when DB-managed)
// - Environment-managed password indicator (WEALTH_LENS_PASSWORD / WEALTH_LENS_PASSWORD_HASH)
// - Active SQLite sessions list with individual / "other devices" / full sign-out
// - Header Sign-Out button and exposed-without-auth warning banner.

import { askConfirm } from '/confirm-dialog.js';
import { labelDevice, locale, t, tr } from '/i18n-client.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

async function reqJson(path, body) {
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { status: res.status });
  return data;
}

export function initAuthUi(ctx = {}) {
  let s = null;
  let busy = false;
  let err = '';
  let ok = '';
  let totpSetup = null;
  let recoveryCodes = null;
  let bound = false;

  function syncChrome() {
    const logoutBtn = $('#logout-btn');
    if (logoutBtn) logoutBtn.hidden = !s?.enabled;

    const onbWrap = $('#onboarding-auth-wrap');
    if (onbWrap) onbWrap.hidden = Boolean(s?.enabled);

    const banner = $('#auth-warning-banner');
    if (banner) {
      if (s?.exposedWithoutAuth) {
        banner.hidden = false;
        banner.innerHTML = `<div class="auth-warn-inner">
          <div>
            <strong>${esc(tr('Instance exposed without authentication', 'Instance exposée sans authentification'))}</strong>
            <p class="small">${esc(tr(
              'PUBLIC_HOSTS is configured without a password or Cloudflare Access. Set a password now or configure WEALTH_LENS_PASSWORD in your environment.',
              'PUBLIC_HOSTS est configuré sans mot de passe ni Cloudflare Access. Définissez un mot de passe dès maintenant ou configurez WEALTH_LENS_PASSWORD.',
            ))}</p>
          </div>
          <button type="button" class="btn-primary" data-auth-goto-security>${esc(tr('Set a password', 'Définir un mot de passe'))}</button>
        </div>`;
      } else {
        banner.hidden = true;
        banner.innerHTML = '';
      }
    }
  }

  async function load(force = false) {
    if (!force && s) {
      syncChrome();
      render();
      return s;
    }
    try {
      s = await reqJson('/api/auth/status');
      err = '';
    } catch (e) {
      err = e.message;
    }
    syncChrome();
    render();
    return s;
  }

  async function signOut() {
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: 'logout' });
    } catch {}
    try {
      await reqJson('/api/auth/logout', {});
    } catch {}
    location.replace('/login');
  }

  function render() {
    const box = $('#security-card');
    if (!box) return;
    if (!s) {
      box.innerHTML = err ? `<p class="small alert-text">${esc(err)}</p>` : `<p class="small muted">${esc(t('loading'))}</p>`;
      return;
    }
    const dis = busy ? 'disabled' : '';
    const totpActive = Boolean(s.totp?.enabled);
    const badge = s.enabled
      ? (s.source === 'env'
        ? `<span class="badge ok">${esc(tr('Locked via environment', 'Verrouillé via .env'))}</span>`
        : `<span class="badge ok">${esc(tr('Password protection active', 'Mot de passe actif'))}</span>`)
      : s.cfAccess
        ? `<span class="badge ok">${esc(tr('Protected by Cloudflare Access', 'Protégé par Cloudflare Access'))}</span>`
        : `<span class="badge">${esc(tr('Open (local access)', 'Ouvert (accès local)'))}</span>`;

    let passwordHtml = '';
    if (!s.enabled) {
      passwordHtml = `
        <p class="small muted">${esc(tr(
          'Protect your Wealth Lens workspace with a master password (scrypt-hashed in SQLite) and persistent HttpOnly session cookies — no Cloudflare Access required.',
          'Protégez votre espace Wealth Lens avec un mot de passe maître (haché scrypt en SQLite) et des cookies de session HttpOnly persistants — sans avoir besoin de Cloudflare Access.',
        ))}</p>
        <form id="auth-enable-form" class="auth-form">
          <div class="auth-form-grid">
            <label>${esc(tr('New password (min 8 chars)', 'Nouveau mot de passe (8 car. min.)'))}
              <input type="password" id="auth-new-pw" autocomplete="new-password" minlength="8" required ${dis}>
            </label>
            <label>${esc(tr('Confirm password', 'Confirmer le mot de passe'))}
              <input type="password" id="auth-confirm-pw" autocomplete="new-password" minlength="8" required ${dis}>
            </label>
          </div>
          <div class="row">
            <button type="submit" class="btn-primary" ${dis}>${esc(tr('Enable password protection', 'Activer la protection par mot de passe'))}</button>
          </div>
        </form>`;
    } else if (s.source === 'env') {
      passwordHtml = `<p class="small muted">${tr(
        'Password authentication is managed on the server via <code>WEALTH_LENS_PASSWORD</code> or <code>WEALTH_LENS_PASSWORD_HASH</code>. To change or remove it, update your environment variables and restart the server.',
        'L’authentification par mot de passe est gérée sur le serveur via <code>WEALTH_LENS_PASSWORD</code> ou <code>WEALTH_LENS_PASSWORD_HASH</code>. Pour le modifier ou le retirer, mettez à jour vos variables d’environnement et redémarrez le serveur.',
      )}</p>`;
    } else {
      passwordHtml = `
        <form id="auth-change-form" class="auth-form">
          <div class="auth-form-grid">
            <label>${esc(tr('Current password', 'Mot de passe actuel'))}
              <input type="password" id="auth-cur-pw" autocomplete="current-password" required ${dis}>
            </label>
            <label>${esc(tr('New password (min 8 chars)', 'Nouveau mot de passe (8 car. min.)'))}
              <input type="password" id="auth-chg-new-pw" autocomplete="new-password" minlength="8" required ${dis}>
            </label>
            <label>${esc(tr('Confirm new password', 'Confirmer le nouveau mot de passe'))}
              <input type="password" id="auth-chg-confirm-pw" autocomplete="new-password" minlength="8" required ${dis}>
            </label>
          </div>
          <label class="chk-inline"><input type="checkbox" id="auth-chg-revoke" checked ${dis}> ${esc(tr('Also disconnect AI clients and mobile widgets (they will need to be linked again)', 'Déconnecter aussi les clients IA et les widgets mobiles (il faudra les relier de nouveau)'))}</label>
          <div class="row">
            <button type="submit" class="btn-primary" ${dis}>${esc(tr('Update password', 'Mettre à jour le mot de passe'))}</button>
          </div>
        </form>
        <details class="extra auth-disable-box">
          <summary>${esc(tr('Disable password protection', 'Désactiver la protection par mot de passe'))}</summary>
          <form id="auth-disable-form" class="auth-form" style="margin-top:10px">
            <label>${esc(tr('Current password to confirm', 'Mot de passe actuel pour confirmer'))}
              <input type="password" id="auth-dis-pw" autocomplete="current-password" required ${dis}>
            </label>
            <button type="submit" class="btn-secondary danger-btn" ${dis}>${esc(tr('Remove password', 'Supprimer le mot de passe'))}</button>
          </form>
        </details>`;
    }

    let totpHtml = '';
    if (s.enabled) {
      const rem = Number(s.totp?.recoveryRemaining ?? 0);
      const totpBadge = totpActive
        ? `<span class="badge ok">${esc(tr('2FA active', '2FA active'))}</span>`
        : `<span class="badge">${esc(tr('2FA off', '2FA inactive'))}</span>`;
      const codesBox = Array.isArray(recoveryCodes) && recoveryCodes.length
        ? `<div class="auth-recovery-box" id="auth-recovery-box">
            <strong>${esc(tr('Save your single-use recovery codes', 'Enregistrez vos codes de secours à usage unique'))}</strong>
            <p class="small muted">${esc(tr(
              'Store these codes safely (e.g. in your password manager). They will not be shown again and let you sign in if you lose your authenticator app.',
              'Conservez ces codes en lieu sûr (ex. gestionnaire de mots de passe). Ils ne seront plus affichés et permettent de vous connecter en cas de perte de votre téléphone.',
            ))}</p>
            <div class="auth-recovery-grid">${recoveryCodes.map((c) => `<code>${esc(c)}</code>`).join('')}</div>
            <div class="row">
              <button type="button" class="btn-secondary" data-auth-copy-recovery>${esc(tr('Copy all codes', 'Copier tous les codes'))}</button>
              <button type="button" class="btn-primary" data-auth-dismiss-recovery>${esc(tr('I saved them', 'C’est noté'))}</button>
            </div>
          </div>`
        : '';

      let totpBody = '';
      if (totpSetup) {
        totpBody = `<div class="auth-totp-setup" id="auth-totp-setup">
          <div class="auth-totp-qr">${totpSetup.qrSvg}</div>
          <div class="auth-totp-steps">
            <p class="small muted" style="margin:0 0 8px">${esc(tr(
              'Scan this QR code with Apple Passwords, Google Authenticator, 1Password, Bitwarden, or Authy — or enter the key manually:',
              'Scannez ce QR code avec Mots de passe Apple, Google Authenticator, 1Password, Bitwarden ou Authy — ou saisissez la clé manuellement :',
            ))}</p>
            <div class="auth-totp-secret-row">
              <code id="auth-totp-secret">${esc(totpSetup.formattedSecret || totpSetup.secret)}</code>
              <button type="button" class="btn-secondary" data-auth-copy-secret>${esc(tr('Copy key', 'Copier la clé'))}</button>
            </div>
            <form id="auth-totp-confirm-form" class="auth-form" style="margin-top:10px">
              <label>${esc(tr('Enter the 6-digit code to confirm', 'Saisissez le code à 6 chiffres pour confirmer'))}
                <input type="text" id="auth-totp-code" inputmode="numeric" autocomplete="one-time-code" placeholder="000000" maxlength="10" required ${dis}>
              </label>
              <div class="row">
                <button type="submit" class="btn-primary" ${dis}>${esc(tr('Verify & Enable 2FA', 'Vérifier et activer la 2FA'))}</button>
                <button type="button" class="btn-secondary" data-auth-totp-cancel ${dis}>${esc(tr('Cancel', 'Annuler'))}</button>
              </div>
            </form>
          </div>
        </div>`;
      } else if (totpActive) {
        totpBody = `<p class="small muted">${esc(tr(
          `Your login requires both your password and a 6-digit TOTP code. ${rem} single-use recovery code${rem > 1 ? 's' : ''} remaining.`,
          `La connexion demande votre mot de passe et un code TOTP à 6 chiffres. ${rem} code${rem > 1 ? 's' : ''} de secours restant${rem > 1 ? 's' : ''}.`,
        ))}</p>
        <div class="auth-totp-actions">
          <details class="extra">
            <summary>${esc(tr('Regenerate recovery codes', 'Régénérer les codes de secours'))}</summary>
            <form id="auth-totp-regen-form" class="auth-form" style="margin-top:10px">
              <label>${esc(tr('Current password to confirm', 'Mot de passe actuel pour confirmer'))}
                <input type="password" id="auth-totp-regen-pw" autocomplete="current-password" required ${dis}>
              </label>
              <button type="submit" class="btn-secondary" ${dis}>${esc(tr('Generate 8 new codes', 'Générer 8 nouveaux codes'))}</button>
            </form>
          </details>
          <details class="extra">
            <summary>${esc(tr('Disable 2FA (TOTP)', 'Désactiver la 2FA (TOTP)'))}</summary>
            <form id="auth-totp-disable-form" class="auth-form" style="margin-top:10px">
              <label>${esc(tr('Current password to confirm', 'Mot de passe actuel pour confirmer'))}
                <input type="password" id="auth-totp-dis-pw" autocomplete="current-password" required ${dis}>
              </label>
              <button type="submit" class="btn-secondary danger-btn" ${dis}>${esc(tr('Disable 2FA', 'Désactiver la 2FA'))}</button>
            </form>
          </details>
        </div>
        <p class="small muted" style="margin-top:10px">${tr(
          'Emergency server reset if you lose both phone and recovery codes: <code>node src/cli.js reset-2fa</code>.',
          'Réinitialisation d’urgence sur le serveur si vous perdez téléphone et codes de secours : <code>node src/cli.js reset-2fa</code>.',
        )}</p>`;
      } else {
        totpBody = `<p class="small muted">${esc(tr(
          'Add a second factor (RFC 6238 TOTP) via any authenticator app to block password brute-force attacks — works 100% offline with 8 single-use recovery codes.',
          'Ajoutez un second facteur (TOTP RFC 6238) via votre application d’authentification pour bloquer le brute-force — fonctionne 100 % hors-ligne avec 8 codes de secours.',
        ))}</p>
        <form id="auth-totp-start-form" class="auth-form">
          <label>${esc(tr('Current password to confirm', 'Mot de passe actuel pour confirmer'))}
            <input type="password" id="auth-totp-start-pw" autocomplete="current-password" required ${dis}>
          </label>
          <div class="row">
            <button type="submit" class="btn-primary" ${dis}>${esc(tr('Enable 2FA (TOTP)', 'Activer la 2FA (TOTP)'))}</button>
          </div>
        </form>`;
      }

      totpHtml = `<div class="auth-totp" id="auth-totp-section">
        <div class="auth-sessions-head">
          <h3>${esc(tr('Two-Factor Authentication (2FA TOTP)', 'Authentification à deux facteurs (2FA TOTP)'))}</h3>
          ${totpBadge}
        </div>
        ${codesBox}
        ${totpBody}
      </div>`;
    }

    let sessionsHtml = '';
    if (s.enabled) {
      const list = Array.isArray(s.sessions) ? s.sessions : [];
      const hasOthers = list.some((x) => !x.current);
      sessionsHtml = `
        <div class="auth-sessions">
          <div class="auth-sessions-head">
            <h3>${esc(tr(`Active sessions (${list.length})`, `Sessions actives (${list.length})`))}</h3>
            <div class="row">
              ${hasOthers ? `<button type="button" class="btn-secondary" data-auth-revoke-others ${dis}>${esc(tr('Sign out other devices', 'Déconnecter les autres appareils'))}</button>` : ''}
              <button type="button" class="btn-secondary" data-auth-signout ${dis}>${esc(tr('Sign out', 'Se déconnecter'))}</button>
            </div>
          </div>
          ${list.length ? `<ul class="auth-session-list">
            ${list.map((sess) => `<li class="auth-session-row">
              <div>
                <strong>${esc(labelDevice(sess.device))}</strong>
                ${sess.current ? `<span class="badge ok">${esc(tr('This device', 'Cet appareil'))}</span>` : ''}
                <div class="small muted">${esc(tr('Last active', 'Dernière activité'))} ${esc(dateTime(sess.lastSeenAt))} · ${esc(tr('Expires', 'Expire le'))} ${esc(dateTime(sess.expiresAt))}</div>
              </div>
              ${sess.current ? '' : `<button type="button" class="btn-secondary" data-auth-revoke="${esc(sess.id)}" ${dis}>${esc(tr('Revoke', 'Révoquer'))}</button>`}
            </li>`).join('')}
          </ul>` : `<p class="small muted">${esc(tr('No active sessions.', 'Aucune session active.'))}</p>`}
        </div>`;
    }

    box.innerHTML = `
      <div class="auth-status-row">
        ${badge}
        ${totpActive ? `<span class="badge ok">${esc(tr('2FA TOTP', '2FA TOTP'))}</span>` : ''}
        ${s.enabled ? `<span class="small muted">${esc(tr(`Session duration: ${s.sessionDays} days (sliding)`, `Durée de session : ${s.sessionDays} jours (glissants)`))}</span>` : ''}
      </div>
      ${err ? `<div class="alert error">${esc(err)}</div>` : ''}
      ${ok ? `<div class="alert ok">${esc(ok)}</div>` : ''}
      ${passwordHtml}
      ${totpHtml}
      ${sessionsHtml}`;
  }

  function bindOnce() {
    if (bound) return;
    bound = true;

    document.addEventListener('click', async (e) => {
      if (e.target.closest('#logout-btn') || e.target.closest('[data-auth-signout]')) {
        e.preventDefault();
        await signOut();
        return;
      }
      if (e.target.closest('[data-auth-goto-security]')) {
        ctx.gotoSecurity?.();
        return;
      }
      if (e.target.closest('[data-auth-totp-cancel]')) {
        totpSetup = null;
        err = '';
        render();
        return;
      }
      if (e.target.closest('[data-auth-copy-secret]') && totpSetup?.secret) {
        try {
          await navigator.clipboard.writeText(totpSetup.secret);
          ok = tr('Secret key copied to clipboard.', 'Clé secrète copiée.');
          render();
        } catch {}
        return;
      }
      if (e.target.closest('[data-auth-copy-recovery]') && recoveryCodes?.length) {
        try {
          await navigator.clipboard.writeText(recoveryCodes.join('\n'));
          ok = tr('Recovery codes copied to clipboard.', 'Codes de secours copiés.');
          render();
        } catch {}
        return;
      }
      if (e.target.closest('[data-auth-dismiss-recovery]')) {
        recoveryCodes = null;
        render();
        return;
      }
      const revokeBtn = e.target.closest('[data-auth-revoke]');
      if (revokeBtn) {
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/sessions/revoke', { id: revokeBtn.dataset.authRevoke });
          if (r.signedOut) return location.replace('/login');
          s.sessions = r.sessions || [];
          ok = tr('Session revoked.', 'Session révoquée.');
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
        return;
      }
      if (e.target.closest('[data-auth-revoke-others]')) {
        const confirmed = await askConfirm(tr('Sign out all other devices? This browser will stay signed in.', 'Déconnecter tous les autres appareils ? Ce navigateur restera connecté.'));
        if (!confirmed) return;
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/sessions/revoke', { others: true });
          s.sessions = r.sessions || [];
          ok = tr('All other sessions have been signed out.', 'Toutes les autres sessions ont été déconnectées.');
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
      }
    });

    document.addEventListener('submit', async (e) => {
      if (e.target.id === 'auth-totp-start-form') {
        e.preventDefault();
        const cur = $('#auth-totp-start-pw')?.value || '';
        busy = true;
        err = '';
        ok = '';
        recoveryCodes = null;
        render();
        try {
          totpSetup = await reqJson('/api/auth/totp/setup', { currentPassword: cur });
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
          $('#auth-totp-code')?.focus();
        }
        return;
      }
      if (e.target.id === 'auth-totp-confirm-form') {
        e.preventDefault();
        const code = $('#auth-totp-code')?.value.trim() || '';
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/totp/confirm', { code });
          s = r.status;
          totpSetup = null;
          recoveryCodes = r.recoveryCodes || [];
          ok = tr('2FA (TOTP) enabled! Save your recovery codes below.', '2FA (TOTP) activée ! Enregistrez vos codes de secours ci-dessous.');
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
        return;
      }
      if (e.target.id === 'auth-totp-regen-form') {
        e.preventDefault();
        const cur = $('#auth-totp-regen-pw')?.value || '';
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/totp/recovery', { currentPassword: cur });
          s = r.status;
          recoveryCodes = r.recoveryCodes || [];
          ok = tr('8 new recovery codes generated (old codes invalidated).', '8 nouveaux codes de secours générés (anciens invalidés).');
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
        return;
      }
      if (e.target.id === 'auth-totp-disable-form') {
        e.preventDefault();
        const cur = $('#auth-totp-dis-pw')?.value || '';
        const confirmed = await askConfirm(tr('Disable Two-Factor Authentication (TOTP) on this Wealth Lens instance?', 'Désactiver la double authentification (TOTP) sur cette instance Wealth Lens ?'));
        if (!confirmed) return;
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/totp/disable', { currentPassword: cur });
          s = r.status;
          totpSetup = null;
          recoveryCodes = null;
          ok = tr('2FA (TOTP) disabled.', '2FA (TOTP) désactivée.');
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
        return;
      }
      if (e.target.id === 'auth-enable-form') {
        e.preventDefault();
        const pw = $('#auth-new-pw')?.value || '';
        const cf = $('#auth-confirm-pw')?.value || '';
        if (pw !== cf) {
          err = tr('Passwords do not match.', 'Les mots de passe ne correspondent pas.');
          ok = '';
          return render();
        }
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/password', { newPassword: pw });
          s = r.status;
          ok = tr('Password protection enabled. This browser is now signed in.', 'Protection par mot de passe activée. Ce navigateur est connecté.');
          syncChrome();
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
        return;
      }
      if (e.target.id === 'auth-change-form') {
        e.preventDefault();
        const cur = $('#auth-cur-pw')?.value || '';
        const pw = $('#auth-chg-new-pw')?.value || '';
        const cf = $('#auth-chg-confirm-pw')?.value || '';
        const revokeAccess = $('#auth-chg-revoke')?.checked !== false;
        if (pw !== cf) {
          err = tr('New passwords do not match.', 'Les nouveaux mots de passe ne correspondent pas.');
          ok = '';
          return render();
        }
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/password', { currentPassword: cur, newPassword: pw, revokeAccess });
          s = r.status;
          ok = r.accessRevoked
            ? tr('Password updated. Other sessions, AI clients and mobile widgets have been disconnected.', 'Mot de passe mis à jour. Les autres sessions, les clients IA et les widgets mobiles sont déconnectés.')
            : tr('Password updated and other sessions revoked.', 'Mot de passe mis à jour et autres sessions révoquées.');
          syncChrome();
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
        return;
      }
      if (e.target.id === 'auth-disable-form') {
        e.preventDefault();
        const cur = $('#auth-dis-pw')?.value || '';
        const confirmed = await askConfirm(tr('Remove password protection from this Wealth Lens instance?', 'Supprimer la protection par mot de passe de cette instance Wealth Lens ?'));
        if (!confirmed) return;
        busy = true;
        err = '';
        ok = '';
        render();
        try {
          const r = await reqJson('/api/auth/password', { currentPassword: cur, disable: true });
          s = r.status;
          totpSetup = null;
          recoveryCodes = null;
          ok = tr('Password protection disabled.', 'Protection par mot de passe désactivée.');
          syncChrome();
        } catch (ex) {
          err = ex.message;
        } finally {
          busy = false;
          render();
        }
      }
    });
  }

  bindOnce();

  return {
    load,
    renderCard: () => load(false),
    refresh: () => load(true),
    status: () => s,
    signOut,
  };
}
