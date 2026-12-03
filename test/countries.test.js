import assert from 'node:assert/strict';
import { test } from 'node:test';

import { countryCode, normalizeCountry } from '../src/countries.js';
import { countryLabel } from '../src/i18n.js';

test('pays : libellés usuels (Hong Kong, République tchèque) et anciens libellés Intl reconnus (drapeau)', () => {
  assert.equal(normalizeCountry('Hong Kong'), 'Hong Kong');
  assert.equal(normalizeCountry('Czech Republic'), 'République tchèque');
  assert.equal(normalizeCountry('Macau'), 'Macao');
  // Libellés déjà enregistrés avec la version précédente : retrouvent leur code ISO (drapeau).
  assert.equal(countryCode('R.A.S. chinoise de Hong Kong'), 'HK');
  assert.equal(countryCode('Tchéquie'), 'CZ');
  assert.equal(countryCode('Viêt Nam'), 'VN');
  assert.equal(normalizeCountry('R.A.S. chinoise de Hong Kong'), 'Hong Kong');
  assert.equal(countryLabel('République tchèque', 'en'), 'Czech Republic');
  assert.equal(countryLabel('Philippines', 'en'), 'Philippines');
});
