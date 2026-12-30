/**
 * Strict Host-allowlist middleware, static HTML preview server, and native
 * Bun/Node HTTP + WebSocket reverse proxy for Daedalus preview subdomains.
 *
 * Mounted FIRST in `server.ts` — before `compression()`, Vite dev middleware,
 * static assets, and React Router SSR — so preview requests never touch hub
 * middleware and unknown hosts are rejected immediately (anti-DNS-rebinding).
 */

import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import net, { type Socket } from 'node:net';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { CONFIG } from '#app/config';
import {
  classifyRequestHost,
  validateLiveTargetUrl,
  type HostClassifyConfig,
} from '#app/lib/playground-security.server';
import {
  getPlaygroundForPreviewBySlug,
  getRevisionForPreview,
  recordLiveHealth,
} from '#app/models/playgrounds.server';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const HUB_SESSION_COOKIES = new Set(['_session', '__Host-_session']);

/** Active proxied sockets tracked so `gracefulShutdown` can close them cleanly. */
const activeProxySockets = new Set<Duplex>();

function trackSocket(socket: Duplex): void {
  activeProxySockets.add(socket);
  socket.once('close', () => {
    activeProxySockets.delete(socket);
  });
}

export function closeActiveProxySockets(): void {
  for (const socket of activeProxySockets) {
    socket.destroy();
  }
  activeProxySockets.clear();
}

function getHostClassifyConfig(): HostClassifyConfig {
  return {
    hubHost: CONFIG.daedalus.hubHost,
    previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
    allowLoopbackAliases: CONFIG.app.isDevelopment,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderStatusHtml(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} — Daedalus</title>
<style>
  body { font-family: system-ui, sans-serif; background: #09090b; color: #e4e4e7; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; }
  main { max-width: 480px; border: 1px solid #27272a; border-radius: 10px; padding: 24px; background: #18181b; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0; color: #a1a1aa; font-size: 14px; line-height: 1.5; }
</style>
</head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body>
</html>`;
}

function stripHubCookies(cookieHeader: string): string {
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const eqIdx = part.indexOf('=');
      const name = (eqIdx === -1 ? part : part.slice(0, eqIdx)).trim();
      return name.length > 0 && !HUB_SESSION_COOKIES.has(name);
    })
    .join('; ');
}

/**
 * Strip `Domain=...` from Set-Cookie headers returned by proxied live apps so
 * a proxied app can never set a parent-domain cookie shadowing hub cookies.
 */
export function sanitizeProxySetCookie(header: string): string {
  return header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => !part.toLowerCase().startsWith('domain='))
    .join('; ');
}

/**
 * Remove `frame-ancestors` from a proxied app's CSP so Daedalus's viewer
 * iframe can frame it cleanly.
 */
export function stripCspFrameAncestors(csp: string): string {
  return csp
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive.length > 0 && !directive.toLowerCase().startsWith('frame-ancestors'))
    .join('; ');
}

/**
 * Rewrite a proxied response's `Location` header if it redirects to the target
 * origin, mapping it back to the preview subdomain origin.
 */
export function rewriteProxyLocation(
  location: string,
  targetOrigin: string,
  previewOrigin: string,
): string {
  if (location.startsWith(targetOrigin)) {
    return `${previewOrigin}${location.slice(targetOrigin.length)}`;
  }
  return location;
}

function parseVersionQuery(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return parsed > 0 ? parsed : null;
}

function getAppOrigin(): string {
  try {
    return new URL(CONFIG.app.url).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

async function handleStaticPreview(
  slug: string,
  req: Request,
  res: Response,
  pg: NonNullable<Awaited<ReturnType<typeof getPlaygroundForPreviewBySlug>>>,
): Promise<void> {
  const appOrigin = getAppOrigin();
  const baseHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `frame-ancestors 'self' ${appOrigin}`,
    'Cache-Control': 'private, no-cache',
  };

  if (pg.archivedAt !== null || (!pg.keepForever && pg.expiresAt.getTime() < Date.now())) {
    res
      .status(410)
      .set(baseHeaders)
      .type('text/html; charset=utf-8')
      .send(renderStatusHtml('Playground Archived', `Playground "${slug}" is archived or expired.`));
    return;
  }

  const parsedV = z.string().safeParse(req.query['v']);
  const queryVersion = parsedV.success ? parseVersionQuery(parsedV.data) : null;
  const version = queryVersion ?? pg.currentVersion;

  const rev = await getRevisionForPreview(pg.id, version);
  if (!rev || rev.purgedAt !== null) {
    res
      .status(404)
      .set(baseHeaders)
      .type('text/html; charset=utf-8')
      .send(
        renderStatusHtml(
          'Revision Not Found',
          `Revision v${version} for "${slug}" does not exist or has been purged.`,
        ),
      );
    return;
  }

  const etag = `"${rev.sha256}"`;
  if (req.headers['if-none-match'] === etag) {
    res.status(304).set({ ...baseHeaders, ETag: etag }).end();
    return;
  }

  res
    .status(200)
    .set({ ...baseHeaders, ETag: etag })
    .type('text/html; charset=utf-8')
    .send(rev.html);
}

function buildForwardHeaders(
  req: IncomingMessage,
  targetUrl: URL,
  proto: string,
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower === 'host') continue;
    if (lower === 'cookie') {
      const joined = Array.isArray(value) ? value.join('; ') : value;
      const cleaned = stripHubCookies(joined);
      if (cleaned.length > 0) out['cookie'] = cleaned;
      continue;
    }
    out[lower] = value;
  }

  out['host'] = targetUrl.host;
  if (req.headers.host) {
    out['x-forwarded-host'] = req.headers.host;
  }
  out['x-forwarded-proto'] = proto;
  return out;
}

function handleLiveHttpProxy(
  slug: string,
  req: Request,
  res: Response,
  pg: NonNullable<Awaited<ReturnType<typeof getPlaygroundForPreviewBySlug>>>,
): void {
  if (pg.archivedAt !== null || !pg.targetUrl) {
    res
      .status(410)
      .type('text/html; charset=utf-8')
      .send(renderStatusHtml('Live App Stopped', `Live app "${slug}" is archived.`));
    return;
  }

  const validated = validateLiveTargetUrl(pg.targetUrl, {
    allowLoopback: CONFIG.daedalus.allowLoopbackProxyTargets,
    hubPort: CONFIG.server.port,
  });
  if (!validated.ok) {
    res
      .status(502)
      .type('text/html; charset=utf-8')
      .send(renderStatusHtml('Invalid Target', validated.reason));
    return;
  }

  const target = validated.url;
  const proto = req.protocol || 'http';
  const previewHost = req.headers.host ?? `${slug}.${CONFIG.daedalus.previewBaseDomain}`;
  const previewOrigin = `${proto}://${previewHost}`;
  const headers = buildForwardHeaders(req, target, proto);

  const transport = target.protocol === 'https:' ? https : http;
  const proxyReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: req.originalUrl || '/',
      headers,
      timeout: 30_000,
    },
    (proxyRes) => {
      if (proxyRes.socket) trackSocket(proxyRes.socket);

      const responseHeaders: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(proxyRes.headers)) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lower)) continue;
        if (lower === 'x-frame-options') continue;

        if (lower === 'content-security-policy') {
          const rawCsp = Array.isArray(value) ? value.join('; ') : value;
          const cleaned = stripCspFrameAncestors(rawCsp);
          if (cleaned.length > 0) responseHeaders[lower] = cleaned;
          continue;
        }

        if (lower === 'location') {
          const rawLoc = Array.isArray(value) ? value[0] ?? '' : value;
          responseHeaders[lower] = rewriteProxyLocation(rawLoc, target.origin, previewOrigin);
          continue;
        }

        if (lower === 'set-cookie') {
          const cookies = Array.isArray(value) ? value : [value];
          responseHeaders[lower] = cookies.map(sanitizeProxySetCookie);
          continue;
        }

        responseHeaders[lower] = value;
      }

      if (pg.healthStatus !== 'online') {
        void recordLiveHealth(pg.id, 'online').catch(() => undefined);
      }

      res.writeHead(proxyRes.statusCode ?? 502, responseHeaders);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('socket', (sock) => {
    trackSocket(sock);
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy(new Error('Upstream timed out'));
  });

  proxyReq.on('error', () => {
    void recordLiveHealth(pg.id, 'offline').catch(() => undefined);
    if (res.headersSent) {
      res.end();
      return;
    }
    const hint = pg.sourceMachine ? ` on ${pg.sourceMachine}` : '';
    res
      .status(502)
      .type('text/html; charset=utf-8')
      .send(
        renderStatusHtml(
          'Live Server Offline',
          `Could not reach "${slug}"${hint} (${target.origin}). Start the dev server or archive this entry.`,
        ),
      );
  });

  res.on('close', () => {
    if (!proxyReq.writableEnded) {
      proxyReq.destroy();
    }
  });

  req.pipe(proxyReq);
}

/**
 * First Express middleware: enforces the strict Host allowlist and dispatches
 * preview subdomains before compression, Vite dev middleware, or hub routes.
 */
export function createHostAndPreviewMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const classification = classifyRequestHost(req.headers.host, getHostClassifyConfig());

    if (classification.kind === 'reject') {
      res.status(421).type('text/plain').send('Misdirected Request\n');
      return;
    }

    if (classification.kind === 'hub') {
      next();
      return;
    }

    const { slug } = classification;
    void (async () => {
      try {
        const pg = await getPlaygroundForPreviewBySlug(slug);
        if (!pg) {
          res
            .status(404)
            .type('text/html; charset=utf-8')
            .send(renderStatusHtml('Playground Not Found', `No playground found for "${slug}".`));
          return;
        }
        if (pg.kind === 'static') {
          await handleStaticPreview(slug, req, res, pg);
          return;
        }
        handleLiveHttpProxy(slug, req, res, pg);
      } catch {
        if (!res.headersSent) {
          res
            .status(500)
            .type('text/html; charset=utf-8')
            .send(renderStatusHtml('Preview Error', 'Failed to render preview.'));
        }
      }
    })();
  };
}

/**
 * HTTP `upgrade` handler for proxying WebSockets (Vite HMR, live web apps) on
 * preview subdomains. Uses the exact same Host allowlist classifier as HTTP.
 */
export function createPreviewUpgradeHandler(isDevelopment: boolean) {
  return (req: IncomingMessage, clientSocket: Duplex, head: Buffer): void => {
    const classification = classifyRequestHost(req.headers.host, getHostClassifyConfig());

    if (classification.kind === 'reject') {
      clientSocket.destroy();
      return;
    }

    if (classification.kind === 'hub') {
      // In development, Vite attaches its own upgrade listener for HMR on the hub host.
      if (!isDevelopment) {
        clientSocket.destroy();
      }
      return;
    }

    const { slug } = classification;
    trackSocket(clientSocket);

    void (async () => {
      try {
        const pg = await getPlaygroundForPreviewBySlug(slug);
        if (!pg || pg.kind !== 'live' || pg.archivedAt !== null || !pg.targetUrl) {
          clientSocket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          clientSocket.destroy();
          return;
        }

        const validated = validateLiveTargetUrl(pg.targetUrl, {
          allowLoopback: CONFIG.daedalus.allowLoopbackProxyTargets,
          hubPort: CONFIG.server.port,
        });
        if (!validated.ok) {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
          clientSocket.destroy();
          return;
        }

        const target = validated.url;
        const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
        const host = target.hostname.replace(/^\[|\]$/g, '');

        const upstream: Socket =
          target.protocol === 'https:'
            ? tls.connect({ host, port })
            : net.connect({ host, port });

        trackSocket(upstream);

        upstream.once('connect', () => {
          const reqPath = req.url || '/';
          const lines: string[] = [`${req.method || 'GET'} ${reqPath} HTTP/1.1`];
          const seenHost = new Set<string>();

          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            const lower = key.toLowerCase();
            if (lower === 'host') continue;
            if (lower === 'cookie') {
              const joined = Array.isArray(value) ? value.join('; ') : value;
              const cleaned = stripHubCookies(joined);
              if (cleaned.length > 0) lines.push(`cookie: ${cleaned}`);
              continue;
            }
            seenHost.add(lower);
            if (Array.isArray(value)) {
              for (const item of value) {
                lines.push(`${key}: ${item}`);
              }
            } else {
              lines.push(`${key}: ${value}`);
            }
          }

          lines.push(`host: ${target.host}`);
          if (req.headers.host && !seenHost.has('x-forwarded-host')) {
            lines.push(`x-forwarded-host: ${req.headers.host}`);
          }
          if (!seenHost.has('x-forwarded-proto')) {
            lines.push(`x-forwarded-proto: ${target.protocol.replace(':', '')}`);
          }
          lines.push('', '');

          upstream.write(lines.join('\r\n'));
          if (head.length > 0) {
            upstream.write(head);
          }

          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });

        upstream.on('error', () => {
          void recordLiveHealth(pg.id, 'offline').catch(() => undefined);
          clientSocket.destroy();
        });
        clientSocket.on('error', () => {
          upstream.destroy();
        });
        clientSocket.on('close', () => {
          upstream.destroy();
        });
        upstream.on('close', () => {
          clientSocket.destroy();
        });
      } catch {
        clientSocket.destroy();
      }
    })();
  };
}
