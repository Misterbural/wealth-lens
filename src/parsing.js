// Conversion de fichiers de composition hétérogènes en lignes standard.
//
// Chaque fournisseur (MSCI, iShares, SPDR, Invesco, Nasdaq, Euronext, Slickcharts,
// fichier manuel) publie dans un format différent (JSON, CSV précédé d'un en-tête
// descriptif, XLSX, tableau HTML, PDF). Plutôt qu'un parseur par fournisseur, les
// colonnes sont reconnues par leur nom : l'outil reste tolérant aux petits
// changements de format.
//
// Ligne standard : { name, ticker, isin, sector, country, currency, assetClass, weight }

import * as cheerio from 'cheerio';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

export const FIELDS = ['name', 'ticker', 'isin', 'sector', 'country', 'currency', 'assetClass', 'weight'];

// Motifs testés dans l'ordre : égalité exacte d'abord, puis « contient ».
const EXACT = {
  weight: [
    'weight', 'weight (%)', 'weight(%)', '% weight', 'weight %', 'portfolio%', 'portfolio %',
    '% of net assets', '% of fund', '% of funds', 'percent of fund', 'percent of net assets', 'index weight', 'closing weight', 'weighting',
    'poids', 'pondération', 'ponderation', '% actif net',
    'percentageoftotalnetassets', 'percentoftotalnetassets', 'percentofnetassets',
  ],
  isin: ['isin', 'isin code', 'isincode'],
  ticker: ['ticker', 'holding ticker', 'symbol', 'ticker symbol', 'mnemo', 'mnémo', 'mnémonique'],
  // SPDR : « Sector Classification » (secteur GICS) et « Industry Classification » (industrie) ;
  // Xtrackers : « Industry Classification » seule, qui contient le secteur GICS.
  sector: ['sector', 'gics sector', 'gicssector', 'sector classification', 'industry', 'industry classification', 'secteur'],
  country: ['country', 'location', 'country of risk', 'countryname', 'country name', 'pays'],
  currency: ['currency', 'local currency', 'trading currency', 'market currency', 'currency code', 'devise'],
  assetClass: ['asset class', 'assetclass', 'asset_class', 'security type', 'type of security', 'type'],
  name: [
    'name', 'security name', 'security_name', 'securityname', 'company', 'company name',
    'constituent', 'constituent name', 'constituentname', 'security', 'holding', 'holding name',
    'issuer', 'issuer name', 'description', 'nom', 'libellé', 'libelle', 'valeur',
  ],
};
const CONTAINS = {
  weight: ['weight', 'poids', 'pondération', 'portfolio%', '% of', 'netassets', 'net assets'],
  isin: ['isin'],
  ticker: ['ticker', 'symbol'],
  sector: ['sector', 'secteur'],
  country: ['country', 'pays'],
  currency: ['currency', 'devise'],
  assetClass: ['asset class', 'assetclass', 'asset_class', 'securitytype', 'security type'],
  name: ['name', 'company', 'constituent', 'security', 'libell'],
};
const EXCLUDES = {
  weight: ['date', 'notional', 'shares', 'active', 'cap', 'market value', 'marketvalue'],
  isin: [],
  ticker: ['fund'],
  sector: [],
  country: [],
  currency: ['fx', 'rate', 'base', 'fund'],
  assetClass: [],
  name: ['fund', 'index name', 'sector', 'country', 'exchange', 'currency', 'class of'],
};
const FIELD_ORDER = ['weight', 'isin', 'ticker', 'sector', 'country', 'currency', 'assetClass', 'name'];

const normHeader = (h) => String(h ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Associe chaque champ standard à l'indice de la colonne correspondante. */
export function mapColumns(headers) {
  const normed = headers.map(normHeader);
  const mapping = {};
  const used = new Set();
  for (const field of FIELD_ORDER) {
    const candidates = normed
      .map((h, i) => [h, i])
      .filter(([h, i]) => h && !used.has(i) && !EXCLUDES[field].some((x) => h.includes(x)));
    let found;
    for (const p of EXACT[field]) {
      found = candidates.find(([h]) => h === p);
      if (found) break;
    }
    if (!found) {
      for (const p of CONTAINS[field]) {
        found = candidates.find(([h]) => h.includes(p));
        if (found) break;
      }
    }
    if (found) {
      mapping[field] = found[1];
      used.add(found[1]);
    }
  }
  return mapping;
}

/** « 7,12 % », "7.12", 0.0712… → nombre (échelle d'origine conservée). */
export function parseWeight(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let text = String(value).replace(/[  \s%]/g, '');
  if (!text || ['-', '--', 'N/A', 'n/a'].includes(text)) return null;
  if (text.includes(',') && text.includes('.')) text = text.replace(/,/g, '');
  else if (text.includes(',')) text = text.replace(',', '.');
  if (!/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(text)) return null;
  return Number(text);
}

function cleanText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text && text !== '-' ? text : null;
}

function buildRows(body, mapping) {
  const rows = [];
  for (const raw of body) {
    const row = {};
    for (const field of FIELDS) {
      const i = mapping[field];
      row[field] = i === undefined ? null : raw[i] ?? null;
    }
    row.weight = parseWeight(row.weight);
    if (row.weight === null) continue;
    for (const field of FIELDS) if (field !== 'weight') row[field] = cleanText(row[field]);
    row.name = row.name || row.ticker;
    if (!row.name) continue;
    rows.push(row);
  }
  return rows;
}

/** Trouve la ligne d'en-tête (nom + poids) parmi des lignes brutes puis construit les lignes. */
export function rowsFromTable(table, maxHeaderScan = 60) {
  for (let i = 0; i < Math.min(table.length, maxHeaderScan); i++) {
    const mapping = mapColumns(table[i]);
    if (mapping.weight !== undefined && (mapping.name !== undefined || mapping.ticker !== undefined)) {
      return buildRows(table.slice(i + 1), mapping);
    }
  }
  throw new Error("Impossible de trouver une ligne d'en-tête avec un nom et un poids.");
}

// ------------------------------------------------------------------ CSV

// Le bon séparateur est celui qui apparaît le même nombre de fois sur le plus de
// lignes (hors texte entre guillemets) : une virgule décimale dans un fichier en
// « ; » ne le trompe pas.
function sniffDelimiter(text) {
  const sample = text.split(/\r?\n/).slice(0, 200).map((l) => l.replace(/"[^"]*"/g, '""')).filter(Boolean);
  let best = ',';
  let bestScore = 0;
  for (const d of [',', ';', '\t', '|']) {
    const freq = new Map();
    for (const line of sample) {
      const n = line.split(d).length - 1;
      if (n > 0) freq.set(n, (freq.get(n) || 0) + 1);
    }
    const score = Math.max(0, ...freq.values());
    if (score > bestScore) [best, bestScore] = [d, score];
  }
  return best;
}

export function parseCsvTable(text, delimiter = sniffDelimiter(text)) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ------------------------------------------------------------------ XLSX

function cellValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('text' in v) return v.text;
    return null;
  }
  return v;
}

const SPREADSHEETML_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/**
 * Rewrites an .xlsx whose parts use a namespace prefix for SpreadsheetML (`<x:workbook>`,
 * `<x:sheet>`…, written by SpreadsheetLight: Xtrackers / DWS exports) into the default
 * namespace, which is the only form ExcelJS reads. Returns null when nothing needs changing.
 */
export async function unprefixXlsx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  let changed = false;
  for (const file of Object.values(zip.files)) {
    if (file.dir || !/\.xml$/i.test(file.name)) continue;
    const xml = await file.async('string');
    const prefix = new RegExp(`xmlns:([A-Za-z_][\\w.-]*)="${SPREADSHEETML_NS}"`).exec(xml)?.[1];
    if (!prefix) continue;
    const out = xml
      .replace(new RegExp(`<(/?)${prefix}:`, 'g'), '<$1')
      .replace(`xmlns:${prefix}="${SPREADSHEETML_NS}"`, `xmlns="${SPREADSHEETML_NS}"`);
    zip.file(file.name, out);
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) : null;
}

async function loadWorkbook(buffer) {
  let error = null;
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
    if (workbook.worksheets.length) return workbook;
  } catch (e) {
    error = e;
  }
  const fixed = await unprefixXlsx(buffer).catch(() => null);
  if (!fixed) {
    if (error) throw error;
    return workbook;
  }
  const retry = new ExcelJS.Workbook();
  await retry.xlsx.load(fixed);
  return retry;
}

export async function parseXlsx(buffer) {
  const workbook = await loadWorkbook(buffer);
  const errors = [];
  for (const sheet of workbook.worksheets) {
    const table = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      table.push((row.values || []).slice(1).map(cellValue));
    });
    try {
      return rowsFromTable(table);
    } catch (e) {
      errors.push(`${sheet.name}: ${e.message}`);
    }
  }
  throw new Error(`Aucune feuille exploitable : ${errors.join(' | ')}`);
}

// ------------------------------------------------------------------ HTML

export function parseHtml(text) {
  const $ = cheerio.load(text);
  let best = null;
  $('table').each((_, table) => {
    const grid = [];
    $(table).find('tr').each((__, tr) => {
      grid.push($(tr).find('th,td').map((___, cell) => $(cell).text().replace(/\s+/g, ' ').trim()).get());
    });
    try {
      const rows = rowsFromTable(grid);
      if (!best || rows.length > best.length) best = rows;
    } catch {
      // pas un tableau de composition
    }
  });
  if (!best) throw new Error('Aucun tableau de composition trouvé dans la page HTML.');
  return best;
}

// ------------------------------------------------------------------ PDF
// Documents officiels publiés en PDF (ex. composition du CAC 40 par Euronext).
// Le texte est repositionné : les lignes sont regroupées par ordonnée, les
// colonnes repérées sur la ligne d'en-tête (nom + poids), puis chaque
// morceau de texte est rangé dans la colonne dont il est le plus proche à gauche.

const PDF_LINE_TOLERANCE = 2.5;

function pdfLines(items) {
  const lines = [];
  for (const it of items) {
    const y = it.transform[5];
    let line = lines.find((l) => Math.abs(l.y - y) <= PDF_LINE_TOLERANCE);
    if (!line) lines.push((line = { y, items: [] }));
    line.items.push({ x: it.transform[4], width: it.width, size: Math.abs(it.transform[3]) || 10, str: it.str.trim() });
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines.sort((a, b) => b.y - a.y);
}

// Regroupe les mots proches d'une ligne en cellules (utilisé pour l'en-tête).
function pdfCells(line) {
  const cells = [];
  for (const it of line.items) {
    const last = cells.at(-1);
    if (last && it.x - last.end < it.size * 0.9) {
      last.text += ` ${it.str}`;
      last.end = it.x + it.width;
    } else {
      cells.push({ x: it.x, end: it.x + it.width, text: it.str });
    }
  }
  return cells;
}

export async function parsePdf(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  const table = [];
  let header = null;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const { items } = await page.getTextContent();
      for (const line of pdfLines(items.filter((it) => it.str && it.str.trim()))) {
        const cells = pdfCells(line);
        const mapping = mapColumns(cells.map((c) => c.text));
        if (mapping.weight !== undefined && (mapping.name !== undefined || mapping.ticker !== undefined)) {
          // (Nouvelle) ligne d'en-tête : elle fixe la position des colonnes.
          header = cells;
          if (!table.length) table.push(cells.map((c) => c.text));
          continue;
        }
        if (!header) continue;
        const row = header.map(() => '');
        for (const it of line.items) {
          let col = 0;
          for (let i = 0; i < header.length; i++) if (header[i].x - it.size * 1.5 <= it.x) col = i;
          row[col] = row[col] ? `${row[col]} ${it.str}` : it.str;
        }
        table.push(row);
      }
    }
  } finally {
    await task.destroy();
  }
  if (!table.length) throw new Error('Aucun tableau de composition (nom + poids) trouvé dans le PDF.');
  return rowsFromTable(table);
}

// ------------------------------------------------------------------ XML Excel 2003
// Format « SpreadsheetML » que certains sites servent sous l'extension .xls.

export function parseSpreadsheetXml(text) {
  const $ = cheerio.load(text, { xml: true });
  const errors = [];
  for (const sheet of $('Worksheet').toArray()) {
    const table = $(sheet)
      .find('Row')
      .toArray()
      .map((row) => {
        const cells = [];
        for (const cell of $(row).children('Cell').toArray()) {
          const index = Number($(cell).attr('ss:Index'));
          if (index) while (cells.length < index - 1) cells.push(null);
          cells.push($(cell).find('Data').text());
        }
        return cells;
      });
    try {
      return rowsFromTable(table);
    } catch (e) {
      errors.push(`${$(sheet).attr('ss:Name') || 'feuille'}: ${e.message}`);
    }
  }
  throw new Error(`Aucune feuille exploitable : ${errors.join(' | ') || 'classeur vide'}`);
}

// ------------------------------------------------------------------ JSON

function* dictLists(node) {
  if (Array.isArray(node)) {
    if (node.length && node.every((x) => x && typeof x === 'object' && !Array.isArray(x))) yield node;
    for (const item of node) yield* dictLists(item);
  } else if (node && typeof node === 'object') {
    for (const value of Object.values(node)) yield* dictLists(value);
  }
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Remonte d'un niveau les champs d'un sous-objet (Amundi :
 * { compositionCharacteristics: { name, isin, sector, countryOfRisk, … }, weight }).
 */
function flattenItem(item) {
  const out = {};
  for (const [k, v] of Object.entries(item)) if (!isPlainObject(v)) out[k] = v;
  for (const v of Object.values(item)) {
    if (!isPlainObject(v)) continue;
    for (const [k2, v2] of Object.entries(v)) if (!(k2 in out) && !isPlainObject(v2) && !Array.isArray(v2)) out[k2] = v2;
  }
  return out;
}

/** Cherche dans un JSON quelconque la plus longue liste d'objets ayant un nom et un poids. */
export function parseJson(obj) {
  let best = null;
  for (const raw of dictLists(obj)) {
    const list = raw.map(flattenItem);
    const keys = [...new Set(list.slice(0, 50).flatMap((item) => Object.keys(item)))];
    const mapping = mapColumns(keys);
    if (mapping.weight === undefined || (mapping.name === undefined && mapping.ticker === undefined)) continue;
    const rows = buildRows(list.map((item) => keys.map((k) => item[k])), mapping);
    if (!best || rows.length > best.length) best = rows;
  }
  if (!best) throw new Error(`Aucune liste de constituants (nom + poids) trouvée dans le JSON (${describeJson(obj)}).`);
  return best;
}

// Aperçu de la structure d'un JSON non reconnu, pour diagnostiquer une source qui a changé.
function describeJson(obj) {
  const shape = (v) => (Array.isArray(v) ? `liste de ${v.length}` : v && typeof v === 'object' ? 'objet' : typeof v);
  if (Array.isArray(obj)) {
    const first = obj[0];
    return `liste de ${obj.length} élément(s)${first !== undefined ? `, 1er : ${JSON.stringify(first).slice(0, 160)}` : ''}`;
  }
  if (!obj || typeof obj !== 'object') return `valeur ${typeof obj}`;
  const parts = Object.entries(obj).slice(0, 8).map(([k, v]) => {
    const sample = Array.isArray(v) && v.length ? ` (1er : ${JSON.stringify(v[0]).slice(0, 160)})` : '';
    return `${k}: ${shape(v)}${sample}`;
  });
  return `clés : ${parts.join(' ; ')}`;
}

// ------------------------------------------------------------------ détection

function decode(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('latin1').decode(buffer);
  }
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];

/**
 * Détecte le format d'après le contenu (et non l'extension : les fichiers « .xls »
 * des sites de fonds sont souvent du XLSX, du HTML ou du XML Excel 2003) et
 * renvoie les lignes standard.
 */
export async function parsePayload(buffer, { contentType = '', filename = '' } = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const ct = contentType.toLowerCase();
  const fn = filename.toLowerCase();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return parseXlsx(bytes);
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return parsePdf(bytes);
  if (OLE2_MAGIC.every((b, i) => bytes[i] === b)) {
    throw new Error(
      'Fichier Excel 97-2003 (.xls binaire) : ce format n\'est pas encore pris en charge. ' +
        'Ouvrez-le et enregistrez-le en .xlsx ou .csv, ou signalez-le pour ajouter sa lecture.',
    );
  }
  const text = decode(bytes);
  const start = text.trimStart();
  if (start.startsWith('{') || start.startsWith('[') || (ct.includes('json') && !start.startsWith('<'))) {
    return parseJson(JSON.parse(start));
  }
  if (/^<\?xml/i.test(start) && /urn:schemas-microsoft-com:office:spreadsheet/i.test(start.slice(0, 2000))) {
    return parseSpreadsheetXml(text);
  }
  if (ct.includes('html') || /\.html?$/.test(fn) || /^<(!doctype|html|head|body|meta|table|style)/i.test(start)) {
    return parseHtml(text);
  }
  return rowsFromTable(parseCsvTable(text));
}
