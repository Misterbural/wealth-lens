// Warning shown when a user pastes an iShares link as an index data source: iShares refuses
// requests coming from servers/VPS (HTTP 403, datacenter IP ranges blocked), so the index
// would not load on a hosted instance. See docs/indices.md, "Sources, in order".
import { tr } from '/i18n-client.js';

export const ISHARES_RE = /(^|[./])(ishares|blackrock)\.com(\/|$|:)/i;

export const isIsharesUrl = (url) => {
  try {
    return ISHARES_RE.test(new URL(String(url || '').trim()).hostname + '/');
  } catch {
    return /ishares\.com|blackrock\.com/i.test(String(url || ''));
  }
};

export const isharesWarningText = () => tr(
  'iShares blocks requests coming from servers (HTTP 403): this index would not load if the app runs on a VPS. Prefer the holdings file of an Xtrackers, SPDR or Amundi (physical) ETF replicating the same index.',
  'iShares bloque les requêtes venant d’un serveur (HTTP 403) : cet indice ne se chargerait pas si l’app tourne sur un VPS. Préférez le fichier des positions d’un ETF Xtrackers, SPDR ou Amundi (physique) qui réplique le même indice.',
);

/** Warning box, hidden unless `url` is an iShares link. */
export function isharesWarningHtml(url, esc) {
  return `<div class="alert etf-source-warn" role="status" data-ishares-warn ${isIsharesUrl(url) ? '' : 'hidden'}>⚠ ${esc(isharesWarningText())}</div>`;
}

/** Shows / hides the warning as the user types in `input`. */
export function bindIsharesWarning(input, box) {
  if (!input || !box) return;
  const sync = () => { box.hidden = !isIsharesUrl(input.value); };
  input.addEventListener('input', sync);
  sync();
}
