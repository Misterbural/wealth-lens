// Pure CSV / JSON wealth history curve parser (Finary, spreadsheets, custom exports).
// Shared between the browser (live preview) and the Node server.

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const DMY_RE = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/;
const YM_RE = /^(\d{4})-(\d{2})$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function parseDateToIso(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Unix timestamp in seconds or milliseconds (e.g. Finary timeseries arrays).
    const ms = raw > 1e11 ? raw : raw > 1e8 ? raw * 1000 : null;
    if (ms) {
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    }
    return null;
  }
  const s = String(raw).trim().replace(/^["']|["']$/g, '');
  if (!s) return null;
  const iso = ISO_RE.exec(s);
  if (iso) {
    const [, y, m, d] = iso;
    return isValidYmd(Number(y), Number(m), Number(d)) ? `${y}-${m}-${d}` : null;
  }
  const ym = YM_RE.exec(s);
  if (ym) {
    const y = Number(ym[1]);
    const m = Number(ym[2]);
    if (m >= 1 && m <= 12) {
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return `${ym[1]}-${ym[2]}-${pad2(last)}`;
    }
  }
  const dmy = DMY_RE.exec(s);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const rawY = Number(dmy[3]);
    const y = dmy[3].length === 2 ? (rawY >= 70 ? 1900 + rawY : 2000 + rawY) : rawY;
    return isValidYmd(y, m, d) ? `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}` : null;
  }
  return null;
}

function isValidYmd(y, m, d) {
  if (y < 1950 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

export function parseAmount(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim().replace(/^["']|["']$/g, '');
  if (!s) return null;
  // Strip currency symbols and spaces/NBSP.
  s = s.replace(/[€$£\u00A0\u202F\s]/g, '');
  // Handle European format "123.456,78" or "42000,50" vs US "123,456.78".
  if (/^\-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^\-?\d+,\d+$/.test(s)) {
    s = s.replace(',', '.');
  } else if (/^\-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
    s = s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function parseJsonCurve(text) {
  const parsed = JSON.parse(text);
  const candidates = [];

  const pushObj = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o) && o.length >= 2) {
      const date = parseDateToIso(o[0]);
      const total = parseAmount(o[1]);
      if (date && total !== null) candidates.push({ date, total, invested: null, source: 'import' });
      return;
    }
    const date = parseDateToIso(o.date ?? o.day ?? o.timestamp ?? o.time ?? o.month ?? o.x);
    const total = parseAmount(o.total ?? o.value ?? o.net_worth ?? o.netWorth ?? o.amount ?? o.patrimoine ?? o.y);
    const invested = parseAmount(o.invested ?? o.investi);
    if (date && total !== null) candidates.push({ date, total, invested, source: String(o.source || 'import').slice(0, 30) });
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushObj(item);
  } else if (parsed && typeof parsed === 'object') {
    const arr =
      parsed.points ||
      parsed.timeseries ||
      parsed.evolution ||
      parsed.history ||
      parsed.data?.timeseries ||
      parsed.result?.timeseries ||
      parsed.result?.evolution ||
      null;
    if (Array.isArray(arr)) {
      for (const item of arr) pushObj(item);
    } else if (parsed.people && typeof parsed.people === 'object') {
      const first = Object.values(parsed.people)[0];
      for (const item of first?.points || []) pushObj(item);
      for (const item of first?.history || []) pushObj(item);
    }
  }
  return dedupeSort(candidates);
}

function splitCsvLine(line, sep) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvCurve(text) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];

  // Detect separator (semicolon, tab, or comma).
  const sample = lines[0];
  const sep = sample.includes(';') ? ';' : sample.includes('\t') ? '\t' : ',';
  const rows = lines.map((l) => splitCsvLine(l, sep));

  let startIdx = 0;
  let dateCol = 0;
  let totalCol = 1;
  let investedCol = -1;

  // Detect optional header row.
  const first = rows[0].map((c) => c.toLowerCase());
  const looksHeader = first.some((c) => /date|mois|month|jour|day|time|total|valeur|value|patrimoine|net|worth|montant|amount/.test(c));
  if (looksHeader) {
    startIdx = 1;
    const di = first.findIndex((c) => /date|mois|month|jour|day|time/.test(c));
    const ti = first.findIndex((c) => /total|patrimoine|net|worth|valeur|value|montant|amount|brut/.test(c));
    const ii = first.findIndex((c) => /invest|verse|apport/.test(c));
    if (di >= 0) dateCol = di;
    if (ti >= 0) totalCol = ti;
    if (ii >= 0 && ii !== totalCol) investedCol = ii;
  }

  const out = [];
  for (let i = startIdx; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.length < 2) continue;
    const date = parseDateToIso(cols[dateCol]);
    const total = parseAmount(cols[totalCol]);
    const invested = investedCol >= 0 ? parseAmount(cols[investedCol]) : null;
    if (date && total !== null) out.push({ date, total, invested, source: 'import' });
  }
  return dedupeSort(out);
}

function dedupeSort(points) {
  const byDate = new Map();
  for (const p of points) byDate.set(p.date, p);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Parse either JSON or CSV historical wealth curve text into sorted [{ date, total, invested, source }]. */
export function parseHistoryCurveText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return parseJsonCurve(trimmed);
    } catch {
      // Fall through to CSV parser if invalid JSON.
    }
  }
  return parseCsvCurve(trimmed);
}
