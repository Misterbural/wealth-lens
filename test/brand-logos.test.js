import assert from 'node:assert/strict';
import { test } from 'node:test';
import { budgetCategoryIcon, budgetCategoryLogoHtml, classLogo, envelopeLogo, groupLogo, lineLogo, logoHtml, pocketLogo } from '../src/brand-logos.js';

test('logos : émetteurs, cryptos, banques, poches et classes', () => {
  assert.equal(lineLogo({ label: 'Amundi PEA Nasdaq-100', assetClass: 'Actions' }), 'amundi');
  assert.equal(lineLogo({ label: 'iShares MSCI World Momentum', assetClass: 'Actions' }), 'ishares');
  assert.equal(lineLogo({ label: 'Indépendance et Expansion Europe Small I', assetClass: 'Actions' }), 'iam');
  assert.equal(lineLogo({ label: 'Bitcoin', assetClass: 'Crypto' }), 'btc');
  assert.equal(lineLogo({ label: 'Hyperliquid', assetClass: 'Crypto' }), 'hype');
  assert.equal(lineLogo({ label: 'Compte courant', envelope: 'Société Générale', assetClass: 'Liquidités' }), 'sg');
  assert.equal(lineLogo({ label: 'Autre SCPI', assetClass: 'SCPI' }), 'scpi');
  assert.equal(lineLogo({ label: 'Iroko Atlas (parts sponsor)', assetClass: 'SCPI' }), 'iroko');
  assert.equal(envelopeLogo('BoursoBank'), 'boursobank');
  assert.equal(envelopeLogo('PEA'), null);
  assert.equal(envelopeLogo('PEA', [{ name: 'PEA', broker: 'Saxo Bank' }]), 'saxo');
  assert.equal(envelopeLogo('CTO', [{ name: 'CTO', logo: 'custom:my-broker.png' }]), 'custom:my-broker.png');
  assert.equal(envelopeLogo('PEE', [{ name: 'PEE', broker: 'Société Générale' }]), 'sg');
  assert.equal(envelopeLogo('SCPI en direct'), 'scpi');
  assert.equal(envelopeLogo('Lucya CNP'), 'cnp');
  assert.equal(envelopeLogo('Louve Infinity'), 'louve');
  assert.equal(lineLogo({ label: 'Sofidynamic', assetClass: 'SCPI' }), 'sofidy');
  assert.equal(lineLogo({ label: 'Remake Live', assetClass: 'SCPI' }), 'remake');
  assert.equal(lineLogo({ label: 'Épargne Pierre', assetClass: 'SCPI' }), 'atland');
  assert.equal(lineLogo({ label: 'Activimmo', assetClass: 'SCPI' }), 'alderan');
  assert.equal(lineLogo({ label: 'Carmignac Patrimoine A EUR', assetClass: 'Actions' }), 'carmignac');
  assert.equal(lineLogo({ label: 'Ecofi Agir pour le Climat', assetClass: 'Actions' }), 'ecofi');
  assert.equal(lineLogo({ label: 'Ostrum SRI Money', assetClass: 'Obligations' }), 'ostrum');
  assert.equal(pocketLogo('Nasdaq-100'), 'usa');
  assert.equal(pocketLogo('ACWI'), 'earth');
  assert.equal(pocketLogo('World Momentum'), 'earthUp');
  assert.equal(pocketLogo('World x2'), 'earth2x');
  assert.equal(pocketLogo('USA x2'), 'usa2x');
  assert.equal(pocketLogo('S&P 500 levier 2x'), 'usa2x');
  assert.equal(pocketLogo('Europe Mid/Small Quality'), 'eu');
  assert.equal(classLogo('Liquidités'), 'cash');
  assert.equal(pocketLogo('SCPI'), 'scpi');
  assert.equal(pocketLogo('Crypto'), 'crypto');
  assert.equal(pocketLogo('Liquidités'), 'cash');
  assert.equal(pocketLogo('Épargne de précaution'), 'piggy');
  assert.equal(pocketLogo('Budget loisirs/vacances'), 'palm');
  assert.equal(pocketLogo('Projet voyage'), 'palm');
  assert.equal(pocketLogo('Projet immo'), 'immo');
  assert.match(logoHtml(null, 'Mon Compte'), />MC</);
  assert.match(logoHtml('amundi'), /src="\/logos\/etablissements\/amundi\.png"/);
  assert.match(logoHtml('custom:ibkr.png'), /src="\/logos\/custom\/ibkr\.png"/);
  assert.match(groupLogo('envelope', 'Ledger'), /<svg/);
  assert.equal(groupLogo('goal', 'Travel'), '');
});

test('fonds euros et répartition liquidités : pictogrammes dédiés', () => {
  assert.equal(classLogo('Fonds euros'), 'eurofund');
  assert.equal(lineLogo({ label: 'Fonds euros', envelope: 'Assurance-vie', assetClass: 'Fonds euros' }), 'eurofund');
  assert.equal(classLogo('Épargne'), 'piggy');
  assert.equal(classLogo('Liquidités à investir'), 'cashInvest');
  assert.equal(classLogo('Comptes courants'), 'checking');
  for (const label of ['Épargne', 'Liquidités à investir', 'Comptes courants']) {
    const html = logoHtml(classLogo(label), label);
    assert.match(html, /<svg viewBox="0 0 24 24"/, label);
    assert.doesNotMatch(html, /<text /, `${label} ne doit pas retomber sur un monogramme`);
  }
});

test('budgetCategoryLogoHtml : slugs connus (dépenses, revenus, transferts) et couleur de fond', () => {
  const expected = {
    logement: 'home',
    loyer: 'key',
    energie: 'bolt',
    telecom: 'wifi',
    'assurance-habitation': 'shield',
    'logement-charges': 'wrench',
    alimentation: 'utensils',
    courses: 'cart',
    restaurants: 'utensils',
    transports: 'train',
    'transports-commun': 'train',
    carburant: 'fuel',
    'auto-entretien': 'car',
    sante: 'medical',
    impots: 'tax',
    loisirs: 'gamepad',
    shopping: 'bag',
    vacances: 'plane',
    'services-numeriques': 'cloud',
    sport: 'bike',
    'pratique-equipement': 'bike',
    'assurance-sport': 'shield',
    'jeux-dargent': 'dice',
    'jeux-argent': 'dice',
    dons: 'heart',
    'autres-depenses': 'tag',
    salaire: 'wallet',
    'revenus-capital': 'trendingUp',
    remboursements: 'refund',
    primes: 'star',
    'autres-revenus': 'plus',
    'virement-interne': 'transfer',
    epargne: 'piggy',
    investissement: 'invest',
  };
  for (const [slug, icon] of Object.entries(expected)) {
    const cat = { slug, name: slug, color: '#123456' };
    assert.equal(budgetCategoryIcon(cat), icon, `icône attendue pour ${slug}`);
    const html = budgetCategoryLogoHtml(cat);
    assert.match(html, /<span class="logo" data-icon="/);
    assert.match(html, new RegExp(`data-icon="${icon}"`));
    assert.match(html, /<rect width="24" height="24" fill="#123456"\/>/);
    assert.doesNotMatch(html, /has-badge|lb-rec/);
  }
});

test('budgetCategoryLogoHtml : priorité cat.icon, fallbacks dynamiques, homonyme Assurance, parent et monogramme', () => {
  // Priorité 1 : cat.icon explicite (nom d'icône ou slug)
  assert.equal(budgetCategoryIcon({ icon: 'star', slug: 'courses', name: 'Courses' }), 'star');
  assert.equal(budgetCategoryIcon({ icon: 'energie', slug: 'custom', name: 'Custom' }), 'bolt');

  // Fallbacks dynamiques par nom normalisé (y compris sous-catégories homonymes Assurance)
  assert.equal(budgetCategoryIcon({ slug: 'assurance-velo', name: 'Assurance' }), 'shield');
  assert.equal(budgetCategoryIcon({ slug: 'custom-assur', name: 'Assurances auto' }), 'shield');
  assert.equal(budgetCategoryIcon({ slug: 'salle-fitness', name: 'Salle de sport' }), 'bike');
  assert.equal(budgetCategoryIcon({ slug: 'asso', name: 'Dons associatifs' }), 'heart');
  assert.equal(budgetCategoryIcon({ slug: 'saas', name: 'Logiciels & IA' }), 'cloud');
  assert.equal(budgetCategoryIcon({ slug: 'outils-ia', name: 'Outils IA' }), 'cloud');
  assert.equal(budgetCategoryIcon({ slug: 'paris', name: 'Jeux d’argent' }), 'dice');

  // Pas de faux positifs sur « ia », « don » ou « jeu » dans d'autres mots
  assert.equal(budgetCategoryIcon({ slug: 'piano', name: 'Cours de piano' }), null);
  assert.equal(budgetCategoryIcon({ slug: 'dejeuner', name: 'Déjeuner pro' }), null);
  assert.equal(budgetCategoryIcon({ slug: 'cordonnier', name: 'Cordonnerie' }), null);

  // Repli sur la catégorie parente (en option ou sur cat.parent)
  const sportParent = { slug: 'sport', name: 'Sport', color: '#0ea5e9' };
  const activites = { slug: 'sport-activites', name: 'Activités', color: '#38bdf8' };
  assert.equal(budgetCategoryIcon(activites, sportParent), 'bike');
  const htmlParent = budgetCategoryLogoHtml(activites, { parent: sportParent });
  assert.match(htmlParent, /data-icon="bike"/);
  assert.match(htmlParent, /fill="#38bdf8"/);
  assert.equal(budgetCategoryIcon({ ...activites, parent: sportParent }), 'bike');

  // Repli monogramme mono(cat.name) sur la couleur cat.color
  const customHtml = budgetCategoryLogoHtml({ slug: 'garde-enfants', name: 'Garde enfants', color: '#8b5cf6' });
  assert.match(customHtml, /fill="#8b5cf6"/);
  assert.match(customHtml, />GE</);
});

test('budgetCategoryLogoHtml : non catégorisé et badge récurrent en coin', () => {
  for (const uncat of [null, undefined, { id: null, slug: '__uncat__', name: 'Non catégorisé', color: '#94a3b8' }]) {
    const html = budgetCategoryLogoHtml(uncat);
    assert.match(html, /data-icon="unknown"/);
    assert.match(html, /fill="#94a3b8"/);
    assert.match(html, />\?</);
    assert.doesNotMatch(html, /has-badge|lb-rec/);
  }

  const cat = { slug: 'services-numeriques', name: 'Services numériques', color: '#ec4899' };
  const plain = budgetCategoryLogoHtml(cat, { recurring: false });
  assert.match(plain, /^<span class="logo" /);
  assert.doesNotMatch(plain, /has-badge/);
  assert.doesNotMatch(plain, /lb-rec/);

  const rec = budgetCategoryLogoHtml(cat, { recurring: true, cls: 'logo lg' });
  assert.match(rec, /^<span class="logo lg has-badge" /);
  assert.match(rec, /<b class="lb lb-rec" title="Abonnement récurrent">/);
  assert.match(rec, /<svg viewBox="0 0 10 10">.*stroke-width="1\.6".*stroke-linecap="round"/);

  const center = budgetCategoryLogoHtml(cat, { cls: 'logo bd-center-logo' });
  assert.match(center, /^<span class="logo bd-center-logo" /);
});
