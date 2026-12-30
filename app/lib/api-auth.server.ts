/**
 * Shared API authentication helpers for REST API routes.
 *
 * All API routes use Bearer token auth. The token is an API key issued
 * by the system (created via `api-key create` CLI or POST /api/v1/api-keys).
 *
 * verifyApiKey does NOT filter revoked keys — this module checks revocation.
 */

import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '#drizzle/schema';
import { getRawDb } from '#drizzle/tenant-db';
import type { TenantCtx } from '#drizzle/tenant-db';
import {
  verifyApiKey,
  updateLastUsedAt,
  type SelectApiKeyPublic,
} from '#app/models/api-keys.server';
import { getOrganizationById, getOrganizationBySlug } from '#app/models/organizations.server';

const BEARER_HEADER_PATTERN = /^bearer\s+(\S+)$/i;

export interface ApiKeyAuth {
  apiKey: SelectApiKeyPublic;
  ctx: TenantCtx;
  /**
   * True when the creating user has isSuperadmin=true. Used by
   * assertOrgAccess to bypass the org-membership check for cross-org
   * operations.
   */
  isSuperadmin: boolean;
  /**
   * True for synthetic in-process callers (such as local stdio MCP) that are
   * not backed by an `api_keys` row in PostgreSQL.
   */
  isSynthetic?: boolean;
}

export interface ApiOrgScope {
  readonly orgId: string;
  readonly orgSlug: string;
}

/**
 * Throw a JSON error Response — use instead of `throw new Error` from loaders.
 */
export function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message, code: String(status) }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function extractBearerToken(request: Request): string | null {
  return parseBearerHeader(request.headers.get('Authorization'));
}

export function parseBearerHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = BEARER_HEADER_PATTERN.exec(header.trim());
  return match?.[1] ?? null;
}

export type BearerAuthResult =
  | { ok: true; auth: ApiKeyAuth }
  | { ok: false; status: 401 | 403; message: string };

async function lookupIsSuperadmin(createdBy: number | null): Promise<boolean> {
  if (createdBy === null) return false;
  const [user] = await getRawDb()
    .select({ isSuperadmin: users.isSuperadmin })
    .from(users)
    .where(eq(users.id, createdBy))
    .limit(1);
  return user?.isSuperadmin === true;
}

/**
 * Verify a raw Bearer token, check revocation and expiry, update lastUsedAt,
 * and resolve whether the creating user has superadmin privileges. Never throws
 * HTTP Responses — returns a discriminated result shared by both REST routes
 * and non-React-Router surfaces (such as the Express MCP endpoint).
 */
export async function authenticateBearerToken(token: string | null): Promise<BearerAuthResult> {
  if (!token) {
    return { ok: false, status: 401, message: 'unauthorized' };
  }

  const apiKey = await verifyApiKey(token);
  if (!apiKey) {
    return { ok: false, status: 401, message: 'unauthorized' };
  }

  if (apiKey.revoked === true) {
    return { ok: false, status: 403, message: 'api key has been revoked' };
  }

  if (apiKey.expiresAt !== null && apiKey.expiresAt.getTime() <= Date.now()) {
    return { ok: false, status: 401, message: 'api key has expired' };
  }

  await updateLastUsedAt(apiKey.id);
  const isSuperadmin = await lookupIsSuperadmin(apiKey.createdBy);

  return {
    ok: true,
    auth: { apiKey, ctx: { orgId: apiKey.organizationId }, isSuperadmin },
  };
}

async function authenticate(request: Request): Promise<ApiKeyAuth> {
  const result = await authenticateBearerToken(extractBearerToken(request));
  if (!result.ok) {
    throw jsonError(result.status, result.message);
  }
  return result.auth;
}

/**
 * Verify Bearer token, check revocation and expiry, update lastUsedAt, and
 * resolve creator superadmin status.
 */
export async function requireApiKey(request: Request): Promise<ApiKeyAuth> {
  return authenticate(request);
}

/**
 * Verifies the Bearer token and additionally requires the key's creator to have
 * isSuperadmin=true. Throws 403 if the key is valid but not superadmin.
 */
export async function requireSuperadminApiKey(request: Request): Promise<ApiKeyAuth> {
  const auth = await authenticate(request);

  if (!auth.isSuperadmin) {
    throw jsonError(403, 'this endpoint requires a superadmin API key');
  }

  return auth;
}

/**
 * Verify the authenticated key may access the given org.
 * Superadmin keys bypass the org-membership check.
 * Throws 403 if the key's organizationId does not match and key is not superadmin.
 */
export function assertOrgAccess(auth: ApiKeyAuth, orgId: string): void {
  if (auth.isSuperadmin || auth.apiKey.organizationId === orgId) return;
  throw jsonError(403, 'forbidden: key does not belong to this organization');
}

/**
 * Resolve an org slug from a query param to an org id.
 * Throws 400 if the param is missing, 404 if the org is not found.
 */
export async function resolveOrgSlug(slug: string | undefined): Promise<string> {
  if (!slug) {
    throw jsonError(400, 'missing required query param: org');
  }

  const org = await getOrganizationBySlug(slug);
  if (!org) {
    throw jsonError(404, `organization not found: ${slug}`);
  }

  return org.id;
}

/**
 * Resolve the effective organization scope for an API request.
 *
 * When `?org=<slug>` is supplied, resolves the slug and enforces
 * `assertOrgAccess(auth, orgId)` (allowing superadmin cross-org access while
 * blocking mismatched org-scoped keys). Otherwise defaults to the API key's
 * own organization.
 */
export async function resolveApiOrgScope(
  request: Request,
  auth: ApiKeyAuth,
): Promise<ApiOrgScope> {
  const url = new URL(request.url);
  const orgParam = url.searchParams.get('org')?.trim();
  if (orgParam && orgParam.length > 0) {
    const orgId = await resolveOrgSlug(orgParam);
    assertOrgAccess(auth, orgId);
    return { orgId, orgSlug: orgParam };
  }

  const org = await getOrganizationById(auth.ctx.orgId);
  return { orgId: auth.ctx.orgId, orgSlug: org?.slug ?? 'default' };
}

/**
 * Parse a JSON request body against the schema that describes the endpoint's
 * contract. This is the only place a route should decode a request body —
 * a malformed or non-conforming payload becomes the standard 400 envelope.
 */
export async function parseJsonBody<TValue>(
  request: Request,
  schema: z.ZodType<TValue>,
): Promise<TValue> {
  let raw;
  try {
    raw = await request.json();
  } catch {
    throw jsonError(400, 'invalid JSON body');
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    throw jsonError(400, z.prettifyError(result.error));
  }
  return result.data;
}
