// TEMPORARY: downloads the Amundi catalog sources through the app's own code.
import { loadCatalog } from '../../src/catalog.js';
import { fetchRaw } from '../../src/sources.js';
import { cleanHoldings } from '../../src/normalize.js';
const { indices } = loadCatalog();
for (const [key, e] of Object.entries(indices)) {
  for (const spec of e.sources.filter((s) => s.body)) {
    try {
      const { holdings, stats } = cleanHoldings(await fetchRaw(spec));
      console.log(`PROBE ${key} ${spec.label}: ${holdings.length} lignes, sans pays ${holdings.filter((h) => !h.country).length}, sans secteur ${holdings.filter((h) => !h.sector).length}, retirées ${stats.rowsDropped} (${stats.droppedExamples.slice(0, 4).join(', ')}), top ${holdings.slice(0, 3).map((h) => `${h.name} ${(h.weight * 100).toFixed(2)} ${h.country} ${h.sector}`).join(' | ')}`);
    } catch (err) {
      console.log(`PROBE ${key} ${spec.label}: FAIL ${err.message}`);
    }
  }
}
