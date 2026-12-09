// Last download outcome of each index, used to warn in the app (Alerts) when an ETF provider
// did not answer and the index fell back on a later source of its chain (or on none at all).
// Written by every live download: index pages / look-through (indices-data.js) and the
// scheduled rebalance check (rebalances.js). The alert closes on its own once the first
// source of the chain answers again. See docs/indices.md, "Source alerts".

const SCHEMA = `
CREATE TABLE IF NOT EXISTS index_events (
  index_key TEXT NOT NULL,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (index_key, date, kind)
);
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

/** Shortens a source error for an alert: full addresses become their host name. */
export function shortSourceError(e) {
  return String(e)
    .replace(/https?:\/\/[^\s)]+/g, (u) => {
      try {
        return new URL(u).host;
      } catch {
        return u;
      }
    })
    .slice(0, 300);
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
    const failed = errors.map(shortSourceError).join(en ? '; ' : ' ; ');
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

// ------------------------------------------------------------------ index events

const EVENT_DAYS = 7;

/**
 * Records a change seen by the daily download: an index rebalance (kind 'rebalance',
 * detail { entries, exits, turnoverPct, rebalance }) or a new monthly report of an active fund
 * (kind 'fund-report', detail { asOf, entries, exits, count }). Shown as in-app alerts (and push)
 * by indexEventConditions.
 */
export function recordIndexEvent(db, { key, label, kind, date, detail = {} }) {
  if (!db || !key || !kind || !date) return;
  try {
    ensure(db);
    db.prepare('INSERT OR REPLACE INTO index_events (index_key, date, kind, label, detail) VALUES (?, ?, ?, ?, ?)')
      .run(String(key), String(date).slice(0, 10), kind, String(label || key), JSON.stringify(detail));
  } catch {}
}

const fmtPct = (v, en) => {
  const t = Number(v || 0).toFixed(1);
  return en ? `${t}%` : `${t.replace('.', ',')} %`;
};
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

/** Events of the last 7 days, as alert conditions of kind 'event' (opened once, kept in history). */
export function indexEventConditions(db, lang = null, isListed = () => true, today = new Date().toISOString().slice(0, 10)) {
  const en = lang === 'en';
  const since = new Date(Date.parse(`${today}T12:00:00Z`) - EVENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  let rows = [];
  try {
    ensure(db);
    rows = db.prepare('SELECT index_key, date, kind, label, detail FROM index_events WHERE date >= ? ORDER BY date, label').all(since);
  } catch {
    return [];
  }
  const out = [];
  for (const r of rows) {
    if (!isListed(r.index_key)) continue;
    let d = {};
    try {
      d = JSON.parse(r.detail || '{}');
    } catch {}
    const moves = en
      ? `${plural(d.entries || 0, 'entry', 'entries')}, ${plural(d.exits || 0, 'exit', 'exits')}`
      : `${plural(d.entries || 0, 'entrée', 'entrées')}, ${plural(d.exits || 0, 'sortie', 'sorties')}`;
    if (r.kind === 'fund-report') {
      const asOf = dateText(d.asOf || r.date, en);
      out.push({
        key: `index:fund-report:${r.index_key}:${d.asOf || r.date}`, kind: 'event', level: 'warn',
        title: en ? `${r.label}: new monthly report (${asOf})` : `${r.label} : nouveau rapport mensuel (${asOf})`,
        text: en
          ? `Manager moves since the previous report: ${moves}${d.count ? ` (${d.count} holdings)` : ''}. Details on the fund page.`
          : `Mouvements du gérant depuis le rapport précédent : ${moves}${d.count ? ` (${d.count} lignes)` : ''}. Détail sur la fiche du fonds.`,
      });
    } else {
      const big = Array.isArray(d.bigEntries) ? d.bigEntries : [];
      if (d.tracking === 'entries' && big.length) {
        // Indice large : seule l'entrée d'une société à un poids significatif est signalée.
        const list = big.map((e) => `${e.company} (${fmtPct(e.pct, en)})`).join(', ');
        out.push({
          key: `index:rebalance:${r.index_key}:${r.date}`, kind: 'event', level: 'warn',
          title: en ? `${r.label}: significant entry` : `${r.label} : entrée significative`,
          text: en ? `${list}, seen in the download of ${dateText(r.date, en)}.` : `${list}, relevé du ${dateText(r.date, en)}.`,
        });
        continue;
      }
      const what = d.rebalance ? (en ? 'rebalance' : 'rebalancement') : (en ? 'constituent change' : 'changement de composition');
      out.push({
        key: `index:rebalance:${r.index_key}:${r.date}`, kind: 'event', level: 'warn',
        title: `${r.label} : ${what}`.replace(' : ', en ? ': ' : ' : '),
        text: en
          ? `${moves} (turnover ${fmtPct(d.turnoverPct, en)}), seen in the download of ${dateText(r.date, en)}.`
          : `${moves} (rotation ${fmtPct(d.turnoverPct, en)}), relevé du ${dateText(r.date, en)}.`,
      });
    }
  }
  return out;
}
