import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantLogo, merchantLogoHtml } from '../src/merchant-logos.js';

test('merchantLogo reconnaît les organismes des abonnements courants', () => {
  const kind = (label, key) => {
    const l = merchantLogo(label, key);
    return l ? (l.img || l.bg) : null;
  };
  assert.equal(kind('Engie'), 'societes/engie');
  assert.equal(kind('Tenue de compte (SG)'), 'etablissements/societe-generale');
  assert.equal(kind('Netflix / Canal+ (Parents)'), '#000'); // Netflix l'emporte (première règle)
  assert.equal(kind('Abonnement Canal+'), 'marques/canal-plus');
  assert.equal(kind('Lemonade (Habitation)'), 'marques/lemonade');
  assert.equal(kind('Intervals.icu'), 'marques/intervals-icu');
  assert.equal(kind('YouTube Premium'), '#fff');
  assert.equal(kind('Orange Fibre'), 'marques/orange');
  assert.equal(kind('OVHcloud (nom de domaine)'), '#123F6D');
  assert.equal(kind('Claude (Anthropic)'), '#D97757');
  assert.equal(kind('Google One'), '#4285F4');
  assert.equal(kind('PlayStation Plus'), '#0070D1');
  assert.equal(kind('Prélèvement', 'zwift'), 'marques/zwift'); // clé marchand
  assert.equal(kind('Ligue 1+'), 'marques/ligue1plus');
  assert.equal(kind('Octopus Energy'), 'marques/octopus-energy');
  assert.equal(kind('Assurance vélo (Evy)'), 'marques/decathlon');
  assert.equal(kind('Loyer'), null);
  // « sg » seul ne doit pas reconnaître un mot qui commence par sg.
  assert.equal(kind('Sgarbi'), null);
});

test('merchantLogoHtml rend une pastille ou le repli fourni', () => {
  assert.match(merchantLogoHtml({ label: 'Engie' }), /<img src="\/logos\/societes\/engie\.png"/);
  assert.match(merchantLogoHtml({ label: 'Zwift' }, { cls: 'logo sm' }), /class="logo sm" data-merchant-logo/);
  assert.equal(merchantLogoHtml({ label: 'Loyer' }, { fallback: '<i>cat</i>' }), '<i>cat</i>');
});
