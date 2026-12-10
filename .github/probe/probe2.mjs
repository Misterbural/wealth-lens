// Sonde temporaire : regroupement des sociétés (avec copie de référence) sur les fichiers Xtrackers.
const root = process.argv[2] || '../..';
const { loadCatalog } = await import(`${root}/src/catalog.js`);
const { fetchRaw } = await import(`${root}/src/sources.js`);
const { cleanHoldings } = await import(`${root}/src/normalize.js`);
const { computeBreakdown, buildReference } = await import(`${root}/src/portfolio.js`);
const { loadSnapshot } = await import(`${root}/src/reference.js`);
const snap = loadSnapshot();
const reference = snap?.rows?.length ? buildReference(snap.rows) : null;
console.log(`root=${root} reference rows=${snap?.rows?.length || 0} generatedAt=${snap?.generatedAt}`);
const re = /equinix|american tower|public storage|welltower|realty income|moody|crh|canadian imperial|shopify|land sec|british land|unibail|wartsila|subsea|anthropic|prologis|mcdonald|take.?two|arm hold/i;
const cat = loadCatalog();
for (const key of ['msci_world', 'stoxx_europe_600', 'msci_usa', 'nasdaq_100']) {
  const spec = (cat.indices[key]?.sources || []).find((s) => s.type === 'http');
  const { holdings } = cleanHoldings(await fetchRaw(spec));
  for (const withIsin of [true, false]) {
    const hs = holdings.map((h) => ({ name: h.name, weight: h.weight, country: h.country, sector: h.sector, ...(withIsin ? { isin: h.isin } : {}) }));
    const { rows } = computeBreakdown([{ key: 'k', label: 'k', amount: 100 }], { k: hs }, reference);
    const sectors = {};
    for (const r of rows) sectors[r.sector] = +((sectors[r.sector] || 0) + r.weightPct).toFixed(2);
    console.log(`\n### ${key} isin=${withIsin} lines=${hs.length} companies=${rows.length}\nsectors: ${JSON.stringify(sectors)}`);
    // Lignes du fichier qui ont fusionné avec une autre société (nom du groupe différent).
    const merged = rows.filter((r) => r.weights && Object.keys(r.weights).length).map((r) => r);
    for (const h of hs.filter((h) => re.test(h.name))) {
      const row = rows.find((r) => r.company && (r.isin === h.isin || r.company.toUpperCase().includes(h.name.split(' ')[0])));
      console.log('  ', h.name, '→', row ? `${row.company} [${row.sector}] ${row.weightPct.toFixed(3)}%` : 'NOT FOUND');
    }
    const big = rows.filter((r) => r.weightPct > 0).sort((a, b) => b.weightPct - a.weightPct).slice(0, 5).map((r) => `${r.company} ${r.weightPct.toFixed(2)}`);
    console.log('top:', big.join(' | '));
  }
}
