// Récompenses de staking d'une ligne crypto : bloc commun à la fiche du site (volet latéral) et à
// celle de l'appli mobile (panneau du bas). On saisit l'adresse publique du portefeuille, on voit ce
// qui a été trouvé, puis on active l'import : chaque 1er du mois, un mouvement regroupe le mois terminé.
// Côté serveur : src/staking-sync.js (POST /api/patrimoine/:id/staking).
import { positionKey } from '/patrimoine-ledger.js';
import { isStakingImport, nextMonthStart, parseStaking, shortAddress, STAKING_NETWORKS, stakingNetworkOf } from '/staking.js';
import { parisDate } from '/patrimoine-model.js';
import { locale, tr } from '/i18n-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const qty = (v, d = 4) => Number(v || 0).toLocaleString(locale(), { maximumFractionDigits: d });
const day = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '—');
const stamp = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' }) : '—');
const movements = (n) => tr(`${n} monthly transaction${n > 1 ? 's' : ''}`, `${n} mouvement${n > 1 ? 's' : ''} (un par mois)`);

/**
 * ctx : { root (sélecteur du panneau), mobile, person() → profil affiché, position() → ligne ouverte, data() → données de la page,
 *   call(body) → réponse du serveur, saved(data) → données à reprendre, render() }.
 * Renvoie la fonction qui donne le HTML du bloc ('' si le réseau de la ligne n'est pas pris en charge).
 */
export function setupStaking(ctx) {
  let st = { key: null };
  const fresh = (key) => ({ key, address: '', preview: null, mode: 'next', busy: false, error: '', message: '' });
  const secondary = ctx.mobile ? 'btn block' : 'btn-secondary d-move';
  const primary = ctx.mobile ? 'btn block primary' : 'btn-primary d-move';
  const quiet = ctx.mobile ? 'btn block ghost' : 'btn-danger-link';
  const title = () => (ctx.mobile ? `<h2>${esc(tr('Staking rewards', 'Récompenses de staking'))}</h2>` : `<h3>${esc(tr('Staking rewards', 'Récompenses de staking'))}</h3>`);
  const note = (html, cls = '') => `<p class="${ctx.mobile ? 'note' : 'muted small'} stk-note ${cls}">${html}</p>`;
  const row = (label, value) => (ctx.mobile ? `<div class="srow"><span>${esc(label)}</span><b>${value}</b></div>` : `<div class="stk-row"><span>${esc(label)}</span><b>${value}</b></div>`);
  const status = () => `<div role="status">${st.error ? note(esc(st.error), 'stk-error') : st.message ? note(esc(st.message)) : ''}</div>`;
  const off = () => (st.busy ? 'disabled' : '');

  function activeHtml(p, active) {
    const net = STAKING_NETWORKS[active.network];
    const state = (ctx.data().staking || []).find((s) => s.source === active.source);
    const own = (ctx.data().movements || []).filter((m) => isStakingImport(m) && positionKey(m) === st.key);
    const total = own.reduce((s, m) => s + (Number(m.quantity) || 0), 0);
    return `${title()}
      ${row(tr('Public address', 'Adresse publique'), `<span title="${esc(active.address)}">${esc(shortAddress(active.address))}</span>`)}
      ${row(tr('Imported', 'Importées'), own.length ? `${esc(qty(total))} ${esc(net.unit)}` : esc(tr('none yet', 'aucune pour l’instant')))}
      ${row(tr('This month', 'Ce mois-ci'), `${esc(qty(state?.pending))} ${esc(net.unit)}`)}
      ${row(tr('Next transaction', 'Prochain mouvement'), esc(day(nextMonthStart(parisDate()))))}
      ${row(tr('Last check', 'Dernière lecture'), esc(stamp(state?.checkedAt)))}
      ${state?.error && !st.error ? note(esc(`${tr('Last check failed:', 'Dernière lecture en échec :')} ${state.error}`), 'stk-error') : ''}
      ${status()}
      <button type="button" class="${secondary}" data-stk="sync" ${off()}>${esc(st.busy ? tr('Checking…', 'Lecture…') : tr('Check now', 'Vérifier maintenant'))}</button>
      <button type="button" class="${quiet}" data-stk="stop" ${off()}>${esc(st.confirmStop ? tr('Confirm: stop the import', 'Confirmer : arrêter l’import') : tr('Stop the import', 'Arrêter l’import'))}</button>
      ${note(esc(tr('On the 1st of each month, one transaction groups the rewards of the month that just ended. Stopping keeps the transactions already created.', 'Chaque 1er du mois, un mouvement regroupe les récompenses du mois qui vient de se terminer. L’arrêt garde les mouvements déjà créés.')))}`;
  }

  function choiceHtml(value, label, detail, disabled) {
    return `<label class="stk-choice"><input type="radio" name="stk-mode" value="${value}" ${st.mode === value ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${esc(label)}<small>${esc(detail)}</small></span></label>`;
  }

  function previewHtml(v) {
    const effect = (e) => {
      const now = e.months
        ? tr(`${movements(e.months)}, ${qty(e.total)} ${v.unit}. Quantity: ${qty(v.quantity, 6)} → ${qty(e.quantity, 6)}.`, `${movements(e.months)}, ${qty(e.total)} ${v.unit}. Quantité : ${qty(v.quantity, 6)} → ${qty(e.quantity, 6)}.`)
        : tr('Nothing to import today.', 'Rien à importer aujourd’hui.');
      return `${now} ${e.open > 0
        ? tr(`On ${day(v.nextDate)}: this month’s (${qty(e.open)} ${v.unit} so far).`, `Le ${day(v.nextDate)} : celles de ce mois-ci (${qty(e.open)} ${v.unit} pour l’instant).`)
        : tr(`First transaction on ${day(v.nextDate)}, if a reward is paid by then.`, `Prochain mouvement le ${day(v.nextDate)}, si une récompense est versée d’ici là.`)}`;
    };
    const entered = v.entered.count > 0;
    return `${row(tr('Address', 'Adresse'), esc(shortAddress(v.address)))}
      ${v.count
        ? `${row(tr('Found', 'Trouvées'), `${esc(qty(v.total))} ${esc(v.unit)}`)}${row(tr('Period', 'Période'), esc(`${day(v.first)} → ${day(v.last)}`))}`
        : note(esc(tr('No reward found for this address yet. Check that it is the one you stake from.', 'Aucune récompense trouvée pour cette adresse. Vérifiez que c’est bien celle qui stake.')), 'stk-error')}
      ${entered ? row(tr('Already in the ledger', 'Déjà au journal'), `${esc(qty(v.entered.total))} ${esc(v.unit)}`) : ''}
      <div class="stk-choices" role="radiogroup" aria-label="${esc(tr('What to import', 'Que faut-il importer'))}">
        ${choiceHtml('next', entered ? tr(`Only those after ${day(v.entered.last)}`, `Seulement celles d’après le ${day(v.entered.last)}`) : tr('Only the next ones', 'Seulement les prochaines'), effect(v.next))}
        ${choiceHtml('all', entered ? tr('Replace mine with the exact history', 'Remplacer les miennes par l’historique exact') : tr('The whole history', 'Tout l’historique'), v.all.months || v.all.open ? effect(v.all) : tr('No past reward', 'Aucune récompense passée'), !v.all.months && !v.all.open)}
      </div>
      ${status()}
      <button type="button" class="${primary}" data-stk="activate" ${off()}>${esc(st.busy ? tr('Importing…', 'Import…') : tr('Turn on the import', 'Activer l’import'))}</button>
      <button type="button" class="${secondary}" data-stk="cancel" ${off()}>${esc(tr('Change the address', 'Changer d’adresse'))}</button>`;
  }

  async function run(body, after) {
    const mine = st;
    Object.assign(st, { busy: true, error: '', message: '' });
    ctx.render();
    try {
      const r = await ctx.call({ ...body, key: mine.key });
      if (r.data) await ctx.saved(r.data);
      after?.(r, mine);
    } catch (e) {
      mine.error = e.message;
    } finally {
      mine.busy = false;
      if (st === mine) ctx.render();
    }
  }

  const failed = (r, source) => (r.data.staking || []).find((s) => s.source === source)?.error;
  const actions = {
    preview: () => {
      const net = STAKING_NETWORKS[stakingNetworkOf(ctx.position())];
      // Vérifiée ici : une saisie qui n'est pas une adresse publique ne quitte pas l'appareil.
      if (!net.address.test(st.address.trim())) {
        st.error = tr('Not a public address: 0x followed by 40 characters. Never paste a private key or a recovery phrase.', 'Ce n’est pas une adresse publique : 0x suivi de 40 caractères. Ne collez jamais une clé privée ni une phrase de récupération.');
        return ctx.render();
      }
      return run({ op: 'preview', address: st.address.trim() }, (r, s) => { s.preview = r; s.mode = 'next'; });
    },
    cancel: () => { Object.assign(st, { preview: null, error: '' }); ctx.render(); },
    activate: () => run({ op: 'activate', address: st.preview.address, mode: st.mode }, (r, s) => {
      Object.assign(s, { preview: null, address: '', message: tr('Import turned on.', 'Import activé.') });
    }),
    sync: () => run({ op: 'sync' }, (r, s) => {
      const p = r.data.positions.find((x) => positionKey(x) === s.key);
      s.message = failed(r, p?.staking) ? '' : tr('Up to date.', 'À jour.');
    }),
    stop: () => {
      if (!st.confirmStop) {
        st.confirmStop = true;
        return ctx.render();
      }
      return run({ op: 'stop' }, (r, s) => Object.assign(s, { confirmStop: false, message: tr('Import stopped.', 'Import arrêté.') }));
    },
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest?.(`${ctx.root} [data-stk]`);
    if (el && !st.busy) actions[el.dataset.stk]?.();
  });
  document.addEventListener('input', (e) => {
    if (e.target.matches?.(`${ctx.root} [data-stk-address]`)) st.address = e.target.value;
  });
  document.addEventListener('change', (e) => {
    if (e.target.matches?.(`${ctx.root} [name="stk-mode"]`)) st.mode = e.target.value;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches?.(`${ctx.root} [data-stk-address]`)) return;
    e.preventDefault();
    if (!st.busy) actions.preview();
  });

  return function stakingHtml() {
    const p = ctx.position();
    const active = parseStaking(p?.staking);
    const network = active?.network || stakingNetworkOf(p);
    if (!network) return '';
    const key = positionKey(p);
    if (st.key !== key || st.person !== ctx.person()) st = { ...fresh(key), person: ctx.person() };
    const net = STAKING_NETWORKS[network];
    const body = active ? activeHtml(p, active) : st.preview ? `${title()}${previewHtml(st.preview)}` : `${title()}
      <label class="${ctx.mobile ? 'field' : 'stk-field'}"><span>${esc(tr(`${net.label} public address`, `Adresse publique ${net.label}`))}</span><input type="text" id="stk-address" name="stk-address" data-stk-address value="${esc(st.address)}" placeholder="${esc(net.placeholder)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      ${status()}
      <button type="button" class="${secondary}" data-stk="preview" ${off()}>${esc(st.busy ? tr('Searching…', 'Recherche…') : tr('Look for rewards', 'Chercher les récompenses'))}</button>
      ${note(esc(tr(`With the public address of your wallet, your ${net.unit} rewards are added to the ledger on the 1st of each month: exact quantity and average price of the month. The address is sent to the ${net.label} public API only. Never enter a private key or a recovery phrase.`, `Avec l’adresse publique de votre portefeuille, vos récompenses en ${net.unit} s’ajoutent au journal chaque 1er du mois : quantité exacte et prix moyen du mois. L’adresse n’est envoyée qu’à l’API publique d’${net.label}. Ne saisissez jamais de clé privée ni de phrase de récupération.`)))}`;
    return `<section class="stk">${body}</section>`;
  };
}
