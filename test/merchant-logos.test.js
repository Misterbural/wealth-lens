import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantLogo, merchantLogoHtml, MERCHANT_LOGO_FILES, transactionLogoHtml } from '../src/merchant-logos.js';
import { existsSync } from 'node:fs';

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

test('merchantLogo reconnaît les enseignes des opérations', () => {
  const img = (label, key) => merchantLogo(label, key)?.img || merchantLogo(label, key)?.bg || null;
  assert.equal(img('Unibet'), 'marques/unibet');
  assert.equal(img('FDJ'), 'marques/fdj');
  assert.equal(img('Betclic'), 'marques/betclic');
  assert.equal(img('Gain Winamax'), 'marques/winamax');
  assert.equal(img('Polymarket (dépôt via Swapped)'), 'marques/polymarket');
  assert.equal(img('Remboursement Amazon'), 'marques/amazon');
  assert.equal(img('McDonald’s'), 'marques/mcdonalds');
  assert.equal(img('Prélèvement Lucya CNP'), 'marques/lucya');
  assert.equal(img('Prime parrainage Lucya'), 'marques/lucya');
  assert.equal(img('Dividende Iroko Atlas'), 'etablissements/iroko');
  assert.equal(img('Mutuelle Génération'), 'marques/generation');
  assert.equal(img('Impôts (DGFiP)'), 'marques/dgfip');
  assert.equal(img('Navigo Liberté+'), 'marques/idfm');
  assert.equal(img('Tbm-vente Ligne'), 'marques/tbm');
  assert.equal(img('La Poste (photocopies)'), 'marques/laposte');
  assert.equal(img('Ticketmaster'), 'marques/ticketmaster');
  assert.equal(img('Intermarché'), 'marques/intermarche');
  assert.equal(img('Le Coin des Barons'), 'marques/coin-des-barons');
  assert.equal(img('Too Good To Go'), 'marques/toogoodtogo');
  assert.equal(img('Joybuy'), 'marques/joybuy');
  assert.equal(img('Boulangerie Paul'), 'marques/paul');
  assert.equal(img('Virement Paul'), null);
  assert.equal(img('École du Vin de Bordeaux'), 'marques/ecole-du-vin');
  assert.equal(img('ChatGPT (OpenAI)'), 'marques/openai');
  assert.equal(img('Anthropic (API)'), '#D97757');
  assert.equal(img('Remboursement Google One'), '#4285F4');
  // Personnes, virements et commerces sans logo : icône de catégorie.
  for (const l of ['Loyer', 'Virement interne', 'Famille (Dominique)', 'Dr Laboudie', 'Hasard (bar)', 'Versement épargne (Livret)']) assert.equal(img(l), null, l);
});

test('merchantLogo : grandes enseignes françaises, sans confondre les homonymes', () => {
  const img = (label) => merchantLogo(label)?.img ?? null;
  const cas = {
    'Fnac Bordeaux': 'fnac', 'E.Leclerc': 'leclerc', 'Auchan Drive': 'auchan', IKEA: 'ikea', Bricorama: 'bricorama',
    'Leroy Merlin': 'leroy-merlin', 'Carrefour Market': 'carrefour', 'Super U': 'systeme-u', "Domino's Pizza": 'dominos',
    'Uber Eats': 'uber-eats', 'Uber Trip': 'uber', 'Free Mobile': 'free', 'H&M': 'h-m', 'C&A': 'c-a', 'Disney+': 'disney-plus',
    "La Foir'Fouille": 'la-foirfouille', 'Nature & Découvertes': 'nature-decouvertes', 'But Mérignac': 'but', 'Action 1234': 'action',
    'Action Logement': 'action-logement', 'Boulanger Lyon': 'boulanger', 'Mondial Relay': 'mondial-relay', Relay: 'relay',
  };
  for (const [label, logo] of Object.entries(cas)) assert.equal(img(label), `marques/${logo}`, label);
  for (const l of ['Action contre la Faim', 'Boulangerie du Port', 'Artisan Boulanger', 'Mairie Essonne', 'Dupont Picard', 'BP Aquitaine',
    'Association culturelle', 'Alan Dupont', 'Freelance Dupont', 'Monopoly', 'Café du Port']) assert.equal(img(l), null, l);
});

test('transactionLogoHtml : enseigne de l\'opération avec badge abonnement, sinon icône de catégorie', () => {
  assert.match(transactionLogoHtml({ merchantLabel: 'Unibet', merchantKey: 'unibet' }), /marques\/unibet\.png/);
  assert.match(transactionLogoHtml({ merchantLabel: 'Ligue 1+' }, { recurring: true }), /has-badge[^>]*>.*lb-rec/);
  assert.equal(transactionLogoHtml({ merchantLabel: 'Loyer', merchantKey: 'loyer' }, { fallback: '<i>cat</i>' }), '<i>cat</i>');
});

test('chaque logo d\'enseigne a son fichier dans public/logos', () => {
  for (const f of MERCHANT_LOGO_FILES) assert.ok(existsSync(new URL(`../public/logos/${f}.png`, import.meta.url)), f);
});
