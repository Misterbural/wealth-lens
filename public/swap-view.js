// Échanges crypto du journal (ordinateur et mobile) : ce qui est vendu et ce qui est acheté en face.
// Les liens entre mouvements viennent de swapLinks (src/patrimoine-ledger.js).

/**
 * « Solana → Bitcoin », du vendu vers l'acheté ; la ligne du mouvement affiché ressort, l'autre côté est atténué.
 * link : { sold, bought } (indices) ; index : mouvement affiché ; esc : échappement HTML de la page.
 */
export function swapTitle(movements, link, index, esc) {
  const names = (list) => [...new Set(list.map((i) => movements[i].label))];
  const own = movements[index].label;
  const side = (list) => names(list).map((n) => (n === own ? esc(n) : `<span class="swap-other">${esc(n)}</span>`)).join('<span class="swap-other"> + </span>');
  return `${side(link.sold)}<span class="swap-other"> → </span>${side(link.bought)}`;
}
