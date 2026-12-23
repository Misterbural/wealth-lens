# Security Policy

## Supported Versions

Security fixes are applied to the latest release on `main`:

| Version | Supported |
| ------- | --------- |
| `1.x` (`main`) | Yes |
| `< 1.0` | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report them privately using GitHub Security Advisories:

- **Private disclosure:** https://github.com/Misterbural/wealth-lens/security/advisories/new

Please include as much of the following as possible:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected deployment mode (Docker, bare-metal Node.js, reverse proxy / Cloudflare Tunnel, Android/iOS app, MCP OAuth / Bearer).

You can expect an acknowledgment within **72 hours** and regular updates until a fix is released. Coordinated disclosure after a patch is published is greatly appreciated.

## Security Architecture & Deployment Hardening

Wealth Lens handles sensitive personal finance data and is designed to be self-hosted safely:

- **Authentication & 2FA:** Built-in salted `scrypt` password hashing, SHA-256 hashed SQLite sessions (`HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS), optional RFC 6238 TOTP 2FA with single-use recovery codes, and optional Cloudflare Access JWT verification.
- **Anti-Brute-Force:** Per-IP exponential backoff (`HTTP 429`) + global anti-botnet circuit breaker (browsers that already signed in keep their own quota) + anti-spoof proxy IP parsing (`WEALTH_LENS_TRUST_PROXY`).
- **Network Isolation:** Bind the application to loopback (`127.0.0.1:3000`) behind an HTTPS reverse proxy (Caddy, Nginx, Traefik) or Cloudflare Tunnel — never expose port `3000` directly to the internet.
- **Access Revocation:** Changing the password signs out every other session and, unless you untick the box, disconnects AI clients (MCP keys and OAuth grants) and mobile widgets. A closed session also stops push notifications on that device and erases its offline copy the next time it reaches the server; a device that never reconnects keeps the last copy, so keep a screen lock. Setting up or replacing 2FA asks for the current password.
- **Browser Hardening:** Content-Security-Policy on every page (scripts from this server only), HSTS over HTTPS, no framing. Uploaded SVG logos are cleaned and served without any right to run scripts.
- **SSRF Protection:** Custom physical ETF URLs are restricted to public `https://` hosts. Loopback, link-local, private and IPv6 ULA targets are refused, also after name resolution and at each redirect.
- **Unauthenticated Requests:** Sign-in and OAuth endpoints accept 32 KB at most, and AI clients you have authorized are never evicted by other registrations.
- **MCP Access:** Remote AI access uses OAuth 2.1 + PKCE (`S256`) with per-profile isolation, default read-only scopes, and explicit double-lock write permissions.

For full production hardening instructions, see [docs/installation.md](./docs/installation.md) ([Français](./docs/fr/installation.md)) and [docs/agent-install.md](./docs/agent-install.md).
