// Mise à jour automatique des fonds actifs à partir des rapports mensuels du gérant.
//
//   node src/cli.js update-funds            # cherche les rapports parus et les enregistre
//   node src/cli.js update-funds --dry-run  # cherche et lit, sans rien écrire
//   node src/cli.js update-funds --dry-run --since 2026-06-30   # essai sur des rapports déjà parus
//   node src/cli.js update-funds --pdf fonds=rapport.pdf --url <adresse>   # rapport téléchargé à la main
//
// Lancé chaque jour par GitHub Actions (.github/workflows/update-funds.yml).
// Chaque rapport lu devient un fichier daté (data/active-funds/<fonds>/<date>.yaml) :
// le dépôt garde ainsi l'historique de la composition, et l'outil utilise le plus
// récent. Pas de base de données : le volume est minuscule (un fichier par fonds
// et par mois), et chaque mise à jour est un commit, relu et réversible.
//
// Où trouver le rapport : Indépendance AM le dépose dans sa médiathèque WordPress,
//   <site>/wp-content/uploads/<AAAA>/<MM>/<AAMMJJ>-<slug>[-N].pdf
// où AAMMJJ est le dernier jour ouvré du mois couvert, AAAA/MM le mois de mise en
// ligne (en général le mois suivant) et -N un suffixe ajouté par WordPress quand
// le nom existe déjà. On interroge d'abord l'index de la médiathèque (API
// WordPress) ; s'il ne répond pas, on essaie les adresses possibles.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import YAML from 'yaml';

import { loadCatalog } from './catalog.js';
import { countryCode } from './countries.js';
import { defaultDataDir, defaultSnapshotPath, PROJECT_ROOT } from './data-dir.js';
import { parseFundReport } from './fund-report-pdf.js';
import { companyKey } from './normalize.js';
import { loadSnapshot } from './reference.js';
import { latestReportFile, targetReportDir } from './report.js';

const ROOT = PROJECT_ROOT;
export const COMPANIES_PATH = path.join(ROOT, 'data', 'active-funds', 'companies.yaml');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36',
  Accept: 'application/pdf,application/json,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9',
};
const TIMEOUT_MS = 20_000;
const MAX_MONTHS_BACK = 3;

// Pays européens acceptés depuis la copie de référence pour une société inconnue
// (évite de prendre l'indien Titan Company pour « Titan »).
const EUROPE = new Set('AT BE CH CY CZ DE DK EE ES FI FR GB GR HU IE IS IT LU MT NL NO PL PT SE SI SK'.split(' '));

// ------------------------------------------------------------------ dates

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const yymmdd = (d) => iso(d).slice(2).replace(/-/g, '');

/** Jours susceptibles de dater le rapport du mois (année, mois 0-11) : derniers jours ouvrés, du plus probable au moins probable. */
export function reportDates(year, month) {
  const dates = [];
  const d = new Date(Date.UTC(year, month + 1, 0)); // dernier jour du mois
  while (dates.length < 3) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.push(new Date(d));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  const last = new Date(Date.UTC(year, month + 1, 0));
  if (!dates.some((x) => +x === +last)) dates.push(last); // certains rapports sont datés du dernier jour calendaire
  return dates;
}

/** Mois (année, mois 0-11) dont le rapport peut être paru et n'est pas encore enregistré. */
export function monthsToCheck(latestAsOf, today = new Date()) {
  const months = [];
  for (let back = MAX_MONTHS_BACK; back >= 1; back--) {
    const m = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1));
    if (!latestAsOf || iso(m).slice(0, 7) > latestAsOf.slice(0, 7)) {
      months.push({ year: m.getUTCFullYear(), month: m.getUTCMonth() });
    }
  }
  return months;
}

/** Adresses possibles du rapport d'un mois, de la plus probable à la moins probable. */
export function candidateUrls(site, slug, year, month) {
  const urls = [];
  const folders = [1, 2, 0].map((k) => new Date(Date.UTC(year, month + k, 1)));
  for (const date of reportDates(year, month)) {
    for (const suffix of ['', '-1', '-2', '-3', '-4', '-5']) {
      for (const f of folders) {
        urls.push(`${site}/wp-content/uploads/${f.getUTCFullYear()}/${pad(f.getUTCMonth() + 1)}/${yymmdd(date)}-${slug}${suffix}.pdf`);
      }
    }
  }
  return urls;
}

/** Date couverte par un rapport, lue dans son nom de fichier (AAMMJJ-…). */
export function dateFromUrl(url, slug) {
  const m = new RegExp(`/(\\d{2})(\\d{2})(\\d{2})-${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-\\d+)?\\.pdf$`, 'i').exec(url);
  return m ? `20${m[1]}-${m[2]}-${m[3]}` : null;
}

// ------------------------------------------------------------------ réseau

async function request(url, method = 'GET') {
  try {
    return await fetch(url, { method, headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`erreur réseau sur ${url} : ${e.cause?.message || e.message}`);
  }
}

/** Rapports listés dans la médiathèque WordPress, ou null si l'index ne répond pas. */
async function listFromWordpress(site, slug, log) {
  const url = `${site}/wp-json/wp/v2/media?search=${encodeURIComponent(slug)}&per_page=50&orderby=date&order=desc&_fields=source_url`;
  try {
    const res = await request(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = await res.json();
    if (!Array.isArray(items)) throw new Error('réponse inattendue');
    return items.map((i) => i.source_url).filter((u) => typeof u === 'string' && dateFromUrl(u, slug));
  } catch (e) {
    log(`  index WordPress indisponible (${e.message}) : recherche par adresses`);
    return null;
  }
}

async function exists(url) {
  let res = await request(url, 'HEAD');
  if (res.status === 405 || res.status === 403) res = await request(url, 'GET');
  if (res.body && !res.bodyUsed) await res.body.cancel().catch(() => {});
  return res.ok && /pdf|octet-stream/i.test(res.headers.get('content-type') || 'application/pdf');
}

async function download(url) {
  const res = await request(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.subarray(0, 4).toString() !== '%PDF') throw new Error(`${url} n'est pas un PDF`);
  return bytes;
}

/** Rapports parus après `latestAsOf` : [{ asOf, url }], du plus ancien au plus récent. */
export async function findNewReports(discovery, latestAsOf, { today = new Date(), log = () => {} } = {}) {
  const { site, slug } = discovery;
  const months = monthsToCheck(latestAsOf, today);
  if (!months.length) return [];
  const found = new Map();
  const listed = await listFromWordpress(site, slug, log);
  if (listed) {
    for (const url of listed) {
      const asOf = dateFromUrl(url, slug);
      if (asOf > (latestAsOf || '') && !found.has(asOf)) found.set(asOf, url);
    }
  } else {
    for (const { year, month } of months) {
      for (const url of candidateUrls(site, slug, year, month)) {
        if (await exists(url)) {
          found.set(dateFromUrl(url, slug), url);
          break;
        }
      }
    }
  }
  return [...found].sort((a, b) => a[0].localeCompare(b[0])).map(([asOf, url]) => ({ asOf, url }));
}

// ------------------------------------------------------------------ construction du fichier

export function loadCompanies(file = COMPANIES_PATH) {
  const raw = YAML.parse(fs.readFileSync(file, 'utf8')) || {};
  return new Map(Object.entries(raw).map(([k, v]) => [companyKey(k), v]));
}

function snapshotIndex(snapshot) {
  const map = new Map();
  for (const r of snapshot?.rows || []) {
    const key = companyKey(r.name);
    if (key && !map.has(key) && EUROPE.has(countryCode(r.country))) map.set(key, r);
  }
  return map;
}

/**
 * Données du fichier YAML d'un fonds à partir du rapport lu (parseFundReport).
 * Renvoie { report, review } : review liste les sociétés dont le pays ou le
 * secteur n'a pas été trouvé et doit être complété dans companies.yaml.
 */
export function buildReport(parsed, { label, asOf, url, companies, snapshot = loadSnapshot() }) {
  const known = snapshotIndex(snapshot);
  const review = [];
  const describe = (raw) => {
    const hit = companies.get(companyKey(raw));
    if (hit) return { name: hit.name, country: hit.country ?? null, sector: hit.sector ?? null };
    const ref = known.get(companyKey(raw));
    review.push({ name: raw, country: ref?.country || null, sector: ref?.sector || null });
    return { name: raw, country: ref?.country || null, sector: ref?.sector || null, review: true };
  };
  const weights = new Map(parsed.top.map((t) => [t.name, t.weight]));
  const holdings = [
    ...parsed.top.map((t) => ({ ...describe(t.name), weight: t.weight })),
    ...parsed.names.filter((n) => !weights.has(n)).map((n) => describe(n)),
  ];
  const report = {
    label,
    report: 'Rapport mensuel Indépendance AM',
    as_of: asOf,
    url,
    invested_pct: parsed.investedPct,
    ...(parsed.countries ? { countries: parsed.countries } : {}),
    holdings,
  };
  return { report, review };
}

const HEADER = (url) => `# Généré automatiquement par « node src/cli.js update-funds » à partir du rapport
# mensuel du gérant : ${url}
# Poids publiés : 10 premières lignes (champ weight). Les autres sont estimés par
# l'outil (src/report.js). Pays et secteurs : data/active-funds/companies.yaml.
`;

export function writeReport(dir, report) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${report.as_of}.yaml`);
  const body = YAML.stringify(report, { lineWidth: 0, flowCollectionPadding: true, collectionStyle: 'block' })
    .replace(/^ {2}- name:/gm, '  - name:');
  fs.writeFileSync(file, HEADER(report.url) + '\n' + body);
  return file;
}

// ------------------------------------------------------------------ enchaînement

/** Fonds actifs du catalogue dont le rapport peut être cherché automatiquement. */
export function activeFunds(catalog = loadCatalog()) {
  return Object.values(catalog.indices)
    .map((e) => ({ entry: e, spec: e.sources.find((s) => s.type === 'report' && s.dir && s.discovery) }))
    .filter((f) => f.spec);
}

/** Returns true when every active fund in catalog.yaml has at least one YAML report available locally. */
export function hasAnyActiveFundReports({ dataDir = defaultDataDir(), catalog = loadCatalog() } = {}) {
  const funds = activeFunds(catalog);
  if (!funds.length) return true;
  return funds.every(({ spec }) => Boolean(latestReportFile(spec.dir, { dataDir })));
}

/**
 * Cherche, lit et enregistre les nouveaux rapports de chaque fonds actif.
 * Renvoie [{ fund, asOf, url, file, review, error }].
 */
export async function updateFunds({
  dryRun = false,
  since = null,
  today = new Date(),
  log = console.error,
  dataDir = defaultDataDir(),
  snapshotFile = defaultSnapshotPath(),
} = {}) {
  const companies = loadCompanies();
  const snapshot = loadSnapshot(snapshotFile);
  const results = [];
  for (const { entry, spec } of activeFunds()) {
    const dir = targetReportDir(spec.dir, dataDir);
    const latest = latestReportFile(spec.dir, { dataDir });
    // --since : fait comme si le dernier rapport enregistré datait de ce jour (essai à blanc).
    const latestAsOf = since || (latest ? path.basename(latest, '.yaml') : null);
    log(`${entry.label} : dernier rapport enregistré ${latestAsOf || 'aucun'}`);
    let reports;
    try {
      reports = await findNewReports(spec.discovery, latestAsOf, { today, log });
    } catch (e) {
      results.push({ fund: entry.label, error: e.message });
      continue;
    }
    if (!reports.length) log('  pas de nouveau rapport');
    for (const { asOf, url } of reports) {
      try {
        const parsed = await parseFundReport(await download(url));
        const { report, review } = buildReport(parsed, { label: entry.label, asOf, url, companies, snapshot });
        const file = dryRun ? null : writeReport(dir, report);
        log(`  ${asOf} : ${parsed.count} sociétés${parsed.unnamed ? ` (+${parsed.unnamed} sans nom dans le PDF)` : ''}, ${parsed.top.length} poids publiés${parsed.countries ? '' : ', répartition par pays illisible'} → ${file || '(non écrit)'}`);
        results.push({ key: entry.key, fund: entry.label, asOf, url, file, review, countries: Boolean(parsed.countries) });
      } catch (e) {
        log(`  ${asOf} : échec (${e.message})`);
        results.push({ fund: entry.label, asOf, url, error: e.message });
      }
    }
  }
  return results;
}

/** Fichier PDF téléchargé à la main : même traitement qu'un rapport trouvé en ligne. */
export async function importPdf(
  key,
  file,
  { url = null, asOf = null, dryRun = false, dataDir = defaultDataDir(), snapshotFile = defaultSnapshotPath() } = {},
) {
  const fund = activeFunds().find((f) => f.entry.key === key);
  if (!fund) throw new Error(`Fonds actif inconnu : ${key}`);
  const date = asOf || dateFromUrl(`/${path.basename(url || file)}`, fund.spec.discovery.slug);
  if (!date) throw new Error('Date du rapport introuvable dans le nom du fichier : précisez --date AAAA-MM-JJ.');
  const parsed = await parseFundReport(fs.readFileSync(file));
  const { report, review } = buildReport(parsed, {
    label: fund.entry.label,
    asOf: date,
    url: url || path.basename(file),
    companies: loadCompanies(),
    snapshot: loadSnapshot(snapshotFile),
  });
  return { report, review, file: dryRun ? null : writeReport(targetReportDir(fund.spec.dir, dataDir), report) };
}

