import test from 'node:test';
import assert from 'node:assert/strict';

import { createMerchantKB, matchKey, normalizeMerchant, tokenizeLabel } from '../src/budget-normalizer.js';
import { loadMerchantKB } from '../src/budget-engine.js';

test('matchKey normalise accents, casse, apostrophes et ponctuation', () => {
  assert.equal(matchKey('L’Éléphant Bleu — Paris 11e!'), 'lelephant bleu paris 11e');
  assert.equal(matchKey('  CARREFOUR   MARKET  '), 'carrefour market');
  assert.equal(matchKey('SNCF+Connect'), 'sncf+connect');
});

test('normalizeMerchant retire préfixes bancaires FR, enveloppes paiement et bruit technique', () => {
  assert.equal(normalizeMerchant('CB CARREFOUR MARKET 12/11/2026 PARIS', ''), 'Carrefour Market Paris');
  assert.equal(normalizeMerchant('PRLV SEPA EDF PARTICULIERS REF:9876543210', ''), 'EDF Particuliers');
  assert.equal(normalizeMerchant('PAYPAL *SPOTIFY AB', ''), 'Spotify Ab');
  assert.equal(normalizeMerchant('SUMUP *BOULANGERIE DU COIN', ''), 'Boulangerie du Coin');
  assert.equal(normalizeMerchant('VIR SEPA RECU EMPLOYEUR SAS', ''), 'Employeur Sas');
  assert.equal(normalizeMerchant('', 'PAIEMENT PAR CARTE SNCF CONNECT 2026-10-02'), 'SNCF Connect');
  assert.equal(normalizeMerchant('', 'CARTE 28/10/26 ACME SPORT STORE CB*1234'), 'Acme Sport Store');
  assert.equal(normalizeMerchant('', 'CARTE 09/11/26 CLOUD* AI TOOL CB*1234'), 'Cloud Ai Tool');
  assert.equal(normalizeMerchant('', 'CARTE 12/11/26 STREAMING PLUS+ CB*1234'), 'Streaming Plus+');
  assert.equal(normalizeMerchant('', 'CARTE 16/11/26 HOME INSURANC CB*1234'), 'Home Insuranc');
  assert.equal(normalizeMerchant('', 'CARTE 12/11 PAYPAL *SPOTIFY CB*1234'), 'Spotify');
  assert.equal(normalizeMerchant('', ''), 'Opération sans libellé');
});

test('tokenizeLabel sépare les mots cliquables et repère les identifiants techniques', () => {
  const toks = tokenizeLabel('Carrefour Market Paris 987654321 550e8400-e29b-41d4-a716-446655440000');
  assert.deepEqual(toks.map((t) => ({ key: t.key, noise: t.noise })), [
    { key: 'carrefour', noise: false },
    { key: 'market', noise: false },
    { key: 'paris', noise: false },
    { key: '987654321', noise: true },
    { key: '550e8400 e29b 41d4 a716 446655440000', noise: true },
  ]);
});

test('createMerchantKB : priorité PHRASE la plus longue > WORD et respect des frontières de mots', () => {
  const kb = createMerchantKB([
    { slug: 'free-mobile', name: 'Free Mobile', category: 'telecom', aliases: ['free mobile'] },
    { slug: 'free', name: 'Free', category: 'telecom', aliases: ['free'] },
    { slug: 'uber-eats', name: 'Uber Eats', category: 'restaurants', aliases: ['uber eats'] },
    { slug: 'uber', name: 'Uber', category: 'transports-commun', aliases: ['uber'] },
  ]);
  assert.equal(kb.match('Uber Eats Paris')?.slug, 'uber-eats');
  assert.equal(kb.match('Uber Trip')?.slug, 'uber');
  // Frontières de mots : "freelance" ne doit PAS matcher le mot "free".
  assert.equal(kb.match('Freelance Conseil SAS'), null);
  assert.equal(kb.match('Free Mobile SAS')?.slug, 'free-mobile');
});

test('loadMerchantKB charge la base locale FR/EU et reconnaît les grandes enseignes', () => {
  const kb = loadMerchantKB();
  assert.ok(kb.size >= 70, `base attendue >= 70 enseignes, trouvé ${kb.size}`);
  assert.equal(kb.match('Carrefour Market')?.category, 'courses');
  assert.equal(kb.match('EDF Particuliers')?.category, 'energie');
  assert.equal(kb.match('Netflix')?.category, 'loisirs');
  assert.equal(kb.match('Anthropic Claude')?.category, 'services-numeriques');
  assert.equal(kb.match('OpenAI ChatGPT')?.category, 'services-numeriques');
  assert.equal(kb.match('OVHcloud')?.category, 'services-numeriques');
  assert.equal(kb.match('Ligue 1+')?.category, 'loisirs');
  assert.equal(kb.match('Le Monde')?.category, 'loisirs');
  assert.equal(kb.match('Lemonade Insuranc')?.category, 'assurance-habitation');
  assert.equal(kb.match('SNCF Connect')?.category, 'transports-commun');
  assert.equal(kb.match('Doctolib Pharmacie')?.category, 'sante');
});
