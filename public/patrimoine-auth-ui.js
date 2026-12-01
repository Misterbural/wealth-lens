// Security & Authentication settings card for Desktop (/):
// - Instance password enable / change / disable (when DB-managed)
// - Environment-managed password indicator (WEALTH_LENS_PASSWORD / WEALTH_LENS_PASSWORD_HASH)
// - Active SQLite sessions list with individual / "other devices" / full sign-out
// - Header Sign-Out button and exposed-without-auth warning banner.

import { askConfirm } from '/confirm-dialog.js';
import { locale, t, tr } from '/i18n-client.js';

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
                <strong>${esc(sess.device)}</strong>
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
        ${s.enabled ? `<span class="small muted">${esc(tr(`Session duration: ${s.sessionDays} days (sliding)`, `Durée de session : ${s.sessionDays} jours (glissants)`))}</span>` : ''}
      </div>
      ${err ? `<div class="alert error">${esc(err)}</div>` : ''}
      ${ok ? `<div class="alert ok">${esc(ok)}</div>` : ''}
      ${passwordHtml}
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
          const r = await reqJson('/api/auth/password', { currentPassword: cur, newPassword: pw });
          s = r.status;
          ok = tr('Password updated and other sessions revoked.', 'Mot de passe mis à jour et autres sessions révoquées.');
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
