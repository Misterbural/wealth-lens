// Desktop Historical Wealth Curve Importer (CSV / JSON — Finary, spreadsheets, custom exports).
// Uses /history-import.js for instant client-side preview before sending to POST /api/patrimoine/:id/import-history.

import { parseHistoryCurveText } from '/history-import.js';
import { locale, t, tr } from '/i18n-client.js';

export function setupHistoryImport({ state, api, esc, euro, onImported }) {
  let modal = null;
  let parsed = [];

  function ensureModal() {
    if (modal) return modal;
    modal = document.createElement('div');
    modal.className = 'wl-modal-bg';
    modal.id = 'history-import-modal';
    modal.hidden = true;
    modal.innerHTML = `<div class="wl-modal card" role="dialog" aria-modal="true" aria-labelledby="hi-title">
      <div class="card-head">
        <h2 id="hi-title">${esc(t('historyImportTitle'))}</h2>
        <button type="button" class="icon-btn" id="hi-close" aria-label="${esc(t('close'))}">✕</button>
      </div>
      <p class="muted small">${esc(t('historyImportDesc'))}</p>
      <div class="hi-controls">
        <label class="btn-secondary file-btn">${esc(t('historyImportFileLabel'))}<input type="file" id="hi-file" accept=".csv,.tsv,.txt,.json,text/csv,application/json" hidden></label>
        <span class="muted small" id="hi-filename"></span>
      </div>
      <label class="hi-area-lbl">${esc(t('historyImportPasteLabel'))}
        <textarea id="hi-text" rows="6" placeholder="${esc(t('historyImportPastePlaceholder'))}"></textarea>
      </label>
      <div class="hi-options">
        <label class="check"><input type="radio" name="hi-mode" value="merge" checked> ${esc(t('historyImportModeMerge'))}</label>
        <label class="check"><input type="radio" name="hi-mode" value="replace"> ${esc(t('historyImportModeReplace'))}</label>
        <label class="check"><input type="checkbox" id="hi-derive" checked> ${esc(t('historyImportDeriveMonthly'))}</label>
      </div>
      <div id="hi-preview" class="hi-preview"></div>
      <div id="hi-error" class="hi-error"></div>
      <div class="row hi-actions">
        <button type="button" class="btn-secondary" id="hi-cancel">${esc(t('cancel'))}</button>
        <button type="button" class="btn-primary" id="hi-submit" disabled>${esc(t('historyImportSubmit', { count: 0 }))}</button>
      </div>
    </div>`;
    document.body.appendChild(modal);

    const close = () => { modal.hidden = true; };
    modal.querySelector('#hi-close').addEventListener('click', close);
    modal.querySelector('#hi-cancel').addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    const textEl = modal.querySelector('#hi-text');
    const fileEl = modal.querySelector('#hi-file');
    const previewEl = modal.querySelector('#hi-preview');
    const errEl = modal.querySelector('#hi-error');
    const submitBtn = modal.querySelector('#hi-submit');

    const updatePreview = () => {
      errEl.textContent = '';
      parsed = parseHistoryCurveText(textEl.value);
      if (!parsed.length) {
        previewEl.innerHTML = textEl.value.trim() ? `<p class="muted small">${esc(t('historyImportEmpty'))}</p>` : '';
        submitBtn.disabled = true;
        submitBtn.textContent = t('historyImportSubmit', { count: 0 });
        return;
      }
      const first = parsed[0];
      const last = parsed[parsed.length - 1];
      const sample = parsed.length <= 5 ? parsed : [...parsed.slice(0, 3), null, ...parsed.slice(-2)];
      previewEl.innerHTML = `<p class="small"><strong>${esc(t('historyImportPreview', { count: parsed.length.toLocaleString(locale()), from: first.date, to: last.date }))}</strong></p>
        <div class="table-wrap"><table class="compact-table"><thead><tr><th>Date</th><th class="num">${esc(tr('Total', 'Total'))}</th></tr></thead><tbody>${sample
          .map((r) => (r ? `<tr><td>${esc(r.date)}</td><td class="num">${esc(euro(r.total))}</td></tr>` : '<tr><td colspan="2" class="muted">…</td></tr>'))
          .join('')}</tbody></table></div>`;
      submitBtn.disabled = false;
      submitBtn.textContent = t('historyImportSubmit', { count: parsed.length });
    };

    textEl.addEventListener('input', updatePreview);
    fileEl.addEventListener('change', async () => {
      const f = fileEl.files?.[0];
      if (!f) return;
      modal.querySelector('#hi-filename').textContent = f.name;
      textEl.value = await f.text();
      updatePreview();
      fileEl.value = '';
    });

    submitBtn.addEventListener('click', async () => {
      if (!parsed.length) return;
      submitBtn.disabled = true;
      errEl.textContent = '';
      const mode = modal.querySelector('input[name="hi-mode"]:checked')?.value || 'merge';
      const deriveMonthly = !!modal.querySelector('#hi-derive')?.checked;
      try {
        const res = await api(`/api/patrimoine/${encodeURIComponent(state.person)}/import-history`, {
          points: parsed,
          mode,
          deriveMonthly,
        });
        close();
        if (onImported) onImported(res);
      } catch (e) {
        errEl.textContent = e.message;
        submitBtn.disabled = false;
      }
    });
    return modal;
  }

  return {
    open() {
      const m = ensureModal();
      m.querySelector('#hi-text').value = '';
      m.querySelector('#hi-filename').textContent = '';
      m.querySelector('#hi-preview').innerHTML = '';
      m.querySelector('#hi-error').textContent = '';
      m.querySelector('#hi-submit').disabled = true;
      m.querySelector('#hi-submit').textContent = t('historyImportSubmit', { count: 0 });
      parsed = [];
      m.hidden = false;
      m.querySelector('#hi-text').focus();
    },
  };
}
