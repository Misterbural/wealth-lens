// Last download outcome of each index, used to warn in the app (Alerts) when an ETF provider
// did not answer and the index fell back on a later source of its chain (or on none at all).
// Written by every live download: index pages / look-through (indices-data.js) and the
// scheduled rebalance check (rebalances.js). The alert closes on its own once the first
// source of the chain answers again. See docs/indices.md, "Source alerts".

const SCHEMA = `
CREATE TABLE IF NOT EXISTS index_source_status (
  index_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  used_source TEXT,
  errors TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT NOT NULL
);
`;

const ensured = new WeakSet();
function ensure(db) {
  if (ensured.has(db)) return;
  db.exec(SCHEMA);
  ensured.add(db);
}

/**
 * Records the outcome of one download of an index.
 * @param {object} db SQLite handle
 * @param {{ key: string, label: string, usedSource?: string|null, errors?: string[], now?: Date }} outcome
 *   usedSource: label of the source that answered (null when every source failed);
 *   errors: "source: message" for each source tried before it (or all of them).
 */
export function recordSourceStatus(db, { key, label, usedSource = null, errors = [], now = new Date() }) {
  if (!db || !key) return;
  try {
    ensure(db);
    db.prepare('INSERT OR REPLACE INTO index_source_status (index_key, label, used_source, errors, checked_at) VALUES (?, ?, ?, ?, ?)')
      .run(String(key), String(label || key), usedSource || null, JSON.stringify((errors || []).map(String)), now.toISOString());
  } catch {
    // Informational only: never break a download because the status could not be saved.
  }
}

/** Removes the status of an index (index deleted by the user). */
export function forgetSourceStatus(db, key) {
  try {
    ensure(db);
    db.prepare('DELETE FROM index_source_status WHERE index_key = ?').run(String(key));
  } catch {}
}

const dateText = (iso, en) => {
  const d = String(iso || '').slice(0, 10);
  return en ? d : d.split('-').reverse().join('/');
};

/**
 * Alert conditions (same shape as evaluateAlerts in patrimoine-alerts.js), one per index whose
 * last download did not come from the first source of its chain.
 * @param {object} db
 * @param {string|null} lang instance language: 'en', otherwise French
 * @param {(key: string) => boolean} [isListed] keeps only the indices still in the app
 */
export function indexSourceConditions(db, lang = null, isListed = () => true) {
  const en = lang === 'en';
  let rows = [];
  try {
    ensure(db);
    rows = db.prepare('SELECT index_key, label, used_source, errors, checked_at FROM index_source_status ORDER BY label').all();
  } catch {
    return [];
  }
  const out = [];
  for (const r of rows) {
    let errors = [];
    try {
      errors = JSON.parse(r.errors || '[]');
    } catch {}
    if (!errors.length || !isListed(r.index_key)) continue;
    const failed = errors.map((e) => String(e).slice(0, 300)).join(en ? '; ' : ' ; ');
    const when = dateText(r.checked_at, en);
    if (r.used_source) {
      out.push({
        key: `index:source:${r.index_key}`, kind: 'state', level: 'warn',
        title: en ? `${r.label}: ETF provider unavailable` : `${r.label} : fournisseur d’ETF indisponible`,
        text: en
          ? `On ${when}, the data came from the fallback source ${r.used_source}. Failed: ${failed}.`
          : `Le ${when}, les données viennent de la source de secours ${r.used_source}. En échec : ${failed}.`,
      });
    } else {
      out.push({
        key: `index:source:${r.index_key}`, kind: 'state', level: 'alert',
        title: en ? `${r.label}: no source answered` : `${r.label} : aucune source n’a répondu`,
        text: en
          ? `On ${when}, every source failed, the app shows the last data it kept. Failed: ${failed}.`
          : `Le ${when}, toutes les sources ont échoué, l’app affiche les dernières données conservées. En échec : ${failed}.`,
      });
    }
  }
  return out;
}
