import './people.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bankReturn, createAppServer } from '../src/server.js';
import { buildCurve, monthEnd, monthIndex, status } from '../src/patrimoine-model.js';
import { createRouteController, evolutionReadoutItems, formatRouteHash, niceEvolutionYMax, parseRouteHash, safeLinearGradient } from '../public/mobile-route.js';

test('appli mobile : page, scripts, manifeste et lien de domaine Android', async () => {
  process.env.ANDROID_PACKAGE = 'fr.exemple.patrimoine';
  process.env.ANDROID_CERT_SHA256 = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/app`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /mobile\.js/);
    for (const f of ['/mobile.js', '/mobile.css', '/mobile-core.js', '/mobile-route.js', '/mobile-portefeuille.js', '/mobile-perf.js', '/mobile-avenir.js', '/mobile-target-plan.js', '/target-plan-ui.js', '/patrimoine-target-plan.js', '/mobile-conseils.js', '/mobile-reglages.js', '/mobile-lens.js', '/lens-donut.js', '/logos/societes/alphabet.png', '/fonts/inter.woff2', '/company-logos.js', '/company-logo-index.js', '/countries.js', '/flags/fr.svg', '/brand-logos.js', '/merchant-logos.js', '/subscription-calendar.js', '/patrimoine-todos.js', '/logos/marques/zwift.png', '/logos/pictos/terre.png', '/logos/etablissements/saxo.png', '/logos/earth.png', '/logos/co-micron.png']) assert.equal((await fetch(base + f)).status, 200, f);
    const manifest = await (await fetch(`${base}/app.webmanifest`)).json();
    assert.equal(manifest.start_url, '/app');
    const links = await (await fetch(`${base}/.well-known/assetlinks.json`)).json();
    assert.equal(links[0].target.package_name, 'fr.exemple.patrimoine');
    assert.match(links[0].target.sha256_cert_fingerprints[0], /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    // Sans configuration, aucun lien de domaine n'est déclaré.
    delete process.env.ANDROID_PACKAGE;
    assert.deepEqual(await (await fetch(`${base}/.well-known/assetlinks.json`)).json(), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('retour de la banque : dans l’appli si l’accord a été demandé depuis l’appli', async () => {
  const url = new URL('http://x/patrimoine/banque/retour?code=c&state=s');
  const ok = async () => ({ callback: async () => ({ person: 'alice', renewed: false }) });
  const ko = async () => ({ callback: async () => { throw new Error('Accord refusé'); } });
  assert.equal(await bankReturn(url, ok, true, 'alice'), '/app?banque=ok#reglages');
  assert.equal(await bankReturn(url, ok, false), '/?p=alice&onglet=reglages&banque=ok#banque');
  // Accord donné depuis le patrimoine de Bob dans l'appli : retour sur ce patrimoine.
  const bob = async () => ({ callback: async () => ({ person: 'bob', renewed: true }) });
  assert.equal(await bankReturn(url, bob, true, 'alice'), '/app?p=bob&banque=renouvele#reglages');
  assert.match(await bankReturn(url, ko, true), /^\/app\?banque_erreur=Accord%20refus%C3%A9#reglages$/);
});

test('navigation mobile : parsing #<tab>/<subtab>, alias et rétro-compatibilité #performance', () => {
  assert.deepEqual(parseRouteHash('#budget/ops'), { tab: 'budget', sub: 'ops', explicitSub: true });
  assert.deepEqual(parseRouteHash('#budget/abos'), { tab: 'budget', sub: 'abos', explicitSub: true });
  assert.deepEqual(parseRouteHash('#portefeuille/perf'), { tab: 'portefeuille', sub: 'perf', explicitSub: true });
  assert.deepEqual(parseRouteHash('#allocation/composition'), { tab: 'allocation', sub: 'lens', explicitSub: true });
  assert.deepEqual(parseRouteHash('#allocation/lens'), { tab: 'allocation', sub: 'lens', explicitSub: true });
  assert.deepEqual(parseRouteHash('#avenir/backtest'), { tab: 'avenir', sub: 'backtest', explicitSub: true });
  // Rétro-compatibilité : #performance et hashes sans sous-onglet.
  assert.deepEqual(parseRouteHash('#performance'), { tab: 'portefeuille', sub: 'perf', explicitSub: true });
  assert.deepEqual(parseRouteHash('#budget'), { tab: 'budget', sub: null, explicitSub: false });
  assert.deepEqual(parseRouteHash('#budget/inconnu'), { tab: 'budget', sub: null, explicitSub: false });
  assert.deepEqual(parseRouteHash('#inconnu'), { tab: 'synthese', sub: null, explicitSub: false });
  assert.deepEqual(parseRouteHash(''), { tab: 'synthese', sub: null, explicitSub: false });

  assert.equal(formatRouteHash('budget', 'abos'), '#budget/abos');
  assert.equal(formatRouteHash('allocation', 'lens'), '#allocation/composition');
  assert.equal(formatRouteHash('synthese', null), '#synthese');
  assert.equal(formatRouteHash('reglages'), '#reglages');
});

test('navigation mobile : Précédent dépile Budget › Abos → Opérations → Synthèse → Portefeuille sans doublon', () => {
  const stack = [{ hash: '#portefeuille', state: null }];
  let idx = 0;
  let tab = 'portefeuille';
  const subs = { allocation: 'pocket', portefeuille: 'positions', budget: 'synthese', avenir: 'objectifs' };
  let sheet = false;
  let renders = 0;

  const router = createRouteController({
    getHash: () => stack[idx].hash,
    getHistoryState: () => stack[idx].state,
    pushState: (st, _t, url) => {
      stack.splice(idx + 1);
      stack.push({ hash: url, state: st });
      idx = stack.length - 1;
    },
    replaceState: (st, _t, url) => {
      stack[idx] = { hash: url, state: st };
    },
    isSheetOpen: () => sheet,
    closeSheet: () => { sheet = false; },
    getTab: () => tab,
    setTab: (t) => { tab = t; },
    getSub: (t) => subs[t] || null,
    setSub: (t, s) => { subs[t] = s; },
    render: () => { renders++; },
  });

  const back = () => {
    assert.ok(idx > 0, 'impossible de reculer davantage');
    idx--;
    router.onPopState();
  };

  router.applyHash();
  assert.equal(tab, 'portefeuille');
  assert.equal(subs.portefeuille, 'positions');

  // Aller sur Budget, puis Opérations, puis Abos.
  router.goTab('budget');
  assert.equal(stack[idx].hash, '#budget/synthese');
  assert.equal(stack[0].hash, '#portefeuille/positions', 'l’entrée quittée est normalisée avec son sous-onglet');

  router.goSub('ops');
  assert.equal(stack[idx].hash, '#budget/ops');

  // Cliquer à nouveau sur le sous-onglet actif ou l'onglet actif ne crée pas de doublon.
  const lenBefore = stack.length;
  router.goSub('ops');
  router.goTab('budget');
  assert.equal(stack.length, lenBefore);

  router.goSub('abos');
  assert.equal(stack[idx].hash, '#budget/abos');

  // Ouverture d'une bottom-sheet sur Abos : Précédent ferme d'abord la sheet sans changer d'écran.
  sheet = true;
  stack.push({ hash: stack[idx].hash, state: { sheet: true } });
  idx++;
  back();
  assert.equal(sheet, false);
  assert.equal(tab, 'budget');
  assert.equal(subs.budget, 'abos');

  // Puis Précédent dépile : Abos → Opérations → Synthèse → Portefeuille.
  back();
  assert.equal(tab, 'budget');
  assert.equal(subs.budget, 'ops');

  back();
  assert.equal(tab, 'budget');
  assert.equal(subs.budget, 'synthese');

  back();
  assert.equal(tab, 'portefeuille');
  assert.equal(subs.portefeuille, 'positions');

  // Rétro-compatibilité #performance via hashchange.
  stack.push({ hash: '#performance', state: null });
  idx = stack.length - 1;
  router.onHashChange();
  assert.equal(tab, 'portefeuille');
  assert.equal(subs.portefeuille, 'perf');
  assert.ok(renders > 0);
});

test('safeLinearGradient protège createLinearGradient contre chartArea absent ou non fini (NaN / undefined)', () => {
  let called = 0;
  const makeChart = (chartArea) => ({
    chartArea,
    ctx: {
      createLinearGradient: (x0, y0, x1, y1) => {
        if (![x0, y0, x1, y1].every(Number.isFinite)) throw new TypeError('The provided double value is non-finite.');
        called++;
        const stops = [];
        return { stops, addColorStop: (o, c) => stops.push([o, c]) };
      },
    },
  });

  // Coordonnées absentes ou non finies : fallback sans lever TypeError.
  assert.equal(safeLinearGradient(makeChart(undefined), (a) => [a.left, 0, a.right, 0], [[0, '#000']], '#abc'), '#abc');
  assert.equal(safeLinearGradient(makeChart({ left: NaN, right: NaN, top: NaN, bottom: NaN }), (a) => [a.left, 0, a.right, 0], [[0, '#000']], '#abc'), '#abc');
  assert.equal(safeLinearGradient(makeChart({ left: undefined, right: 300, top: 0, bottom: 150 }), (a) => [a.left, 0, a.right, 0], [[0, '#000']], '#abc'), '#abc');
  assert.equal(safeLinearGradient(makeChart({ left: 0, right: 300, top: 0, bottom: Infinity }), (a) => [0, a.top, 0, a.bottom], [[0, '#000']], '#def'), '#def');
  assert.equal(called, 0);

  // Coordonnées finies : crée le dégradé avec les stops demandés.
  const grad = safeLinearGradient(makeChart({ left: 10, right: 310, top: 20, bottom: 180 }), (a) => [a.left, 0, a.right, 0], [[0, '#6584f5'], [1, '#f1c086']], '#abc');
  assert.equal(called, 1);
  assert.deepEqual(grad.stops, [[0, '#6584f5'], [1, '#f1c086']]);
});

test('Synthèse mode Objectif : la légende inclut la courbe Projection avec la même valeur finale que le KPI', () => {
  const settings = {
    projection: { startMonth: '2025-01', startCapital: 100000, contributions: [{ until: null, monthly: 1000 }], extraYearly: 0, returns: { Actions: 7 }, goalMonth: '2038-12', goalLabel: 'Objectif' },
  };
  const targets = [{ kind: 'class', name: 'Actions', pct: 100 }];
  const history = [{ month: '2026-10', total: 210000 }];
  const c = buildCurve(settings, targets, history, '2038-12');
  const st = status(c, '2038-12');

  const lastReal = Date.parse('2026-11-24');
  const lastRealMonth = '2026-11';
  const monthTs = (m) => Date.parse(monthEnd(m));
  const projection = c.rows.filter((r) => r.projection !== null && monthIndex(r.month) >= monthIndex(lastRealMonth)).map((r) => ({ x: monthTs(r.month), y: r.projection }));
  // Identité exacte entre le dernier point tracé de Projection et st.goalProjection.
  assert.equal(projection.at(-1).y, st.goalProjection);

  const series = [
    { label: 'Réel', data: [{ x: Date.parse('2026-10-31'), y: 210000 }, { x: lastReal, y: 200000 }], swatch: '#6584f5' },
    { label: 'Attendue', data: c.rows.map((r) => ({ x: monthTs(r.month), y: r.theoretical })), borderColor: '#888', dash: true },
    { label: 'Projection', data: projection, borderColor: '#22c55e', dash: true },
  ];
  const valueAt = (pts, x) => {
    const DAY = 86_400_000;
    if (!pts.length || x < pts[0].x - DAY || x > pts.at(-1).x + DAY) return null;
    const hit = pts.find((p) => p.x >= x) || pts.at(-1);
    return hit.y;
  };
  const compact = (v) => `${(v / 1e6).toFixed(2)} M€`;

  // Au repos (hx === null) en mode Objectif, Projection est présente dans la légende malgré projection[0].x > lastReal.
  const out = evolutionReadoutItems({ series, x: lastReal, hx: null, range: 'goal', goalLabel: 'déc. 2038', valueAt, compact });
  const projItem = out.items.find((it) => it.label.startsWith('Projection'));
  assert.ok(projItem, 'la courbe verte Projection doit apparaître dans la légende en mode Objectif');
  assert.equal(projItem.value, compact(st.goalProjection));
  assert.equal(projItem.dash, true);
  assert.equal(out.todayDiff, null);
});

test('Synthèse : niceEvolutionYMax arrondit les graduations hautes et todayDiff calcule l’écart jusqu’à aujourd’hui', () => {
  assert.equal(niceEvolutionYMax(1_165_000, true), 1_200_000);
  assert.equal(niceEvolutionYMax(1_160_000, true), 1_200_000);
  assert.equal(niceEvolutionYMax(287_000, false), 300_000);
  assert.equal(niceEvolutionYMax(75_000, true), 80_000);

  const past = Date.parse('2026-10-31');
  const lastReal = Date.parse('2026-11-24');
  const series = [
    { label: 'Réel', data: [{ x: past, y: 210000 }, { x: lastReal, y: 200000 }], swatch: '#6584f5' },
  ];
  const valueAt = (pts, x) => pts.find((p) => p.x === x)?.y ?? null;
  const compact = (v) => `${Math.round(v / 1000)} k€`;

  const dragPast = evolutionReadoutItems({ series, x: past, hx: past, range: 'all', goalLabel: '', valueAt, compact, lastReal, lastRealVal: 200000 });
  assert.ok(dragPast.todayDiff);
  assert.equal(dragPast.todayDiff.delta, 200000 - 210000);
  assert.ok(Math.abs(dragPast.todayDiff.pct - ((200000 - 210000) / 210000) * 100) < 1e-9);

  const dragToday = evolutionReadoutItems({ series, x: lastReal, hx: lastReal, range: 'all', goalLabel: '', valueAt, compact, lastReal, lastRealVal: 200000 });
  assert.equal(dragToday.todayDiff, null);
});
