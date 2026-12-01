#!/usr/bin/env node
// Ligne de commande.
//
//   node src/cli.js list
//   node src/cli.js compute msci_acwi=10000 nasdaq100=4000 msci:703755=2500
//   node src/cli.js compute --percent --total 20000 msci_world=70 sp500=30
//   node src/cli.js compute file:export_msci.xlsx=5000 --csv detail.csv --all
//   node src/cli.js compute msci_world=6000 sp500=4000 --benchmark msci_acwi
//   node src/cli.js check [indice…]
//   node src/cli.js reference [fichier.csv…]   (régénère la copie pays / secteurs intégrée)
//   node src/cli.js update-funds [--dry-run]    (nouveaux rapports mensuels des fonds actifs)
//   node src/cli.js update-funds --pdf FONDS=rapport.pdf [--url ADRESSE] [--date AAAA-MM-JJ]
//   node src/cli.js rebalances [--dry-run] [--cache DOSSIER] [--summary f.json] [--alert f.md]
//   node src/cli.js backtest-data [--full] [--dry-run] [--only id,id] [--summary f.json]  (séries quotidiennes du backtest)
//                                               (relevé des indices MSCI suivis, détection des rebalancements)

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { analyze } from './analyze.js';
import { fileEntry, loadCatalog, msciEntry } from './catalog.js';
import { amountsFromPercentages } from './portfolio.js';
import { loadSnapshot, SNAPSHOT_PATH, writeSnapshot } from './reference.js';
import { isEquityRow } from './normalize.js';
import { describeSource, fetchHoldings, fetchRaw } from './sources.js';
import { importPdf, updateFunds } from './fund-update.js';
import { alertMarkdown, checkRebalances, loadSnapshotOf, rebalanceDetail } from './rebalances.js';
import { updateBacktestData } from './backtest-data.js';
import { hashPassword } from './auth.js';

const fmtEuro = (v) => `${v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const fmtPct = (v, d = 3) => `${v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d })} %`;

function resolve(token, indices) {
  if (token.startsWith('msci:')) return msciEntry(token.slice(5));
  if (token.startsWith('file:')) {
    const file = token.slice(5);
    return fileEntry(path.basename(file), fs.readFileSync(file));
  }
  if (!indices[token]) throw new Error(`Indice inconnu : ${token}. Voir « node src/cli.js list ».`);
  return indices[token];
}

function printTable(headers, rows, align) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) =>
    cells.map((c, i) => (align[i] === 'r' ? String(c).padStart(widths[i]) : String(c).padEnd(widths[i]))).join('  ');
  console.log(line(headers));
  console.log(widths.map((w) => '─'.repeat(w)).join('  '));
  for (const r of rows) console.log(line(r));
}

function cmdList() {
  const { indices } = loadCatalog();
  for (const [key, e] of Object.entries(indices)) {
    console.log(`${key.padEnd(22)} ${e.label}`);
    if (e.etfs) console.log(`${''.padEnd(22)}   ETF : ${e.etfs}`);
  }
  console.log('\nAutres : msci:<code> (tout indice MSCI par son code), file:<chemin> (CSV/XLSX/JSON/PDF).');
}

async function cmdCheck(keys) {
  const { indices, reference } = loadCatalog();
  const targets = keys.length ? keys.map((k) => [k, resolve(k, indices)]) : Object.entries(indices);
  if (!keys.length) targets.push(['reference', { label: 'Références pays / secteurs', sources: reference }]);
  for (const [, entry] of targets) {
    console.log(`\n== ${entry.label}`);
    for (const spec of entry.sources) {
      try {
        const fund = await fetchHoldings([spec]);
        const top = [...fund.holdings].sort((a, b) => b.weight - a.weight)[0];
        const noCountry = fund.holdings.filter((h) => !h.country).length;
        console.log(
          `  ✓ ${fund.sourceLabel} : ${fund.stats.rowsKept} titres, 1er = ${top.name} (${fmtPct(top.weight * 100, 2)})` +
            (noCountry ? `, ${noCountry} sans pays` : ''),
        );
      } catch (e) {
        console.log(`  ✗ ${e.message.split('\n').at(-1).replace(/^- /, '')}`);
      }
    }
  }
}

async function cmdCompute(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      percent: { type: 'boolean', default: false },
      total: { type: 'string', default: '10000' },
      top: { type: 'string', default: '50' },
      all: { type: 'boolean', default: false },
      csv: { type: 'string' },
      benchmark: { type: 'string' },
    },
  });
  const { indices, reference } = loadCatalog();
  const entries = [];
  const raw = {};
  for (const item of positionals) {
    const sep = item.lastIndexOf('=');
    if (sep < 0) throw new Error(`Format attendu INDICE=MONTANT, reçu : ${item}`);
    const entry = resolve(item.slice(0, sep), indices);
    entries.push(entry);
    raw[entry.key] = Number(item.slice(sep + 1).replace(',', '.'));
  }
  if (!entries.length) throw new Error('Indiquez au moins une position INDICE=MONTANT.');

  let amounts = raw;
  if (values.percent) {
    const res = amountsFromPercentages(raw, Number(values.total));
    amounts = res.amounts;
    if (Math.abs(res.entered - 100) > 0.01) {
      console.log(`⚠ Les pourcentages totalisent ${fmtPct(res.entered, 2)} : ils ont été ramenés à 100 %.`);
    }
  }

  const benchmark = values.benchmark ? resolve(values.benchmark, indices) : null;
  const result = await analyze(entries, amounts, reference, { benchmark, onProgress: (m) => console.error(`… ${m}`) });

  console.log('\nSources :');
  for (const s of result.sources) {
    console.log(
      `• ${s.label} ← ${s.sourceLabel}${s.exact ? '' : " (approximation : positions d'un ETF)"} : ${s.rows} titres` +
        (s.rowsDropped ? `, ${s.rowsDropped} ligne(s) hors actions retirée(s) (${fmtPct(s.droppedWeightShare * 100, 2)} du poids)` : ''),
    );
    for (const err of s.errors) console.log(`    (source ignorée) ${err}`);
  }
  if (result.reference?.used?.length) console.log(`• Pays / secteurs complétés via : ${result.reference.used.join(', ')}`);

  const rows = values.all ? result.rows : result.rows.slice(0, Number(values.top));
  console.log(`\nTotal investi : ${fmtEuro(result.total)} — ${result.rows.length} sociétés distinctes\n`);
  printTable(
    ['#', 'Société', 'Tickers', 'Pays', 'Montant', '% portefeuille'],
    rows.map((r, i) => [i + 1, r.company, r.tickers, r.country || '—', fmtEuro(r.amount), fmtPct(r.weightPct)]),
    ['r', 'l', 'l', 'l', 'r', 'r'],
  );
  if (!values.all && result.rows.length > rows.length) {
    console.log(`… ${result.rows.length - rows.length} autres sociétés (--all pour tout afficher, --csv pour exporter).`);
  }

  console.log('\nRépartition par pays :');
  printTable(
    ['Pays', 'Sociétés', 'Montant', '%'],
    result.byCountry.map((c) => [c.label, c.companies, fmtEuro(c.amount), fmtPct(c.weightPct, 2)]),
    ['l', 'r', 'r', 'r'],
  );

  console.log('\nRépartition par secteur :');
  printTable(
    ['Secteur', 'Sociétés', 'Montant', '%'],
    result.bySector.map((c) => [c.label, c.companies, fmtEuro(c.amount), fmtPct(c.weightPct, 2)]),
    ['l', 'r', 'r', 'r'],
  );

  console.log('\nRépartition par devise (devise du pays de la société) :');
  printTable(
    ['Devise', 'Sociétés', 'Montant', '%'],
    result.byCurrency.map((c) => [c.label, c.companies, fmtEuro(c.amount), fmtPct(c.weightPct, 2)]),
    ['l', 'r', 'r', 'r'],
  );

  if (result.overlap.pairs.length) {
    console.log('\nChevauchement entre ETF :');
    printTable(
      ['ETF A', 'ETF B', 'Chevauchement', 'Sociétés communes', 'Part de A dans B', 'Part de B dans A'],
      result.overlap.pairs.map((p) => [p.a, p.b, fmtPct(p.overlapPct, 1), p.common, fmtPct(p.aInB, 1), fmtPct(p.bInA, 1)]),
      ['l', 'l', 'r', 'r', 'r', 'r'],
    );
  }

  if (result.comparison) {
    const c = result.comparison;
    const diff = (v) => `${v >= 0 ? '+' : '−'}${fmtPct(Math.abs(v), 2).replace(' %', ' pt')}`;
    console.log(`\nComparaison avec ${c.label} : part active ${fmtPct(c.activeShare, 1)}, ` +
      `${c.notHeld} société(s) de l'indice non détenue(s) (${fmtPct(c.notHeldPct, 1)} de l'indice), ` +
      `${c.outsideIndex} société(s) détenue(s) hors indice (${fmtPct(c.outsideIndexPct, 1)} du portefeuille)`);
    const byDiff = [...c.companies].sort((a, b) => b.diffPct - a.diffPct);
    const line = (r) => [r.company, fmtPct(r.weightPct, 2), fmtPct(r.benchmarkPct, 2), diff(r.diffPct)];
    console.log('\nPlus fortes surpondérations :');
    printTable(['Société', 'Portefeuille', c.label, 'Écart'], byDiff.filter((r) => r.diffPct > 0).slice(0, 10).map(line), ['l', 'r', 'r', 'r']);
    console.log('\nPlus fortes sous-pondérations :');
    printTable(['Société', 'Portefeuille', c.label, 'Écart'], byDiff.filter((r) => r.diffPct < 0).reverse().slice(0, 10).map(line), ['l', 'r', 'r', 'r']);
    console.log('\nPar pays :');
    printTable(['Pays', 'Portefeuille', c.label, 'Écart'], c.byCountry.map((g) => [g.label, fmtPct(g.portfolioPct, 2), fmtPct(g.benchmarkPct, 2), diff(g.diffPct)]), ['l', 'r', 'r', 'r']);
  }

  if (values.csv) {
    const csvLines = [
      'company,tickers,country,sector,amount_eur,weight_pct',
      ...result.rows.map((r) => [r.company, r.tickers, r.country || '', r.sector || '', r.amount.toFixed(2), r.weightPct.toFixed(4)].map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')),
    ];
    fs.writeFileSync(values.csv, `${csvLines.join('\n')}\n`);
    console.log(`\nExported CSV to ${values.csv}`);
  }
}

// Régénère data/reference-snapshot.json.gz, soit en téléchargeant les références
// de catalog.yaml (à lancer depuis un ordinateur où iShares répond, pas depuis le
// serveur), soit à partir de fichiers de positions téléchargés à la main.
async function cmdReference(files) {
  const { reference } = loadCatalog();
  const specs = files.length
    ? files.map((f) => ({ type: 'file', filename: path.basename(f), data: fs.readFileSync(f), label: path.basename(f) }))
    : reference;
  const rows = [];
  const sources = [];
  for (const spec of specs) {
    try {
      // Lignes brutes plutôt que cleanHoldings : les petites positions affichées
      // à « 0,00 % » sont gardées, seul compte leur pays / secteur.
      const raw = await fetchRaw(spec);
      const byClass = raw.some((r) => isEquityRow(r, true));
      const equities = raw.filter((r) => isEquityRow(r, byClass));
      if (!equities.length) throw new Error('aucune ligne action');
      const withCountry = equities.filter((h) => h.country).length;
      console.log(`  ✓ ${describeSource(spec)} : ${equities.length} titres (${withCountry} avec pays)`);
      rows.push(...equities);
      sources.push(describeSource(spec));
    } catch (e) {
      console.log(`  ✗ ${e.message.split('\n').at(-1).replace(/^- /, '')}`);
    }
  }
  if (!sources.length) {
    const previous = loadSnapshot();
    throw new Error(
      'Aucune référence téléchargée : copie intégrée inchangée' +
        (previous ? ` (celle du ${previous.generatedAt.slice(0, 10)}, ${previous.rows.length} lignes).` : '.'),
    );
  }
  const { file, rows: count } = writeSnapshot(rows, sources);
  console.log(`Copie intégrée réécrite : ${count} sociétés → ${path.relative(process.cwd(), file) || SNAPSHOT_PATH}`);
}

// Fonds actifs : cherche les rapports mensuels parus, les lit et les enregistre.
// Écrit un résumé JSON (--summary fichier) pour la tâche planifiée GitHub Actions.
async function cmdUpdateFunds(args) {
  const { values } = parseArgs({
    args,
    options: {
      'dry-run': { type: 'boolean' },
      pdf: { type: 'string' },
      url: { type: 'string' },
      date: { type: 'string' },
      summary: { type: 'string' },
      since: { type: 'string' },
    },
  });
  let results;
  if (values.pdf) {
    const [key, file] = values.pdf.split('=');
    const r = await importPdf(key, file, { url: values.url, asOf: values.date, dryRun: values['dry-run'] });
    console.error(`${r.report.label} ${r.report.as_of} : ${r.report.holdings.length} sociétés → ${r.file || '(non écrit)'}`);
    results = [{ fund: r.report.label, asOf: r.report.as_of, url: r.report.url, file: r.file, review: r.review }];
  } else {
    results = await updateFunds({ dryRun: values['dry-run'], since: values.since });
  }
  const seen = new Set();
  for (const r of results) {
    for (const c of r.review || []) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      console.error(`  à vérifier (${r.fund}) : ${c.name} → pays ${c.country || '?'}, secteur ${c.sector || '?'} (à ajouter dans data/active-funds/companies.yaml)`);
    }
  }
  if (values.summary) fs.writeFileSync(values.summary, JSON.stringify(results, null, 2));
  if (results.some((r) => r.error)) process.exitCode = 1;
}

async function cmdRebalances(args) {
  const { values } = parseArgs({
    args,
    options: {
      'dry-run': { type: 'boolean' },
      cache: { type: 'string' },
      summary: { type: 'string' },
      alert: { type: 'string' },
      // Adresse de la page /rebalancements citée dans les alertes (ex. https://monsite.fr/rebalancements).
      'page-url': { type: 'string', default: process.env.REBALANCES_PAGE_URL || '/rebalancements' },
    },
  });
  const results = await checkRebalances({ dryRun: values['dry-run'], cacheDir: values.cache || null });
  const alerts = [];
  for (const r of results) {
    if (r.status === 'error') console.error(`${r.label} : ERREUR ${r.error}`);
    else if (r.status === 'baseline') console.error(`${r.label} : premier relevé (${r.count} sociétés), point de départ du suivi`);
    else if (r.status === 'unchanged') console.error(`${r.label} : inchangé depuis le ${r.previous}${r.turnoverPct != null ? ` (rotation ${fmtPct(r.turnoverPct, 2)})` : ''}`);
    else {
      console.error(`${r.label} : ${r.kind.toUpperCase()} — ${r.entries} entrée(s), ${r.exits} sortie(s), rotation ${fmtPct(r.turnoverPct, 1)} (depuis le ${r.previous})`);
      if (!values['dry-run']) {
        const detail = await rebalanceDetail(loadSnapshotOf(r.index, r.previous), loadSnapshotOf(r.index, r.date));
        const url = `${values['page-url']}?indice=${encodeURIComponent(r.index)}&date=${r.date}`;
        alerts.push({ title: `${r.kind === 'rebalancement' ? 'Rebalancement' : 'Changement'} ${r.label} (${r.date})`, body: alertMarkdown(detail, { pageUrl: url }) });
      }
    }
  }
  if (values.summary) fs.writeFileSync(values.summary, JSON.stringify(results, null, 2));
  if (values.alert) fs.writeFileSync(values.alert, JSON.stringify(alerts, null, 2));
  if (results.some((r) => r.status === 'error')) process.exitCode = 1;
}

async function cmdBacktestData(args) {
  const { values } = parseArgs({
    args,
    options: { full: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, only: { type: 'string' }, summary: { type: 'string' } },
  });
  const results = await updateBacktestData({ full: values.full, dryRun: values['dry-run'], only: values.only ? values.only.split(',') : null });
  if (values.summary) fs.writeFileSync(values.summary, JSON.stringify(results, null, 2));
  // Le MSCI World et le taux sont indispensables à la page ; une autre série en erreur garde sa version précédente.
  if (results.some((r) => r.status === 'error' && ['msci_world', 'eur_rate'].includes(r.id))) process.exitCode = 1;
}

async function cmdHashPassword(args) {
  let pw = args[0];
  if (!pw && !process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    pw = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  if (!pw) {
    throw new Error('Usage: node src/cli.js hash-password <password> (or pipe via stdin)');
  }
  console.log(hashPassword(pw));
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const commands = {
    list: cmdList,
    check: cmdCheck,
    compute: cmdCompute,
    reference: cmdReference,
    'update-funds': cmdUpdateFunds,
    rebalances: cmdRebalances,
    'backtest-data': cmdBacktestData,
    'hash-password': cmdHashPassword,
  };
  if (!commands[command]) {
    console.log('Commands: list | check [index…] | compute INDEX=AMOUNT… | reference [file…] | update-funds | rebalances | backtest-data | hash-password <password>');
    process.exit(command ? 1 : 0);
  }
  await commands[command](args);
}

main().catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exit(1);
});
