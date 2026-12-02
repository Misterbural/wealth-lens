import assert from 'node:assert/strict';
import { test } from 'node:test';

import ExcelJS from 'exceljs';
import JSZip from 'jszip';

import { cleanHoldings } from '../src/normalize.js';
import { parseCsvTable, parsePayload, parseWeight } from '../src/parsing.js';
import { parseFixture } from './helpers.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('parseWeight gère les formats courants', () => {
  assert.equal(parseWeight('7.12%'), 7.12);
  assert.equal(parseWeight('7,12 %'), 7.12);
  assert.equal(parseWeight('1,234.5'), 1234.5);
  assert.equal(parseWeight(0.05), 0.05);
  assert.equal(parseWeight('-'), null);
  assert.equal(parseWeight(''), null);
  assert.equal(parseWeight('abc'), null);
  assert.equal(parseWeight(null), null);
});

test('parseCsvTable gère guillemets, virgules et retours à la ligne', () => {
  assert.deepEqual(parseCsvTable('a,"b, c","d ""e"""\r\n1,2,3\n'), [['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
  assert.deepEqual(parseCsvTable('a;b\n1,5;2\n'), [['a', 'b'], ['1,5', '2']]);
});

test('CSV iShares : en-tête descriptif ignoré, liquidités et futures retirés', async () => {
  const rows = await parseFixture('ishares_ivv.csv');
  assert.equal(rows[0].name, 'NVIDIA CORP');
  assert.equal(rows[0].ticker, 'NVDA');
  assert.equal(rows[0].country, 'United States');
  assert.equal(rows[0].sector, 'Information Technology');
  const { holdings, stats } = cleanHoldings(rows);
  assert.equal(stats.rowsDropped, 3);
  assert.equal(holdings.length, 13);
  assert.ok(!holdings.some((h) => /CASH|EMINI/.test(h.name)));
  close(holdings.reduce((s, h) => s + h.weight, 0), 1);
  close(holdings[0].weight, 7.8 / 39.6);
});

test('CSV Invesco : ticker de la ligne (pas celui du fonds), ligne cash retirée', async () => {
  const rows = await parseFixture('invesco_qqq.csv');
  assert.equal(rows[0].ticker, 'NVDA');
  assert.equal(rows[0].name, 'NVIDIA Corp');
  const { holdings } = cleanHoldings(rows);
  assert.equal(holdings.length, 11);
  assert.ok(!holdings.some((h) => h.name === 'US Dollar'));
});

test('JSON type MSCI : liste de constituants trouvée dans la structure', async () => {
  const rows = await parseFixture('generic_constituents.json');
  assert.equal(rows.length, 17);
  assert.deepEqual(
    { name: rows[0].name, isin: rows[0].isin, country: rows[0].country },
    { name: 'NVIDIA', isin: 'US67066G1040', country: 'USA' },
  );
});

test('JSON Nasdaq : aaData avec Name / Symbol / Weight', async () => {
  const rows = await parseFixture('nasdaq_ndx.json');
  assert.equal(rows.length, 5);
  assert.equal(rows[0].ticker, 'NVDA');
  assert.equal(rows[0].weight, 0.098);
});

test('JSON API Invesco : holdings, issuerName, percentageOfTotalNetAssets, liquidités retirées', async () => {
  const rows = await parseFixture('invesco_api_qqq.json');
  assert.equal(rows.length, 6);
  assert.deepEqual(
    { name: rows[0].name, ticker: rows[0].ticker, sector: rows[0].sector, weight: rows[0].weight },
    { name: 'NVIDIA Corp', ticker: 'NVDA', sector: 'Information Technology', weight: 8.25 },
  );
  const { holdings } = cleanHoldings(rows);
  assert.deepEqual(holdings.map((h) => h.ticker), ['NVDA', 'AAPL', 'MSFT', 'ASML', 'ADP']); // ADR gardé, cash retiré
});

test('HTML Slickcharts : tableau Company / Symbol / Portfolio%', async () => {
  const rows = await parseFixture('slickcharts_nasdaq100.html');
  assert.deepEqual(rows.map((r) => r.ticker), ['NVDA', 'MSFT', 'AAPL', 'ASML']);
  assert.deepEqual(rows.map((r) => r.weight), [9.8, 8.5, 7.9, 0.9]);
});

test('XLSX SPDR : bloc d’en-tête puis tableau', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('holdings');
  ws.addRow(['Fund Name:', 'SPDR S&P 500 ETF Trust']);
  ws.addRow(['Ticker Symbol:', 'SPY']);
  ws.addRow(['Holdings:', 'As of 26-Sep-2026']);
  ws.addRow([]);
  ws.addRow(['Name', 'Ticker', 'Identifier', 'SEDOL', 'Weight', 'Sector', 'Shares Held', 'Local Currency']);
  ws.addRow(['NVIDIA CORP', 'NVDA', '67066G104', '2379504', 7.9, 'Information Technology', 1000, 'USD']);
  ws.addRow(['APPLE INC', 'AAPL', '037833100', '2046251', 6.9, 'Information Technology', 1000, 'USD']);
  ws.addRow(['US DOLLAR', '-', '-', '-', 0.1, '-', 1, 'USD']);
  ws.addRow([]);
  ws.addRow(['Past performance is not a reliable indicator of future performance.']);
  const rows = await parsePayload(Buffer.from(await wb.xlsx.writeBuffer()), { filename: 'holdings-daily-us-en-spy.xlsx' });
  assert.deepEqual(rows.map((r) => r.name), ['NVIDIA CORP', 'APPLE INC', 'US DOLLAR']);
  assert.deepEqual(cleanHoldings(rows).holdings.map((r) => r.name), ['NVIDIA CORP', 'APPLE INC']);
});

test('XLSX Xtrackers (SpreadsheetLight) : éléments préfixés <x:workbook>, lus quand même', async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('2026-12-02').addRows([
    ['Xtrackers STOXX Europe 600 UCITS ETF 1C'],
    [],
    ['Name', 'ISIN', 'Country', 'Weighting', 'Industry Classification'],
    ['ASML HOLDING NV', 'NL0010273215', 'Netherlands', 0.031, 'Information Technology'],
    ['SAP SE', 'DE0007164600', 'Germany', 0.022, 'Information Technology'],
  ]);
  const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer());
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  for (const name of ['xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml']) {
    const xml = await zip.file(name).async('string');
    zip.file(name, xml.replace(`xmlns="${NS}"`, `xmlns:x="${NS}"`).replace(/<(\/?)(?![?!])([A-Za-z]+)(?=[\s>/])/g, '<$1x:$2'));
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  assert.match(await zip.file('xl/workbook.xml').async('string'), /<x:sheets>/);
  const rows = await parsePayload(buffer, { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' });
  assert.deepEqual(rows.map((r) => r.name), ['ASML HOLDING NV', 'SAP SE']);
  assert.equal(rows[0].isin, 'NL0010273215');
  assert.ok(rows[0].country && rows[0].sector, 'pays et secteur lus');
});

test('« .xls » au format XML Excel 2003 (SpreadsheetML), cellules sautées via ss:Index', async () => {
  const rows = await parseFixture('spreadsheetml_holdings.xls');
  assert.deepEqual(rows.map((r) => [r.name, r.weight]), [['NVIDIA CORP', 9.71], ['APPLE INC', 9.5], ['USD CASH', 0.12]]);
  assert.equal(rows[1].sector, null);
  assert.equal(rows[0].isin, 'US67066G1040');
  assert.deepEqual(cleanHoldings(rows).holdings.map((r) => r.name), ['NVIDIA CORP', 'APPLE INC']);
});

test('« .xls » qui est en réalité un tableau HTML ou un XLSX : lu d’après son contenu', async () => {
  const html = Buffer.from('<table><tr><th>Name</th><th>Weight</th></tr><tr><td>NVIDIA CORP</td><td>9,71</td></tr></table>');
  assert.equal((await parsePayload(html, { filename: 'holdings.xls' }))[0].weight, 9.71);
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('s').addRows([['Name', 'Weight'], ['APPLE INC', 9.5]]);
  const rows = await parsePayload(Buffer.from(await wb.xlsx.writeBuffer()), { filename: 'holdings.xls' });
  assert.equal(rows[0].name, 'APPLE INC');
});

test('« .xls » binaire Excel 97-2003 : message explicite', async () => {
  const ole2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  await assert.rejects(parsePayload(ole2, { filename: 'holdings.xls' }), /Excel 97-2003/);
});

test('PDF Euronext : tableau sur deux pages, en-tête répété, pied de page ignoré', async () => {
  const rows = await parseFixture('euronext_cac40.pdf');
  assert.equal(rows.length, 13);
  assert.deepEqual(
    { name: rows[0].name, ticker: rows[0].ticker, sector: rows[0].sector, weight: rows[0].weight },
    { name: 'SCHNEIDER ELECTRIC', ticker: 'SU', sector: 'Industrials', weight: 7.12 },
  );
  assert.deepEqual(rows.slice(-2).map((r) => [r.name, r.ticker, r.weight]), [['STMICROELECTRONICS', 'STMPA', 1.34], ['ARCELORMITTAL SA', 'MT', 0.92]]);
  assert.ok(!rows.some((r) => /Source|June/.test(r.name)));
});

test('CSV iShares UCITS (Europe) : pays par titre, liquidités et futures retirés', async () => {
  const { holdings, stats } = cleanHoldings(await parseFixture('ishares_eue.csv'));
  assert.equal(holdings.length, 10);
  assert.equal(stats.rowsDropped, 2);
  assert.equal(holdings.find((h) => h.ticker === 'SAP').country, 'Germany');
});

test('JSON non reconnu : l’erreur décrit la structure reçue', async () => {
  const payload = Buffer.from(JSON.stringify({ sEcho: 1, aaData: [['NVDA', 'NVIDIA', '9.1']] }));
  await assert.rejects(parsePayload(payload), /aaData: liste de 1 \(1er : \["NVDA","NVIDIA","9.1"\]\)/);
});

test('format non reconnu : erreur explicite', async () => {
  await assert.rejects(parsePayload(Buffer.from('foo,bar\n1,2\n'), { filename: 'x.csv' }), /en-tête/);
});
