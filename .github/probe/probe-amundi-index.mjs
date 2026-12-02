// TEMPORARY: does Amundi's API expose the index composition of a synthetic ETF?
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const F = ['date', 'type', 'bbg', 'isin', 'name', 'weight', 'sector', 'countryOfRisk'];
const ctx = { countryCode: 'FRA', languageCode: 'fr', userProfileName: 'INSTIT' };
const id = 'LU1829221024';
const variants = {
  base: { context: ctx, productIds: [id], productType: 'PRODUCT', composition: { compositionFields: F } },
  indexComposition: { context: ctx, productIds: [id], productType: 'PRODUCT', indexComposition: { compositionFields: F } },
  compositionTypeIndex: { context: ctx, productIds: [id], productType: 'PRODUCT', composition: { compositionFields: F, compositionType: 'INDEX' } },
  typeIndex: { context: ctx, productIds: [id], productType: 'PRODUCT', composition: { compositionFields: F, type: 'INDEX' } },
  benchmark: { context: ctx, productIds: [id], productType: 'PRODUCT', benchmarkComposition: { compositionFields: F } },
  characteristics: { context: ctx, productIds: [id], productType: 'PRODUCT', characteristics: ['INDEX_TICKER', 'INDEX_ID', 'INDEX_NAME', 'BENCHMARK', 'BENCHMARK_ID', 'REPLICATION_METHODOLOGY', 'REPLICATION_METHOD', 'FUND_NAME'] },
  productTypeIndex: { context: ctx, productIds: ['NDX'], productType: 'INDEX', composition: { compositionFields: F } },
};
for (const [name, body] of Object.entries(variants)) {
  try {
    const r = await fetch('https://www.amundietf.fr/mapi/ProductAPI/getProductsData', { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch {}
    const p = j?.products?.[0];
    const comp = p?.composition?.compositionData || [];
    console.log(`VAR ${name} -> ${r.status} keys=${p ? Object.keys(p).join(',') : '-'} n=${comp.length} top=${comp.slice(0, 2).map((c) => c.compositionCharacteristics?.name).join(' | ')}`);
    if (p) for (const k of Object.keys(p)) if (!['composition'].includes(k)) console.log(`  ${k}: ${JSON.stringify(p[k]).slice(0, 400)}`);
    if (!p) console.log('  ', t.slice(0, 400));
  } catch (e) { console.log(`VAR ${name} ERR ${e.message}`); }
}
