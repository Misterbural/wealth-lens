// Lecture du rapport mensuel PDF d'un fonds Indépendance AM (Europe Small, Europe Mid).
//
// Le rapport a toujours la même mise en page ; on repère chaque bloc par son titre
// puis on lit le texte positionné (pdfjs) :
//   page 1 : « Taux d'investissement » et « Nombre de titres en portefeuille » ;
//   page 2 : « Principaux investissements » (10 premières lignes et leur poids),
//            « Capitalisation des sociétés du portefeuille » (liste complète des
//            sociétés), « Répartition géographique » (camembert : 5 pays + reste).
// Chaque lecture est vérifiée (nombre de sociétés, total des pays…) : si la mise en
// page change, on préfère une erreur claire à des données fausses.

const PCT = /^-?\d+(?:,\d+)?\s?%$/;
const pctValue = (s) => Number(s.replace('%', '').replace(',', '.').trim());
const BUCKET = /^[<>]?\s?\d[\d\s,.-]*(?:M|Md|Mds)?\s?(?:-\s?\d+\s?)?(?:M|Md|Mds)€$/i;
const REST = /^reste/i;

async function pagesItems(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let p = 1; p <= Math.min(doc.numPages, 2); p++) {
      const { items } = await (await doc.getPage(p)).getTextContent();
      pages.push(
        items
          .filter((it) => it.str && it.str.trim())
          .map((it) => ({ x: it.transform[4], y: it.transform[5], w: it.width, str: it.str.trim().replace(/[’`]/g, "'") })),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const find = (items, re) => items.find((it) => re.test(it.str));
function need(items, re, what) {
  const it = find(items, re);
  if (!it) throw new Error(`bloc « ${what} » introuvable dans le rapport`);
  return it;
}
/** Valeur placée à droite d'un libellé, sur la même ligne. */
function valueRightOf(items, label) {
  return items
    .filter((it) => it !== label && Math.abs(it.y - label.y) < 3 && it.x > label.x + label.w)
    .sort((a, b) => a.x - b.x)[0]?.str;
}

/**
 * Répartition géographique : les pourcentages sont placés autour du camembert,
 * la légende liste les pays par ordre décroissant puis « Reste de l'Europe ».
 * 1. Les étiquettes sont classées par angle (sens horaire depuis midi) autour du
 *    centre du camembert.
 * 2. La part qui commence à midi est celle dont la position des étiquettes colle
 *    le mieux aux angles attendus (chaque étiquette au milieu de sa part).
 * 3. Depuis cette part, on lit le camembert dans un sens ou dans l'autre : le bon
 *    sens est celui qui donne les pays de la légende en ordre décroissant.
 * Si le résultat n'est pas unique ou ne totalise pas 100 %, on ne renvoie rien :
 * l'estimation se passe alors de la répartition par pays.
 */
function readCountries(items, top, bottom, right) {
  const zone = items.filter((it) => it.y < top.y - 5 && it.y > bottom.y + 5 && it.x < right);
  const labels = zone.filter((it) => PCT.test(it.str)).map((it) => ({ x: it.x + it.w / 2, y: it.y, v: pctValue(it.str) }));
  const legend = zone.filter((it) => !PCT.test(it.str)).sort((a, b) => b.y - a.y).map((it) => it.str);
  if (labels.length < 2 || labels.length !== legend.length) return null;
  const cx = (Math.min(...labels.map((l) => l.x)) + Math.max(...labels.map((l) => l.x))) / 2;
  const cy = (Math.min(...labels.map((l) => l.y)) + Math.max(...labels.map((l) => l.y))) / 2;
  const deg = (l) => ((Math.atan2(l.x - cx, l.y - cy) * 180) / Math.PI + 360) % 360; // sens horaire depuis midi
  const ring = labels.map((l) => ({ v: l.v, a: deg(l) })).sort((p, q) => p.a - q.a);
  const n = ring.length;
  const at = (i) => ring[((i % n) + n) % n];
  const gap = (p, q) => Math.min(Math.abs(p - q), 360 - Math.abs(p - q));
  let start = 0;
  let bestError = Infinity;
  for (let s = 0; s < n; s++) {
    let cum = 0;
    let error = 0;
    for (let i = 0; i < n; i++) {
      error += gap(at(s + i).a, (cum + at(s + i).v / 2) * 3.6);
      cum += at(s + i).v;
    }
    if (error < bestError) [bestError, start] = [error, s];
  }
  const restIndex = legend.findIndex((l) => REST.test(l));
  const found = new Set();
  for (const dir of [1, -1]) {
    const values = legend.map((_, i) => at(start + dir * i).v);
    const named = values.filter((_, i) => i !== restIndex);
    if (named.every((v, i) => i === 0 || v <= named[i - 1])) found.add(JSON.stringify(values));
  }
  if (found.size !== 1) return null;
  const values = JSON.parse([...found][0]);
  const total = values.reduce((s, v) => s + v, 0);
  if (Math.abs(total - 100) > 1) return null;
  return Object.fromEntries(legend.map((l, i) => [REST.test(l) ? 'rest' : l, values[i]]));
}

/** 10 premières lignes : noms (parfois sur deux lignes) et poids, appariés par ordonnée. */
function readTop(items, head, right) {
  const zone = items.filter((it) => it.y < head.y - 5 && it.x >= head.x - 3 && it.x < right && !/^(Titres|Pondération)$/i.test(it.str));
  const weights = zone.filter((it) => PCT.test(it.str)).sort((a, b) => b.y - a.y);
  const names = zone.filter((it) => !PCT.test(it.str));
  const rows = weights.map((w) => ({ y: w.y, weight: pctValue(w.str), parts: [] }));
  for (const it of names) {
    const row = rows.reduce((best, r) => (Math.abs(r.y - it.y) < Math.abs(best.y - it.y) ? r : best), rows[0]);
    if (row && Math.abs(row.y - it.y) <= 10) row.parts.push(it);
  }
  return rows.map((r) => ({ name: r.parts.sort((a, b) => b.y - a.y).map((p) => p.str).join(' ').replace(/\s+/g, ' '), weight: r.weight }));
}

export async function parseFundReport(bytes) {
  const [p1, p2] = await pagesItems(bytes);
  if (!p2) throw new Error('rapport incomplet (une seule page)');

  const investedLabel = need(p1, /^Taux d'investissement/i, "Taux d'investissement");
  const invested = valueRightOf(p1, investedLabel);
  if (!invested || !PCT.test(invested)) throw new Error("taux d'investissement illisible");
  const countLabel = find(p1, /^Nombre de titres/i);
  const count = countLabel ? Number(valueRightOf(p1, countLabel)) : null;

  const capHead = need(p2, /^Capitalisation des sociétés/i, 'Capitalisation des sociétés du portefeuille');
  const listedItems = p2
    .filter((it) => it.x > capHead.x && it.y < capHead.y - 15 && !BUCKET.test(it.str))
    .sort((a, b) => b.y - a.y);
  const listed = listedItems.map((it) => it.str);
  // Une case de la liste peut être vide dans le PDF (nom absent du texte, vu sur
  // le rapport Europe Small de juin 2026) : un trou dans l'espacement régulier
  // des lignes le révèle. On l'accepte s'il explique exactement l'écart avec le
  // nombre de titres annoncé ; la société manquante est alors simplement absente.
  const steps = listedItems.slice(1).map((it, i) => listedItems[i].y - it.y).sort((a, b) => a - b);
  const step = steps[Math.floor(steps.length / 2)] || 0;
  const holes = step > 0 ? steps.reduce((n, d) => n + Math.max(Math.round(d / step) - 1, 0), 0) : 0;
  if (count && listed.length !== count && listed.length + holes !== count) {
    const near = p2
      .filter((it) => it.x > capHead.x - 60 && it.y < capHead.y + 20)
      .sort((a, b) => b.y - a.y || a.x - b.x)
      .map((it) => `${Math.round(it.x)},${Math.round(it.y)} ${it.str}`);
    throw new Error(`${listed.length} sociétés lues dans la liste, le rapport en annonce ${count}. Texte lu : ${near.join(' | ')}`);
  }
  const unnamed = count ? count - listed.length : 0;

  const topHead = need(p2, /^Principaux investissements/i, 'Principaux investissements');
  const top = readTop(p2, topHead, capHead.x - 5);
  if (top.length < 5) throw new Error(`seulement ${top.length} lignes lues dans « Principaux investissements »`);
  const missing = top.filter((t) => !listed.includes(t.name));
  if (missing.length) throw new Error(`lignes principales absentes de la liste des sociétés : ${missing.map((t) => t.name).join(', ')}`);

  const geo = need(p2, /^Répartition géographique/i, 'Répartition géographique');
  const capSplit = need(p2, /^Répartition par capitalisation/i, 'Répartition par capitalisation');
  const ratios = find(p2, /^Ratios clés/i);
  const countries = readCountries(p2, geo, capSplit, ratios ? ratios.x - 5 : capHead.x);

  return { investedPct: pctValue(invested), count: listed.length, unnamed, top, names: listed, countries };
}
