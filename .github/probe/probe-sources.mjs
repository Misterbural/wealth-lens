// TEMPORARY: probes every catalog source from a GitHub runner (datacenter IP, like a VPS).
import JSZip from 'jszip';
import YAML from 'yaml';
import fs from 'node:fs';
import { fetchRaw, describeSource } from '../../src/sources.js';
import { cleanHoldings } from '../../src/normalize.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const cat = YAML.parse(fs.readFileSync('catalog.yaml', 'utf8'));
const specs = [];
for (const [key, v] of Object.entries(cat.indices)) for (const s of v.sources) specs.push([key, s]);
for (const s of cat.reference) specs.push(['reference', s]);

async function raw(url, accept, lang = 'en') {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': lang }, signal: AbortSignal.timeout(20000) });
    const b = Buffer.from(await r.arrayBuffer());
    return { status: r.status, ct: r.headers.get('content-type'), size: b.length, head: b.subarray(0, 24).toString('hex'), text: b.subarray(0, 300).toString('latin1').replace(/\s+/g, ' '), b, final: r.url };
  } catch (e) { return { error: e.cause?.message || e.message }; }
}

const BA = 'text/html,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*;q=0.8';
const INV = [
  'https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/46090E103/holdings/fund?idType=cusip&productType=ETF',
  'https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/QQQ/holdings/fund?idType=ticker&productType=ETF',
  'https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/46138G649/holdings/fund?idType=cusip&productType=ETF',
  'https://dng-api.invesco.com/cache/v1/accounts/en_GB/shareclasses/IE0032077012/holdings/fund?idType=isin&productType=ETF',
  'https://dng-api.invesco.com/cache/v1/accounts/en_GB/shareclasses/IE00BFZXGZ54/holdings/fund?idType=isin&productType=ETF',
];
for (const u of INV) {
  for (const lang of ['fr-FR,fr;q=0.9,en;q=0.8', 'en-US,en;q=0.9', 'fr-FR,fr;q=0.9,en;q=0.8']) {
    const r = await raw(u, BA, lang);
    console.log(`INV ${u} lang=${lang} ->`, r.error || `${r.status} ${r.ct} ${r.size}B ${r.size ? r.text.slice(0, 160) : ''}`);
    await new Promise((res) => setTimeout(res, 1500));
  }
}

for (const [key, spec] of specs) {
  if (spec.type === 'report') continue;
  console.log(`\n===== ${key} :: ${describeSource(spec)}`);
  if (spec.type === 'http') {
    const accepts = [BA];
    for (const a of accepts) {
      const r = await raw(spec.url, a);
      console.log(`RAW accept="${a}" ->`, r.error || `${r.status} ${r.ct} ${r.size}B final=${r.final} head=${r.head}`);
      if (r.b && r.b[0] !== 0x50) console.log('  TEXT', r.text);
      if (r.b && r.b[0] === 0x50 && r.b[1] === 0x4b) {
        try {
          const zip = await JSZip.loadAsync(r.b);
          console.log('  ZIP entries', Object.keys(zip.files).join(', '));
          for (const n of ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml']) {
            const f = zip.file(n) || Object.values(zip.files).find((x) => x.name.toLowerCase() === n.toLowerCase());
            console.log(`  ${n}:`, f ? (await f.async('string')).slice(0, 900).replace(/\s+/g, ' ') : 'MISSING');
          }
        } catch (e) { console.log('  ZIP error', e.message); }
      }
    }
  }
  try {
    const { holdings, stats } = cleanHoldings(await fetchRaw(spec));
    const n = holdings.length;
    const noC = holdings.filter((h) => !h.country).length;
    const noS = holdings.filter((h) => !h.sector).length;
    const w = holdings.reduce((s, h) => s + (h.weight || 0), 0);
    console.log(`OK ${n} lignes, somme poids ${w.toFixed(2)}, sans pays ${noC}, sans secteur ${noS}, stats ${JSON.stringify(stats)}`);
    console.log('  top', holdings.slice(0, 3).map((h) => `${h.name} ${h.weight?.toFixed?.(2)} ${h.country} ${h.sector}`).join(' | '));
  } catch (e) {
    console.log('FAIL', e.message.slice(0, 400));
    console.log(e.stack?.split('\n').slice(0, 6).join('\n'));
  }
}
