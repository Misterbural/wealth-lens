import assert from 'node:assert/strict';
import { test } from 'node:test';

const { parseFundReport } = await import('../src/fund-report-pdf.js');
const { buildReport, candidateUrls, dateFromUrl, findNewReports, loadCompanies, monthsToCheck, reportDates } = await import('../src/fund-update.js');
const { mockFetch } = await import('./helpers.js');
const { buildSyntheticFundReportPdf } = await import('./helpers/synthetic-datasets.js');

const SITE = 'https://www.independance-am.com';
const SMALL = 'reporting-europe-small-x-eur-c2-fr';
const MID = 'reporting-europe-mid-i-eur-c3-fr';

const SYNTH_MID_LIST = [
  'Publicis', 'Caf', 'Capgemini', 'Elis', 'Nexans', 'Metlen Energy & Metals Plc',
  'Buzzi', 'Danieli', 'Krones', 'Technip Energies', 'Vicat', 'Ksb Se & Co',
];
const SYNTH_MID_PDF = buildSyntheticFundReportPdf({
  investedPct: 98.45,
  listed: SYNTH_MID_LIST,
  top: [
    { name: 'Caf', weight: 4.5 },
    { name: 'Publicis', weight: 3.9 },
    { name: 'Capgemini', weight: 3.6 },
    { name: 'Elis', weight: 3.2 },
    { name: 'Nexans', weight: 3.0 },
    // nom écrit sur deux lignes dans le tableau
    { name: 'Metlen Energy & Metals Plc', lines: ['Metlen Energy &', 'Metals Plc'], weight: 2.8 },
    { name: 'Buzzi', weight: 2.6 },
    { name: 'Danieli', weight: 2.4 },
    { name: 'Krones', weight: 2.2 },
    { name: 'Vicat', weight: 2.0 },
  ],
  countries: [
    ['France', 27.1],
    ['Espagne', 14.1],
    ['Pays-Bas', 9.1],
    ['Italie', 8.1],
    ['Royaume-Uni', 7.9],
    ["Reste de l'Europe", 33.7],
  ],
});

const SYNTH_SMALL_LIST = [
  'Alten', 'Aubay', 'Befesa', 'Cairn Homes', 'Campine', 'Cenergy Holdings',
  'Clinica Baviera', 'Derichebourg', 'Fountaine Pajot', 'Hanza', 'Heijmans', 'Scanfil',
];
const SYNTH_SMALL_PDF = buildSyntheticFundReportPdf({
  investedPct: 99.12,
  announcedCount: SYNTH_SMALL_LIST.length + 1, // 1 case vide dans la colonne (trou d'espacement)
  holeAfterIndex: 3,
  listed: SYNTH_SMALL_LIST,
  top: [
    { name: 'Alten', weight: 4.8 },
    { name: 'Aubay', weight: 4.1 },
    { name: 'Befesa', weight: 3.4 },
    { name: 'Cairn Homes', weight: 3.3 },
    { name: 'Campine', weight: 3.3 },
    { name: 'Cenergy Holdings', weight: 3 },
    { name: 'Clinica Baviera', weight: 2.5 },
    { name: 'Derichebourg', weight: 2.5 },
    { name: 'Fountaine Pajot', weight: 2.5 },
    { name: 'Hanza', weight: 2.5 },
  ],
  countries: [
    ['France', 20.8],
    ['Espagne', 12.8],
    ['Italie', 9.7],
    ['Grèce', 9],
    ['Allemagne', 7.9],
    ["Reste de l'Europe", 39.8],
  ],
});

test('rapport PDF synthétique Europe Mid : taux, 10 premières lignes (nom sur 2 lignes), liste complète, pays', async () => {
  const r = await parseFundReport(SYNTH_MID_PDF);
  assert.equal(r.investedPct, 98.45);
  assert.equal(r.count, 12);
  assert.equal(r.unnamed, 0);
  assert.equal(r.names.length, 12);
  assert.equal(r.top.length, 10);
  assert.deepEqual(r.top[0], { name: 'Caf', weight: 4.5 });
  assert.deepEqual(r.top[5], { name: 'Metlen Energy & Metals Plc', weight: 2.8 });
  assert.deepEqual(r.countries, { France: 27.1, Espagne: 14.1, 'Pays-Bas': 9.1, Italie: 8.1, 'Royaume-Uni': 7.9, rest: 33.7 });
  assert.equal(r.names[0], 'Publicis');
  assert.equal(r.names.at(-1), 'Ksb Se & Co');
});

test('rapport PDF synthétique Europe Small (avec case vide récupérée par espacement)', async () => {
  const r = await parseFundReport(SYNTH_SMALL_PDF);
  assert.equal(r.investedPct, 99.12);
  assert.equal(r.names.length, 12);
  assert.equal(r.unnamed, 1);
  assert.deepEqual(r.top.map((t) => t.weight), [4.8, 4.1, 3.4, 3.3, 3.3, 3, 2.5, 2.5, 2.5, 2.5]);
  assert.deepEqual(r.countries, { France: 20.8, Espagne: 12.8, Italie: 9.7, 'Grèce': 9, Allemagne: 7.9, rest: 39.8 });
});

test('toutes les sociétés des rapports synthétiques sont connues (pays et secteur)', async () => {
  const companies = loadCompanies();
  for (const pdf of [SYNTH_MID_PDF, SYNTH_SMALL_PDF]) {
    const parsed = await parseFundReport(pdf);
    const { report, review } = buildReport(parsed, { label: 'x', asOf: '2026-09-30', url: 'u', companies, snapshot: null });
    assert.deepEqual(review, []);
    assert.ok(report.holdings.every((h) => h.country && h.sector));
    assert.equal(report.holdings.filter((h) => h.weight != null).length, 10);
  }
});

test('société inconnue : référence européenne uniquement, sinon à vérifier', () => {
  const parsed = { investedPct: 99, count: 3, top: [{ name: 'Caf', weight: 5 }], names: ['Caf', 'Titanic Corp', 'Nouvelle Societe'], countries: null };
  const snapshot = { rows: [
    { name: 'TITANIC CORP', country: 'India', sector: 'Industrials' },
    { name: 'NOUVELLE SOCIETE SA', country: 'France', sector: 'Materials' },
  ] };
  const { report, review } = buildReport(parsed, { label: 'x', asOf: '2026-10-30', url: 'u', companies: loadCompanies(), snapshot });
  assert.equal(report.holdings[0].name, 'Construcciones y Auxiliar de Ferrocarriles (CAF)');
  assert.deepEqual(review.map((r) => [r.name, r.country]), [['Titanic Corp', null], ['Nouvelle Societe', 'France']]);
  assert.equal(report.countries, undefined);
});

test('dates et adresses possibles des rapports', () => {
  assert.deepEqual(reportDates(2026, 4).map((d) => d.toISOString().slice(0, 10)), ['2026-05-29', '2026-05-28', '2026-05-27', '2026-05-31']);
  const urls = candidateUrls(SITE, SMALL, 2026, 1);
  assert.equal(urls[0], `${SITE}/wp-content/uploads/2026/03/260227-${SMALL}.pdf`);
  assert.ok(urls.includes(`${SITE}/wp-content/uploads/2026/03/260227-${SMALL}-4.pdf`));
  assert.equal(dateFromUrl(`${SITE}/wp-content/uploads/2026/08/260731-${MID}-4.pdf`, MID), '2026-07-31');
  assert.equal(dateFromUrl(`${SITE}/wp-content/uploads/2026/08/260731-${SMALL}.pdf`, MID), null);
  // Dernier rapport du 30/09 : rien à chercher en octobre, novembre à partir du 1er.
  assert.deepEqual(monthsToCheck('2026-09-30', new Date('2026-10-31T06:00:00Z')), []);
  assert.deepEqual(monthsToCheck('2026-09-30', new Date('2026-11-01T06:00:00Z')), [{ year: 2026, month: 9 }]);
  // Rapport daté d'avant la fin du mois (29/05) : mai est bien considéré comme couvert.
  assert.deepEqual(monthsToCheck('2026-05-29', new Date('2026-06-15T06:00:00Z')), []);
});

test('nouveaux rapports : index WordPress', async (t) => {
  mockFetch(t, {
    'wp-json/wp/v2/media': () => ({
      type: 'application/json',
      body: JSON.stringify([
        { source_url: `${SITE}/wp-content/uploads/2026/11/261030-${MID}-1.pdf` },
        { source_url: `${SITE}/wp-content/uploads/2026/10/260930-${MID}.pdf` },
        { source_url: `${SITE}/wp-content/uploads/2026/10/autre-fichier.pdf` },
      ]),
    }),
  });
  const found = await findNewReports({ site: SITE, slug: MID }, '2026-09-30', { today: new Date('2026-11-03T06:00:00Z') });
  assert.deepEqual(found, [{ asOf: '2026-10-30', url: `${SITE}/wp-content/uploads/2026/11/261030-${MID}-1.pdf` }]);
});

test('nouveaux rapports : adresses devinées quand l’index ne répond pas', async (t) => {
  const target = `${SITE}/wp-content/uploads/2026/11/261030-${SMALL}-2.pdf`;
  const calls = mockFetch(t, { [target]: () => ({ type: 'application/pdf', body: '%PDF' }) });
  const found = await findNewReports({ site: SITE, slug: SMALL }, '2026-09-30', { today: new Date('2026-11-03T06:00:00Z') });
  assert.deepEqual(found, [{ asOf: '2026-10-30', url: target }]);
  assert.ok(calls.length < 20, `${calls.length} requêtes`);
});

test('aucune requête quand le rapport du mois précédent est déjà enregistré', async (t) => {
  const calls = mockFetch(t, {});
  assert.deepEqual(await findNewReports({ site: SITE, slug: SMALL }, '2026-09-30', { today: new Date('2026-10-20T06:00:00Z') }), []);
  assert.equal(calls.length, 0);
});
