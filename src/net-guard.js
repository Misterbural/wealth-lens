// Outbound request guard: addresses typed by the user (ETF holdings, push endpoints) may only
// reach public hosts, never the server itself, its private network or a cloud metadata service.

import dns from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) blocked.addSubnet(net, prefix, 'ipv6');

/** IPv4 address carried by an IPv6 one (IPv4-mapped ::ffff:0:0/96, NAT64 64:ff9b::/96), or null. */
function embeddedIpv4(ip) {
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const m = /^(?:::ffff:|64:ff9b::)([0-9a-f]{0,4})(?::([0-9a-f]{1,4}))?$/.exec(canonical);
  if (!m) return null;
  const [hi, lo] = m[2] === undefined ? [0, Number.parseInt(m[1] || '0', 16)] : [Number.parseInt(m[1] || '0', 16), Number.parseInt(m[2], 16)];
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** True for an IP address that is not reachable on the public internet. */
export function isPrivateAddress(address) {
  const ip = String(address || '').replace(/%.*$/, '');
  const family = isIP(ip);
  if (!family) return true;
  if (family === 4) return blocked.check(ip, 'ipv4');
  const v4 = embeddedIpv4(ip);
  return v4 ? blocked.check(v4, 'ipv4') : blocked.check(ip, 'ipv6');
}

/** True for a hostname (as returned by `new URL().hostname`) that cannot be a public host. No DNS lookup. */
export function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return true;
  if (isIP(h)) return isPrivateAddress(h);
  return !h.includes('.') || /\.(?:local|localhost|internal|lan|home\.arpa)$/.test(h);
}

/**
 * Throws unless `url` is http(s) on a public host, including what its name resolves to.
 * An unresolvable name is let through: the request itself will fail with the network error.
 */
export async function assertPublicUrl(url) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') throw new Error('Only http(s) addresses are allowed.');
  if (isPrivateHost(hostname)) throw new Error('The address must point to a public host.');
  if (isIP(hostname.replace(/^\[|\]$/g, ''))) return;
  let addresses = [];
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    return;
  }
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error('The address must point to a public host.');
}
