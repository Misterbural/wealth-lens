// Casse des noms de sociétés affichés (site, appli, e-mails, connecteur) :
// majuscule au début de chaque mot, le reste en minuscules, sauf les sigles
// qui restent en capitales. « GENERAL ELECTRIC » → « General Electric »,
// « GE AEROSPACE » → « GE Aerospace », « S&P GLOBAL » → « S&P Global ».
//
// Les sources écrivent presque tout en capitales : un sigle n'y est pas
// distinguable d'un mot. Règle retenue :
//   - mot de 3 lettres ou moins → sigle (GE, IBM, AMD, UBS, SAP, BNP…), sauf les
//     mots courants de la liste WORDS (Air, Oil, New, Bank Of…) ;
//   - mot sans voyelle → sigle (HSBC, LVMH, TSMC), sauf les abréviations de WORDS
//     (Hldgs, Mfg, Grp) ;
//   - sigles plus longs de la liste ACRONYMS (ASML, BBVA, ICBC…) ;
//   - mot contenant un chiffre → tel quel, lettres finales en minuscules (3M, L3Harris) ;
//   - quelques graphies de marque (JPMorgan, AbbVie, BlackRock) dans SPECIAL.
// Un mot déjà en minuscules ou en casse mixte (source déjà soignée) est gardé.
// Module partagé avec le navigateur (servi tel quel par le serveur).

// Mots courts qui ne sont pas des sigles, et abréviations sans voyelle.
const WORDS = new Set([
  'A', 'AN', 'AND', 'THE', 'OF', 'FOR', 'ON', 'IN', 'AT', 'TO', 'BY', 'OR', 'ET', 'DE', 'DU', 'DES', 'LA', 'LE', 'LES',
  'EL', 'DI', 'DA', 'DO', 'DOS', 'DAS', 'DEL', 'DER', 'DEN', 'DIE', 'VAN', 'VON', 'LOS', 'LAS', 'SAN', 'AUX', 'AU', 'UND',
  'CO', 'COS', 'INC', 'LTD', 'CIA', 'OYJ', 'SPA', 'BHD', 'TBK',
  'AIR', 'OIL', 'GAS', 'NEW', 'ONE', 'TWO', 'BIG', 'SUN', 'BAY', 'SEA', 'RIO', 'BIO', 'CAP', 'BOX', 'ART', 'CAR', 'LAB',
  'PAN', 'PAY', 'NET', 'WEB', 'MED', 'SKY', 'OLD', 'FOX', 'GAP', 'HUB', 'RED', 'TOP', 'ALL', 'KIA', 'AON',
  'ARM', 'CAN', 'DAY', 'END', 'FAR', 'GO', 'HOME', 'KEY', 'LAND', 'MAN', 'MAX', 'MEN', 'MIX', 'NOW', 'OAK', 'OUT', 'POP',
  'RAY', 'SEE', 'SON', 'SONS', 'TEA', 'TEN', 'TIN', 'TOY', 'UP', 'USE', 'WAY', 'WIN', 'ZOO', 'EYE', 'AGE', 'AID',
  'COM', 'BUY', 'DR', 'MID', 'YUM', 'SOF', 'ELI', 'LAM', 'FIN', 'AUS', 'NAT', 'ENT', 'RE', 'EXP', 'GEN', 'SUB', 'SOC',
  'GRP', 'MFG', 'HLDG', 'HLDGS', 'HLDNG', 'HLDNGS', 'SYS', 'SVC', 'SVCS', 'MGMT', 'PPTY', 'PPTYS', 'FINL', 'TECH', 'IND',
  'INDS', 'INTL', 'CORP', 'BNCRP', 'BCRP', 'DVLP', 'PRTNRS', 'PRTN', 'MKTS', 'PRDCTS', 'PRDS', 'PWR', 'STRS', 'TRST', 'TR',
  'BK', 'BCP', 'BRS', 'CHM', 'CMNTY', 'CNTRL', 'CTRL', 'DSTR', 'ELCTRC', 'ELEC', 'ENGY', 'FD', 'GRWTH', 'HLTH', 'HLTHCR',
  'INVST', 'LRNG', 'MRKT', 'NTWK', 'PLNT', 'RLTY', 'RSCH', 'SCTY', 'SFTWR', 'SPRTS', 'ST', 'STL', 'TRNSPRT', 'WRLD', 'WTR',
]);
// Mot réduit à une ou deux voyelles ou plus de 3 lettres, mais sigle quand même.
const ACRONYMS = new Set([
  'CBRE', 'IDEX', 'FTAI', 'IREN', 'CACI', 'DOCU',
  'ASML', 'BBVA', 'ICBC', 'OCBC', 'RELX', 'MSCI', 'KDDI', 'BASF', 'AMETEK', 'IDEXX', 'ANZ', 'CIBC', 'BAWAG',
  'IQVIA', 'NVR', 'UCB', 'ABN', 'AMRO', 'ING', 'KBC', 'DNB', 'OMV', 'OTP', 'NIB', 'AENA', 'IAG', 'SEB', 'AXA', 'EDP', 'ENI',
  'KGAA', 'ADR', 'REIT', 'ETF', 'SICAV', 'AECOM', 'CACEIS', 'IHI', 'SBI', 'HDFC', 'ICICI', 'LG', 'SK', 'CJ', 'GS', 'TCS',
  'MTR', 'AIA', 'CLP', 'DBS', 'UOB', 'BYD', 'JD', 'NIO', 'XPENG', 'BOE', 'CATL', 'NARI', 'ZTE', 'TDK', 'NEC', 'NTT', 'ANA',
  'SMC', 'KAO', 'DSV', 'NKT', 'GN', 'ISS', 'NN', 'ASM', 'ASR', 'IMCD', 'SGS', 'ABB', 'EMS', 'VAT', 'SIG', 'BKW', 'RWE',
  'EON', 'SAP', 'MTU', 'BMW', 'DHL', 'HEICO', 'LKQ', 'RTX', 'CSX', 'PNC', 'CME', 'HCA', 'EOG', 'AES', 'DTE', 'NRG', 'PPG',
  'PPL', 'AMD', 'IBM', 'KLA', 'NXP', 'ONEOK', 'UPS', 'CVS', 'TJX', 'MSA', 'AMN',
]);
// Graphies de marque (casse mixte) pour des noms fréquents.
const SPECIAL = {
  JPMORGAN: 'JPMorgan', ABBVIE: 'AbbVie', BLACKROCK: 'BlackRock', PAYPAL: 'PayPal', SERVICENOW: 'ServiceNow',
  CROWDSTRIKE: 'CrowdStrike', FEDEX: 'FedEx', BIONTECH: 'BioNTech', ASTRAZENECA: 'AstraZeneca', DOORDASH: 'DoorDash',
  GLAXOSMITHKLINE: 'GlaxoSmithKline', ARCELORMITTAL: 'ArcelorMittal', CAIXABANK: 'CaixaBank', MERCADOLIBRE: 'MercadoLibre',
  NETAPP: 'NetApp', GODADDY: 'GoDaddy', MONGODB: 'MongoDB', HUBSPOT: 'HubSpot', STMICROELECTRONICS: 'STMicroelectronics',
  TOTALENERGIES: 'TotalEnergies', ESSILORLUXOTTICA: 'EssilorLuxottica', UNITEDHEALTH: 'UnitedHealth', PEPSICO: 'PepsiCo',
  EBAY: 'eBay', KGAA: 'KGaA', IQVIA: 'IQVIA', APPLOVIN: 'AppLovin', EXXONMOBIL: 'ExxonMobil',
  PROSIEBENSAT: 'ProSiebenSat', SALMAR: 'SalMar', SPAREBANK: 'SpareBank', GRUBHUB: 'GrubHub', LINKEDIN: 'LinkedIn',
  YOUTUBE: 'YouTube', TMOBILE: 'T-Mobile', AUTOZONE: 'AutoZone',
  SOFI: 'SoFi', SHARKNINJA: 'SharkNinja', TECHNIPFMC: 'TechnipFMC', LYONDELLBASELL: 'LyondellBasell', NISOURCE: 'NiSource',
  NVENT: 'nVent', COREWEAVE: 'CoreWeave', SPACEMOBILE: 'SpaceMobile', L3HARRIS: 'L3Harris', PULTEGROUP: 'PulteGroup',
  KEYCORP: 'KeyCorp', MASTEC: 'MasTec', ECHOSTAR: 'EchoStar', DOCUSIGN: 'DocuSign', MCDONALDS: "McDonald's",
  CONOCOPHILLIPS: 'ConocoPhillips', METLIFE: 'MetLife', INBEV: 'InBev', NATWEST: 'NatWest', TRANSDIGM: 'TransDigm',
  UNICREDIT: 'UniCredit', MCMORAN: 'McMoRan', HUBBELL: 'Hubbell', CARMAX: 'CarMax', DAVITA: 'DaVita', DEXCOM: 'DexCom', FACTSET: 'FactSet', FIRSTENERGY: 'FirstEnergy',
  MARKETAXESS: 'MarketAxess', NORTONLIFELOCK: 'NortonLifeLock', ONEMAIN: 'OneMain',
  RESMED: 'ResMed', SOLAREDGE: 'SolarEdge', TRANSUNION: 'TransUnion',
  WESTROCK: 'WestRock', CENTERPOINT: 'CenterPoint',
  DUPONT: 'DuPont', MCKESSON: 'McKesson', MCDONALD: 'McDonald', MCCORMICK: 'McCormick',
  BIOMARIN: 'BioMarin', PDD: 'PDD', NEXTERA: 'NextEra', SOFTBANK: 'SoftBank', ZOOMINFO: 'ZoomInfo',
  VERISIGN: 'VeriSign',
};

const VOWEL = /[AEIOUYÀ-ÖØ-Ý]/;
const LETTERS = /\p{L}/u;

const capitalize = (word) => word.charAt(0) + word.slice(1).toLocaleLowerCase('fr');

/** Casse d'un mot écrit tout en capitales. */
function caseWord(word) {
  const plain = word.normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (SPECIAL[plain]) return SPECIAL[plain];
  if (/\d/.test(word)) return word.replace(/\d\p{L}+$/u, (m) => m[0] + capitalize(m.slice(1)));
  if (WORDS.has(plain)) return capitalize(word);
  if (ACRONYMS.has(plain)) return word;
  if (plain.length <= 3 || !VOWEL.test(plain)) return word;
  return capitalize(word);
}

/**
 * Nom de société lisible. Sans effet sur un nom déjà en casse mixte, donc
 * applicable plusieurs fois (serveur puis navigateur) sans dommage.
 */
export function companyName(name) {
  if (name == null) return name;
  const text = String(name);
  if (!LETTERS.test(text)) return text;
  // Mots : suites de lettres et chiffres ; le reste (espaces, tirets, &, points,
  // apostrophes, parenthèses) est conservé tel quel.
  return text
    .replace(/[\p{L}\p{N}]+/gu, (word, offset) => {
      if (word !== word.toLocaleUpperCase('fr')) return word; // déjà en casse mixte
      const prev = text[offset - 1];
      // « L'OREAL », « D'IETEREN » : l' et d' (une lettre avant une apostrophe).
      if (word.length === 1 && /['’]/.test(text[offset + 1] || '') && /^[LDN]$/.test(word)) return word;
      // « MCDONALD'S » : s après apostrophe.
      if (/['’]/.test(prev || '') && word.length <= 2 && /^(S|T|LL|RE|VE|D)$/.test(word)) return word.toLocaleLowerCase('fr');
      const next = text[offset + word.length];
      // « S&P », « AT&T » : lettres collées à une esperluette.
      if ((prev === '&' || next === '&') && word.length <= 3) return word;
      // « AMAZON.COM », « E.ON » : mot collé à un point.
      if (prev === '.' && /[\p{L}\p{N}]/u.test(text[offset - 2] || '')) {
        if (word === 'COM') return 'com';
        if (/(^|[^\p{L}])\p{L}$/u.test(text.slice(0, offset - 1))) return word;
      }
      // Code pays ajouté par MSCI : « BHP GROUP (AU) ».
      if (word.length === 2 && prev === '(' && next === ')') return word;
      if (word.length > 2 && /^MC/.test(word) && SPECIAL[word] === undefined) return `Mc${capitalize(word.slice(2))}`;
      return caseWord(word);
    });
}
