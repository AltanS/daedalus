/**
 * Security, slug, Host-allowlist, SSRF, and URL helpers for Daedalus.
 *
 * Pure functions — safe to unit-test without a database or live server.
 */

import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'assets',
  'auth',
  'build',
  'dashboard',
  'healthcheck',
  'live',
  'localhost',
  'login',
  'logout',
  'mcp',
  'org',
  'playgrounds',
  'raw',
  'register',
  'static',
  'super',
  'www',
]);

export type SlugValidationResult =
  | { readonly ok: true; readonly slug: string }
  | { readonly ok: false; readonly reason: string };

export function validateSlug(raw: string): SlugValidationResult {
  const slug = raw.trim().toLowerCase();
  if (!SLUG_REGEX.test(slug)) {
    return {
      ok: false,
      reason:
        'Slug must be 3-63 characters, lowercase alphanumeric with interior hyphens only (^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$).',
    };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, reason: `Slug "${slug}" is reserved.` };
  }
  return { ok: true, slug };
}

export function generateSlugFromTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  const suffix = randomBytes(3).toString('hex');
  const candidate = base.length >= 2 ? `${base}-${suffix}` : `pg-${suffix}`;
  return RESERVED_SLUGS.has(candidate) ? `pg-${candidate}` : candidate;
}

/**
 * Extract normalized lowercase hostname from a raw HTTP `Host` header.
 * Rejects empty values, whitespace, commas, slashes, credentials, and invalid ports.
 */
export function parseHostHeader(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim();
  if (trimmed.length === 0 || /[\s,/@\\]/.test(trimmed)) return null;

  // Bracketed IPv6 literal: [::1] or [::1]:3000
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return null;
    const ipPart = trimmed.slice(1, closeIdx).toLowerCase();
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.length > 0 && !/^:\d{1,5}$/.test(rest)) return null;
    return isIP(ipPart) === 6 ? `[${ipPart}]` : null;
  }

  const colonIdx = trimmed.indexOf(':');
  const hostname = (colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx)).toLowerCase();
  if (colonIdx !== -1) {
    const portPart = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    const portNum = Number(portPart);
    if (portNum < 1 || portNum > 65535) return null;
  }

  if (hostname.length === 0 || hostname.endsWith('.')) return null;
  return hostname;
}

export type HostClassification =
  | { readonly kind: 'hub' }
  | { readonly kind: 'preview'; readonly slug: string }
  | { readonly kind: 'reject'; readonly reason: string };

export interface HostClassifyConfig {
  readonly hubHost: string;
  readonly previewBaseDomain: string;
  readonly allowLoopbackAliases?: boolean;
}

/**
 * Strict Host allowlist classifier shared by HTTP middleware and WebSocket
 * upgrade handling (defeats inbound DNS rebinding and ensures previews never
 * hit hub SSR).
 */
export function classifyRequestHost(
  rawHost: string | undefined,
  config: HostClassifyConfig,
): HostClassification {
  const hostname = parseHostHeader(rawHost);
  if (!hostname) {
    return { kind: 'reject', reason: 'Missing or malformed Host header' };
  }

  const hubHost = config.hubHost.toLowerCase();
  const baseDomain = config.previewBaseDomain.toLowerCase();

  if (hostname === hubHost) {
    return { kind: 'hub' };
  }
  if (
    config.allowLoopbackAliases &&
    (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]')
  ) {
    return { kind: 'hub' };
  }

  const suffix = `.${baseDomain}`;
  if (hostname.endsWith(suffix)) {
    const label = hostname.slice(0, -suffix.length);
    // Must be a single DNS label matching our strict slug rules.
    if (!label.includes('.')) {
      const valid = validateSlug(label);
      if (valid.ok) {
        return { kind: 'preview', slug: valid.slug };
      }
    }
  }

  return { kind: 'reject', reason: `Unrecognized host: ${hostname}` };
}

// =============================================================================
// SSRF IP-Literal Target Validator (Zero DNS Lookup -> Zero Rebinding TOCTOU)
// =============================================================================

function parseIpv4Octets(ip: string): readonly [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function parseIpv6Half(s: string): number[] | null {
  if (s === '') return [];
  const segs = s.split(':');
  const out: number[] = [];
  for (const seg of segs) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    out.push(Number.parseInt(seg, 16));
  }
  return out;
}

function expandIpv6Groups(raw: string): readonly number[] | null {
  // Reject IPv4-embedded / IPv4-mapped IPv6 literals outright (e.g. ::ffff:127.0.0.1).
  if (raw.includes('.')) return null;
  const lower = raw.toLowerCase();
  const halves = lower.split('::');
  if (halves.length > 2) return null;

  const left = parseIpv6Half(halves[0]!);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseIpv6Half(halves[1]!);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

export interface TargetUrlValidationOptions {
  readonly allowLoopback: boolean;
  readonly hubPort?: number;
  readonly blockedHosts?: readonly string[];
}

export type TargetUrlValidationResult =
  | { readonly ok: true; readonly url: URL; readonly normalized: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Validate a live-app proxy target URL.
 *
 * Only accepts IP-literal `http://` or `https://` targets in Tailscale ranges
 * (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`), plus loopback (`127.0.0.1` / `::1`)
 * when `allowLoopback` is enabled (dev/test). Rejects DNS names to prevent
 * check-then-dial DNS rebinding SSRF, rejects IPv4-mapped IPv6, rejects cloud
 * metadata, and blocks self-proxying to the hub port.
 */
export function validateLiveTargetUrl(
  rawUrl: string,
  options: TargetUrlValidationOptions,
): TargetUrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid URL syntax.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http:// and https:// target URLs are allowed.' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'Target URL must not contain embedded credentials.' };
  }

  if (parsed.hash !== '') {
    return { ok: false, reason: 'Target URL must not contain a URL fragment.' };
  }

  const rawHost = parsed.hostname;
  const unbracketed =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const ipVersion = isIP(unbracketed);

  if (ipVersion === 0) {
    return {
      ok: false,
      reason:
        'Target URL must use a literal Tailscale IP address (e.g. http://100.64.x.x:5173), not a hostname.',
    };
  }

  const effectivePort =
    parsed.port !== '' ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;

  if (options.blockedHosts?.some((b) => b.toLowerCase() === unbracketed.toLowerCase())) {
    if (options.hubPort === undefined || effectivePort === options.hubPort) {
      return { ok: false, reason: 'Target URL cannot point to the Daedalus hub itself.' };
    }
  }

  if (ipVersion === 4) {
    const octets = parseIpv4Octets(unbracketed);
    if (!octets) {
      return { ok: false, reason: 'Invalid IPv4 literal.' };
    }
    const [a, b] = octets;

    // Explicit metadata block (169.254.0.0/16) & unspecified (0.0.0.0/8)
    if (a === 169 && b === 254) {
      return { ok: false, reason: 'Link-local / cloud metadata addresses are forbidden.' };
    }
    if (a === 0) {
      return { ok: false, reason: 'Unspecified IPv4 addresses are forbidden.' };
    }

    const isTailscaleV4 = a === 100 && b >= 64 && b <= 127;
    const isLoopbackV4 = a === 127 && octets[1] === 0 && octets[2] === 0 && octets[3] === 1;

    if (isLoopbackV4) {
      if (!options.allowLoopback) {
        return { ok: false, reason: 'Loopback target URLs are disabled in production.' };
      }
      if (options.hubPort !== undefined && effectivePort === options.hubPort) {
        return { ok: false, reason: 'Target URL cannot point to the Daedalus hub port.' };
      }
      return { ok: true, url: parsed, normalized: parsed.origin };
    }

    if (!isTailscaleV4) {
      return {
        ok: false,
        reason: 'IPv4 target must be in the Tailscale CGNAT range (100.64.0.0/10).',
      };
    }

    return { ok: true, url: parsed, normalized: parsed.origin };
  }

  // IPv6 path
  const groups = expandIpv6Groups(unbracketed);
  if (!groups) {
    return { ok: false, reason: 'Invalid or IPv4-mapped IPv6 literal is forbidden.' };
  }

  // Reject ::ffff:0:0/96 (IPv4-mapped in pure hex form, e.g. ::ffff:7f00:1)
  const isV4MappedHex =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isV4MappedHex) {
    return { ok: false, reason: 'IPv4-mapped IPv6 addresses are forbidden.' };
  }

  // Loopback ::1
  const isLoopbackV6 =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1;
  if (isLoopbackV6) {
    if (!options.allowLoopback) {
      return { ok: false, reason: 'Loopback target URLs are disabled in production.' };
    }
    if (options.hubPort !== undefined && effectivePort === options.hubPort) {
      return { ok: false, reason: 'Target URL cannot point to the Daedalus hub port.' };
    }
    return { ok: true, url: parsed, normalized: parsed.origin };
  }

  // Tailscale IPv6 ULA: fd7a:115c:a1e0::/48
  const isTailscaleV6 = groups[0] === 0xfd7a && groups[1] === 0x115c && groups[2] === 0xa1e0;
  if (!isTailscaleV6) {
    return {
      ok: false,
      reason: 'IPv6 target must be in the Tailscale ULA range (fd7a:115c:a1e0::/48).',
    };
  }

  return { ok: true, url: parsed, normalized: parsed.origin };
}

// =============================================================================
// URL Builder (Single Source of Truth for UI, API, CLI, and MCP)
// =============================================================================

export interface PlaygroundUrls {
  readonly viewUrl: string;
  readonly previewUrl: string;
  readonly downloadUrl: string;
}

export function buildPlaygroundUrls(opts: {
  readonly appUrl: string;
  readonly previewBaseDomain: string;
  readonly orgSlug: string;
  readonly slug: string;
  readonly version?: number;
}): PlaygroundUrls {
  const base = new URL(opts.appUrl);
  const portSuffix = base.port ? `:${base.port}` : '';
  const origin = `${base.protocol}//${base.hostname}${portSuffix}`;
  const previewOrigin = `${base.protocol}//${opts.slug}.${opts.previewBaseDomain}${portSuffix}`;
  const versionQuery = opts.version !== undefined ? `?v=${opts.version}` : '';

  return {
    viewUrl: `${origin}/org/${opts.orgSlug}/playgrounds/${opts.slug}${versionQuery}`,
    previewUrl: `${previewOrigin}/${versionQuery}`,
    downloadUrl: `${origin}/org/${opts.orgSlug}/playgrounds/${opts.slug}/download${versionQuery}`,
  };
}
