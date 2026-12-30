/**
 * Unit tests for Daedalus security invariants:
 * - Slug validation & reserved names
 * - Strict Host allowlist & IPv6 port bounds (anti-DNS-rebinding, S5)
 * - Hub same-origin CSRF check (blocks preview subdomain & sandboxed iframe forms)
 * - IP-literal SSRF validator (Tailscale CGNAT/ULA only, blocks metadata, DNS,
 *   IPv4-mapped IPv6, credentials, paths/queries, blockedHosts, self-proxy, S4)
 * - Proxy response sanitization (Set-Cookie Domain spaces, multi-header CSP,
 *   Location origin boundary, hub cookie strip, RFC 9110 If-None-Match, T4)
 * - Subdomain URL builder, int4 bounds parser, case-insensitive Bearer parser
 */

import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { parseBearerHeader } from '../../app/lib/api-auth.server';
import { PG_INT4_MAX, parsePositiveInt4 } from '../../app/lib/playground-schemas';
import {
  buildPlaygroundUrls,
  checkHubCsrf,
  classifyRequestHost,
  generateSlugFromTitle,
  parseHostHeader,
  validateLiveTargetUrl,
  validateSlug,
} from '../../app/lib/playground-security.server';
import {
  matchesIfNoneMatch,
  rewriteProxyLocation,
  sanitizeCspHeaderValue,
  sanitizeProxySetCookie,
  stripCspFrameAncestors,
  stripHubCookies,
} from '../../app/lib/preview-server.server';

describe('slug validation', () => {
  it('accepts valid DNS-safe lowercase slugs and rejects reserved or malformed ones', () => {
    assert.deepStrictEqual(validateSlug('Pricing-Cards-V2'), { ok: true, slug: 'pricing-cards-v2' });
    assert.strictEqual(validateSlug('ab').ok, false);
    assert.strictEqual(validateSlug('-bad').ok, false);
    assert.strictEqual(validateSlug('bad-').ok, false);
    assert.strictEqual(validateSlug('has.dot').ok, false);
    assert.strictEqual(validateSlug('api').ok, false);
    assert.strictEqual(validateSlug('www').ok, false);
    assert.strictEqual(validateSlug('admin').ok, false);

    const generated = generateSlugFromTitle('My Pricing Demo!');
    assert.strictEqual(validateSlug(generated).ok, true);
  });
});

describe('strict Host header allowlist & IPv6 port bounds (S5)', () => {
  const prodConfig = {
    hubHost: 'daedalus.ts.example.test',
    previewBaseDomain: 'daedalus.ts.example.test',
    allowLoopbackAliases: false,
  };

  it('validates IPv6 literal ports strictly within 1..65535', () => {
    assert.strictEqual(parseHostHeader('[::1]'), '[::1]');
    assert.strictEqual(parseHostHeader('[::1]:3000'), '[::1]');
    assert.strictEqual(parseHostHeader('[::1]:1'), '[::1]');
    assert.strictEqual(parseHostHeader('[::1]:65535'), '[::1]');
    assert.strictEqual(parseHostHeader('[fd7a:115c:a1e0::1]:8080'), '[fd7a:115c:a1e0::1]');

    assert.strictEqual(parseHostHeader('[::1]:0'), null);
    assert.strictEqual(parseHostHeader('[::1]:65536'), null);
    assert.strictEqual(parseHostHeader('[::1]:99999'), null);
    assert.strictEqual(parseHostHeader('[::1]:abc'), null);
    assert.strictEqual(parseHostHeader('[::1'), null);
  });

  it('classifies hub host, valid preview subdomains, and rejects unknown/rebound hosts', () => {
    assert.strictEqual(parseHostHeader('daedalus.ts.example.test:443'), 'daedalus.ts.example.test');
    assert.strictEqual(parseHostHeader('evil.com/path'), null);
    assert.strictEqual(parseHostHeader('evil.com:99999'), null);
    assert.strictEqual(parseHostHeader('evil.com:0'), null);

    assert.deepStrictEqual(classifyRequestHost('daedalus.ts.example.test', prodConfig), {
      kind: 'hub',
    });
    assert.deepStrictEqual(classifyRequestHost('demo-app.daedalus.ts.example.test', prodConfig), {
      kind: 'preview',
      slug: 'demo-app',
    });

    // Reject nested subdomains, reserved slugs, arbitrary attacker hosts, and loopback in prod.
    assert.strictEqual(
      classifyRequestHost('a.b.daedalus.ts.example.test', prodConfig).kind,
      'reject',
    );
    assert.strictEqual(
      classifyRequestHost('api.daedalus.ts.example.test', prodConfig).kind,
      'reject',
    );
    assert.strictEqual(classifyRequestHost('attacker.example.com', prodConfig).kind, 'reject');
    assert.strictEqual(classifyRequestHost('127.0.0.1:3000', prodConfig).kind, 'reject');
    assert.strictEqual(classifyRequestHost(undefined, prodConfig).kind, 'reject');
  });

  it('supports *.localhost in development', () => {
    const devConfig = {
      hubHost: 'localhost',
      previewBaseDomain: 'localhost',
      allowLoopbackAliases: true,
    };
    assert.deepStrictEqual(classifyRequestHost('localhost:3000', devConfig), { kind: 'hub' });
    assert.deepStrictEqual(classifyRequestHost('127.0.0.1:3000', devConfig), { kind: 'hub' });
    assert.deepStrictEqual(classifyRequestHost('my-demo.localhost:3000', devConfig), {
      kind: 'preview',
      slug: 'my-demo',
    });
    assert.strictEqual(classifyRequestHost('rebound.evil.test:3000', devConfig).kind, 'reject');
  });
});

describe('hub same-origin CSRF guard', () => {
  const prodAppUrl = 'https://daedalus.ts.example.test';

  it('allows safe methods and API/MCP paths without browser Origin headers', () => {
    assert.strictEqual(
      checkHubCsrf({
        method: 'GET',
        path: '/org/default/playgrounds',
        secFetchSite: 'cross-site',
        origin: undefined,
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      true,
    );
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/api/v1/playgrounds',
        secFetchSite: undefined,
        origin: undefined,
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      true,
    );
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/api/mcp',
        secFetchSite: undefined,
        origin: undefined,
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      true,
    );
  });

  it('allows same-origin state-changing hub requests and Referer fallback', () => {
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/org/default/playgrounds/demo',
        secFetchSite: 'same-origin',
        origin: 'https://daedalus.ts.example.test',
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      true,
    );
    assert.strictEqual(
      checkHubCsrf({
        method: 'DELETE',
        path: '/org/default/playgrounds/demo',
        secFetchSite: undefined,
        origin: undefined,
        referer: 'https://daedalus.ts.example.test/org/default/playgrounds/demo',
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      true,
    );
  });

  it('blocks preview subdomain same-site forms, sandboxed null origins, and missing headers', () => {
    // Preview subdomain: Sec-Fetch-Site is same-site (not same-origin) and Origin is subdomain.
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/org/default/playgrounds/demo',
        secFetchSite: 'same-site',
        origin: 'https://demo.daedalus.ts.example.test',
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      false,
    );
    // Even without Sec-Fetch-Site, subdomain Origin fails exact origin match.
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/org/default/playgrounds/demo',
        secFetchSite: undefined,
        origin: 'https://demo.daedalus.ts.example.test',
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      false,
    );
    // Sandboxed iframe sends Origin: null — must NOT fall back to Referer.
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/org/default/playgrounds/demo',
        secFetchSite: undefined,
        origin: 'null',
        referer: 'https://daedalus.ts.example.test/org/default/playgrounds/demo',
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      false,
    );
    // Missing both Origin and Referer.
    assert.strictEqual(
      checkHubCsrf({
        method: 'PATCH',
        path: '/org/default/playgrounds/demo',
        secFetchSite: 'same-origin',
        origin: undefined,
        referer: undefined,
        appUrl: prodAppUrl,
        allowLoopbackAliases: false,
      }).ok,
      false,
    );
  });

  it('allows matching-port loopback aliases only in development', () => {
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/login',
        secFetchSite: 'same-origin',
        origin: 'http://127.0.0.1:3000',
        referer: undefined,
        appUrl: 'http://localhost:3000',
        allowLoopbackAliases: true,
      }).ok,
      true,
    );
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/login',
        secFetchSite: 'same-origin',
        origin: 'http://[::1]:3000',
        referer: undefined,
        appUrl: 'http://localhost:3000',
        allowLoopbackAliases: true,
      }).ok,
      true,
    );
    // Different port on loopback (e.g. local Vite dev app) must be rejected.
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/login',
        secFetchSite: undefined,
        origin: 'http://127.0.0.1:5173',
        referer: undefined,
        appUrl: 'http://localhost:3000',
        allowLoopbackAliases: true,
      }).ok,
      false,
    );
    // Preview subdomain on localhost must be rejected even in development.
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/login',
        secFetchSite: 'same-site',
        origin: 'http://demo.localhost:3000',
        referer: undefined,
        appUrl: 'http://localhost:3000',
        allowLoopbackAliases: true,
      }).ok,
      false,
    );
    // Loopback aliases disabled in production.
    assert.strictEqual(
      checkHubCsrf({
        method: 'POST',
        path: '/login',
        secFetchSite: 'same-origin',
        origin: 'http://127.0.0.1:3000',
        referer: undefined,
        appUrl: 'http://localhost:3000',
        allowLoopbackAliases: false,
      }).ok,
      false,
    );
  });
});

describe('SSRF live target validator (S4)', () => {
  it('allows Tailscale IPv4 CGNAT and IPv6 ULA origin literals', () => {
    assert.strictEqual(
      validateLiveTargetUrl('http://100.64.0.5:5173', { allowLoopback: false, hubPort: 3000 }).ok,
      true,
    );
    assert.strictEqual(
      validateLiveTargetUrl('http://100.64.0.5:5173/', { allowLoopback: false, hubPort: 3000 }).ok,
      true,
    );
    assert.strictEqual(
      validateLiveTargetUrl('http://100.127.255.254:8080', { allowLoopback: false, hubPort: 3000 })
        .ok,
      true,
    );
    assert.strictEqual(
      validateLiveTargetUrl('http://[fd7a:115c:a1e0::1]:5173', {
        allowLoopback: false,
        hubPort: 3000,
      }).ok,
      true,
    );
  });

  it('rejects non-empty paths, queries, and fragments on live target URLs', () => {
    const opts = { allowLoopback: false, hubPort: 3000 };
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.5:5173/admin', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.5:5173/?token=1', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.5:5173?foo=bar', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.5:5173/?', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.5:5173/#section', opts).ok, false);
  });

  it('enforces blockedHosts for IPv4 and canonicalized IPv6 self-proxy prevention', () => {
    const optsWithPort = {
      allowLoopback: false,
      hubPort: 3000,
      blockedHosts: ['100.64.0.1', 'fd7a:115c:a1e0:0:0:0:0:1'],
    };
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.1:3000', optsWithPort).ok, false);
    assert.strictEqual(
      validateLiveTargetUrl('http://[fd7a:115c:a1e0::1]:3000', optsWithPort).ok,
      false,
    );
    // Different port on same host stays allowed when hubPort is scoped.
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.1:5173', optsWithPort).ok, true);

    // Without hubPort, every port on a blocked host is rejected.
    const optsNoPort = { allowLoopback: false, blockedHosts: ['100.64.0.1'] };
    assert.strictEqual(validateLiveTargetUrl('http://100.64.0.1:5173', optsNoPort).ok, false);
  });

  it('blocks DNS hostnames, cloud metadata, public/LAN IPs, IPv4-mapped IPv6, credentials, and hub self-proxy', () => {
    const opts = { allowLoopback: false, hubPort: 3000 };
    assert.strictEqual(validateLiveTargetUrl('http://machine.ts.net:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://localhost:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://169.254.169.254/latest', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://10.0.0.1:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://192.168.1.10:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://8.8.8.8:80', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://127.0.0.1:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://[::ffff:127.0.0.1]:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://[::ffff:7f00:1]:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://[::ffff:100.64.0.1]:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('http://user:pass@100.64.0.5:5173', opts).ok, false);
    assert.strictEqual(validateLiveTargetUrl('file:///etc/passwd', opts).ok, false);

    // Loopback allowed in dev, except the hub's own port
    assert.strictEqual(
      validateLiveTargetUrl('http://127.0.0.1:5173', { allowLoopback: true, hubPort: 3000 }).ok,
      true,
    );
    assert.strictEqual(
      validateLiveTargetUrl('http://127.0.0.1:3000', { allowLoopback: true, hubPort: 3000 }).ok,
      false,
    );
  });
});

describe('proxy response sanitization, cookies, ETag, and URL builder (T4)', () => {
  it('strips Domain attribute with optional spaces from Set-Cookie', () => {
    assert.strictEqual(
      sanitizeProxySetCookie('sid=abc; Path=/; Domain=.ts.example.test; HttpOnly'),
      'sid=abc; Path=/; HttpOnly',
    );
    assert.strictEqual(
      sanitizeProxySetCookie('sid=abc; Domain = .ts.example.test; Path=/; Secure'),
      'sid=abc; Path=/; Secure',
    );
    assert.strictEqual(
      sanitizeProxySetCookie('sid=abc; domain\t =example.test; SameSite=Lax'),
      'sid=abc; SameSite=Lax',
    );
  });

  it('strips hub session and toast cookies without touching app cookies', () => {
    assert.strictEqual(
      stripHubCookies('app_sid=123; __Host-_session=secret; _session=dev; en_toast=msg; theme=dark'),
      'app_sid=123; theme=dark',
    );
    assert.strictEqual(stripHubCookies('__Host-_session=secret; _session=dev'), '');
  });

  it('strips frame-ancestors independently across single and multi-header CSP values', () => {
    assert.strictEqual(
      stripCspFrameAncestors("default-src 'self'; frame-ancestors 'none'; img-src *"),
      "default-src 'self'; img-src *",
    );
    assert.strictEqual(sanitizeCspHeaderValue("frame-ancestors 'none'"), null);
    assert.deepStrictEqual(
      sanitizeCspHeaderValue([
        "default-src 'self'; frame-ancestors 'none'",
        "frame-ancestors 'self'",
        "script-src 'self'; img-src data:",
      ]),
      ["default-src 'self'", "script-src 'self'; img-src data:"],
    );
  });

  it('rewrites Location strictly on origin equality (respecting port/host boundaries)', () => {
    assert.strictEqual(
      rewriteProxyLocation(
        'http://100.64.0.5:5173/login?next=/app#top',
        'http://100.64.0.5:5173',
        'https://demo.daedalus.ts.example.test',
      ),
      'https://demo.daedalus.ts.example.test/login?next=/app#top',
    );
    // Prefix boundary: port 51730 must NOT match target origin port 5173.
    assert.strictEqual(
      rewriteProxyLocation(
        'http://100.64.0.5:51730/login',
        'http://100.64.0.5:5173',
        'https://demo.daedalus.ts.example.test',
      ),
      'http://100.64.0.5:51730/login',
    );
    // Relative and third-party redirects pass through untouched.
    assert.strictEqual(
      rewriteProxyLocation(
        '/dashboard?tab=1',
        'http://100.64.0.5:5173',
        'https://demo.daedalus.ts.example.test',
      ),
      '/dashboard?tab=1',
    );
    assert.strictEqual(
      rewriteProxyLocation(
        'https://other.example.com/auth',
        'http://100.64.0.5:5173',
        'https://demo.daedalus.ts.example.test',
      ),
      'https://other.example.com/auth',
    );
  });

  it('matches If-None-Match across exact, weak, comma-separated, and wildcard ETags', () => {
    const etag = '"deadbeef"';
    assert.strictEqual(matchesIfNoneMatch('"deadbeef"', etag), true);
    assert.strictEqual(matchesIfNoneMatch('W/"deadbeef"', etag), true);
    assert.strictEqual(matchesIfNoneMatch('"other", W/"deadbeef", "third"', etag), true);
    assert.strictEqual(matchesIfNoneMatch('*', etag), true);
    assert.strictEqual(matchesIfNoneMatch('"other", "another"', etag), false);
    assert.strictEqual(matchesIfNoneMatch('"deadbee"', etag), false);
    assert.strictEqual(matchesIfNoneMatch('', etag), false);
    assert.strictEqual(matchesIfNoneMatch(undefined, etag), false);
  });

  it('builds consistent view, preview, and download URLs', () => {
    const urls = buildPlaygroundUrls({
      appUrl: 'https://daedalus.ts.example.test',
      previewBaseDomain: 'daedalus.ts.example.test',
      orgSlug: 'default',
      slug: 'pricing-v2',
      version: 3,
    });
    assert.strictEqual(
      urls.viewUrl,
      'https://daedalus.ts.example.test/org/default/playgrounds/pricing-v2?v=3',
    );
    assert.strictEqual(urls.previewUrl, 'https://pricing-v2.daedalus.ts.example.test/?v=3');
    assert.strictEqual(
      urls.downloadUrl,
      'https://daedalus.ts.example.test/org/default/playgrounds/pricing-v2/download?v=3',
    );
  });
});

describe('bounded int4 parser and case-insensitive Bearer header parser', () => {
  it('parses only positive PostgreSQL int4 values (1..2147483647)', () => {
    assert.strictEqual(parsePositiveInt4('1'), 1);
    assert.strictEqual(parsePositiveInt4(' 42 '), 42);
    assert.strictEqual(parsePositiveInt4(String(PG_INT4_MAX)), PG_INT4_MAX);

    assert.strictEqual(parsePositiveInt4('0'), undefined);
    assert.strictEqual(parsePositiveInt4('-1'), undefined);
    assert.strictEqual(parsePositiveInt4(String(PG_INT4_MAX + 1)), undefined);
    assert.strictEqual(parsePositiveInt4('99999999999999999999'), undefined);
    assert.strictEqual(parsePositiveInt4('1.5'), undefined);
    assert.strictEqual(parsePositiveInt4('1e3'), undefined);
    assert.strictEqual(parsePositiveInt4('abc'), undefined);
    assert.strictEqual(parsePositiveInt4(''), undefined);
    assert.strictEqual(parsePositiveInt4(null), undefined);
    assert.strictEqual(parsePositiveInt4(undefined), undefined);
  });

  it('parses Authorization Bearer headers case-insensitively', () => {
    assert.strictEqual(parseBearerHeader('Bearer sk_test_123'), 'sk_test_123');
    assert.strictEqual(parseBearerHeader('bearer sk_test_123'), 'sk_test_123');
    assert.strictEqual(parseBearerHeader('BEARER   sk_test_123'), 'sk_test_123');
    assert.strictEqual(parseBearerHeader('  BeArEr sk_test_123  '), 'sk_test_123');

    assert.strictEqual(parseBearerHeader('Bearer '), null);
    assert.strictEqual(parseBearerHeader('Bearer sk_a sk_b'), null);
    assert.strictEqual(parseBearerHeader('Basic dXNlcjpwYXNz'), null);
    assert.strictEqual(parseBearerHeader(''), null);
    assert.strictEqual(parseBearerHeader(null), null);
    assert.strictEqual(parseBearerHeader(undefined), null);
  });
});
