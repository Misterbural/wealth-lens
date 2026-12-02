// TEMPORARY: probes Nasdaq-100 ETF providers from a GitHub runner.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
async function hit(label, url, init = {}) {
  try {
    const r = await fetch(url, { ...init, headers: { 'User-Agent': UA, 'Accept-Language': 'en', ...(init.headers || {}) }, signal: AbortSignal.timeout(25000) });
    const b = Buffer.from(await r.arrayBuffer());
    console.log(`\n### ${label}\n${r.status} ${r.headers.get('content-type')} ${b.length}B`);
    console.log(b.subarray(0, 1500).toString('utf8').replace(/\s+/g, ' '));
    return { r, b };
  } catch (e) { console.log(`\n### ${label}\nERR ${e.cause?.message || e.message}`); return {}; }
}
const FIELDS = ['date', 'type', 'bbg', 'isin', 'name', 'weight', 'quantity', 'currency', 'sector', 'country', 'countryOfRisk'];
for (const [site, cc, lang] of [['www.amundietf.fr', 'FRA', 'fr'], ['www.amundietf.co.uk', 'GBR', 'en'], ['www.amundietf.de', 'DEU', 'de']]) {
  for (const id of ['LU1829221024', 'LU2197908721', 'FR0013412269']) {
    const body = { context: { countryCode: cc, languageCode: lang, userProfileName: 'INSTIT' }, productIds: [id], productType: 'PRODUCT', composition: { compositionFields: FIELDS } };
    const { b } = await hit(`amundi ${site} ${id}`, `https://${site}/mapi/ProductAPI/getProductsData`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
    if (b) {
      try {
        const j = JSON.parse(b.toString('utf8'));
        const comp = j.products?.[0]?.composition?.compositionData || [];
        console.log('ROWS', comp.length, JSON.stringify(comp.slice(0, 2)).slice(0, 600));
      } catch {}
    }
    if (site !== 'www.amundietf.fr') break;
  }
}
await hit('nasdaq api nasdaq100', 'https://api.nasdaq.com/api/quote/list-type/nasdaq100', { headers: { Accept: 'application/json' } });
await hit('globalx qqqm? (QYLD holdings page)', 'https://www.globalxetfs.com/funds/qyld/?download_full_holdings=true', { headers: { Accept: '*/*' } });
await hit('hsbc hndx', 'https://www.assetmanagement.hsbc.co.uk/api/v1/download/document/ie00bg0tqb32/gb/en/holdings', { headers: { Accept: '*/*' } });
await hit('invesco eqqq uk', 'https://www.invesco.com/uk/en/financial-products/etfs/invesco-eqqq-nasdaq-100-ucits-etf-acc.html', { headers: { Accept: 'text/html' } });
