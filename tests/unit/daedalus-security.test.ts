/**
 * Unit tests for Daedalus security invariants:
 * - Slug validation & reserved names
 * - Strict Host allowlist (anti-DNS-rebinding, S5)
 * - IP-literal SSRF validator (Tailscale CGNAT/ULA only, blocks metadata, DNS, IPv4-mapped IPv6, self-proxy, S4)
 * - Proxy response header sanitization (Set-Cookie Domain strip, CSP frame-ancestors strip, Location rewrite, T4)
 * - Subdomain URL builder
 */

import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import {
  buildPlaygroundUrls,
  classifyRequestHost,
  generateSlugFromTitle,
  parseHostHeader,
  validateLiveTargetUrl,
  validateSlug,
} from '../../app/lib/playground-security.server';
import {
  rewriteProxyLocation,
  sanitizeProxySetCookie,
  stripCspFrameAncestors,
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

describe('strict Host header allowlist (S5)', () => {
  const prodConfig = {
    hubHost: 'daedalus.ts.example.test',
    previewBaseDomain: 'daedalus.ts.example.test',
    allowLoopbackAliases: false,
  };

  it('classifies hub host, valid preview subdomains, and rejects unknown/rebound hosts', () => {
    assert.strictEqual(parseHostHeader('daedalus.ts.example.test:443'), 'daedalus.ts.example.test');
    assert.strictEqual(parseHostHeader('evil.com/path'), null);
    assert.strictEqual(parseHostHeader('evil.com:99999'), null);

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

describe('SSRF live target validator (S4)', () => {
  it('allows Tailscale IPv4 CGNAT and IPv6 ULA literals', () => {
    assert.strictEqual(
      validateLiveTargetUrl('http://100.64.0.5:5173', { allowLoopback: false, hubPort: 3000 }).ok,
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

describe('proxy response sanitization and URL builder (T4)', () => {
  it('strips Domain from Set-Cookie, strips frame-ancestors from CSP, and rewrites Location', () => {
    assert.strictEqual(
      sanitizeProxySetCookie('sid=abc; Path=/; Domain=.ts.example.test; HttpOnly'),
      'sid=abc; Path=/; HttpOnly',
    );
    assert.strictEqual(
      stripCspFrameAncestors("default-src 'self'; frame-ancestors 'none'; img-src *"),
      "default-src 'self'; img-src *",
    );
    assert.strictEqual(
      rewriteProxyLocation(
        'http://100.64.0.5:5173/login?next=/app',
        'http://100.64.0.5:5173',
        'https://demo.daedalus.ts.example.test',
      ),
      'https://demo.daedalus.ts.example.test/login?next=/app',
    );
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
