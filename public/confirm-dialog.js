// Modale de confirmation du site (remplace window.confirm) : un <dialog> natif
// ouvert en showModal(), donc au-dessus du panneau latéral, avec Échap,
// piège du focus et clic sur le fond pour annuler. Styles dans style.css.
//
//   if (!(await askConfirm({ title: 'Supprimer l’objectif ?', message: '…', confirmLabel: 'Supprimer', danger: true }))) return;

import { t, tr } from '/i18n-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let pending = null;

export function askConfirm({ title, message = '', confirmLabel, cancelLabel, ok, danger = false } = {}) {
  pending?.close('cancel');
  const confirmText = confirmLabel || ok || t('confirm');
  const cancelText = cancelLabel || t('cancel');
  const dlg = document.createElement('dialog');
  dlg.className = 'confirm-dialog';
  dlg.setAttribute('aria-labelledby', 'confirm-dialog-title');
  dlg.innerHTML = `
    <form method="dialog">
      <h2 id="confirm-dialog-title">${esc(title)}</h2>
      ${message ? `<p>${esc(message)}</p>` : ''}
      <div class="confirm-actions">
        <button type="submit" value="cancel" class="btn-secondary" data-cancel>${esc(cancelText)}</button>
        <button type="submit" value="ok" class="${danger ? 'btn-danger' : 'btn-primary'}">${esc(confirmText)}</button>
      </div>
    </form>`;
  document.body.append(dlg);
  pending = dlg;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      if (pending === dlg) pending = null;
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    }, { once: true });
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close('cancel');
    });
    dlg.returnValue = 'cancel';
    dlg.showModal();
    dlg.querySelector('[data-cancel]').focus();
  });
}

export function confirmDelete(what, message = '') {
  return askConfirm({ title: tr(`Delete ${what}?`, `Supprimer ${what} ?`), message, confirmLabel: t('delete'), danger: true });
}
