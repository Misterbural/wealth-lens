// Logos des organismes et enseignes : abonnements (Budget > Abos, calendrier des prélèvements) et
// opérations (Budget > Opérations), d'après le libellé marchand (renommé par les règles).
// Tracés repris de Simple Icons (https://simpleicons.org, licence CC0) ; les marques absentes de
// Simple Icons ont l'icône de leur site officiel (public/logos/marques/, via le service de favicons
// Google, ou fournie par l'utilisateur pour Lemonade, Intervals.icu et Canal+ ; à défaut l'icône de leur appli officielle ; recadrée sur fond plein
// de 96 px, le dessin tenant dans le rond) ; à défaut, repli sur l'icône de catégorie ; Engie et Société Générale reprennent les logos déjà fournis (public/logos/).
// Clé : mot (ou début de mot) cherché dans le libellé de l'abonnement ou sa clé marchand, sans
// accents ni ponctuation. La première règle qui correspond l'emporte (« Netflix / Canal+ » → Netflix).
// Module pur, partagé par le site /patrimoine et l'appli /app (servi en /merchant-logos.js).

/* eslint-disable max-len */
const PATHS = {
  netflix: "m5.398 0 8.348 23.602c2.346.059 4.856.398 4.856.398L10.113 0H5.398zm8.489 0v9.172l4.715 13.33V0h-4.715zM5.398 1.5V24c1.873-.225 2.81-.312 4.715-.398V14.83L5.398 1.5z",
  youtube: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
  claude: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  playstation: "M8.984 2.596v17.547l3.915 1.261V6.688c0-.69.304-1.151.794-.991.636.18.76.814.76 1.505v5.875c2.441 1.193 4.362-.002 4.362-3.152 0-3.237-1.126-4.675-4.438-5.827-1.307-.448-3.728-1.186-5.39-1.502zm4.656 16.241l6.296-2.275c.715-.258.826-.625.246-.818-.586-.192-1.637-.139-2.357.123l-4.205 1.5V14.98l.24-.085s1.201-.42 2.913-.615c1.696-.18 3.785.03 5.437.661 1.848.601 2.04 1.472 1.576 2.072-.465.6-1.622 1.036-1.622 1.036l-8.544 3.107V18.86zM1.807 18.6c-1.9-.545-2.214-1.668-1.352-2.32.801-.586 2.16-1.052 2.16-1.052l5.615-2.013v2.313L4.205 17c-.705.271-.825.632-.239.826.586.195 1.637.15 2.343-.12L8.247 17v2.074c-.12.03-.256.044-.39.073-1.939.331-3.996.196-6.038-.479z",
  ovh: "M19.881 10.095l2.563-4.45C23.434 7.389 24 9.404 24 11.555c0 2.88-1.017 5.523-2.71 7.594h-6.62l2.04-3.541h-2.696l3.176-5.513h2.691zm-2.32-5.243L9.333 19.14l.003.009H2.709C1.014 17.077 0 14.435 0 11.555c0-2.152.57-4.17 1.561-5.918L5.855 13.1 10.6 4.852h6.961z",
  google: "M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z",
  tiktok: "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z",
};
/* eslint-enable max-len */

// Pastille « abonnement récurrent » (même dessin que brand-logos.js).
const REC_BADGE = '<b class="lb lb-rec" title="Abonnement récurrent"><svg viewBox="0 0 10 10"><path d="M7.6 6.7A3 3 0 1 1 7.7 3.6M7.9 1.3v2.4H5.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></b>';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\+/g, ' plus ').replace(/[^a-z0-9]+/g, ' ').trim();

// Glyphe Simple Icons centré (k = 1 : plein cadre, rogné par le rond).
const icon = (name, bg, fg = '#fff', k = 0.56) => ({
  bg,
  svg: `<path transform="translate(${(12 - 12 * k).toFixed(2)} ${(12 - 12 * k).toFixed(2)}) scale(${k})" fill="${fg}" d="${PATHS[name]}"/>`,
});

/**
 * [mots-clés, logo] ; logo null = pas de logo, sans chercher plus loin.
 * Un mot seul vaut aussi comme début de mot, plusieurs mots comme suite exacte.
 * « =mot » : mot entier seulement ; « ^mots » : mots entiers, en tête de libellé.
 */
export const MERCHANT_RULES = [
  [['netflix'], icon('netflix', '#000', '#E50914', 0.6)],
  [['canal plus', 'canalplus', 'mycanal'], { img: 'marques/canal-plus' }],
  [['youtube'], icon('youtube', '#fff', '#FF0000', 0.66)],
  [['google', 'alphabet'], icon('google', '#4285F4')],
  [['orange', 'sosh'], { img: 'marques/orange' }],
  [['claude', 'anthropic'], icon('claude', '#D97757')],
  [['playstation', 'psn', 'sony'], icon('playstation', '#0070D1', '#fff', 0.62)],
  [['ovh'], icon('ovh', '#123F6D', '#fff', 0.62)],
  [['engie'], { img: 'societes/engie' }],
  [['decathlon', 'evy'], { img: 'marques/decathlon' }], // Evy : assurance vélo de Decathlon
  [['societe generale', 'sg'], { img: 'etablissements/societe-generale' }],
  [['zwift'], { img: 'marques/zwift' }],
  [['lemonade'], { img: 'marques/lemonade' }],
  [['octopus'], { img: 'marques/octopus-energy' }],
  [['ligue 1', 'ligue1'], { img: 'marques/ligue1plus' }],
  [['intervals'], { img: 'marques/intervals-icu' }],
  // Enseignes des opérations (Budget > Opérations).
  [['unibet'], { img: 'marques/unibet' }],
  [['betclic'], { img: 'marques/betclic' }],
  [['fdj', 'francaise des jeux'], { img: 'marques/fdj' }],
  [['winamax'], { img: 'marques/winamax' }],
  [['polymarket', 'swapped'], { img: 'marques/polymarket' }],
  [['amazon'], { img: 'marques/amazon' }],
  [['nintendo'], { img: 'marques/nintendo' }],
  [['instant gaming'], { img: 'marques/instant-gaming' }],
  [['ticketmaster'], { img: 'marques/ticketmaster' }],
  [['tiktok'], icon('tiktok', '#000', '#fff', 0.56)],
  [['chatgpt', 'openai'], { img: 'marques/openai' }],
  [['gcore', 'g core'], { img: 'marques/gcore' }],
  [['paypal'], { img: 'marques/paypal' }],
  [['leboncoin'], { img: 'marques/leboncoin' }],
  [['lucya'], { img: 'marques/lucya' }], // Lucya CNP, contrat d'Assurancevie.com
  [['saxo'], { img: 'etablissements/saxo' }],
  [['iroko'], { img: 'etablissements/iroko' }],
  [['mutuelle generation'], { img: 'marques/generation' }],
  [['cpam', 'ameli'], { img: 'marques/ameli' }],
  [['impots', 'dgfip'], { img: 'marques/dgfip' }],
  [['la poste', 'laposte'], { img: 'marques/laposte' }],
  [['sncf'], { img: 'marques/sncf-connect' }],
  [['navigo', 'idfm'], { img: 'marques/idfm' }],
  [['tbm'], { img: 'marques/tbm' }],
  [['intermarche', 'inter aps'], { img: 'marques/intermarche' }],
  [['bricomarche'], { img: 'marques/bricomarche' }],
  [['coin des barons'], { img: 'marques/coin-des-barons' }],
  [['joybuy'], { img: 'marques/joybuy' }],
  [['ecole du vin'], { img: 'marques/ecole-du-vin' }],
  [['too good to go', 'tgtg'], { img: 'marques/toogoodtogo' }],
  [['deliveroo'], { img: 'marques/deliveroo' }],
  [['mcdonald'], { img: 'marques/mcdonalds' }],
  [['amorino'], { img: 'marques/amorino' }],
  [['boulangerie paul'], { img: 'marques/paul' }], // pas « Paul » seul : un prénom
  [['sogeres'], { img: 'marques/sogeres' }],
  [['grandoptical', 'grand optical'], { img: 'marques/grandoptical' }],
  [['z event', 'zevent'], { img: 'marques/zevent' }],
  [['association reves'], { img: 'marques/reves' }],
  // Grandes enseignes françaises. Le tri par préfixe suffit aux noms sans ambiguïté ; « = » et « ^ » protègent des
  // mots courants, prénoms et homonymes (« Action contre la Faim », « Artisan boulanger », « Essonne »).
  // Alimentation.
  [['carrefour'], { img: 'marques/carrefour' }],
  [['leclerc'], { img: 'marques/leclerc' }],
  [['auchan'], { img: 'marques/auchan' }],
  [['lidl'], { img: 'marques/lidl' }],
  [['=aldi'], { img: 'marques/aldi' }],
  [['monoprix', '=monop'], { img: 'marques/monoprix' }],
  [['franprix'], { img: 'marques/franprix' }],
  [['systeme u', 'super u', 'hyper u', 'marche u', 'u express'], { img: 'marques/systeme-u' }],
  [['^picard', 'picard surgeles'], { img: 'marques/picard' }],
  [['grand frais'], { img: 'marques/grand-frais' }],
  [['biocoop'], { img: 'marques/biocoop' }],
  [['naturalia'], { img: 'marques/naturalia' }],
  [['=netto'], { img: 'marques/netto' }],
  [['costco'], { img: 'marques/costco' }],
  [['chronodrive'], { img: 'marques/chronodrive' }],
  [['la vie claire'], { img: 'marques/la-vie-claire' }],
  [['marie blachere'], { img: 'marques/marie-blachere' }],
  // Restauration.
  [['uber eats', 'ubereats'], { img: 'marques/uber-eats' }],
  [['just eat', 'justeat'], { img: 'marques/just-eat' }],
  [['burger king'], { img: 'marques/burger-king' }],
  [['=kfc'], { img: 'marques/kfc' }],
  [['starbucks'], { img: 'marques/starbucks' }],
  [['domino s', 'dominos'], { img: 'marques/dominos' }],
  [['^quick'], { img: 'marques/quick' }],
  [['=subway'], { img: 'marques/subway' }],
  [['five guys'], { img: 'marques/five-guys' }],
  [['pizza hut'], { img: 'marques/pizza-hut' }],
  [['sushi shop'], { img: 'marques/sushi-shop' }],
  [['flunch'], { img: 'marques/flunch' }],
  [['buffalo grill'], { img: 'marques/buffalo-grill' }],
  [['^hippopotamus'], { img: 'marques/hippopotamus' }],
  [['brioche doree'], { img: 'marques/brioche-doree' }],
  // Énergie et télécoms.
  [['=edf'], { img: 'marques/edf' }],
  [['totalenergies', 'total energies', 'total access', 'relais total'], { img: 'marques/totalenergies' }],
  [['veolia'], { img: 'marques/veolia' }],
  [['^free', 'free mobile', 'free telecom', 'freebox'], { img: 'marques/free' }],
  [['=sfr'], { img: 'marques/sfr' }],
  [['bouygues'], { img: 'marques/bouygues-telecom' }],
  // Transports, auto et voyages.
  [['=ratp'], { img: 'marques/ratp' }],
  [['=uber'], { img: 'marques/uber' }],
  [['blablacar'], { img: 'marques/blablacar' }],
  [['^bolt', 'bolt eu'], { img: 'marques/bolt' }],
  [['^lime'], { img: 'marques/lime' }],
  [['flixbus'], { img: 'marques/flixbus' }],
  [['=esso'], { img: 'marques/esso' }],
  [['station bp', 'bp france'], { img: 'marques/bp' }], // « BP » seul : aussi Banque Populaire
  [['^shell', 'station shell'], { img: 'marques/shell' }],
  [['vinci autoroute', 'vinci autoroutes', 'cofiroute'], { img: 'marques/vinci-autoroutes' }],
  [['=ulys'], { img: 'marques/ulys' }],
  [['^indigo', 'parkindigo', 'parking indigo'], { img: 'marques/indigo' }],
  [['=tesla'], { img: 'marques/tesla' }],
  [['norauto'], { img: 'marques/norauto' }],
  [['feu vert'], { img: 'marques/feu-vert' }],
  [['=midas'], { img: 'marques/midas' }],
  [['^speedy'], { img: 'marques/speedy' }],
  [['air france', 'airfrance'], { img: 'marques/air-france' }],
  [['easyjet'], { img: 'marques/easyjet' }],
  [['ryanair'], { img: 'marques/ryanair' }],
  [['transavia'], { img: 'marques/transavia' }],
  [['airbnb'], { img: 'marques/airbnb' }],
  [['^booking', 'booking com'], { img: 'marques/booking' }],
  [['abritel'], { img: 'marques/abritel' }],
  [['=sixt'], { img: 'marques/sixt' }],
  [['europcar'], { img: 'marques/europcar' }],
  [['=hertz'], { img: 'marques/hertz' }],
  [['=accor', 'accorhotels'], { img: 'marques/accor' }],
  // Loisirs, sport et culture.
  [['spotify'], { img: 'marques/spotify' }],
  [['deezer'], { img: 'marques/deezer' }],
  [['disney plus', 'disneyplus'], { img: 'marques/disney-plus' }],
  [['basic fit', 'basicfit'], { img: 'marques/basic-fit' }],
  [['fitness park'], { img: 'marques/fitness-park' }],
  [['=ugc'], { img: 'marques/ugc' }],
  [['=pathe'], { img: 'marques/pathe' }],
  [['=mk2'], { img: 'marques/mk2' }],
  [['=cgr'], { img: 'marques/cgr' }],
  [['=steam', 'steampowered', 'steamgames'], { img: 'marques/steam' }],
  [['=xbox'], { img: 'marques/xbox' }],
  [['micromania'], { img: 'marques/micromania' }],
  [['=cultura'], { img: 'marques/cultura' }],
  [['intersport'], { img: 'marques/intersport' }],
  [['alltricks'], { img: 'marques/alltricks' }],
  [['vieux campeur'], { img: 'marques/au-vieux-campeur' }],
  [['king jouet'], { img: 'marques/king-jouet' }],
  [['joueclub'], { img: 'marques/joueclub' }],
  [['grande recre'], { img: 'marques/la-grande-recre' }],
  [['nature et decouvertes', 'nature decouvertes'], { img: 'marques/nature-decouvertes' }],
  [['^relay'], { img: 'marques/relay' }],
  // High-tech et vente en ligne.
  [['fnac'], { img: 'marques/fnac' }],
  [['=darty'], { img: 'marques/darty' }],
  [['^boulanger', 'boulanger com'], { img: 'marques/boulanger' }],
  [['=ldlc'], { img: 'marques/ldlc' }],
  [['back market', 'backmarket'], { img: 'marques/back-market' }],
  [['electro depot'], { img: 'marques/electro-depot' }],
  [['cdiscount'], { img: 'marques/cdiscount' }],
  [['rakuten', 'priceminister'], { img: 'marques/rakuten' }],
  [['vinted'], { img: 'marques/vinted' }],
  [['veepee', 'vente privee com'], { img: 'marques/veepee' }],
  [['showroomprive'], { img: 'marques/showroomprive' }],
  [['aliexpress'], { img: 'marques/aliexpress' }],
  [['=temu'], { img: 'marques/temu' }],
  [['=shein'], { img: 'marques/shein' }],
  [['zalando'], { img: 'marques/zalando' }],
  [['=asos'], { img: 'marques/asos' }],
  [['=ebay'], { img: 'marques/ebay' }],
  [['la redoute', 'laredoute'], { img: 'marques/la-redoute' }],
  // Mode et beauté.
  [['galeries lafayette'], { img: 'marques/galeries-lafayette' }],
  [['^printemps'], { img: 'marques/printemps' }],
  [['=nike'], { img: 'marques/nike' }],
  [['adidas'], { img: 'marques/adidas' }],
  [['=zara'], { img: 'marques/zara' }],
  [['^h m'], { img: 'marques/h-m' }],
  [['uniqlo'], { img: 'marques/uniqlo' }],
  [['kiabi'], { img: 'marques/kiabi' }],
  [['=celio'], { img: 'marques/celio' }],
  [['primark'], { img: 'marques/primark' }],
  [['^c a'], { img: 'marques/c-a' }],
  [['bershka'], { img: 'marques/bershka' }],
  [['^mango'], { img: 'marques/mango' }],
  [['=etam'], { img: 'marques/etam' }],
  [['petit bateau'], { img: 'marques/petit-bateau' }],
  [['=gemo'], { img: 'marques/gemo' }],
  [['chaussea'], { img: 'marques/chaussea' }],
  [['foot locker', 'footlocker'], { img: 'marques/foot-locker' }],
  [['sephora'], { img: 'marques/sephora' }],
  [['marionnaud'], { img: 'marques/marionnaud' }],
  [['nocibe'], { img: 'marques/nocibe' }],
  [['yves rocher'], { img: 'marques/yves-rocher' }],
  // Maison, bricolage et jardin.
  [['ikea'], { img: 'marques/ikea' }],
  [['maisons du monde'], { img: 'marques/maisons-du-monde' }],
  [['conforama'], { img: 'marques/conforama' }],
  [['^but'], { img: 'marques/but' }],
  [['=alinea'], { img: 'marques/alinea' }],
  [['=hema'], { img: 'marques/hema' }],
  [['action logement'], { img: 'marques/action-logement' }],
  [['action contre', 'action enfance', 'action sociale'], null],
  [['^action'], { img: 'marques/action' }],
  [['=gifi'], { img: 'marques/gifi' }],
  [['^normal'], { img: 'marques/normal' }],
  [['flying tiger'], { img: 'marques/flying-tiger' }],
  [['foir fouille', 'foirfouille'], { img: 'marques/la-foirfouille' }],
  [['stokomani'], { img: 'marques/stokomani' }],
  [['bureau vallee'], { img: 'marques/bureau-vallee' }],
  [['leroy merlin', 'leroymerlin'], { img: 'marques/leroy-merlin' }],
  [['castorama'], { img: 'marques/castorama' }],
  [['brico depot', 'bricodepot'], { img: 'marques/brico-depot' }],
  [['bricorama'], { img: 'marques/bricorama' }],
  [['mr bricolage', 'monsieur bricolage'], { img: 'marques/mr-bricolage' }],
  [['^truffaut'], { img: 'marques/truffaut' }],
  [['jardiland'], { img: 'marques/jardiland' }],
  [['gamm vert'], { img: 'marques/gamm-vert' }],
  [['=botanic'], { img: 'marques/botanic' }],
  [['manomano'], { img: 'marques/manomano' }],
  [['point p'], { img: 'marques/point-p' }],
  [['weldom'], { img: 'marques/weldom' }],
  [['maxi zoo', 'maxizoo'], { img: 'marques/maxi-zoo' }],
  // Santé, assurances, organismes et colis.
  [['doctolib'], { img: 'marques/doctolib' }],
  [['alan assurance', 'alan sante', 'alan sa'], { img: 'marques/alan' }],
  [['optic 2000'], { img: 'marques/optic-2000' }],
  [['=krys'], { img: 'marques/krys' }],
  [['afflelou'], { img: 'marques/afflelou' }],
  [['=maif'], { img: 'marques/maif' }],
  [['=macif'], { img: 'marques/macif' }],
  [['matmut'], { img: 'marques/matmut' }],
  [['=gmf'], { img: 'marques/gmf' }],
  [['=maaf'], { img: 'marques/maaf' }],
  [['=mma'], { img: 'marques/mma' }],
  [['=axa'], { img: 'marques/axa' }],
  [['allianz'], { img: 'marques/allianz' }],
  [['groupama'], { img: 'marques/groupama' }],
  [['=caf'], { img: 'marques/caf' }],
  [['france travail', 'pole emploi'], { img: 'marques/france-travail' }],
  [['urssaf'], { img: 'marques/urssaf' }],
  [['mondial relay'], { img: 'marques/mondial-relay' }],
  [['chronopost'], { img: 'marques/chronopost' }],
  // Services numériques.
  [['=apple', 'itunes'], { img: 'marques/apple' }],
  [['microsoft'], { img: 'marques/microsoft' }],
  [['github'], { img: 'marques/github' }],
];

/** Fichiers à servir sous /logos/<nom>.png (lus par le serveur). */
export const MERCHANT_LOGO_FILES = [...new Set(MERCHANT_RULES.map(([, l]) => l?.img).filter(Boolean))];

const hasWords = (hay, key) => {
  const h = ` ${hay} `;
  const k = norm(key);
  if (key[0] === '^') return h.startsWith(` ${k} `);
  if (key[0] === '=') return h.includes(` ${k} `);
  return k && (h.includes(` ${k} `) || (!k.includes(' ') && k.length >= 3 && h.split(' ').some((w) => w.startsWith(k))));
};

/** Logo d'un abonnement d'après son libellé / sa clé marchand : { img } | { bg, svg } | null. */
export function merchantLogo(label = '', merchantKey = '') {
  const hay = `${norm(label)} ${norm(merchantKey)}`.trim();
  if (!hay) return null;
  for (const [keys, logo] of MERCHANT_RULES) if (keys.some((k) => hasWords(hay, k))) return logo;
  return null;
}

/**
 * Pastille ronde du logo d'un abonnement (même gabarit que brand-logos : .logo > .lc).
 * Renvoie `fallback` (par ex. le pictogramme de sa catégorie) si l'organisme n'est pas reconnu.
 */
export function merchantLogoHtml(item = {}, { cls = 'logo', fallback = '', title = '', recurring = false } = {}) {
  const l = merchantLogo(item.label, item.merchantKey);
  if (!l) return fallback;
  const t = title ? ` title="${esc(title)}"` : ' aria-hidden="true"';
  const body = l.img
    ? `<img src="/logos/${l.img}.png" alt="" loading="lazy" decoding="async">`
    : `<svg viewBox="0 0 24 24" width="100%" height="100%"><rect width="24" height="24" fill="${l.bg}"/>${l.svg}</svg>`;
  return `<span class="${esc(cls)}${recurring ? ' has-badge' : ''}" data-merchant-logo${t}><span class="lc">${body}</span>${recurring ? REC_BADGE : ''}</span>`;
}

/**
 * Logo d'une opération (Budget > Opérations) : enseigne d'après son libellé marchand (ou sa contrepartie),
 * sinon `fallback` (l'icône de sa catégorie).
 */
export function transactionLogoHtml(tx = {}, opts = {}) {
  return merchantLogoHtml({ label: tx.merchantLabel || tx.counterparty || '', merchantKey: tx.merchantKey || '' }, opts);
}
