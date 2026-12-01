import assert from 'node:assert/strict';
import { test } from 'node:test';

import { companyName } from '../src/company-name.js';
import { buildReference, computeBreakdown } from '../src/portfolio.js';
import { checkRules, buildModel, exposure } from '../src/target.js';

test('companyName : majuscule à chaque mot, sigles gardés', () => {
  const cases = [
    ['GENERAL ELECTRIC CO', 'General Electric Co'],
    ['GE AEROSPACE', 'GE Aerospace'],
    ['S&P GLOBAL', 'S&P Global'],
    ['AT&T INC', 'AT&T Inc'],
    ['T-MOBILE US', 'T-Mobile US'],
    ["MCDONALD'S CORP", "McDonald's Corp"],
    ["L'OREAL", "L'Oreal"],
    ['JPMORGAN CHASE & CO', 'JPMorgan Chase & Co'],
    ['BANK OF AMERICA CORP', 'Bank Of America Corp'],
    ['HSBC HOLDINGS (GB)', 'HSBC Holdings (GB)'],
    ['LVMH MOET HENNESSY', 'LVMH Moet Hennessy'],
    ['ASML HOLDING', 'ASML Holding'],
    ['AIR LIQUIDE', 'Air Liquide'],
    ['MERCK KGAA', 'Merck KGaA'],
    ['AMAZON.COM', 'Amazon.com'],
    ['E.ON', 'E.ON'],
    ['3M CO', '3M Co'],
    ['L3HARRIS TECHNOLOGIES', 'L3Harris Technologies'],
    ['BEST BUY CO', 'Best Buy Co'],
    ['SCHNEIDER ELECTRIC SE', 'Schneider Electric SE'],
  ];
  for (const [raw, want] of cases) assert.equal(companyName(raw), want, raw);
});

test('companyName : nom déjà en casse mixte gardé, appliquer deux fois ne change rien', () => {
  assert.equal(companyName('Nvidia Corp'), 'Nvidia Corp');
  assert.equal(companyName('GE Aerospace'), 'GE Aerospace');
  for (const n of ['GENERAL ELECTRIC CO', 'S&P GLOBAL', "MCDONALD'S CORP", 'MERCK KGAA']) {
    assert.equal(companyName(companyName(n)), companyName(n));
  }
  assert.equal(companyName(null), null);
  assert.equal(companyName(''), '');
});

// Référence fictive : une société américaine renommée (code ZZA), un code présent
// sur deux places (ZZB : société américaine et société britannique).
const reference = () =>
  buildReference([
    { name: 'ZORGLUB AEROSPACE', ticker: 'ZZA', country: 'United States', sector: 'Industrials' },
    { name: 'BLURP ENERGY', ticker: 'ZZB', country: 'United States', sector: 'Utilities' },
    { name: 'BLURP PROPERTIES', ticker: 'ZZB', country: 'United Kingdom', sector: 'Real Estate' },
    { name: 'QUUX MATERIALS', ticker: 'ZZC', country: 'United States', sector: 'Materials' },
  ]);
const compareTwo = (a, b, ref = reference()) =>
  computeBreakdown([{ key: 'a', label: 'A', amount: 1 }], { a }, ref, { label: 'B', holdings: b }).comparison.companies;

test('comparaison : société renommée rapprochée par son code boursier', () => {
  // Indice A (MSCI, sans code) : nouveau nom ; indice B (avec code) : ancien nom légal.
  const companies = compareTwo(
    [{ name: 'ZORGLUB AEROSPACE', weight: 0.6 }, { name: 'QUUX MATERIALS', weight: 0.4 }],
    [{ name: 'ZORGLUB INDUSTRIAL WORKS CO', ticker: 'ZZA', weight: 0.7 }, { name: 'QUUX MATERIALS INC', ticker: 'ZZC', weight: 0.3 }],
  );
  assert.equal(companies.length, 2);
  const z = companies.find((c) => c.tickers === 'ZZA');
  assert.equal(z.company, 'Zorglub Aerospace');
  assert.ok(Math.abs(z.weightPct - 60) < 1e-9 && Math.abs(z.benchmarkPct - 70) < 1e-9);
});

test('comparaison : code ambigu (deux places) ou deux lignes d’un même indice jamais fusionnés', () => {
  // ZZB désigne aussi une société britannique : pas de rapprochement par le code.
  assert.equal(compareTwo([{ name: 'BLURP ENERGY', weight: 1 }], [{ name: 'BLURP UTILITIES HOLDINGS', ticker: 'ZZB', weight: 1 }]).length, 2);
  // Deux lignes d'un même indice restent deux sociétés, même rattachées au même code.
  const companies = compareTwo(
    [{ name: 'ZORGLUB AEROSPACE', weight: 0.5 }, { name: 'ZORGLUB SPACE SYSTEMS', ticker: 'ZZA', weight: 0.5 }],
    [{ name: 'ZORGLUB OLD NAME', ticker: 'ZZA', weight: 1 }],
  );
  assert.equal(companies.filter((c) => c.amount > 0).length, 2);
});

test('comparaison : sociétés renommées de la table d’alias (General Electric / GE Aerospace)', () => {
  const companies = compareTwo([{ name: 'GE AEROSPACE', weight: 1 }], [{ name: 'GENERAL ELECTRIC CO', weight: 1 }], null);
  assert.equal(companies.length, 1);
  assert.equal(companies[0].company, 'GE Aerospace');
});

test('règle sur une société : nom comparé sans tenir compte de la casse', () => {
  const r = computeBreakdown(
    [{ key: 'a', label: 'A', amount: 100 }],
    { a: [{ name: 'ZORGLUB AEROSPACE', weight: 0.4 }, { name: 'QUUX MATERIALS', weight: 0.6 }] },
  );
  const now = exposure(buildModel(r), { A: 100 });
  const [check] = checkRules(now, now, [{ dim: 'company', value: 'ZORGLUB AEROSPACE', op: 'max', pct: 50 }]);
  assert.ok(Math.abs(check.before - 40) < 1e-9);
});
