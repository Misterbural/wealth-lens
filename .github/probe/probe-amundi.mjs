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
for (const id of ['LU0908500753', 'FR0007054358', 'IE000BI8OT95', 'LU1681043599', 'IE000QIF5N15', 'LU1829221024', 'XX0000000000']) {
  const body = { context: { countryCode: 'FRA', languageCode: 'fr', userProfileName: 'INSTIT' }, productIds: [id], productType: 'PRODUCT', composition: { compositionFields: FIELDS } };
  try {
    const r = await fetch('https://www.amundietf.fr/mapi/ProductAPI/getProductsData', { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    const j = await r.json();
    const p = j.products?.[0];
    const comp = p?.composition?.compositionData || [];
    const w = comp.reduce((s, c) => s + (c.weight || 0), 0);
    const types = [...new Set(comp.map((c) => c.compositionCharacteristics?.type))];
    console.log(`AMUNDI ${id} -> ${r.status} product=${p?.productId} n=${comp.length} sumW=${w.toFixed(3)} types=${types.join(',')} top=${comp.slice(0, 3).map((c) => c.compositionCharacteristics?.name + ' ' + (c.weight * 100).toFixed(2)).join(' | ')} noSector=${comp.filter((c) => !c.compositionCharacteristics?.sector).length} noCountry=${comp.filter((c) => !c.compositionCharacteristics?.countryOfRisk).length}`);
  } catch (e) { console.log(`AMUNDI ${id} ERR ${e.message}`); }
}
