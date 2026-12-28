// Deterministic synthetic market datasets for offline unit & browser tests.
// Contains zero third-party proprietary market data (MSCI, iShares, S&P, Nasdaq, or active-fund holdings).

import fs from 'node:fs';
import path from 'node:path';

import { RATE, SERIES, writeManifest, USD_RATE } from '../../src/backtest-data.js';
import { writeReport } from '../../src/fund-update.js';
import { targetReportDir } from '../../src/report.js';

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function businessDays(fromIso = '1998-12-31', toIso = '2026-11-27') {
  const out = [];
  const start = Date.parse(`${fromIso}T00:00:00Z`);
  const end = Date.parse(`${toIso}T00:00:00Z`);
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Populate a temporary backtest directory with synthetic daily series (1998-12-31..2026-11-27),
 * EUR overnight rate, index.json manifest, and derived msci-world-eur-net-monthly.json.
 */
export function writeSyntheticBacktest(dir, { from = '1998-12-31', to = '2026-11-27' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const dates = businessDays(from, to);

  // Synthetic EUR overnight rate (EONIA / ESTR style).
  const rateLevels = dates.map((d) => {
    const y = Number(d.slice(0, 4));
    if (y < 2009) return 3.2;
    if (y < 2015) return 0.5;
    if (y < 2022) return -0.4;
    return 3.0;
  });
  for (const [spec, currency, levels] of [[RATE, 'EUR', rateLevels], [USD_RATE, 'USD', rateLevels.map((v) => v + 1)]]) {
    fs.writeFileSync(
      path.join(dir, `${spec.id}.json`),
      `${JSON.stringify({ id: spec.id, label: spec.label, kind: 'rate', currency, variant: 'synthetic test rate', source: 'synthetic fixture', updated: to, dates, levels })}\n`,
    );
  }
  // Synthetic EUR/USD: slow waves around 1.15 dollar per euro.
  const eurusd = dates.map((_, i) => 1.15 + 0.12 * Math.sin(i / 260));

  // Synthetic equity indices with realistic drift (~7%/yr), ~14% annualized vol, and drawdown cycles.
  SERIES.forEach((spec, idx) => {
    const rand = lcg(1000 + idx * 7919);
    let level = 100;
    const levels = dates.map((d) => {
      // Box-Muller normal draw.
      const u1 = Math.max(1e-7, rand());
      const u2 = rand();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const y = Number(d.slice(0, 4));
      let drift = 0.00028 + idx * 0.00001;
      if (y === 2001 || y === 2002 || y === 2008 || y === 2022) drift = -0.00055;
      const sigma = 0.0086 + (idx % 3) * 0.0007;
      level = Math.max(10, level * Math.exp(drift + sigma * z));
      return Math.round(level * 1e6) / 1e6;
    });
    fs.writeFileSync(
      path.join(dir, `${spec.id}.json`),
      `${JSON.stringify({
        id: spec.id,
        label: spec.label,
        kind: spec.kind,
        currency: 'EUR',
        variant: 'synthetic net return (EUR)',
        source: 'synthetic fixture',
        updated: to,
        dates,
        levels,
        usd: levels.map((v, i) => Math.round(v * eurusd[i] * 1e6) / 1e6),
      })}\n`,
    );
  });

  writeManifest(dir);
  return dir;
}

/**
 * Generate a deterministic synthetic monthly MSCI-like return series starting at 2000-12
 * (~7% annualized return, ~14% annualized volatility) for offline Monte Carlo unit tests.
 */
export function syntheticMsciMonthly({ start = '2000-12', months = 312 } = {}) {
  const rand = lcg(424242);
  let level = 100;
  const levels = [level];
  for (let i = 1; i < months; i++) {
    const u1 = Math.max(1e-7, rand());
    const u2 = rand();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    // Monthly mean ~0.58% (~7.2%/yr), monthly sigma ~4.0% (~13.9%/yr).
    level *= Math.exp(0.0056 + 0.0398 * z);
    levels.push(Math.round(level * 100) / 100);
  }
  const [y0, m0] = start.split('-').map(Number);
  const totalM = y0 * 12 + (m0 - 1) + (months - 1);
  const end = `${Math.floor(totalM / 12)}-${String((totalM % 12) + 1).padStart(2, '0')}`;
  return { index: 'MSCI World (synthetic)', start, end, levels };
}

/**
 * Write synthetic active-fund YAML reports inside a test dataDir so active-fund look-through
 * tests run completely offline with zero proprietary third-party fund holdings in Git.
 */
export function writeSyntheticActiveFunds(dataDir, { asOf = '2026-10-30' } = {}) {
  const countries = ['France', 'Italy', 'Germany', 'Spain', 'Netherlands'];
  const sectors = ['Industrials', 'Information Technology', 'Materials', 'Financials', 'Health Care'];

  const shared = Array.from({ length: 12 }, (_, i) => ({
    name: `Shared EuroCo ${i + 1}`,
    country: countries[i % countries.length],
    sector: sectors[i % sectors.length],
  }));

  const makeHoldings = (prefix, count, topStartWeight) => {
    const list = [];
    for (let i = 0; i < count; i++) {
      const base = i < shared.length
        ? shared[i]
        : { name: `${prefix} Holding ${i + 1}`, country: countries[i % countries.length], sector: sectors[i % sectors.length] };
      list.push(i < 10 ? { ...base, weight: Math.round((topStartWeight - i * 0.25) * 100) / 100 } : { ...base });
    }
    return list;
  };

  const smallReport = {
    label: 'Indépendance AM Europe Small',
    report: 'Synthetic active fund report',
    as_of: asOf,
    url: 'https://example.invalid/small.pdf',
    invested_pct: 97.5,
    countries: { France: 30, Italy: 25, Germany: 20, Spain: 15, rest: 10 },
    holdings: makeHoldings('SmallCap', 40, 4.5),
  };

  const midReport = {
    label: 'Indépendance AM Europe Mid',
    report: 'Synthetic active fund report',
    as_of: asOf,
    url: 'https://example.invalid/mid.pdf',
    invested_pct: 99.0,
    countries: { France: 28, Italy: 24, Germany: 22, Spain: 14, rest: 12 },
    holdings: makeHoldings('MidCap', 36, 4.8),
  };

  const smallFile = writeReport(targetReportDir('data/active-funds/independance-europe-small', dataDir), smallReport);
  const midFile = writeReport(targetReportDir('data/active-funds/independance-europe-mid', dataDir), midReport);
  return { asOf, smallFile, midFile, sharedCount: shared.length };
}

function encodePdfWinAnsi(str) {
  let out = '';
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    if (ch === '\\' || ch === '(' || ch === ')') {
      out += `\\${ch}`;
    } else if (cp === 0x20ac) {
      out += '\\200'; // Euro sign in WinAnsiEncoding
    } else if (cp >= 0x20 && cp <= 0x7e) {
      out += ch;
    } else if (cp >= 0xa0 && cp <= 0xff) {
      out += `\\${cp.toString(8).padStart(3, '0')}`;
    } else {
      out += '?';
    }
  }
  return out;
}

function buildMinimalPdf(pageItemsList) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj(''); // 1
  const pagesId = addObj(''); // 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3

  const pageIds = [];
  for (const items of pageItemsList) {
    const stream = items
      .map(({ x, y, text, size = 9 }) => `BT /F1 ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${encodePdfWinAnsi(text)}) Tj ET`)
      .join('\n');
    const streamBytes = Buffer.byteLength(stream, 'latin1');
    const contentId = addObj(`<< /Length ${streamBytes} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(offset);
    const part = Buffer.from(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`, 'latin1');
    chunks.push(part);
    offset += part.length;
  }
  const xrefPos = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

/**
 * Generates an in-memory 2-page synthetic active-fund PDF matching the geometric layout parsed by
 * src/fund-report-pdf.js, with zero proprietary third-party PDF files committed in Git.
 */
export function buildSyntheticFundReportPdf({
  investedPct = 98.5,
  announcedCount = null,
  top = [],
  listed = [],
  holeAfterIndex = null,
  countries = [],
} = {}) {
  const fmtPct = (v) => `${String(v).replace('.', ',')} %`;
  const count = announcedCount ?? listed.length;

  const p1 = [
    { x: 40, y: 780, text: 'Synthetic Monthly Fund Report (Test Fixture)', size: 12 },
    { x: 40, y: 740, text: "Taux d'investissement" },
    { x: 240, y: 740, text: fmtPct(investedPct) },
    { x: 40, y: 720, text: 'Nombre de titres en portefeuille' },
    { x: 240, y: 720, text: String(count) },
  ];

  const p2 = [
    { x: 40, y: 760, text: 'Répartition géographique' },
    { x: 40, y: 560, text: 'Répartition par capitalisation' },
    { x: 280, y: 760, text: 'Ratios clés' },
    { x: 40, y: 500, text: 'Principaux investissements' },
    { x: 40, y: 484, text: 'Titres' },
    { x: 210, y: 484, text: 'Pondération' },
    { x: 350, y: 760, text: 'Capitalisation des sociétés du portefeuille' },
  ];

  // Pie-chart percentage labels positioned clockwise from 12 o'clock around (cx, cy).
  const cx = 110;
  const cy = 665;
  const r = 42;
  let cum = 0;
  countries.forEach(([label, pct], idx) => {
    const midDeg = (cum + pct / 2) * 3.6;
    const rad = (midDeg * Math.PI) / 180;
    const txt = fmtPct(pct);
    const approxW = txt.length * 4.5;
    p2.push({
      x: cx + r * Math.sin(rad) - approxW / 2,
      y: cy + r * Math.cos(rad),
      text: txt,
    });
    p2.push({ x: 185, y: 724 - idx * 16, text: label });
    cum += pct;
  });

  // Top 10 holdings (supports optional 2-line wrapped names).
  top.forEach((entry, idx) => {
    const y = 462 - idx * 24;
    p2.push({ x: 210, y, text: fmtPct(entry.weight) });
    if (Array.isArray(entry.lines)) {
      p2.push({ x: 40, y: y + 4, text: entry.lines[0] });
      p2.push({ x: 40, y: y - 4, text: entry.lines[1] });
    } else {
      p2.push({ x: 40, y, text: entry.name });
    }
  });

  // Complete holdings column with bucket headers to exercise BUCKET filtering and optional hole detection.
  let yCur = 730;
  const step = 16;
  const midIdx = Math.floor(listed.length / 2);
  listed.forEach((name, idx) => {
    if (idx === 0) p2.push({ x: 355, y: yCur, text: '> 5 Mds€' });
    if (idx === midIdx) p2.push({ x: 355, y: yCur, text: '1 - 5 Mds€' });
    if (idx === listed.length - 1) p2.push({ x: 355, y: yCur, text: '< 1 Md€' });
    p2.push({ x: 430, y: yCur, text: name });
    yCur -= holeAfterIndex === idx ? step * 2 : step;
  });

  return buildMinimalPdf([p1, p2]);
}

