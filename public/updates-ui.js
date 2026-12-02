// Shared update detection, changelog viewer, discreet in-app banner, and 1-click update UX
// for both Desktop (/) and Mobile (/app).
//
// Handles all 3 update layers:
// 1. Server backend (bare-metal git 1-click, Docker webhook 1-click, or copyable Docker command)
// 2. Frontend / PWA cache (1-click Service Worker purge + reload when server bootId/version changed)
// 3. Universal mobile companion apps (Android APK / experimental iOS IPA via WealthLensApp/<ver> UA)

import { locale, tr } from '/i18n-client.js';

const DISMISS_KEY = 'wl-dismissed-update';
const APP_INSTALL_DISMISS_KEY = 'wealth-lens-app-install-dismissed';
const DEFAULT_RELEASES_URL = 'https://github.com/Misterbural/wealth-lens/releases';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Detects a real mobile web browser (Android or iOS/iPadOS).
 * Returns null on desktop browsers, inside the WealthLensApp native WebView,
 * or when already running as an installed standalone PWA.
 */
export function detectMobileBrowser({
  userAgent = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '',
  platform = typeof navigator !== 'undefined' ? (navigator.platform || '') : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints || 0) : 0,
  standalone = typeof window !== 'undefined' && (
    Boolean(window.navigator?.standalone)
    || Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches)
  ),
} = {}) {
  const ua = String(userAgent || '');
  if (/WealthLensApp\//.test(ua) || standalone) return null;
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1)) return 'ios';
  return null;
}

export function isAppInstallDismissed() {
  try {
    return localStorage.getItem(APP_INSTALL_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissAppInstallBanner() {
  try {
    localStorage.setItem(APP_INSTALL_DISMISS_KEY, '1');
  } catch {}
}

/**
 * Builds download metadata for the mobile-browser install banner from /api/updates state.
 * Falls back cleanly to GitHub Releases even before /api/updates resolves or when checks are disabled.
 */
export function mobileAppInstallInfo(st, overrides) {
  const platform = detectMobileBrowser(overrides);
  if (!platform) return null;
  const rel = st?.release || null;
  const releasesUrl = st?.releasesUrl || DEFAULT_RELEASES_URL;
  if (platform === 'android') {
    const directUrl = rel?.androidApkUrl || null;
    return {
      platform: 'android',
      version: rel?.version || null,
      directUrl,
      url: directUrl || rel?.url || releasesUrl,
      releasesUrl,
      hasDirectAsset: Boolean(directUrl),
    };
  }
  const directUrl = rel?.iosIpaUrl || null;
  return {
    platform: 'ios',
    version: rel?.version || null,
    directUrl,
    url: directUrl || rel?.url || releasesUrl,
    releasesUrl,
    hasDirectAsset: Boolean(directUrl),
    experimental: true,
  };
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(locale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return String(iso);
  }
}

function fmtDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return String(iso).slice(0, 10);
  }
}

/** Safe Markdown subset renderer for GitHub release notes (HTML-escaped first). */
export function renderChangelogHtml(raw) {
  const text = String(raw || '').trim();
  if (!text) return `<p class="muted small">${esc(tr('No release notes provided.', 'Aucune note de version fournie.'))}</p>`;

  const inline = (line) => esc(line)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  const lines = text.split(/\r?\n/);
  const out = [];
  let inList = false;
  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const h = /^#{1,4}\s+(.+)$/.exec(line);
    if (h) {
      closeList();
      out.push(`<h4>${inline(h[1])}</h4>`);
      continue;
    }
    const li = /^[-*•]\s+(.+)$/.exec(line);
    if (li) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return out.join('');
}

export async function reloadFreshApp() {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'purge-all' });
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {}
  location.reload();
}

export async function waitForRestart({ prevBootId, timeoutMs = 45_000, intervalMs = 1800, onTick = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    onTick();
    try {
      const res = await fetch('/healthz', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && (!prevBootId || (data.bootId && data.bootId !== prevBootId))) {
          await reloadFreshApp();
          return true;
        }
      }
    } catch {
      // Server is restarting; keep polling.
    }
  }
  return false;
}

function getDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) || '';
  } catch {
    return '';
  }
}

function setDismissed(key) {
  try {
    localStorage.setItem(DISMISS_KEY, key);
  } catch {}
}

function dismissKeyOf(st) {
  if (!st) return '';
  if (st.frontend?.updateAvailable) return `fe:${st.server?.bootId || st.server?.currentVersion || ''}`;
  if (st.mobile?.updateAvailable) return `mob:${st.mobile.latestVersion || ''}`;
  if (st.server?.updateAvailable) return `srv:${st.server.latestVersion || ''}`;
  return '';
}

function modeLabel(mode) {
  if (mode === 'git') return tr('Bare-metal Git (1-click update enabled)', 'Git local (mise à jour en 1 clic active)');
  if (mode === 'webhook') return tr('Docker webhook (1-click update enabled)', 'Webhook Docker (mise à jour en 1 clic active)');
  if (mode === 'docker-manual') return tr('Docker Compose (configure webhook for 1-click)', 'Docker Compose (configurez un webhook pour le 1 clic)');
  return tr('Manual installation', 'Installation manuelle');
}

async function reqUpdates(body) {
  const opts = body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch('/api/updates', opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

// ------------------------------------------------------------------ Desktop UI

export function initDesktopUpdatesUi() {
  let state = null;
  let initialBootId = null;
  let initialVersion = null;
  let lastFetchAt = 0;
  let busy = false;
  let applyStatus = '';
  let applyErr = '';
  let modalOpen = false;
  let bound = false;

  const $ = (sel) => document.querySelector(sel);

  async function load(force = false) {
    try {
      const qs = new URLSearchParams();
      if (force) qs.set('force', '1');
      if (initialBootId) qs.set('clientBootId', initialBootId);
      if (initialVersion) qs.set('clientVersion', initialVersion);
      const url = `/api/updates${qs.toString() ? `?${qs}` : ''}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return state;
      const next = await res.json();
      if (!initialBootId && next.server?.bootId) initialBootId = next.server.bootId;
      if (!initialVersion && next.server?.currentVersion) initialVersion = next.server.currentVersion;
      state = next;
      lastFetchAt = Date.now();
    } catch {
      // Offline or unreachable — stay silent.
    }
    renderBanner();
    renderCard();
    if (modalOpen) renderModal();
    return state;
  }

  function renderBanner() {
    const el = $('#update-banner');
    if (!el) return;
    const key = dismissKeyOf(state);
    const hasActiveUpdate = Boolean(state && state.anyUpdate && (!key || getDismissed() !== key));

    if (!hasActiveUpdate) {
      const inst = mobileAppInstallInfo(state);
      if (inst && !isAppInstallDismissed()) {
        const isAndroid = inst.platform === 'android';
        const headline = isAndroid
          ? tr(
            'Using Wealth Lens on Android? Download the universal APK app from GitHub.',
            'Sur Android ? Téléchargez l’application universelle (APK) depuis GitHub.',
          )
          : tr(
            'Install Wealth Lens on iOS: add to Home Screen from Safari (recommended) or download the experimental .ipa on GitHub.',
            'Installez Wealth Lens sur iOS : ajoutez à l’écran d’accueil via Safari (recommandé) ou téléchargez le .ipa expérimental sur GitHub.',
          );
        const dlLabel = isAndroid
          ? (inst.hasDirectAsset && inst.version
            ? tr(`Download APK (v${inst.version})`, `Télécharger l’APK (v${inst.version})`)
            : tr('Download APK', 'Télécharger l’APK'))
          : (inst.hasDirectAsset && inst.version
            ? tr(`iOS IPA (v${inst.version}, exp.)`, `IPA iOS (v${inst.version}, exp.)`)
            : tr('iOS IPA (experimental)', 'IPA iOS (expérimental)'));
        el.hidden = false;
        el.innerHTML = `<div class="update-banner-inner">
          <div class="update-banner-txt">
            <span class="update-dot" aria-hidden="true"></span>
            <span>${esc(headline)}</span>
          </div>
          <div class="update-banner-actions">
            <a class="btn-secondary btn-sm" href="/app">${esc(tr('Mobile view', 'Vue mobile'))}</a>
            <a class="btn-primary btn-sm" href="${esc(inst.url)}" target="_blank" rel="noopener noreferrer" data-upd-install-dl>${esc(dlLabel)}</a>
            <button type="button" class="icon-btn" data-upd-install-dismiss title="${esc(tr('Dismiss', 'Masquer'))}" aria-label="${esc(tr('Dismiss', 'Masquer'))}">✕</button>
          </div>
        </div>`;
        return;
      }
      el.hidden = true;
      el.innerHTML = '';
      return;
    }

    const s = state.server;
    const rel = state.release;
    let headline = '';
    let primaryBtn = '';

    if (state.frontend?.updateAvailable) {
      headline = tr(
        `A newer Wealth Lens web interface (v${s.currentVersion}) is ready on the server.`,
        `Une nouvelle version de l’interface web (v${s.currentVersion}) est prête sur le serveur.`,
      );
      primaryBtn = `<button type="button" class="btn-primary btn-sm" data-upd-reload>${esc(tr('Reload now', 'Recharger'))}</button>`;
    } else if (s?.updateAvailable) {
      headline = tr(
        `Wealth Lens v${s.latestVersion} is available (installed: v${s.currentVersion}).`,
        `Wealth Lens v${s.latestVersion} est disponible (installée : v${s.currentVersion}).`,
      );
      if (s.canOneClick) {
        primaryBtn = `<button type="button" class="btn-primary btn-sm" data-upd-apply ${busy ? 'disabled' : ''}>${esc(busy ? tr('Updating…', 'Mise à jour…') : tr('Update in 1 click', 'Mettre à jour en 1 clic'))}</button>`;
      }
    } else if (state.mobile?.updateAvailable) {
      headline = tr(
        `Mobile app v${state.mobile.latestVersion} is available (installed: v${state.mobile.currentVersion}).`,
        `L’application mobile v${state.mobile.latestVersion} est disponible (installée : v${state.mobile.currentVersion}).`,
      );
      if (state.mobile.downloadUrl) {
        primaryBtn = `<a class="btn-primary btn-sm" href="${esc(state.mobile.downloadUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('Download app', 'Télécharger'))}</a>`;
      }
    }

    el.hidden = false;
    el.innerHTML = `<div class="update-banner-inner">
      <div class="update-banner-txt">
        <span class="update-dot" aria-hidden="true"></span>
        <span>${esc(headline)}</span>
        ${applyStatus ? `<span class="muted small">· ${esc(applyStatus)}</span>` : ''}
        ${applyErr ? `<span class="neg small">· ${esc(applyErr)}</span>` : ''}
      </div>
      <div class="update-banner-actions">
        ${rel ? `<button type="button" class="btn-secondary btn-sm" data-upd-changelog>${esc(tr('Changelog', 'Nouveautés'))}</button>` : ''}
        ${primaryBtn}
        <button type="button" class="icon-btn" data-upd-dismiss="${esc(key)}" title="${esc(tr('Dismiss until next version', 'Masquer jusqu’à la prochaine version'))}" aria-label="${esc(tr('Dismiss', 'Masquer'))}">✕</button>
      </div>
    </div>`;
  }

  function renderCard() {
    const el = $('#updates-card');
    if (!el) return;
    if (!state) {
      el.innerHTML = `<p class="muted small">${esc(tr('Checking version…', 'Vérification de la version…'))}</p>`;
      return;
    }
    const s = state.server;
    const rel = state.release;
    const upToDate = !s.updateAvailable && !state.frontend?.updateAvailable;

    el.innerHTML = `<div class="updates-meta-grid">
      <div class="updates-kv"><span class="muted small">${esc(tr('Installed version', 'Version installée'))}</span><strong>v${esc(s.currentVersion)}</strong></div>
      <div class="updates-kv"><span class="muted small">${esc(tr('Latest release', 'Dernière version'))}</span><strong>${s.latestVersion ? `v${esc(s.latestVersion)}` : esc(tr('No GitHub release yet', 'Aucune release publiée'))}</strong>${s.updateAvailable ? ` <span class="tag">${esc(tr('Update available', 'Mise à jour dispo'))}</span>` : upToDate && s.latestVersion ? ` <span class="tag ok">${esc(tr('Up to date', 'À jour'))}</span>` : ''}</div>
      <div class="updates-kv"><span class="muted small">${esc(tr('Update mode', 'Mode de mise à jour'))}</span><span>${esc(modeLabel(s.mode))}</span></div>
      <div class="updates-kv"><span class="muted small">${esc(tr('Last checked', 'Dernière vérification'))}</span><span>${esc(fmtDateTime(state.checkedAt))}</span></div>
    </div>
    ${state.error ? `<div class="alert error small" style="margin-top:10px">${esc(state.error)}</div>` : ''}
    ${applyStatus ? `<div class="alert info small" style="margin-top:10px">${esc(applyStatus)}</div>` : ''}
    ${applyErr ? `<div class="alert error small" style="margin-top:10px">${esc(applyErr)}</div>` : ''}
    <div class="row" style="margin-top:14px">
      <button type="button" class="btn-secondary" data-upd-check ${busy ? 'disabled' : ''}>${esc(busy ? tr('Checking…', 'Vérification…') : tr('Check for updates', 'Vérifier les mises à jour'))}</button>
      ${rel ? `<button type="button" class="btn-secondary" data-upd-changelog>${esc(tr('View changelog', 'Voir le changelog'))}</button>` : ''}
      ${s.updateAvailable && s.canOneClick ? `<button type="button" class="btn-primary" data-upd-apply ${busy ? 'disabled' : ''}>${esc(busy ? tr('Updating…', 'Mise à jour…') : tr(`Update to v${s.latestVersion}`, `Mettre à jour vers v${s.latestVersion}`))}</button>` : ''}
      ${state.frontend?.updateAvailable ? `<button type="button" class="btn-primary" data-upd-reload>${esc(tr('Reload web interface', 'Recharger l’interface'))}</button>` : ''}
      ${rel?.androidApkUrl ? `<a class="btn-secondary" href="${esc(rel.androidApkUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr(`Android APK (v${rel.version})`, `APK Android (v${rel.version})`))}</a>` : ''}
      ${rel?.iosIpaUrl ? `<a class="btn-secondary" href="${esc(rel.iosIpaUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr(`iOS IPA (v${rel.version}, experimental)`, `IPA iOS (v${rel.version}, expérimental)`))}</a>` : ''}
      <a class="btn-secondary" href="${esc(rel?.url || state.releasesUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('GitHub Releases ↗', 'Releases GitHub ↗'))}</a>
    </div>
    ${!s.canOneClick ? `<div class="updates-cmd-box">
      <div class="small muted">${esc(s.inDocker
        ? tr('Docker update command (or set WEALTH_LENS_UPDATE_WEBHOOK_URL with Watchtower/Portainer for 1-click updates):', 'Commande de mise à jour Docker (ou configurez WEALTH_LENS_UPDATE_WEBHOOK_URL avec Watchtower/Portainer pour le 1 clic) :')
        : tr('Manual update command:', 'Commande de mise à jour manuelle :'))}</div>
      <div class="updates-cmd-row">
        <code>${esc(s.updateCommand)}</code>
        <button type="button" class="btn-secondary btn-sm" data-upd-copy="${esc(s.updateCommand)}">${esc(tr('Copy', 'Copier'))}</button>
      </div>
    </div>` : ''}`;
  }

  function ensureModalEl() {
    let bg = $('#update-modal-bg');
    if (bg) return bg;
    bg = document.createElement('div');
    bg.id = 'update-modal-bg';
    bg.className = 'wl-modal-bg';
    bg.hidden = true;
    bg.innerHTML = '<div class="card wl-modal" id="update-modal" role="dialog" aria-modal="true" aria-labelledby="upd-modal-title"></div>';
    document.body.appendChild(bg);
    return bg;
  }

  function renderModal() {
    const bg = ensureModalEl();
    const box = bg.querySelector('#update-modal');
    if (!modalOpen || !state) {
      bg.hidden = true;
      return;
    }
    const s = state.server;
    const rel = state.release;
    bg.hidden = false;
    box.innerHTML = `<div class="card-head">
      <div>
        <h2 id="upd-modal-title">${esc(rel ? (rel.name || rel.tagName) : tr('Wealth Lens Updates', 'Mises à jour Wealth Lens'))}</h2>
        <div class="muted small">v${esc(s.currentVersion)}${rel ? ` → v${esc(rel.version)}${rel.publishedAt ? ` · ${esc(fmtDate(rel.publishedAt))}` : ''}` : ''}</div>
      </div>
      <button type="button" class="icon-btn" data-upd-close aria-label="${esc(tr('Close', 'Fermer'))}">✕</button>
    </div>
    <div class="updates-changelog">${renderChangelogHtml(rel?.changelog)}</div>
    ${applyStatus ? `<div class="alert info small" style="margin-top:12px">${esc(applyStatus)}</div>` : ''}
    ${applyErr ? `<div class="alert error small" style="margin-top:12px">${esc(applyErr)}</div>` : ''}
    ${!s.canOneClick && s.updateAvailable ? `<div class="updates-cmd-box">
      <div class="small muted">${esc(s.inDocker
        ? tr('Run on your Docker host (or configure WEALTH_LENS_UPDATE_WEBHOOK_URL for 1-click):', 'Exécutez sur votre hôte Docker (ou configurez WEALTH_LENS_UPDATE_WEBHOOK_URL pour le 1 clic) :')
        : tr('Run on your server:', 'Exécutez sur votre serveur :'))}</div>
      <div class="updates-cmd-row">
        <code>${esc(s.updateCommand)}</code>
        <button type="button" class="btn-secondary btn-sm" data-upd-copy="${esc(s.updateCommand)}">${esc(tr('Copy', 'Copier'))}</button>
      </div>
    </div>` : ''}
    <div class="row hi-actions">
      <a class="btn-secondary" href="${esc(rel?.url || state.releasesUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('Open on GitHub ↗', 'Ouvrir sur GitHub ↗'))}</a>
      ${rel?.androidApkUrl ? `<a class="btn-secondary" href="${esc(rel.androidApkUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('Download Android APK', 'Télécharger l’APK Android'))}</a>` : ''}
      ${rel?.iosIpaUrl ? `<a class="btn-secondary" href="${esc(rel.iosIpaUrl)}" target="_blank" rel="noopener noreferrer">${esc(tr('iOS IPA (experimental)', 'IPA iOS (expérimental)'))}</a>` : ''}
      ${s.updateAvailable && s.canOneClick ? `<button type="button" class="btn-primary" data-upd-apply ${busy ? 'disabled' : ''}>${esc(busy ? tr('Updating…', 'Mise à jour…') : tr('Update server now', 'Mettre à jour le serveur'))}</button>` : ''}
      ${state.frontend?.updateAvailable ? `<button type="button" class="btn-primary" data-upd-reload>${esc(tr('Reload now', 'Recharger'))}</button>` : ''}
    </div>`;
  }

  async function doApply() {
    if (busy || !state) return;
    busy = true;
    applyErr = '';
    applyStatus = tr('Applying update…', 'Application de la mise à jour…');
    renderBanner();
    renderCard();
    if (modalOpen) renderModal();
    try {
      const prevBootId = state.server?.bootId || initialBootId;
      const res = await reqUpdates({ op: 'apply' });
      applyStatus = res.message || tr('Update triggered. Waiting for server restart…', 'Mise à jour lancée. En attente du redémarrage…');
      renderBanner();
      renderCard();
      if (modalOpen) renderModal();
      if (res.restarting) {
        const cameBack = await waitForRestart({ prevBootId });
        if (!cameBack) {
          applyStatus = tr(
            'Update installed, but the server did not restart automatically. Restart Wealth Lens (or refresh this page).',
            'Mise à jour installée, mais le serveur n’a pas redémarré automatiquement. Redémarrez Wealth Lens puis rechargez cette page.',
          );
        }
      } else {
        await load(true);
      }
    } catch (e) {
      applyErr = e.message;
      applyStatus = '';
    } finally {
      busy = false;
      renderBanner();
      renderCard();
      if (modalOpen) renderModal();
    }
  }

  function bind() {
    if (bound) return;
    bound = true;
    document.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-upd-check],[data-upd-changelog],[data-upd-apply],[data-upd-reload],[data-upd-dismiss],[data-upd-install-dismiss],[data-upd-close],[data-upd-copy]');
      if (!btn) {
        if (modalOpen && e.target.id === 'update-modal-bg') {
          modalOpen = false;
          renderModal();
        }
        return;
      }
      if (btn.hasAttribute('data-upd-check')) {
        busy = true;
        applyErr = '';
        applyStatus = '';
        renderCard();
        await load(true);
        busy = false;
        renderCard();
      } else if (btn.hasAttribute('data-upd-changelog')) {
        modalOpen = true;
        renderModal();
      } else if (btn.hasAttribute('data-upd-close')) {
        modalOpen = false;
        renderModal();
      } else if (btn.hasAttribute('data-upd-apply')) {
        await doApply();
      } else if (btn.hasAttribute('data-upd-reload')) {
        await reloadFreshApp();
      } else if (btn.hasAttribute('data-upd-dismiss')) {
        setDismissed(btn.dataset.updDismiss || '');
        renderBanner();
      } else if (btn.hasAttribute('data-upd-install-dismiss')) {
        dismissAppInstallBanner();
        renderBanner();
      } else if (btn.hasAttribute('data-upd-copy')) {
        const cmd = btn.dataset.updCopy || '';
        navigator.clipboard?.writeText(cmd).catch(() => {});
        const orig = btn.textContent;
        btn.textContent = tr('Copied ✓', 'Copié ✓');
        setTimeout(() => { btn.textContent = orig; }, 1600);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modalOpen) {
        modalOpen = false;
        renderModal();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastFetchAt > 15 * 60_000) load(false);
    });
  }

  bind();
  renderBanner();
  return {
    load,
    renderCard,
    renderBanner,
    openChangelog: () => { modalOpen = true; renderModal(); },
    getState: () => state,
  };
}

// ------------------------------------------------------------------ Mobile helpers

export function createMobileUpdatesClient() {
  let state = null;
  let initialBootId = null;
  let initialVersion = null;
  let lastFetchAt = 0;

  async function load(force = false) {
    try {
      const qs = new URLSearchParams();
      if (force) qs.set('force', '1');
      if (initialBootId) qs.set('clientBootId', initialBootId);
      if (initialVersion) qs.set('clientVersion', initialVersion);
      const res = await fetch(`/api/updates${qs.toString() ? `?${qs}` : ''}`, { cache: 'no-store' });
      if (!res.ok) return state;
      const next = await res.json();
      if (!initialBootId && next.server?.bootId) initialBootId = next.server.bootId;
      if (!initialVersion && next.server?.currentVersion) initialVersion = next.server.currentVersion;
      state = next;
      lastFetchAt = Date.now();
    } catch {}
    return state;
  }

  async function apply() {
    const prevBootId = state?.server?.bootId || initialBootId;
    const res = await reqUpdates({ op: 'apply' });
    return { ...res, prevBootId };
  }

  function isDismissed(st = state) {
    const k = dismissKeyOf(st);
    return Boolean(k && getDismissed() === k);
  }

  function dismiss(st = state) {
    const k = dismissKeyOf(st);
    if (k) setDismissed(k);
  }

  return {
    load,
    apply,
    isDismissed,
    dismiss,
    getState: () => state,
    lastFetchAt: () => lastFetchAt,
    modeLabel,
    fmtDate,
    fmtDateTime,
  };
}
