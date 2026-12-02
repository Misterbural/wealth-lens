// Self-hosted update detection, changelog preview, push notification, and 1-click update
// for Wealth Lens (server backend, frontend/PWA cache, and universal mobile companion apps).
//
// Update modes detected automatically:
// - 'webhook': WEALTH_LENS_UPDATE_WEBHOOK_URL configured (Watchtower HTTP API, Portainer,
//              Dockge, Coolify) -> 1-click container update via authenticated HTTP webhook.
// - 'git':     Bare-metal git checkout (not Docker, WEALTH_LENS_SELF_UPDATE !== 'false')
//              -> safe 1-click `git pull --ff-only` (+ `npm ci --omit=dev` if lockfile changed)
//              followed by clean exit code 75 so systemd/supervisor restarts the updated server.
// - 'docker-manual': Inside Docker without webhook -> 1-click copy `docker compose pull && docker compose up -d`.
// - 'manual':  Other installs -> 1-click copy manual update command.

import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFileCb);

const DEFAULT_REPO = 'Misterbural/wealth-lens';
const CHECK_TTL_MS = 6 * 3600_000;
const ROOT_DIR = path.resolve(import.meta.dirname, '..');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS update_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function readPackageVersion(repoDir = ROOT_DIR) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8'));
    return String(pkg.version || '1.0.0').trim();
  } catch {
    return '1.0.0';
  }
}

/** Parse a semver string like "v1.2.3", "1.2", or "1.2.3-beta.1". Returns null if invalid. */
export function parseSemver(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(/^v/i, '');
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2] ?? 0),
    patch: Number(m[3] ?? 0),
    prerelease: m[4] || null,
    normalized: `${Number(m[1])}.${Number(m[2] ?? 0)}.${Number(m[3] ?? 0)}${m[4] ? `-${m[4]}` : ''}`,
  };
}

/** Compare two semver strings: -1 if a < b, 0 if equal, 1 if a > b, null if unparseable. */
export function compareSemver(a, b) {
  const pa = typeof a === 'object' && a !== null ? a : parseSemver(a);
  const pb = typeof b === 'object' && b !== null ? b : parseSemver(b);
  if (!pa || !pb) return null;
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1;
  }
  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  return pa.prerelease === pb.prerelease ? 0 : (pa.prerelease > pb.prerelease ? 1 : -1);
}

/** True when candidate is strictly newer than current (ignores prereleases unless current is one). */
export function isNewerVersion(candidate, current) {
  const pc = parseSemver(candidate);
  const pcur = parseSemver(current);
  if (!pc || !pcur) return false;
  if (pc.prerelease && !pcur.prerelease) return false;
  return compareSemver(pc, pcur) === 1;
}

/** Extract installed native mobile app version + platform from WealthLensApp/<version> User-Agent. */
export function parseNativeAppUa(userAgent) {
  const ua = String(userAgent || '');
  const m = /WealthLensApp\/([0-9A-Za-z.+-]+)/.exec(ua);
  if (!m) return null;
  const platform = /Android/i.test(ua)
    ? 'android'
    : /(iPhone|iPad|iPod|iOS|AppleWebKit.*Mobile)/i.test(ua)
      ? 'ios'
      : 'native';
  return { platform, version: m[1] };
}

export function isSafeWebhookUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function detectRuntime({ repoDir = ROOT_DIR, env = process.env, currentVersion = null, inDocker = null, isGitRepo = null } = {}) {
  const ver = String(currentVersion || env.WEALTH_LENS_VERSION || readPackageVersion(repoDir)).trim().replace(/^v/i, '');
  const docker = inDocker !== null ? Boolean(inDocker) : (env.WEALTH_LENS_IN_DOCKER === 'true' || fs.existsSync('/.dockerenv'));
  const git = isGitRepo !== null ? Boolean(isGitRepo) : (!docker && fs.existsSync(path.join(repoDir, '.git')));
  const rawWebhook = (env.WEALTH_LENS_UPDATE_WEBHOOK_URL || '').trim();
  const webhookUrl = isSafeWebhookUrl(rawWebhook) ? rawWebhook : null;
  const webhookToken = (env.WEALTH_LENS_UPDATE_WEBHOOK_TOKEN || '').trim() || null;
  const webhookMethod = ['POST', 'GET', 'PUT'].includes((env.WEALTH_LENS_UPDATE_WEBHOOK_METHOD || 'POST').toUpperCase())
    ? (env.WEALTH_LENS_UPDATE_WEBHOOK_METHOD || 'POST').toUpperCase()
    : 'POST';
  const selfUpdateAllowed = env.WEALTH_LENS_SELF_UPDATE !== 'false';
  const checkEnabled = env.WEALTH_LENS_UPDATE_CHECK !== 'false';
  const repo = (env.WEALTH_LENS_UPDATE_REPO || DEFAULT_REPO).trim() || DEFAULT_REPO;

  let mode = 'manual';
  let canOneClick = false;
  let updateCommand = 'git pull --ff-only && npm ci --omit=dev';

  if (webhookUrl) {
    mode = 'webhook';
    canOneClick = true;
    updateCommand = docker ? 'docker compose pull && docker compose up -d' : 'git pull --ff-only && npm ci --omit=dev';
  } else if (git && selfUpdateAllowed) {
    mode = 'git';
    canOneClick = true;
    updateCommand = 'git pull --ff-only && npm ci --omit=dev';
  } else if (docker) {
    mode = 'docker-manual';
    canOneClick = false;
    updateCommand = 'docker compose pull && docker compose up -d';
  }

  return {
    currentVersion: ver,
    repoDir,
    repo,
    checkEnabled,
    inDocker: docker,
    isGitRepo: git,
    hasWebhook: Boolean(webhookUrl),
    webhookUrl,
    webhookToken,
    webhookMethod,
    mode,
    canOneClick,
    updateCommand,
  };
}

function hashFile(filePath) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

export function openUpdates(
  store,
  {
    repoDir = ROOT_DIR,
    env = process.env,
    currentVersion = null,
    inDocker = null,
    isGitRepo = null,
    bootId = crypto.randomBytes(6).toString('hex'),
    fetchFn = globalThis.fetch,
    execFileFn = execFileAsync,
    onExit = (code) => setTimeout(() => process.exit(code), 600).unref(),
    checkTtlMs = CHECK_TTL_MS,
  } = {},
) {
  const runtime = detectRuntime({ repoDir, env, currentVersion, inDocker, isGitRepo });
  const db = store?.db || null;
  if (db) db.exec(SCHEMA);

  const getMeta = (key) => {
    if (!db) return null;
    try {
      const row = db.prepare('SELECT value FROM update_meta WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : null;
    } catch {
      return null;
    }
  };
  const setMeta = (key, value) => {
    if (!db) return;
    db.prepare('INSERT OR REPLACE INTO update_meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
  };

  let cached = getMeta('latest_release');
  let lastError = null;
  let updating = false;
  let lastApply = null;

  async function check({ force = false, now = new Date() } = {}) {
    if (!runtime.checkEnabled) {
      return { release: null, checkedAt: null, error: null, checkEnabled: false };
    }
    const nowMs = now.getTime();
    if (!force && cached?.checkedAt && (nowMs - Date.parse(cached.checkedAt)) < checkTtlMs) {
      return { release: cached.release || null, checkedAt: cached.checkedAt, error: lastError, checkEnabled: true };
    }

    const url = `https://api.github.com/repos/${runtime.repo}/releases/latest`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      let res;
      try {
        res = await fetchFn(url, {
          signal: ctrl.signal,
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `Wealth-Lens/${runtime.currentVersion}`,
          },
        });
      } finally {
        clearTimeout(timer);
      }

      const checkedAt = now.toISOString();
      if (res.status === 404) {
        // No GitHub Releases published yet on this repository.
        cached = { checkedAt, release: null };
        setMeta('latest_release', cached);
        lastError = null;
        return { release: null, checkedAt, error: null, checkEnabled: true };
      }
      if (!res.ok) {
        lastError = `GitHub API HTTP ${res.status}`;
        return { release: cached?.release || null, checkedAt: cached?.checkedAt || null, error: lastError, checkEnabled: true };
      }

      const data = await res.json();
      const tagName = String(data.tag_name || '').trim();
      const parsed = parseSemver(tagName);
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const apkAsset = assets.find((a) => /\.apk$/i.test(String(a.name || ''))) || null;
      const ipaAsset = assets.find((a) => /\.ipa$/i.test(String(a.name || ''))) || null;

      const release = parsed ? {
        version: parsed.normalized,
        tagName: tagName || `v${parsed.normalized}`,
        name: String(data.name || tagName || `v${parsed.normalized}`).trim(),
        url: String(data.html_url || `https://github.com/${runtime.repo}/releases/tag/${encodeURIComponent(tagName)}`),
        publishedAt: data.published_at || null,
        changelog: String(data.body || '').trim().slice(0, 4000),
        androidApkUrl: apkAsset?.browser_download_url || null,
        iosIpaUrl: ipaAsset?.browser_download_url || null,
      } : null;

      cached = { checkedAt, release };
      setMeta('latest_release', cached);
      lastError = null;
      return { release, checkedAt, error: null, checkEnabled: true };
    } catch (e) {
      lastError = e.name === 'AbortError' ? 'Update check timed out' : String(e.message || 'Update check failed');
      return { release: cached?.release || null, checkedAt: cached?.checkedAt || null, error: lastError, checkEnabled: true };
    }
  }

  async function status({ userAgent = '', clientVersion = null, clientBootId = null, force = false, now = new Date() } = {}) {
    const res = await check({ force, now });
    const rel = res.release;
    const latestVersion = rel?.version || null;
    const serverUpdateAvailable = Boolean(latestVersion && isNewerVersion(latestVersion, runtime.currentVersion));

    const nativeApp = parseNativeAppUa(userAgent);
    let mobile = null;
    if (nativeApp) {
      const mobileUpdate = Boolean(latestVersion && isNewerVersion(latestVersion, nativeApp.version));
      mobile = {
        platform: nativeApp.platform,
        currentVersion: nativeApp.version,
        latestVersion,
        updateAvailable: mobileUpdate,
        downloadUrl: nativeApp.platform === 'android'
          ? (rel?.androidApkUrl || rel?.url || null)
          : (rel?.iosIpaUrl || rel?.url || null),
      };
    }

    const frontendUpdateAvailable = Boolean(
      (clientBootId && clientBootId !== bootId)
      || (clientVersion && clientVersion !== runtime.currentVersion),
    );

    return {
      checkEnabled: runtime.checkEnabled,
      repo: runtime.repo,
      releasesUrl: `https://github.com/${runtime.repo}/releases`,
      checkedAt: res.checkedAt,
      error: res.error,
      updating,
      lastApply,
      server: {
        currentVersion: runtime.currentVersion,
        bootId,
        latestVersion,
        updateAvailable: serverUpdateAvailable,
        mode: runtime.mode,
        canOneClick: runtime.canOneClick,
        updateCommand: runtime.updateCommand,
        inDocker: runtime.inDocker,
        isGitRepo: runtime.isGitRepo,
        hasWebhook: runtime.hasWebhook,
      },
      frontend: {
        serverVersion: runtime.currentVersion,
        bootId,
        updateAvailable: frontendUpdateAvailable,
      },
      mobile,
      release: rel,
      anyUpdate: Boolean(serverUpdateAvailable || frontendUpdateAvailable || mobile?.updateAvailable),
    };
  }

  async function applyUpdate() {
    if (updating) {
      const err = new Error('An update is already in progress.');
      err.status = 409;
      throw err;
    }
    if (!runtime.canOneClick) {
      const err = new Error(
        runtime.inDocker
          ? 'Automatic container updates require WEALTH_LENS_UPDATE_WEBHOOK_URL (e.g. Watchtower or Portainer), or run the Docker Compose command on the host.'
          : '1-click server self-update is not available in this installation mode.',
      );
      err.status = 400;
      throw err;
    }

    updating = true;
    try {
      if (runtime.mode === 'webhook') {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15_000);
        let res;
        try {
          res = await fetchFn(runtime.webhookUrl, {
            method: runtime.webhookMethod,
            signal: ctrl.signal,
            headers: {
              ...(runtime.webhookToken ? { Authorization: `Bearer ${runtime.webhookToken}` } : {}),
              'User-Agent': `Wealth-Lens/${runtime.currentVersion}`,
            },
          });
        } finally {
          clearTimeout(timer);
        }
        if (!res.ok) {
          const err = new Error(`Update webhook returned HTTP ${res.status}.`);
          err.status = 502;
          throw err;
        }
        lastApply = { ok: true, mode: 'webhook', at: new Date().toISOString() };
        return {
          ok: true,
          mode: 'webhook',
          restarting: true,
          bootId,
          message: 'Update webhook triggered. Waiting for container restart…',
        };
      }

      // Bare-metal git self-update (strictly fixed commands, no shell interpolation).
      const run = (cmd, args) => execFileFn(cmd, args, { cwd: runtime.repoDir, timeout: 120_000 });
      const { stdout: porcelain } = await run('git', ['status', '--porcelain']);
      if (String(porcelain || '').trim()) {
        const err = new Error('Local uncommitted changes detected in repository. Commit or stash them before running 1-click update.');
        err.status = 409;
        throw err;
      }

      const { stdout: beforeSha } = await run('git', ['rev-parse', '--short', 'HEAD']);
      const lockPath = path.join(runtime.repoDir, 'package-lock.json');
      const lockBefore = hashFile(lockPath);

      await run('git', ['fetch', '--tags', '--prune', 'origin']);
      await run('git', ['pull', '--ff-only']);

      const { stdout: afterSha } = await run('git', ['rev-parse', '--short', 'HEAD']);
      const lockAfter = hashFile(lockPath);
      const depsUpdated = Boolean(lockAfter && lockAfter !== lockBefore);
      if (depsUpdated) {
        await run('npm', ['ci', '--omit=dev']);
      }

      const nextVersion = readPackageVersion(runtime.repoDir);
      const changed = String(beforeSha).trim() !== String(afterSha).trim();
      lastApply = {
        ok: true,
        mode: 'git',
        at: new Date().toISOString(),
        fromCommit: String(beforeSha).trim(),
        toCommit: String(afterSha).trim(),
        depsUpdated,
        nextVersion,
      };
      // Exit code 75 (EX_TEMPFAIL) restarts under both systemd Restart=on-failure and Restart=always.
      if (changed) onExit(75);
      return {
        ok: true,
        mode: 'git',
        changed,
        restarting: changed,
        bootId,
        fromCommit: String(beforeSha).trim(),
        toCommit: String(afterSha).trim(),
        depsUpdated,
        nextVersion,
        message: changed
          ? `Updated to v${nextVersion} (${String(afterSha).trim()}). Restarting server…`
          : 'Already on the latest commit.',
      };
    } finally {
      updating = false;
    }
  }

  /** Daily scheduled check + optional Web Push notification (once per new version). */
  async function checkAndNotify({ push = null, now = new Date() } = {}) {
    const res = await check({ force: true, now });
    const rel = res.release;
    if (!rel || !isNewerVersion(rel.version, runtime.currentVersion)) {
      return { notified: false, latestVersion: rel?.version || null };
    }
    const lastNotified = getMeta('last_notified_version');
    if (lastNotified === rel.version) {
      return { notified: false, latestVersion: rel.version, alreadyNotified: true };
    }
    let delivered = false;
    const defId = store?.defaultPerson?.();
    if (push && defId) {
      delivered = await push.send(defId, {
        title: `Wealth Lens v${rel.version} available`,
        body: `v${runtime.currentVersion} → v${rel.version} · Open Settings › Updates to view the changelog and update.`,
        url: '/?onglet=reglages#updates',
        appUrl: '/app#reglages',
        tag: 'wealth-lens-update',
      }).catch(() => false);
    }
    // Always record watermark once discovered if push delivered (or if no devices subscribed yet, don't retry-spam on same version once sent).
    if (delivered) setMeta('last_notified_version', rel.version);
    return { notified: delivered, latestVersion: rel.version };
  }

  return {
    bootId,
    runtime,
    check,
    status,
    applyUpdate,
    checkAndNotify,
  };
}
