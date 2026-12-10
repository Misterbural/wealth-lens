// Sonde temporaire (à retirer avant fusion) : pourquoi des foncières manquent dans les fichiers ETF.
import { loadCatalog } from '../../src/catalog.js';
import { fetchRaw } from '../../src/sources.js';
import { cleanHoldings, isEquityRow } from '../../src/normalize.js';
const re = /equinix|american tower|public storage|welltower|realty income|moody|crh|canadian imperial|shopify|land sec|british land|unibail|wartsila|subsea|anthropic|prologis|simon prop/i;
const cat = loadCatalog();
for (const key of ['msci_world', 'stoxx_europe_600', 'msci_usa', 'nasdaq_100', 'msci_acwi', 'msci_world_momentum']) {
  for (const spec of (cat.indices[key]?.sources || []).filter((s) => s.type === 'http')) {
    try {
      const rows = await fetchRaw(spec);
      const useAc = rows.some((r) => r.assetClass);
      const { holdings, stats } = cleanHoldings(rows);
      console.log(`\n### ${key} | ${spec.label}\nrows=${rows.length} kept=${holdings.length} useAssetClass=${useAc} stats=${JSON.stringify(stats)}`);
      console.log('first row keys:', JSON.stringify(rows[0]));
      const byClass = {};
      for (const r of rows) { const k = String(r.assetClass); byClass[k] ??= { n: 0, w: 0, eq: 0 }; byClass[k].n++; byClass[k].w += r.weight; byClass[k].eq += isEquityRow(r, useAc) ? 1 : 0; }
      console.log('assetClass:', JSON.stringify(byClass));
      const bySector = {};
      for (const h of holdings) { const k = String(h.sector); bySector[k] = (bySector[k] || 0) + h.weight * 100; }
      console.log('kept sectors %:', JSON.stringify(Object.fromEntries(Object.entries(bySector).map(([k, v]) => [k, +v.toFixed(2)]))));
      for (const r of rows.filter((r) => re.test(r.name || ''))) console.log('  ', isEquityRow(r, useAc) ? 'KEPT ' : 'DROP ', JSON.stringify(r));
      const dropped = rows.filter((r) => !isEquityRow(r, useAc) || !(r.weight > 0)).sort((a, b) => b.weight - a.weight).slice(0, 15);
      console.log('top dropped:', dropped.map((r) => `${r.name} [${r.assetClass}] ${r.weight}`).join(' | '));
    } catch (e) { console.log(`\n### ${key} | ${spec.label} | ERROR ${e.message}`); }
  }
}
