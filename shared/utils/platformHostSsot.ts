/**
 * Platform Admin host SSOT — Platform UI/API only on apex (or explicit allow-list).
 * Tenant subdomains (e.g. jrs.wizarddigital-inv.com) must never serve /platform or /api/platform.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** Strip port from Host header / location.host. */
export function normalizeHostname(host: string): string {
  const raw = String(host || '').trim().toLowerCase();
  if (!raw) return '';
  // IPv6 in brackets: [::1]:3000
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end >= 0 ? raw.slice(1, end) : raw;
  }
  return raw.split(':')[0] || '';
}

/**
 * Tenant slug from hostname when Host is sub.domain.tld.
 * Apex (domain.tld), localhost, and bare IPs → undefined.
 */
export function extractTenantSubdomain(host: string): string | undefined {
  const hostname = normalizeHostname(host);
  if (!hostname || LOCAL_HOSTS.has(hostname)) return undefined;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return undefined;

  const parts = hostname.split('.').filter(Boolean);
  if (parts.length >= 3) return parts[0];
  return undefined;
}

function parseAllowList(raw: string | undefined | null): string[] {
  if (!raw || !String(raw).trim()) return [];
  return String(raw)
    .split(',')
    .map((h) => normalizeHostname(h))
    .filter(Boolean);
}

/**
 * True when Platform Admin may be served on this Host.
 * - Dev: localhost / loopback / bare IP always allowed.
 * - If allowList non-empty: hostname must match exactly (www variants listed separately).
 * - Else: deny when a real tenant subdomain is present (not www/api).
 */
export function isPlatformAdminHostAllowed(
  host: string,
  allowListRaw?: string | null,
): boolean {
  const hostname = normalizeHostname(host);
  if (!hostname) return false;
  if (LOCAL_HOSTS.has(hostname)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;

  const allowList = parseAllowList(allowListRaw);
  if (allowList.length > 0) {
    return allowList.includes(hostname);
  }

  const sub = extractTenantSubdomain(hostname);
  if (!sub) return true;
  if (sub === 'www' || sub === 'api') return true;
  return false;
}
