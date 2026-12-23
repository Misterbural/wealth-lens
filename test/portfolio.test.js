import assert from 'node:assert/strict';
import { test } from 'node:test';

import { economicZoneOfCountry, normalizeCountry } from '../src/countries.js';
import { companyKey, fuzzyNamesMatch } from '../src/normalize.js';
import {
  activeShare, amountsFromPercentages, buildReference, compareBy, computeBreakdown, displayName, groupBy, normalizeSector, overlap,
} from '../src/portfolio.js';
import { holdings, parseFixture } from './helpers.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const sumWeights = (rows) => rows.reduce((s, r) => s + r.weight, 0);
const find = (result, re) => result.rows.filter((r) => re.test(r.company));

test('companyKey rapproche les variantes d’une même société', () => {
  const same = [
    ['NVIDIA', 'NVIDIA CORP'],
    ['NVIDIA Corporation', 'Nvidia Corp'],
    ['ALPHABET A', 'ALPHABET INC CLASS C'],
    ['BERKSHIRE HATHAWAY B', 'BERKSHIRE HATHAWAY INC CL B'],
    ['TAIWAN SEMICONDUCTOR MFG', 'Taiwan Semiconductor Manufacturing Co Ltd'],
    ['JPMORGAN CHASE & CO', 'JPMorgan Chase and Co.'],
    ['META PLATFORMS A', 'META PLATFORMS INC CLASS A'],
    ['ELI LILLY & CO', 'LILLY (ELI) & CO'],
    ['AMAZON.COM', 'AMAZON COM INC'],
    ['ASML HOLDING', 'ASML Holding N.V.'],
    ['Apple Inc.', 'APPLE'],
    ['BNP PARIBAS ACT.A', 'BNP PARIBAS SA'],
    ['HERMES INTL', 'HERMES INTERNATIONAL'],
    ["L'OREAL", 'L OREAL SA'],
    ['AIRBUS', 'AIRBUS GROUP'],
    ['ALIBABA GROUP HOLDING', 'ALIBABA GRP HLDG LTD'],
    // Marqueur de cotation MSCI en fin de nom.
    ['NEBIUS GROUP A(NL)', 'Nebius Group NV'],
    ['TENCENT HOLDINGS (CN)', 'TENCENT HOLDINGS LTD'],
  ];
  for (const [a, b] of same) assert.equal(companyKey(a), companyKey(b), `${a} / ${b}`);
  const different = [
    ['APPLE', 'APPLIED MATERIALS'], ['META PLATFORMS', 'METLIFE'], ['VISA A', 'VISTRA'],
    ['AIR LIQUIDE', 'AIRBUS'], ['SAFRAN', 'SANOFI'],
  ];
  for (const [a, b] of different) assert.notEqual(companyKey(a), companyKey(b), `${a} / ${b}`);
});

test('displayName retire la classe d’action', () => {
  assert.equal(displayName('ALPHABET A'), 'Alphabet');
  // Forme juridique retirée aussi : le même nom s'affiche quelle que soit la source.
  assert.equal(displayName('BERKSHIRE HATHAWAY INC CLASS B'), 'Berkshire Hathaway');
  assert.equal(displayName('META PLATFORMS INC CL A'), 'Meta Platforms');
  assert.equal(displayName('NVIDIA'), 'Nvidia');
  assert.equal(displayName('NVIDIA Corporation'), 'Nvidia');
  assert.equal(displayName('AT&T INC'), 'AT&T');
  assert.equal(displayName('MERCK & CO INC'), 'Merck & Co');
  assert.equal(displayName('Merck KGaA'), 'Merck KGaA');
  assert.equal(displayName('Fomento Economico Mexicano S.A.B. de C.V.'), 'Fomento Economico Mexicano');
  assert.equal(displayName('Taiwan Semiconductor Manufacturing Co. Ltd.'), 'Taiwan Semiconductor Manufacturing');
});

test('rapprochement souple : abréviations MSCI / iShares', () => {
  const same = [
    ['AUTOMATIC DATA PROCESS', 'AUTOMATIC DATA PROCESSING INC'],
    ['EXPEDITORS INTL OF WASH', 'EXPEDITORS INTERNATIONAL OF WASHINGTON INC'],
    ['HUNT (J.B.) TRANSPORT', 'J B HUNT TRANSPORT SERVICES INC'],
    ['APPLIED MATERIALS', 'APPLIED MATERIAL INC'],
    ['WEST PHARMACEUTICAL SVCS', 'WEST PHARMACEUTICAL SERVICES INC'],
    // MSCI coupe les noms à 24 caractères.
    ['TAKE-TWO INTERACTIVE SOF', 'Take-Two Interactive Software Inc'],
  ];
  for (const [a, b] of same) assert.ok(fuzzyNamesMatch(a, b), `${a} / ${b}`);
  const different = [
    ['APPLE', 'APPLIED MATERIALS'],
    ['VISA A', 'VISTRA CORP'],
    ['MERCK & CO', 'MERCK KGAA'], // un seul mot en commun : jamais fusionné
    ['GENERAL MOTORS', 'GENERAL MILLS'],
    ['BANK OF AMERICA', 'BANK OF NEW YORK MELLON'],
    ['GENERAL MOTORS', 'GENERAL MOT'], // coupure tolérée seulement pour un nom d'au moins 3 mots
  ];
  for (const [a, b] of different) assert.ok(!fuzzyNamesMatch(a, b), `${a} / ${b}`);
  // Le rapprochement exact distingue aussi Merck & Co de Merck KGaA.
  assert.notEqual(companyKey('MERCK & CO'), companyKey('MERCK KGAA'));
});

test('MSCI (noms abrégés, sans ISIN) + S&P 500 iShares : une ligne par société', async () => {
  const msci = await holdings('msci_752969.json');
  const sp = await holdings('ishares_us_names.csv');
  const result = computeBreakdown(
    [{ key: 'msci', label: 'Quality', amount: 1_000 }, { key: 'sp', label: 'S&P 500', amount: 1_000 }],
    { msci, sp },
  );
  const both = (re) => {
    const rows = find(result, re);
    assert.equal(rows.length, 1, String(re));
    assert.ok(rows[0].byPosition.Quality > 0 && rows[0].byPosition['S&P 500'] > 0, String(re));
    return rows[0];
  };
  for (const re of [/^NVIDIA/i, /^APPLE( INC)?$/i, /LILLY/i, /APPLIED/i, /^VISA/i, /MERCK/i, /AUTOMATIC DATA/i,
    /GRAINGER/i, /ROWE/i, /EXPEDITORS/i, /HUNT/i, /COCA/i]) both(re);
  // Pays fourni par iShares, repris pour la ligne fusionnée.
  assert.equal(find(result, /AUTOMATIC DATA/i)[0].country, 'États-Unis');
  // Sociétés distinctes : jamais fusionnées.
  assert.equal(find(result, /VISTRA/i).length, 1);
  assert.equal(find(result, /VISTRA/i)[0].byPosition.Quality, 0);
  // 15 sociétés MSCI (Alphabet A + C regroupées) + Vistra + General Motors.
  assert.equal(result.rows.length, 17);
});

test('rapprochement souple : garde-fous (même source, ambiguïté, un seul mot)', async () => {
  // Deux lignes d'un même ETF restent deux sociétés, même si leurs noms se ressemblent.
  const same = computeBreakdown([{ key: 'x', label: 'X', amount: 1 }], {
    x: [h('AUTOMATIC DATA PROCESS', 0.5), h('AUTOMATIC DATA PROCESSING SOLUTIONS', 0.5)],
  });
  assert.equal(same.rows.length, 2);
  // Merck & Co (S&P 500) et Merck KGaA (Europe) : sociétés différentes.
  const sp = await holdings('ishares_us_names.csv');
  const eu = await holdings('ishares_eu_merck.csv');
  const result = computeBreakdown([{ key: 'sp', label: 'S&P 500', amount: 1 }, { key: 'eu', label: 'Europe', amount: 1 }], { sp, eu });
  assert.equal(find(result, /MERCK/i).length, 2);
  assert.equal(find(result, /GENERAL M/i).length, 2);
  // Ambiguïté : deux candidats possibles dans l'autre source → pas de fusion.
  const amb = computeBreakdown(
    [{ key: 'a', label: 'A', amount: 1 }, { key: 'b', label: 'B', amount: 1 }],
    { a: [h('ACME DATA PROC', 1)], b: [h('ACME DATA PROCESSING', 0.5), h('ACME DATA PROCUREMENT', 0.5)] },
  );
  assert.equal(amb.rows.length, 3);
});

test('rapprochement souple : le candidat le plus précis l’emporte (Coca-Cola)', () => {
  // MSCI ACWI : Coca-Cola Co et Coca-Cola Europacific ; Nasdaq-100 : seulement Europacific.
  const result = computeBreakdown(
    [{ key: 'acwi', label: 'ACWI', amount: 1 }, { key: 'ndx', label: 'NDX', amount: 1 }],
    {
      acwi: [h('COCA COLA (THE)', 0.9), h('COCA COLA EUROPAC (US)', 0.1)],
      ndx: [h('Coca-Cola Europacific Partners PLC', 1)],
    },
  );
  assert.equal(result.rows.length, 2);
  const ko = find(result, /COCA COLA \(THE\)/i)[0];
  assert.equal(ko.byPosition.NDX, 0);
  const ccep = result.rows.find((r) => r !== ko);
  assert.ok(ccep.byPosition.ACWI > 0 && ccep.byPosition.NDX > 0);
});

test('pays complétés par rapprochement souple avec la référence', async () => {
  const msci = await holdings('msci_752969.json');
  const reference = buildReference(await holdings('ishares_us_names.csv'));
  const result = computeBreakdown([{ key: 'msci', label: 'Quality', amount: 1 }], { msci }, reference);
  for (const re of [/AUTOMATIC DATA/i, /EXPEDITORS/i, /HUNT/i, /GRAINGER/i, /LILLY/i]) {
    const row = find(result, re)[0];
    assert.equal(row.country, 'États-Unis', String(re));
    assert.ok(row.enriched);
  }
  // Microsoft est absent de la référence de test : pas de pays inventé.
  assert.equal(find(result, /MICROSOFT/i)[0].country, null);
});

test('normalizeCountry harmonise les libellés en français', () => {
  assert.equal(normalizeCountry('USA'), 'États-Unis');
  assert.equal(normalizeCountry('United States'), 'États-Unis');
  assert.equal(normalizeCountry('Korea'), 'Corée du Sud');
  assert.equal(normalizeCountry('Netherlands'), 'Pays-Bas');
  assert.equal(normalizeCountry('Atlantis'), 'Atlantis');
  assert.equal(normalizeCountry(null), null);
});

test('economicZoneOfCountry regroupe les marchés développés par bloc et les émergents ensemble', () => {
  assert.equal(economicZoneOfCountry('États-Unis'), 'Amérique du Nord');
  assert.equal(economicZoneOfCountry('Canada'), 'Amérique du Nord');
  assert.equal(economicZoneOfCountry('France'), 'Europe');
  assert.equal(economicZoneOfCountry('Royaume-Uni'), 'Europe');
  assert.equal(economicZoneOfCountry('Suisse'), 'Europe');
  assert.equal(economicZoneOfCountry('Japon'), 'Asie-Pacifique');
  assert.equal(economicZoneOfCountry('Australie'), 'Asie-Pacifique');
  assert.equal(economicZoneOfCountry('Singapour'), 'Asie-Pacifique');
  assert.equal(economicZoneOfCountry('Israël'), 'Moyen-Orient');
  assert.equal(economicZoneOfCountry('Chine'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Taïwan'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Corée du Sud'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Inde'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Brésil'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Pologne'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Afrique du Sud'), 'Pays émergents');
  assert.equal(economicZoneOfCountry('Bermudes'), null);
  assert.equal(economicZoneOfCountry(null), null);
});

test('agrégation : sources fusionnées, classes d’actions regroupées, montants exacts', async () => {
  const positions = [
    { key: 'acwi', label: 'MSCI ACWI', amount: 10_000 },
    { key: 'ndx', label: 'Nasdaq-100', amount: 5_000 },
  ];
  const acwi = await holdings('generic_constituents.json');
  const ndx = await holdings('invesco_qqq.csv');
  const result = computeBreakdown(positions, { acwi, ndx });

  close(result.rows.reduce((s, r) => s + r.amount, 0), 15_000);
  close(result.rows.reduce((s, r) => s + r.weightPct, 0), 100);
  assert.ok(result.rows.every((r, i, a) => i === 0 || a[i - 1].amount >= r.amount));

  const acwiTotal = sumWeights(await parseFixture('generic_constituents.json'));
  const ndxTotal = 49.8; // somme des poids action du fichier Invesco (hors ligne cash à 0)
  const [nvidia] = find(result, /nvidia/i);
  close(nvidia.byPosition['MSCI ACWI'], (0.0521 / acwiTotal) * 10_000);
  close(nvidia.byPosition['Nasdaq-100'], (9.8 / ndxTotal) * 5_000);
  close(nvidia.amount, nvidia.byPosition['MSCI ACWI'] + nvidia.byPosition['Nasdaq-100']);
  assert.equal(find(result, /nvidia/i).length, 1);

  const alphabet = find(result, /alphabet/i);
  assert.equal(alphabet.length, 1);
  assert.deepEqual(new Set(alphabet[0].tickers.split(', ')), new Set(['GOOGL', 'GOOG']));
  close(alphabet[0].byPosition['MSCI ACWI'], ((0.0124 + 0.0103) / acwiTotal) * 10_000);

  // Une seule ligne par société : aucune fusion abusive, aucun doublon.
  const keys = result.rows.map((r) => companyKey(r.company));
  assert.equal(new Set(keys).size, keys.length);

  // Pays : ceux de MSCI (normalisés) sont repris pour les titres communs.
  assert.equal(nvidia.country, 'États-Unis');
  assert.equal(find(result, /samsung/i)[0].country, 'Corée du Sud');
});

test('fusion par ISIN même si les noms diffèrent', async () => {
  const a = await holdings('generic_constituents.json');
  const b = a.map((h) => (h.name === 'APPLE' ? { ...h, name: 'Apple Computer (ancien nom)' } : h));
  const result = computeBreakdown(
    [{ key: 'a', label: 'A', amount: 100 }, { key: 'b', label: 'B', amount: 100 }],
    { a, b },
  );
  assert.equal(find(result, /apple/i).length, 1);
});

test('pays et secteur complétés via la référence (ISIN, nom, puis ticker)', async () => {
  const ndx = await holdings('nasdaq_ndx.json'); // aucune info pays / secteur
  const reference = buildReference(await holdings('ishares_acwi_reference.csv'));
  const result = computeBreakdown([{ key: 'ndx', label: 'Nasdaq-100', amount: 1_000 }], { ndx }, reference);
  const byTicker = Object.fromEntries(result.rows.map((r) => [r.tickers, r]));
  assert.equal(byTicker.NVDA.country, 'États-Unis');
  assert.equal(byTicker.NVDA.sector, 'Technologies de l’information');
  assert.equal(byTicker.ASML.country, 'Pays-Bas'); // par nom normalisé
  assert.equal(byTicker.ARM.country, 'Royaume-Uni'); // noms différents : par ticker
  assert.ok(byTicker.ASML.enriched);
  assert.equal(byTicker.MSFT.country, null); // absent de la référence : pas inventé

  const countries = groupBy(result, 'country');
  close(countries.reduce((s, c) => s + c.weightPct, 0), 100);
  assert.ok(countries.some((c) => c.label === 'Non renseigné'));
});

test('groupBy renvoie tous les pays, sans regroupement « Autres »', async () => {
  const acwi = await holdings('generic_constituents.json');
  const result = computeBreakdown([{ key: 'acwi', label: 'MSCI ACWI', amount: 1_000 }], { acwi });
  const countries = groupBy(result, 'country');
  assert.deepEqual(
    countries.map((c) => c.label).sort(),
    ['Chine', 'Corée du Sud', 'France', 'Japon', 'Pays-Bas', 'Suisse', 'Taïwan', 'États-Unis'].sort(),
  );
  assert.equal(countries[0].label, 'États-Unis');
  close(countries.find((c) => c.label === 'Taïwan').weightPct, (0.0118 / sumWeights(await parseFixture('generic_constituents.json'))) * 100);
});

test('CAC 40 (Euronext, sans pays) + EURO STOXX 50 (iShares) : fusion et pays complétés', async () => {
  const cac = await holdings('euronext_cac40.pdf');
  const sx5e = await holdings('ishares_eue.csv');
  const reference = buildReference(sx5e);
  const result = computeBreakdown(
    [{ key: 'cac', label: 'CAC 40', amount: 6_000 }, { key: 'sx5e', label: 'EURO STOXX 50', amount: 4_000 }],
    { cac, sx5e },
    reference,
  );
  const one = (re) => {
    const rows = find(result, re);
    assert.equal(rows.length, 1, String(re));
    return rows[0];
  };
  const bnp = one(/bnp/i);
  assert.ok(bnp.byPosition['CAC 40'] > 0 && bnp.byPosition['EURO STOXX 50'] > 0);
  assert.equal(bnp.country, 'France');
  assert.ok(one(/herm/i).byPosition['EURO STOXX 50'] > 0);
  assert.ok(one(/oreal/i).byPosition['CAC 40'] > 0);
  const airbus = one(/airbus/i);
  assert.ok(airbus.byPosition['CAC 40'] > 0 && airbus.byPosition['EURO STOXX 50'] > 0);
  assert.equal(one(/^SAP$/).country, 'Allemagne');
  // Titres du CAC 40 absents de la référence : pays non inventé.
  assert.equal(one(/stmicro/i).country, null);
  assert.equal(one(/air liquide/i).sector, 'Matériaux'); // secteur ICB traduit
  close(result.rows.reduce((s, r) => s + r.amount, 0), 10_000);
});

const h = (name, weight, extra = {}) => ({ name, weight, ticker: null, isin: null, sector: null, country: null, currency: null, ...extra });
const A = [h('XENON CORP', 0.5, { country: 'United States' }), h('YTTRIUM SA', 0.3, { country: 'France' }), h('ZINC AG', 0.2, { country: 'Germany' })];
const B = [h('Xenon Corporation', 0.2, { country: 'USA' }), h('YTTRIUM', 0.2, { country: 'France' }), h('WOLFRAM PLC', 0.6, { country: 'United Kingdom' })];

test('chevauchement : Σ min des poids, parts directionnelles, sociétés communes', () => {
  const result = computeBreakdown([{ key: 'a', label: 'A', amount: 1_000 }, { key: 'b', label: 'B', amount: 3_000 }], { a: A, b: B });
  const { pairs, counts } = overlap(result);
  assert.equal(pairs.length, 1);
  close(pairs[0].overlapPct, 40); // min(50,20) + min(30,20)
  close(pairs[0].aInB, 80); // Xenon + Yttrium = 80 % de A
  close(pairs[0].bInA, 40);
  assert.equal(pairs[0].common, 2);
  assert.deepEqual(counts, { A: 3, B: 3 });

  const same = computeBreakdown([{ key: 'a', label: 'A', amount: 1 }, { key: 'c', label: 'A bis', amount: 5 }], { a: A, c: A });
  close(overlap(same).pairs[0].overlapPct, 100);
  assert.equal(overlap(computeBreakdown([{ key: 'a', label: 'A', amount: 1 }], { a: A })).pairs.length, 0);
});

test('comparaison avec un indice : écarts par société et par pays, part active, sociétés non détenues', () => {
  const result = computeBreakdown([{ key: 'a', label: 'A', amount: 1_000 }], { a: A }, null, { label: 'Indice B', holdings: B });
  // Le portefeuille ne liste que les sociétés détenues…
  assert.deepEqual(result.rows.map((r) => r.company), ['Xenon', 'Yttrium', 'Zinc']);
  // … la comparaison couvre aussi celles de l'indice.
  const byName = Object.fromEntries(result.comparison.companies.map((r) => [companyKey(r.company), r]));
  close(byName[companyKey('XENON')].diffPct, 30);
  close(byName[companyKey('ZINC')].diffPct, 20);
  close(byName[companyKey('WOLFRAM')].benchmarkPct, 60);
  assert.equal(byName[companyKey('WOLFRAM')].amount, 0);
  assert.equal(byName[companyKey('WOLFRAM')].country, 'Royaume-Uni');
  close(activeShare(result.comparison), 60); // (30 + 10 + 20 + 60) / 2

  const countries = Object.fromEntries(compareBy(result.comparison, 'country').map((c) => [c.label, c]));
  close(countries['États-Unis'].diffPct, 30);
  close(countries['Royaume-Uni'].diffPct, -60);
  close(countries.France.portfolioPct, 30);
  const currencies = Object.fromEntries(compareBy(result.comparison, 'currency').map((c) => [c.label, c]));
  close(currencies.EUR.portfolioPct, 50);
  close(currencies.EUR.benchmarkPct, 20);
  close(currencies.GBP.diffPct, -60);
});

test('devise : celle du pays de la société, sinon la devise de cotation', async () => {
  const acwi = await holdings('generic_constituents.json');
  const result = computeBreakdown([{ key: 'acwi', label: 'MSCI ACWI', amount: 1_000 }], { acwi });
  const cur = Object.fromEntries(result.rows.map((r) => [r.company, r.currency]));
  assert.equal(cur.Nvidia, 'USD');
  assert.equal(cur['Samsung Electronics'], 'KRW');
  assert.equal(cur.Nestle, 'CHF');
  assert.equal(cur['LVMH Moet Hennessy'], 'EUR');
  close(groupBy(result, 'currency').reduce((s, g) => s + g.weightPct, 0), 100);

  // ADR d'ASML coté en dollars dans le Nasdaq : exposition à l'euro une fois le pays connu.
  const ndx = await holdings('nasdaq_ndx.json');
  const reference = buildReference(await holdings('ishares_acwi_reference.csv'));
  const withRef = computeBreakdown([{ key: 'ndx', label: 'NDX', amount: 1 }], { ndx }, reference);
  assert.equal(withRef.rows.find((r) => r.tickers === 'ASML').currency, 'EUR');

  // Pays inconnu : devise de cotation fournie par la source.
  const listed = computeBreakdown([{ key: 'x', label: 'X', amount: 1 }], { x: [h('MYSTERY HOLDINGS', 1, { currency: 'usd' })] });
  assert.equal(listed.rows[0].currency, 'USD');
});

test('pourcentages ramenés à 100 %', () => {
  const { amounts, entered } = amountsFromPercentages({ a: 60, b: 60 }, 1_000);
  assert.equal(entered, 120);
  assert.deepEqual(amounts, { a: 500, b: 500 });
});

test('complément pays : noms MSCI abrégés, suffixes de classe, sigles connus', () => {
  const reference = buildReference([
    { name: 'TORONTO DOMINION', country: 'Canada', sector: 'Financials' },
    { name: 'CANADIAN NATIONAL RAILWAY', country: 'Canada', sector: 'Industrials' },
    { name: 'CIA VALE DO RIO DOCE SH', country: 'Brazil', sector: 'Materials' },
    { name: 'VALEO', country: 'France', sector: 'Consumer Discretionary' },
    { name: 'CUMMINS INC', country: 'United States', sector: 'Industrials' },
    { name: 'CUMMINS INDIA LTD', country: 'India', sector: 'Industrials' },
    { name: 'HUATAI SECURITIES H', country: 'China', sector: 'Financials' },
    { name: 'BANCO BILBAO VIZCAYA ARGENTARIA', country: 'Spain', sector: 'Financials' },
    { name: 'CHINA CONSTRUCTION BANK CORP H', country: 'China', sector: 'Financials' },
  ]);
  const country = (name) => computeBreakdown([{ key: 'x', label: 'X', amount: 1 }], { x: [h(name, 1)] }, reference).rows[0].country;
  assert.equal(country('TORONTO-DOMINION BANK'), 'Canada');
  assert.equal(country('CANADIAN NATL RAILWAY'), 'Canada');
  assert.equal(country('CHINA CONSTRUCTION BK'), 'Chine');
  assert.equal(country('CUMMINS INDIA KIRLOSKAR'), 'Inde'); // le candidat le plus précis l'emporte
  assert.equal(country('VALE ON'), 'Brésil'); // alias, et surtout pas Valeo
  assert.equal(country('BBVA'), 'Espagne');
  assert.equal(country('HUA HONG SC (CN)'), null); // pas Huatai Securities
  assert.equal(country('MODERNA INC'), null);
});

test('normalizeSector : un secteur inconnu du fournisseur vaut « non renseigné »', () => {
  for (const v of ['unknown', 'Unassigned', 'Unclassified', 'N/A', '-', '', null]) assert.equal(normalizeSector(v), null, String(v));
  assert.ok(normalizeSector('Information Technology'));
});
