import assert from 'node:assert/strict';
import test from 'node:test';

import { openStore } from '../src/patrimoine-store.js';
import { createAppServer } from '../src/server.js';
import { runPeriodicJobs } from '../src/patrimoine-sync.js';
import {
  compareSemver, detectRuntime, isNewerVersion, isSafeWebhookUrl, openUpdates, parseNativeAppUa, parseSemver,
} from '../src/updates.js';

const MOCK_RELEASE = {
  tag_name: 'v1.2.0',
  name: 'Wealth Lens v1.2.0',
  html_url: 'https://github.com/Misterbural/wealth-lens/releases/tag/v1.2.0',
  published_at: '2026-12-01T10:00:00Z',
  body: '## Highlights\n- Built-in 1-click updates\n- Faster backtest engine\n',
  assets: [
    { name: 'wealth-lens-android.apk', browser_download_url: 'https://github.com/Misterbural/wealth-lens/releases/download/v1.2.0/wealth-lens-android.apk' },
    { name: 'wealth-lens-ios-experimental-unsigned.ipa', browser_download_url: 'https://github.com/Misterbural/wealth-lens/releases/download/v1.2.0/wealth-lens-ios-experimental-unsigned.ipa' },
  ],
};

function okJson(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test('semver parsing, comparison, native app User-Agent detection, and webhook URL validation', () => {
  assert.equal(parseSemver('v1.2.3').normalized, '1.2.3');
  assert.equal(parseSemver('1.0').normalized, '1.0.0');
  assert.equal(parseSemver('not-a-version'), null);

  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(compareSemver('1.2.0', '1.2.0'), 0);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  assert.equal(isNewerVersion('1.1.0', '1.0.0'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(isNewerVersion('1.1.0-beta.1', '1.0.0'), false, 'stable installs ignore prereleases');
  assert.equal(isNewerVersion('1.1.0', '1.1.0-beta.1'), true);

  assert.deepEqual(parseNativeAppUa('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 WealthLensApp/1.0.0'), { platform: 'android', version: '1.0.0' });
  assert.deepEqual(parseNativeAppUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 WealthLensApp/1.0.0'), { platform: 'ios', version: '1.0.0' });
  assert.equal(parseNativeAppUa('Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0'), null);

  assert.equal(isSafeWebhookUrl('http://watchtower:8080/v1/update'), true);
  assert.equal(isSafeWebhookUrl('https://portainer.example.com/api/webhooks/abc'), true);
  assert.equal(isSafeWebhookUrl('file:///etc/passwd'), false);
  assert.equal(isSafeWebhookUrl('javascript:alert(1)'), false);
});

test('detectRuntime selects webhook, git, docker-manual, or manual update mode accurately', () => {
  const wh = detectRuntime({
    inDocker: true,
    isGitRepo: false,
    env: { WEALTH_LENS_UPDATE_WEBHOOK_URL: 'http://watchtower:8080/v1/update', WEALTH_LENS_UPDATE_WEBHOOK_TOKEN: 'sec' },
  });
  assert.equal(wh.mode, 'webhook');
  assert.equal(wh.canOneClick, true);

  const git = detectRuntime({ inDocker: false, isGitRepo: true, env: {} });
  assert.equal(git.mode, 'git');
  assert.equal(git.canOneClick, true);

  const dockerManual = detectRuntime({ inDocker: true, isGitRepo: false, env: {} });
  assert.equal(dockerManual.mode, 'docker-manual');
  assert.equal(dockerManual.canOneClick, false);
  assert.match(dockerManual.updateCommand, /docker compose pull/);

  const gitDisabled = detectRuntime({ inDocker: false, isGitRepo: true, env: { WEALTH_LENS_SELF_UPDATE: 'false' } });
  assert.equal(gitDisabled.mode, 'manual');
  assert.equal(gitDisabled.canOneClick, false);
});

test('openUpdates caches GitHub releases, handles 404, detects server/frontend/mobile updates, and executes webhook & git 1-click updates', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'alex', name: 'Alex' }] });
  try {
    // 1. 404 (no GitHub Releases published yet) -> clean empty state without error.
    let ghCalls = 0;
    const upEmpty = openUpdates(store, {
      currentVersion: '1.0.0',
      inDocker: true,
      isGitRepo: false,
      env: {},
      fetchFn: async () => { ghCalls++; return okJson({ message: 'Not Found' }, 404); },
    });
    const stEmpty = await upEmpty.status();
    assert.equal(stEmpty.error, null);
    assert.equal(stEmpty.release, null);
    assert.equal(stEmpty.anyUpdate, false);
    assert.equal(ghCalls, 1);

    // 2. Newer release v1.2.0 with caching, Android APK & frontend bootId detection, and Watchtower webhook 1-click apply.
    let releaseFetches = 0;
    let webhookHit = null;
    const upWh = openUpdates(store, {
      currentVersion: '1.0.0',
      bootId: 'boot-v2',
      inDocker: true,
      isGitRepo: false,
      env: {
        WEALTH_LENS_UPDATE_WEBHOOK_URL: 'http://watchtower:8080/v1/update',
        WEALTH_LENS_UPDATE_WEBHOOK_TOKEN: 'watch-secret-123',
      },
      fetchFn: async (url, opts) => {
        if (String(url).includes('api.github.com')) {
          releaseFetches++;
          return okJson(MOCK_RELEASE);
        }
        webhookHit = { url, method: opts.method, auth: opts.headers?.Authorization };
        return okJson({ ok: true }, 200);
      },
    });

    const st1 = await upWh.status({
      force: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14) WealthLensApp/1.0.0',
      clientBootId: 'boot-v1',
    });
    assert.equal(releaseFetches, 1);
    assert.equal(st1.server.updateAvailable, true);
    assert.equal(st1.server.latestVersion, '1.2.0');
    assert.equal(st1.server.canOneClick, true);
    assert.equal(st1.frontend.updateAvailable, true);
    assert.equal(st1.mobile.platform, 'android');
    assert.equal(st1.mobile.updateAvailable, true);
    assert.match(st1.mobile.downloadUrl, /wealth-lens-android\.apk$/);

    // Second status call within TTL uses cache (no extra GitHub request).
    await upWh.status();
    assert.equal(releaseFetches, 1);

    // 1-click Docker webhook update calls Watchtower with Bearer token.
    const appliedWh = await upWh.applyUpdate();
    assert.equal(appliedWh.ok, true);
    assert.equal(appliedWh.mode, 'webhook');
    assert.equal(appliedWh.restarting, true);
    assert.deepEqual(webhookHit, {
      url: 'http://watchtower:8080/v1/update',
      method: 'POST',
      auth: 'Bearer watch-secret-123',
    });

    // 3. Bare-metal git 1-click update: blocks dirty working tree (409), succeeds when clean & exits with code 75.
    let dirty = true;
    let revCount = 0;
    const cmds = [];
    let exitCode = null;
    const upGit = openUpdates(store, {
      currentVersion: '1.0.0',
      inDocker: false,
      isGitRepo: true,
      env: {},
      fetchFn: async () => okJson(MOCK_RELEASE),
      execFileFn: async (cmd, args) => {
        cmds.push(`${cmd} ${args.join(' ')}`);
        if (args[0] === 'status') return { stdout: dirty ? ' M README.md\n' : '' };
        if (args[0] === 'rev-parse') return { stdout: ++revCount === 1 ? 'aaa1111\n' : 'bbb2222\n' };
        return { stdout: '' };
      },
      onExit: (code) => { exitCode = code; },
    });

    await assert.rejects(() => upGit.applyUpdate(), (e) => e.status === 409);

    dirty = false;
    const appliedGit = await upGit.applyUpdate();
    assert.equal(appliedGit.ok, true);
    assert.equal(appliedGit.mode, 'git');
    assert.equal(appliedGit.changed, true);
    assert.equal(appliedGit.restarting, true);
    assert.equal(exitCode, 75);
    assert.ok(cmds.includes('git fetch --tags --prune origin'));
    assert.ok(cmds.includes('git pull --ff-only'));

    // 4. Docker manual mode rejects applyUpdate with 400.
    const upManual = openUpdates(store, {
      currentVersion: '1.0.0',
      inDocker: true,
      isGitRepo: false,
      env: {},
      fetchFn: async () => okJson(MOCK_RELEASE),
    });
    await assert.rejects(() => upManual.applyUpdate(), (e) => e.status === 400);
  } finally {
    store.close();
  }
});

test('Daily scheduler runPeriodicJobs sends Web Push notification once per new Wealth Lens release', async () => {
  const store = await openStore(':memory:', { people: [{ id: 'alex', name: 'Alex' }] });
  try {
    const sent = [];
    const mockPush = {
      async send(personId, payload) {
        sent.push({ personId, payload });
        return true;
      },
    };
    let latestTag = 'v1.2.0';
    const up = openUpdates(store, {
      currentVersion: '1.0.0',
      inDocker: true,
      isGitRepo: false,
      env: {},
      fetchFn: async () => okJson({ ...MOCK_RELEASE, tag_name: latestTag }),
    });

    const schedState = { rebalanceDate: null, backtestWeek: null, activeFundsDate: null, updateCheckDate: null };
    // 08:00 CET (before 09:00) -> does not run yet.
    await runPeriodicJobs(store, { now: new Date('2026-12-01T07:00:00Z'), getUpdates: async () => up, getPush: async () => mockPush, state: schedState });
    assert.equal(sent.length, 0);

    // 09:30 CET -> discovers v1.2.0 and pushes notification once.
    const done1 = await runPeriodicJobs(store, { now: new Date('2026-12-01T08:30:00Z'), getUpdates: async () => up, getPush: async () => mockPush, state: schedState });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].personId, 'alex');
    assert.match(sent[0].payload.title, /v1\.2\.0/);
    assert.equal(sent[0].payload.url, '/?onglet=reglages#updates');
    assert.equal(sent[0].payload.appUrl, '/app#reglages');
    assert.ok(done1.some((d) => /update push sent \(v1\.2\.0\)/.test(d)));

    // Next day, still v1.2.0 -> watermark prevents duplicate push notification.
    await runPeriodicJobs(store, { now: new Date('2026-12-02T08:30:00Z'), getUpdates: async () => up, getPush: async () => mockPush, state: schedState });
    assert.equal(sent.length, 1);

    // Day after, v1.3.0 releases -> pushes notification for v1.3.0!
    latestTag = 'v1.3.0';
    await runPeriodicJobs(store, { now: new Date('2026-12-03T08:30:00Z'), getUpdates: async () => up, getPush: async () => mockPush, state: schedState });
    assert.equal(sent.length, 2);
    assert.match(sent[1].payload.title, /v1\.3\.0/);
  } finally {
    store.close();
  }
});

test('HTTP API: /healthz exposes version & bootId, /api/updates enforces auth and serves status + 1-click apply', async () => {
  let webhookCalls = 0;
  const server = createAppServer({
    patrimoineDb: ':memory:',
    authConfig: { password: 'updates-test-password', passwordHash: null, disabled: false, sessionDays: 30 },
    updatesOptions: {
      currentVersion: '1.0.0',
      bootId: 'test-boot-42',
      inDocker: true,
      isGitRepo: false,
      env: {
        WEALTH_LENS_UPDATE_WEBHOOK_URL: 'http://watchtower:8080/v1/update',
        WEALTH_LENS_UPDATE_WEBHOOK_TOKEN: 'tok',
      },
      fetchFn: async (url) => {
        if (String(url).includes('api.github.com')) return okJson(MOCK_RELEASE);
        webhookCalls++;
        return okJson({ ok: true });
      },
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // /healthz works without auth and reports version + bootId for restart polling.
    const hz = await (await fetch(`${base}/healthz`)).json();
    assert.equal(hz.ok, true);
    assert.equal(hz.version, '1.0.0');
    assert.equal(hz.bootId, 'test-boot-42');

    // /api/updates is protected by built-in password auth.
    assert.equal((await fetch(`${base}/api/updates`)).status, 401);

    // Login and call GET + POST /api/updates.
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'updates-test-password' }),
    });
    const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('wl_session='));

    const st = await (await fetch(`${base}/api/updates`, {
      headers: { Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) WealthLensApp/1.0.0' },
    })).json();
    assert.equal(st.server.updateAvailable, true);
    assert.equal(st.mobile.updateAvailable, true);

    const applyRes = await (await fetch(`${base}/api/updates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ op: 'apply' }),
    })).json();
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.mode, 'webhook');
    assert.equal(webhookCalls, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
