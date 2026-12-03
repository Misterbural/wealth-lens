import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { COMPANY_LOGO_FILES, companyLogo } from '../src/company-logos.js';

test('icônes des sites officiels : trouvées par le début du nom, après les logos existants', () => {
  assert.deepEqual(companyLogo('HOWMET AEROSPACE'), { img: 'societes/howmet' });
  assert.deepEqual(companyLogo('NOVARTIS'), { img: 'societes/novartis' });
  // Les logos déjà en place gardent la priorité.
  assert.deepEqual(companyLogo('Walmart Inc'), { img: 'societes/walmart' });
  assert.ok(companyLogo('APPLE').svg);
  // Logos d'établissements réutilisés pour les sociétés cotées du même nom.
  assert.deepEqual(companyLogo('SOCIETE GENERALE'), { img: 'etablissements/societe-generale' });
  assert.deepEqual(companyLogo('UBS GROUP'), { img: 'etablissements/ubs' });
  // Logos trouvés par code boursier (Financial Modeling Prep, Parqet).
  assert.deepEqual(companyLogo('TOTALENERGIES'), { img: 'societes/totalenergies' });
});

test('clé exacte « = » : pas de logo pour une autre société au nom proche', () => {
  assert.deepEqual(companyLogo('FORTIS'), { img: 'societes/fortis' });
  assert.deepEqual(companyLogo('FORTIS HEALTHCARE'), { img: 'societes/fortis-healthcare' });
  assert.equal(companyLogo('EQT AB'), null);
  assert.deepEqual(companyLogo('TITAN COMPANY'), { img: 'societes/titan-company' }); // pas Titan Cement
});

test('chaque logo référencé existe dans public/logos', () => {
  for (const f of COMPANY_LOGO_FILES) assert.ok(fs.existsSync(`public/logos/${f}.png`), f);
});

test('anciennes adresses des logos : chacune mène à un fichier existant', async () => {
  const { LOGO_ALIASES } = await import('../src/logo-aliases.js');
  assert.equal(LOGO_ALIASES['co-alphabet'], 'societes/alphabet');
  assert.equal(LOGO_ALIASES.earth, 'pictos/terre');
  for (const n of Object.values(LOGO_ALIASES)) assert.ok(fs.existsSync(`public/logos/${n}.png`), n);
});

test('Anthropic : logo de la marque (pas un monogramme)', () => {
  const logo = companyLogo('Anthropic PBC');
  assert.ok(logo?.svg, 'tracé SVG');
  assert.equal(logo.bg, '#191919');
});
