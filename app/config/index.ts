/**
 * Centralized Application Configuration for Daedalus.
 *
 * Single source of truth for all environment variable access.
 */

import { networkInterfaces } from 'node:os';
import { requireEnv, optionalEnv, optionalBoolEnv, optionalIntEnv } from '@sprqvntrs/helpers';

function parseTrustProxy(raw: string | undefined, isProduction: boolean): boolean | number | string {
  if (raw === undefined || raw.trim() === '') return isProduction ? 1 : false;
  const value = raw.trim();
  const lower = value.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

function resolveHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return 'localhost';
  }
}

function sanitizePreviewBaseDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(?:\*\.)+/, '')
    .replace(/^\.+|\.+$/g, '');
}

function isTailscaleAddress(addr: string): boolean {
  if (addr.startsWith('fd7a:115c:a1e0:')) {
    return true;
  }
  const parts = addr.split('.');
  if (parts.length !== 4) return false;
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  return (
    /^\d{1,3}$/.test(parts[0] ?? '') &&
    /^\d{1,3}$/.test(parts[1] ?? '') &&
    first === 100 &&
    second >= 64 &&
    second <= 127
  );
}

function parseBlockedProxyHosts(rawCsv: string): readonly string[] {
  const hosts = new Set<string>();
  for (const part of rawCsv.split(',')) {
    const clean = part.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (clean.length > 0) {
      hosts.add(clean);
    }
  }
  try {
    const ifaces = networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        const addr = (entry.address.split('%')[0] ?? '').trim().toLowerCase();
        if (isTailscaleAddress(addr)) {
          hosts.add(addr);
        }
      }
    }
  } catch {
    // Ignore restricted container environments where networkInterfaces() fails.
  }
  return [...hosts];
}

const isProduction = process.env.NODE_ENV === 'production';
const appUrl = optionalEnv('APP_URL', 'http://localhost:3000');
const previewBaseDomainEnv = sanitizePreviewBaseDomain(optionalEnv('PREVIEW_BASE_DOMAIN', ''));
const blockedProxyHosts = parseBlockedProxyHosts(optionalEnv('BLOCKED_PROXY_HOSTS', ''));

export const CONFIG = {
  app: {
    nodeEnv: optionalEnv('NODE_ENV', 'development'),
    isDevelopment: !isProduction,
    isProduction,
    isTest: process.env.NODE_ENV === 'test',
    url: appUrl,
  },

  server: {
    port: optionalIntEnv('PORT', 3000),
    hmrPort: optionalIntEnv('HMR_PORT', 24678),
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY, isProduction),
  },

  daedalus: {
    hubHost: resolveHostname(appUrl),
    previewBaseDomain: previewBaseDomainEnv || resolveHostname(appUrl),
    maxHtmlBytes: optionalIntEnv('MAX_HTML_BYTES', 2 * 1024 * 1024),
    maxRevisionsPerPlayground: optionalIntEnv('MAX_REVISIONS_PER_PLAYGROUND', 20),
    defaultTtlDays: optionalIntEnv('DEFAULT_PLAYGROUND_TTL_DAYS', 14),
    archivePurgeDays: optionalIntEnv('ARCHIVE_PURGE_DAYS', 30),
    allowLoopbackProxyTargets: optionalBoolEnv('ALLOW_LOOPBACK_PROXY_TARGETS', !isProduction),
    blockedProxyHosts,
  },

  database: {
    host: optionalEnv('DB_HOST', 'localhost'),
    port: optionalIntEnv('DB_PORT', 5432),
    user: optionalEnv('DB_USER', 'postgres'),
    password: optionalEnv('DB_PASSWORD', 'postgres'),
    name: optionalEnv('DB_NAME', 'daedalus'),
    ssl: optionalBoolEnv('DB_SSL', false),
    get url() {
      const explicit = process.env.DATABASE_URL?.trim();
      if (explicit) return explicit;
      const user = encodeURIComponent(this.user);
      const password = encodeURIComponent(this.password);
      return `postgres://${user}:${password}@${this.host}:${this.port}/${this.name}`;
    },
    pool: {
      max: optionalIntEnv('DB_POOL_MAX', 10),
      min: optionalIntEnv('DB_POOL_MIN', 2),
      idleTimeoutMillis: optionalIntEnv('DB_IDLE_TIMEOUT_MS', 30000),
      connectionTimeoutMillis: optionalIntEnv('DB_CONNECTION_TIMEOUT_MS', 5000),
    },
  },

  session: {
    get secret() {
      return CONFIG.app.isProduction ? requireEnv('SESSION_SECRET') : 's3cr3t';
    },
  },

  superadmin: {
    email: optionalEnv('SUPERADMIN_EMAIL', 'superadmin@example.com'),
    password: optionalEnv('SUPERADMIN_PASSWORD', 'password'),
  },

  logging: {
    level: optionalEnv('LOG_LEVEL', 'info'),
  },

  features: {
    debugMode: optionalBoolEnv('DEBUG_MODE', false),
  },
} as const;

export type Config = typeof CONFIG;
