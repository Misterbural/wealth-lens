// AI Access (MCP) settings card:
// - Double-lock write scope state (MCP_WRITE_ENABLED / MCP_WRITE_SCOPES × per-profile UI toggles)
// - Scoped Bearer keys (wlm_…), shown once at creation
// - MCP write audit log.

import { askConfirm } from '/confirm-dialog.js';
import { labelMcpScope, locale, t, tr } from '/i18n-client.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dateTime = (iso) => (iso ? new Date(iso).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const ALL_SCOPES = ['budget:write', 'suivi:write', 'portefeuille:write', 'sync:trigger'];

async function reqJson(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

export function initMcpUi(ctx) {
  let s = null;
  let loadedFor = null;
  let busy = false;
  let error = '';
  let createdToken = null;

  const base = () => `/api/patrimoine/${encodeURIComponent(ctx.person())}/mcp`;

  async function load(force = false) {
    const p = ctx.person();
    if (!p) return;
    if (!force && loadedFor === p && s) return render();
    try {
      s = await reqJson(base());
      loadedFor = p;
      error = '';
    } catch (e) {
      error = e.message;
    }
    render();
  }

  function render() {
    const box = $('#mcp-card');
    if (!box) return;
    if (!s) {
      box.innerHTML = error ? `<p class="small alert-text">${esc(error)}</p>` : `<p class="small muted">${esc(t('loading'))}</p>`;
      return;
    }
    const labels = s.scopeLabels || {};
    const serverBanner = s.serverEnabled
      ? `<p class="small">${esc(tr('Write access enabled on server for:', 'Écriture autorisée côté serveur pour :'))} <strong>${esc(s.serverScopes.join(', '))}</strong>. ${esc(tr('Toggle desired scopes for this profile below (double-lock).', 'Activez ci-dessous les scopes souhaités pour ce profil (double verrou).'))}</p>`
      : `<p class="small muted">${tr('Server is <strong>read-only</strong> by default. To enable write tools, set <code>MCP_WRITE_ENABLED=true</code> and <code>MCP_WRITE_SCOPES=budget:write,…</code> on the server, then toggle scopes below.', 'Serveur en <strong>lecture seule</strong> par défaut. Pour autoriser des outils d’écriture, définissez <code>MCP_WRITE_ENABLED=true</code> et <code>MCP_WRITE_SCOPES=budget:write,…</code> sur le serveur.')}</p>`;

    const scopeRows = ALL_SCOPES.map((sc) => {
      const envOk = s.serverEnabled && s.serverScopes.includes(sc);
      const checked = !!s.uiScopes?.[sc];
      return `<label class="mcp-scope-row ${envOk ? '' : 'muted'}">
        <input type="checkbox" data-mcp-scope="${sc}" ${checked ? 'checked' : ''} ${!envOk || busy ? 'disabled' : ''}>
        <span><code>${esc(sc)}</code> — ${esc(labelMcpScope(sc, labels[sc]))}${envOk ? '' : ` <small>(${esc(tr('not enabled in MCP_WRITE_SCOPES', 'non ouvert dans MCP_WRITE_SCOPES'))})</small>`}</span>
      </label>`;
    }).join('');

    const tokenBox = createdToken ? `<div class="b-notice mcp-token-box">
      <div><strong>${esc(tr('Key created (shown once):', 'Clé créée (affichée une seule fois) :'))}</strong></div>
      <div class="row" style="margin-top:6px">
        <code id="mcp-new-token" style="word-break:break-all">${esc(createdToken)}</code>
        <button type="button" class="btn-secondary" data-mcp-copy>${esc(t('copy'))}</button>
        <button type="button" class="link-btn" data-mcp-dismiss-token>${esc(t('close'))}</button>
      </div>
    </div>` : '';

    const keysRows = (s.keys || []).map((k) => `<tr>
      <td><strong>${esc(k.name)}</strong><br><code class="small muted">wlm_${esc(k.prefix)}_…</code></td>
      <td class="small">${esc((k.scopes || []).join(', '))}</td>
      <td class="small muted">${k.lastUsedAt ? dateTime(k.lastUsedAt) : esc(tr('Never', 'Jamais'))}${k.expiresAt ? `<br>${esc(tr('Expires', 'Expire'))}: ${dateTime(k.expiresAt)}` : ''}</td>
      <td>${k.active ? `<button type="button" class="link-btn neg" data-mcp-revoke="${k.id}" ${busy ? 'disabled' : ''}>${esc(tr('Revoke', 'Révoquer'))}</button>` : `<span class="small muted">${esc(tr('Revoked / expired', 'Révoquée / expirée'))}</span>`}</td>
    </tr>`).join('');

    const oauthRows = (s.oauthGrants || []).map((g) => `<tr>
      <td><strong>${esc(g.clientName)}</strong><br><code class="small muted">${esc(g.clientId)}</code></td>
      <td class="small">${esc((g.scopes || []).join(', '))}</td>
      <td class="small muted">${g.lastUsedAt ? dateTime(g.lastUsedAt) : esc(tr('Never', 'Jamais'))}<br>${esc(tr('Expires', 'Expire'))}: ${dateTime(g.expiresAt)}</td>
      <td><button type="button" class="link-btn neg" data-mcp-revoke-oauth="${esc(g.familyId)}" ${busy ? 'disabled' : ''}>${esc(tr('Revoke', 'Révoquer'))}</button></td>
    </tr>`).join('');

    const auditRows = (s.audit || []).slice(0, 20).map((a) => `<tr>
      <td class="small muted">${dateTime(a.ts)}</td>
      <td><code>${esc(a.tool)}</code>${a.dryRun ? ' <span class="b-badge">dry_run</span>' : ''}</td>
      <td class="small muted">${esc(a.actor)}</td>
      <td class="small ${a.ok ? 'pos' : 'neg'}">${a.ok ? 'OK' : esc(tr('Denied', 'Refusé'))}</td>
      <td class="small">${esc(a.ok ? a.summary || '' : a.error || '')}</td>
    </tr>`).join('');

    box.innerHTML = `${error ? `<p class="small alert-text">${esc(error)}</p>` : ''}
      ${serverBanner}
      <div class="mcp-scopes-list">${scopeRows}</div>
      <h3 style="margin-top:16px">${esc(tr('Connected OAuth 2.1 AI clients (Claude.ai, ChatGPT, Claude Code)', 'Clients IA connectés via OAuth 2.1 (Claude.ai, ChatGPT, Claude Code)'))}</h3>
      <p class="small muted">${tr('Point your remote MCP client to <code>https://&lt;your-domain&gt;/mcp</code> — OAuth 2.1 + PKCE discovery and consent run directly on this server (no Cloudflare Access required).', 'Pointez votre client MCP distant vers <code>https://&lt;votre-domaine&gt;/mcp</code> — la découverte OAuth 2.1 + PKCE et le consentement sont gérés directement par ce serveur (sans Cloudflare Access).')}</p>
      ${oauthRows ? `<div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Client', 'Client'))}</th><th>Scopes</th><th>${esc(tr('Usage', 'Utilisation'))}</th><th>Actions</th></tr></thead><tbody>${oauthRows}</tbody></table></div>` : `<p class="small muted">${esc(tr('No OAuth 2.1 clients connected yet.', 'Aucun client OAuth 2.1 connecté.'))}</p>`}
      <h3 style="margin-top:16px">${tr('Scoped Bearer keys (<code>/mcp</code> only)', 'Clés Bearer dédiées (<code>/mcp</code> uniquement)')}</h3>
      <p class="small muted">${tr('Optional: a <code>wlm_…</code> Bearer key restricts the AI client to this single profile and a subset of scopes. Rejected on all other endpoints.', 'Optionnel : une clé Bearer <code>wlm_…</code> limite l’IA à ce seul profil et à un sous-ensemble de scopes.')}</p>
      ${tokenBox}
      <form class="inline-form" id="mcp-key-form">
        <label class="grow">${esc(tr('Key name', 'Nom de la clé'))} <input name="name" placeholder="Claude Desktop, Claude Code…" required></label>
        <label>${esc(tr('Validity (days, opt.)', 'Validité (jours, opt.)'))} <input type="number" name="expiresInDays" min="1" max="3650" style="width:110px" placeholder="${esc(tr('Unlimited', 'Illimitée'))}"></label>
        <div class="mcp-key-scopes">${ALL_SCOPES.map((sc) => `<label class="chk-inline"><input type="checkbox" name="scopes" value="${sc}"> ${esc(sc)}</label>`).join('')}</div>
        <button type="submit" class="btn-secondary" ${busy ? 'disabled' : ''}>${esc(tr('Create key', 'Créer une clé'))}</button>
      </form>
      ${keysRows ? `<div class="table-wrap"><table class="b-table"><thead><tr><th>${esc(tr('Key', 'Clé'))}</th><th>Scopes</th><th>${esc(tr('Usage', 'Utilisation'))}</th><th>Actions</th></tr></thead><tbody>${keysRows}</tbody></table></div>` : `<p class="small muted">${esc(tr('No Bearer keys created yet.', 'Aucune clé Bearer créée.'))}</p>`}
      <details class="pos-help" style="margin-top:14px">
        <summary>${esc(tr(`MCP audit log (${(s.audit || []).length} recent entries)`, `Journal d’audit MCP (${(s.audit || []).length} dernières entrées)`))}</summary>
        ${auditRows ? `<div class="table-wrap" style="margin-top:8px"><table class="b-table"><thead><tr><th>Date</th><th>${esc(tr('Tool', 'Outil'))}</th><th>${esc(tr('Actor', 'Acteur'))}</th><th>${esc(tr('Status', 'Statut'))}</th><th>${esc(tr('Detail', 'Détail'))}</th></tr></thead><tbody>${auditRows}</tbody></table></div>` : `<p class="small muted" style="margin-top:6px">${esc(tr('No write calls logged.', 'Aucune écriture journalisée.'))}</p>`}
      </details>`;
  }

  document.addEventListener('change', async (e) => {
    const box = $('#mcp-card');
    if (!box || !box.contains(e.target)) return;
    if (!e.target.dataset.mcpScope) return;
    busy = true;
    error = '';
    const writeScopes = { ...(s?.uiScopes || {}), [e.target.dataset.mcpScope]: e.target.checked };
    render();
    try {
      s = await reqJson(base(), { op: 'scopes', writeScopes });
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
      render();
    }
  });

  document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'mcp-key-form') return;
    e.preventDefault();
    const fd = new FormData(e.target);
    busy = true;
    error = '';
    render();
    try {
      const r = await reqJson(base(), {
        op: 'create-key',
        name: fd.get('name'),
        scopes: fd.getAll('scopes'),
        expiresInDays: fd.get('expiresInDays') || null,
      });
      s = r.status;
      createdToken = r.key.token;
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
      render();
    }
  });

  document.addEventListener('click', async (e) => {
    const box = $('#mcp-card');
    if (!box || !box.contains(e.target)) return;
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-mcp-copy') && createdToken) {
      navigator.clipboard?.writeText(createdToken).catch(() => {});
      btn.textContent = t('copied');
      return;
    }
    if (btn.hasAttribute('data-mcp-dismiss-token')) {
      createdToken = null;
      return render();
    }
    if (btn.dataset.mcpRevokeOauth) {
      if (!(await askConfirm({ title: tr('Disconnect and revoke this OAuth 2.1 AI client?', 'Déconnecter et révoquer ce client IA OAuth 2.1 ?'), confirmLabel: tr('Revoke', 'Révoquer'), danger: true }))) return;
      busy = true;
      error = '';
      render();
      try {
        s = await reqJson(base(), { op: 'revoke-oauth', familyId: btn.dataset.mcpRevokeOauth });
      } catch (err) {
        error = err.message;
      } finally {
        busy = false;
        render();
      }
      return;
    }
    if (btn.dataset.mcpRevoke) {
      if (!(await askConfirm({ title: tr('Permanently revoke this MCP key?', 'Révoquer définitivement cette clé MCP ?'), confirmLabel: tr('Revoke', 'Révoquer'), danger: true }))) return;
      busy = true;
      error = '';
      render();
      try {
        s = await reqJson(base(), { op: 'revoke-key', id: Number(btn.dataset.mcpRevoke) });
      } catch (err) {
        error = err.message;
      } finally {
        busy = false;
        render();
      }
    }
  });

  return {
    renderCard() {
      load(true);
    },
    reset() {
      s = null;
      loadedFor = null;
      createdToken = null;
    },
  };
}
