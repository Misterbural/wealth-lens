// Noms que MSCI écrit trop différemment des références iShares pour un
// rapprochement automatique (sigles, anciens noms, abréviations propres à MSCI).
// Utilisés seulement pour compléter le pays et le secteur. Clé : nom MSCI ;
// valeur : nom tel qu'il figure dans la référence (data/reference-snapshot.json.gz).
// Pour en ajouter : repérer le nom dans la liste « sans pays connu » de l'appli.

export const REFERENCE_ALIASES = {
  'BBVA': 'BANCO BILBAO VIZCAYA ARGENTARIA',
  'IBM CORP': 'INTERNATIONAL BUSINESS MACHINES CO',
  'ICBC': 'INDUSTRIAL AND COMMERCIAL BANK OF',
  'OCBC BANK': 'OVERSEA-CHINESE BANKING',
  'SAUDI ARAMCO': 'SAUDI ARABIAN OIL',
  'PETROBRAS': 'PETROLEO BRASILEIRO SA PETROBRAS',
  'INDITEX': 'INDUSTRIA DE DISENO TEXTIL SA',
  'GSK': 'GLAXOSMITHKLINE',
  'DEUTSCHE POST': 'DHL AG',
  'POLSKI KONCERN NAF ORLEN': 'ORLEN',
  'POWSZECHNY ZAKLAD UBEZP': 'PZU SA',
  'SABESP': 'COMPANHIA DE SANEAMENTO BASICO DE',
  'FEMSA': 'FOMENTO ECONOMICO MEXICANO',
  'CP KANSAS CITY': 'CANADIAN PACIFIC KANSAS CITY',
  'B3': 'B3 BRASIL BOLSA BALCAO SA',
  'KT&G CORP(KOREA TOBACCO)': 'KT&G CORP',
  'SOUTH 32': 'SOUTH32',
  'BOMBAY STOCK EXCHANGE': 'BSE LTD',
  'HUA HONG SC': 'HUA HONG GRACE SEMICONDUCTOR LTD',
  'ICTSI INTL CONTAINER': 'INTERNATIONAL CONTAINER TERMINAL S',
  'SOQUIMICH': 'SOCIEDAD QUIMICA Y MINERA DE CHILE',
  'ADANI PORTS AND SEZ': 'ADANI PORTS AND SPECIAL ECONOMIC Z',
  'HUNT (J.B.) TRANSPORT': 'JB HUNT TRANSPORT SERVICES',
  'CMOC GROUP': 'CHINA MOLYBDENUM H',
  'ACS ACTIV CONST Y SVCS': 'ACS ACTIVIDADES DE CONSTRUCCION Y',
  'VALE': 'CIA VALE DO RIO DOCE SH',
};

// Sociétés renommées ou écrites autrement d'une source à l'autre, que ni le nom
// ni le code boursier ne permettent de rapprocher (voir tickerMerge dans
// portfolio.js pour le cas général). Clé : un nom ; valeur : l'autre nom.
// Utilisés pour regrouper les lignes (comparaison d'indices, exposition).
export const COMPANY_ALIASES = {
  'GENERAL ELECTRIC': 'GE AEROSPACE',
  'FACEBOOK': 'META PLATFORMS',
  'RAYTHEON TECHNOLOGIES': 'RTX',
  'SCHLUMBERGER': 'SLB',
  'ROYAL DUTCH SHELL': 'SHELL',
  'BARRICK GOLD': 'BARRICK MINING',
  'AMERISOURCEBERGEN': 'CENCORA',
  'SQUARE': 'BLOCK',
  'MARSH & MCLENNAN': 'MARSH',
  'MARSH MCLENNAN': 'MARSH',
  'GOOGLE': 'ALPHABET',
  'BMW': 'BAYERISCHE MOTOREN WERKE',
  'LVMH': 'LVMH MOET HENNESSY LOUIS VUITTON',
  'LVMH MOET HENNESSY LOUIS VUI': 'LVMH MOET HENNESSY LOUIS VUITTON',
  'LAIR LIQUIDE SOCIETE ANONYME POUR': 'AIR LIQUIDE',
  "L'AIR LIQUIDE SOCIETE ANONYME POUR": 'AIR LIQUIDE',
};
