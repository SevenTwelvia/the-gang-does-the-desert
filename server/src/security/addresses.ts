import net from 'node:net';

/**
 * Addresses we never block automatically: loopback, private LAN ranges, link-local, unique
 * local IPv6 and 100.64.0.0/10 (carrier-grade NAT and Tailscale). If the proxy settings were
 * ever wrong, every request would seem to come from the proxy's private address, and blocking
 * it would lock the whole group out. Rate limits still apply to these addresses.
 */
const neverBlock = new net.BlockList();
neverBlock.addSubnet('127.0.0.0', 8, 'ipv4');
neverBlock.addSubnet('10.0.0.0', 8, 'ipv4');
neverBlock.addSubnet('172.16.0.0', 12, 'ipv4');
neverBlock.addSubnet('192.168.0.0', 16, 'ipv4');
neverBlock.addSubnet('169.254.0.0', 16, 'ipv4');
neverBlock.addSubnet('100.64.0.0', 10, 'ipv4');
neverBlock.addAddress('::1', 'ipv6');
neverBlock.addSubnet('fc00::', 7, 'ipv6');
neverBlock.addSubnet('fe80::', 10, 'ipv6');

/** Strips the IPv4-mapped IPv6 prefix (::ffff:1.2.3.4 → 1.2.3.4). */
export function normalizeIp(ip: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1]! : ip.toLowerCase();
}

export function isPrivateAddress(ip: string): boolean {
  const a = normalizeIp(ip);
  const family = net.isIP(a);
  if (family === 4) return neverBlock.check(a, 'ipv4');
  if (family === 6) return neverBlock.check(a, 'ipv6');
  return true; // not an IP at all (e.g. a unix socket in tests): treat as local
}

/**
 * The key we count and block by. An IPv6 user can hop between the 2^64 addresses of their
 * own /64 network at will, so IPv6 is handled per /64.
 */
export function addressKey(ip: string): string {
  const a = normalizeIp(ip);
  if (net.isIP(a) !== 6) return a;
  const groups = expandIpv6(a);
  return `${groups.slice(0, 4).join(':')}::/64`;
}

function expandIpv6(ip: string): string[] {
  const [head = '', tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const missing = 8 - h.length - t.length;
  const groups = ip.includes('::') ? [...h, ...Array<string>(missing).fill('0'), ...t] : h;
  return groups.map((g) => g.replace(/^0+(?=.)/, '') || '0');
}
