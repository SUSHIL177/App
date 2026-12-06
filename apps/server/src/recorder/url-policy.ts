import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Navigation policy for the Browser Recorder.
 *
 * - Only http/https are allowed (no file:, data:, javascript:, chrome:).
 * - URLs with embedded credentials are rejected.
 * - Hostnames that resolve to private/loopback/link-local/metadata ranges
 *   are blocked (SSRF protection) unless UAP_RECORDER_ALLOW_PRIVATE=true
 *   (needed when recording against localhost during development).
 * - When UAP_EGRESS_ALLOWLIST is configured it is enforced here too.
 */

export interface UrlPolicyOptions {
  allowPrivate: boolean;
  allowlist: string[];
}

export class UrlPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlPolicyError';
  }
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'metadata.goog']);

function ipv4InPrivateRanges(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function ipv6IsPrivate(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice('::ffff:'.length);
    if (net.isIPv4(v4)) return ipv4InPrivateRanges(v4);
  }
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4InPrivateRanges(ip);
  if (net.isIPv6(ip)) return ipv6IsPrivate(ip);
  return false;
}

/** Validate scheme + shape synchronously (fast fail before any DNS). */
export function validateUrlShape(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlPolicyError(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UrlPolicyError(`Only http/https URLs are allowed (got ${url.protocol})`);
  }
  if (url.username || url.password) {
    throw new UrlPolicyError('URLs with embedded credentials are not allowed');
  }
  if (!url.hostname) throw new UrlPolicyError('URL has no hostname');
  return url;
}

function hostMatchesAllowlist(host: string, allowlist: string[]): boolean {
  return allowlist.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * Full policy check: shape + DNS resolution + private ranges + allowlist.
 * Resolves the URL on success; throws UrlPolicyError otherwise.
 */
export async function assertNavigationAllowed(raw: string, opts: UrlPolicyOptions): Promise<URL> {
  const url = validateUrlShape(raw);
  const host = url.hostname.toLowerCase();

  if (opts.allowlist.length > 0 && !hostMatchesAllowlist(host, opts.allowlist)) {
    throw new UrlPolicyError(`Host "${host}" is not in the egress allowlist`);
  }

  const isIpLiteral = net.isIP(host) !== 0;
  if (isIpLiteral) {
    if (!opts.allowPrivate && isPrivateAddress(host)) {
      throw new UrlPolicyError(`Navigation to private address ${host} is blocked`);
    }
    return url;
  }

  if (!opts.allowPrivate && BLOCKED_HOSTNAMES.has(host)) {
    throw new UrlPolicyError(`Navigation to "${host}" is blocked`);
  }

  // DNS resolution — reject if ANY address is private (prevents rebinding-ish tricks)
  let addresses: { address: string }[];
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new UrlPolicyError(`Cannot resolve host "${host}"`);
  }
  if (addresses.length === 0) throw new UrlPolicyError(`Cannot resolve host "${host}"`);

  if (!opts.allowPrivate) {
    for (const { address } of addresses) {
      if (isPrivateAddress(address)) {
        throw new UrlPolicyError(`Host "${host}" resolves to private address ${address} — blocked`);
      }
    }
  }
  return url;
}
