/**
 * Daedalus Playgrounds domain model.
 *
 * Tenant-scoped operations go through `tenantDb(ctx)`. Global slug uniqueness
 * and subdomain preview dispatch use `getRawDb()` with explicit org checks so
 * one organization can never overwrite or hijack another organization's slug.
 */

import { createHash } from 'node:crypto';
import { and, desc, eq, ilike, isNotNull, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  playgrounds,
  playgroundRevisions,
  playgroundReviews,
  playgroundComments,
  type PlaygroundCommentAuthorType,
  type PlaygroundHealthStatus,
  type PlaygroundKind,
  type PlaygroundReviewStatus,
  type PlaygroundViewport,
  type SelectPlayground,
  type SelectPlaygroundComment,
  type SelectPlaygroundReview,
  type SelectPlaygroundRevision,
} from '#drizzle/schema';
import { asTenantRow, asTenantRows, getRawDb, tenantDb, type TenantCtx } from '#drizzle/tenant-db';
import { CONFIG } from '#app/config';
import {
  generateSlugFromTitle,
  validateLiveTargetUrl,
  validateSlug,
} from '#app/lib/playground-security.server';

export class PlaygroundError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 410 | 413 = 400,
  ) {
    super(message);
    this.name = 'PlaygroundError';
  }
}

export interface PlaygroundSummary extends SelectPlayground {
  readonly latestReview: SelectPlaygroundReview | null;
  readonly openCommentCount: number;
}

export interface PlaygroundRevisionMeta {
  readonly id: string;
  readonly version: number;
  readonly changelog: string | null;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly purgedAt: Date | null;
  readonly createdAt: Date;
}

function requireAnd(...conditions: SQL[]): SQL {
  const combined = and(...conditions);
  if (!combined) {
    throw new PlaygroundError('Failed to compose SQL filter.', 400);
  }
  return combined;
}

function defaultExpiryDate(ttlDays?: number): Date {
  const days = ttlDays ?? CONFIG.daedalus.defaultTtlDays;
  const clamped = Math.max(1, Math.min(365, Math.floor(days)));
  return new Date(Date.now() + clamped * 24 * 60 * 60 * 1000);
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!tags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim().toLowerCase().slice(0, 48);
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 20);
}

// =============================================================================
// Health Probing (SSRF-Safe, Manual Redirects, Short Timeout)
// =============================================================================

export async function probeLiveTargetUrl(targetUrl: string): Promise<PlaygroundHealthStatus> {
  const validated = validateLiveTargetUrl(targetUrl, {
    allowLoopback: CONFIG.daedalus.allowLoopbackProxyTargets,
    hubPort: CONFIG.server.port,
  });
  if (!validated.ok) {
    return 'offline';
  }

  try {
    const res = await fetch(validated.normalized, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(3_000),
    });
    // Any HTTP response (even 302, 401, 404, 405) proves the server is listening.
    return res.status > 0 ? 'online' : 'offline';
  } catch {
    return 'offline';
  }
}

export async function recordLiveHealth(
  playgroundId: string,
  status: PlaygroundHealthStatus,
): Promise<void> {
  const now = new Date();
  if (status === 'online') {
    await getRawDb()
      .update(playgrounds)
      .set({ healthStatus: status, lastCheckedAt: now, lastSeenOnlineAt: now })
      .where(eq(playgrounds.id, playgroundId));
    return;
  }
  await getRawDb()
    .update(playgrounds)
    .set({ healthStatus: status, lastCheckedAt: now })
    .where(eq(playgrounds.id, playgroundId));
}

// =============================================================================
// Publish Static Playground (Upsert, Atomic Version, SHA-256 Dedupe, Cap)
// =============================================================================

export interface PublishStaticInput {
  readonly slug?: string;
  readonly title: string;
  readonly html: string;
  readonly summary?: string;
  readonly project?: string | null;
  readonly tags?: readonly string[];
  readonly changelog?: string;
  readonly sourceMachine?: string | null;
  readonly sourceAgent?: string | null;
  readonly sourceSession?: string | null;
  readonly ttlDays?: number;
  readonly createdByKeyId?: string | null;
}

export interface PublishStaticResult {
  readonly playground: SelectPlayground;
  readonly revision: PlaygroundRevisionMeta;
  readonly deduplicated: boolean;
}

export async function publishStaticPlayground(
  ctx: TenantCtx,
  input: PublishStaticInput,
): Promise<PublishStaticResult> {
  const sizeBytes = Buffer.byteLength(input.html, 'utf8');
  if (sizeBytes === 0) {
    throw new PlaygroundError('HTML content cannot be empty.', 400);
  }
  if (sizeBytes > CONFIG.daedalus.maxHtmlBytes) {
    throw new PlaygroundError(
      `HTML size (${sizeBytes} bytes) exceeds limit (${CONFIG.daedalus.maxHtmlBytes} bytes).`,
      413,
    );
  }

  let resolvedSlug: string;
  if (input.slug !== undefined && input.slug.trim() !== '') {
    const check = validateSlug(input.slug);
    if (!check.ok) {
      throw new PlaygroundError(check.reason, 400);
    }
    resolvedSlug = check.slug;
  } else {
    resolvedSlug = generateSlugFromTitle(input.title);
  }

  const hash = sha256Hex(input.html);
  const expiresAt = defaultExpiryDate(input.ttlDays);
  const cleanTags = input.tags !== undefined ? normalizeTags(input.tags) : undefined;

  return getRawDb().transaction(async (tx) => {
    // Lock existing row globally by slug to prevent cross-org hijack and version races.
    const [existing] = await tx
      .select()
      .from(playgrounds)
      .where(eq(playgrounds.slug, resolvedSlug))
      .for('update')
      .limit(1);

    if (existing) {
      if (existing.organizationId !== ctx.orgId) {
        throw new PlaygroundError(`Slug "${resolvedSlug}" is already taken.`, 409);
      }
      if (existing.archivedAt !== null) {
        throw new PlaygroundError(
          `Slug "${resolvedSlug}" was archived and cannot be reused. Choose a new slug.`,
          409,
        );
      }
      if (existing.kind !== 'static') {
        throw new PlaygroundError(
          `Slug "${resolvedSlug}" is registered as a live app, not a static playground.`,
          409,
        );
      }

      // Check latest revision for SHA-256 deduplication.
      const [latestRev] = await tx
        .select({
          id: playgroundRevisions.id,
          version: playgroundRevisions.version,
          changelog: playgroundRevisions.changelog,
          sizeBytes: playgroundRevisions.sizeBytes,
          sha256: playgroundRevisions.sha256,
          purgedAt: playgroundRevisions.purgedAt,
          createdAt: playgroundRevisions.createdAt,
        })
        .from(playgroundRevisions)
        .where(
          and(
            eq(playgroundRevisions.playgroundId, existing.id),
            eq(playgroundRevisions.version, existing.currentVersion),
          ),
        )
        .limit(1);

      const isDuplicate = latestRev !== undefined && latestRev.sha256 === hash;
      const nextVersion = isDuplicate ? existing.currentVersion : existing.currentVersion + 1;

      const [updated] = await tx
        .update(playgrounds)
        .set({
          title: input.title.trim() || existing.title,
          summary: input.summary !== undefined ? input.summary.trim() : existing.summary,
          project: input.project !== undefined ? input.project : existing.project,
          tags: cleanTags !== undefined ? cleanTags : existing.tags,
          sourceMachine:
            input.sourceMachine !== undefined ? input.sourceMachine : existing.sourceMachine,
          sourceAgent: input.sourceAgent !== undefined ? input.sourceAgent : existing.sourceAgent,
          sourceSession:
            input.sourceSession !== undefined ? input.sourceSession : existing.sourceSession,
          expiresAt: input.ttlDays !== undefined ? expiresAt : existing.expiresAt,
          currentVersion: nextVersion,
          updatedAt: new Date(),
        })
        .where(and(eq(playgrounds.id, existing.id), eq(playgrounds.organizationId, ctx.orgId)))
        .returning();

      if (!updated) {
        throw new PlaygroundError('Failed to update playground.', 400);
      }

      if (isDuplicate && latestRev) {
        return { playground: updated, revision: latestRev, deduplicated: true };
      }

      const [createdRev] = await tx
        .insert(playgroundRevisions)
        .values({
          organizationId: ctx.orgId,
          playgroundId: existing.id,
          version: nextVersion,
          html: input.html,
          changelog: input.changelog?.trim() || null,
          sizeBytes,
          sha256: hash,
        })
        .returning({
          id: playgroundRevisions.id,
          version: playgroundRevisions.version,
          changelog: playgroundRevisions.changelog,
          sizeBytes: playgroundRevisions.sizeBytes,
          sha256: playgroundRevisions.sha256,
          purgedAt: playgroundRevisions.purgedAt,
          createdAt: playgroundRevisions.createdAt,
        });

      if (!createdRev) {
        throw new PlaygroundError('Failed to save playground revision.', 400);
      }

      // Cancel any pending review bound to an older version (T6).
      await tx
        .update(playgroundReviews)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(
          and(
            eq(playgroundReviews.playgroundId, existing.id),
            eq(playgroundReviews.organizationId, ctx.orgId),
            eq(playgroundReviews.status, 'pending'),
          ),
        );

      // Enforce per-playground revision cap (T8).
      const cutoffVersion = nextVersion - CONFIG.daedalus.maxRevisionsPerPlayground;
      if (cutoffVersion > 0) {
        await tx
          .delete(playgroundRevisions)
          .where(
            and(
              eq(playgroundRevisions.playgroundId, existing.id),
              eq(playgroundRevisions.organizationId, ctx.orgId),
              lte(playgroundRevisions.version, cutoffVersion),
            ),
          );
      }

      return { playground: updated, revision: createdRev, deduplicated: false };
    }

    // Create new static playground + v1 revision.
    const [created] = await tx
      .insert(playgrounds)
      .values({
        organizationId: ctx.orgId,
        slug: resolvedSlug,
        title: input.title.trim(),
        summary: input.summary?.trim() ?? '',
        kind: 'static',
        project: input.project?.trim() || null,
        tags: cleanTags ?? [],
        sourceMachine: input.sourceMachine?.trim() || null,
        sourceAgent: input.sourceAgent?.trim() || null,
        sourceSession: input.sourceSession?.trim() || null,
        expiresAt,
        currentVersion: 1,
        createdByKeyId: input.createdByKeyId ?? null,
      })
      .returning();

    if (!created) {
      throw new PlaygroundError('Failed to create playground.', 400);
    }

    const [rev] = await tx
      .insert(playgroundRevisions)
      .values({
        organizationId: ctx.orgId,
        playgroundId: created.id,
        version: 1,
        html: input.html,
        changelog: input.changelog?.trim() || 'Initial version',
        sizeBytes,
        sha256: hash,
      })
      .returning({
        id: playgroundRevisions.id,
        version: playgroundRevisions.version,
        changelog: playgroundRevisions.changelog,
        sizeBytes: playgroundRevisions.sizeBytes,
        sha256: playgroundRevisions.sha256,
        purgedAt: playgroundRevisions.purgedAt,
        createdAt: playgroundRevisions.createdAt,
      });

    if (!rev) {
      throw new PlaygroundError('Failed to create initial revision.', 400);
    }

    return { playground: created, revision: rev, deduplicated: false };
  });
}

// =============================================================================
// Register Live Web Server (Proxy + Registry)
// =============================================================================

export interface RegisterLiveAppInput {
  readonly slug?: string;
  readonly title: string;
  readonly targetUrl: string;
  readonly summary?: string;
  readonly project?: string | null;
  readonly tags?: readonly string[];
  readonly stopHint?: string | null;
  readonly sourceMachine?: string | null;
  readonly sourceAgent?: string | null;
  readonly sourceSession?: string | null;
  readonly ttlDays?: number;
  readonly createdByKeyId?: string | null;
}

export async function registerLiveApp(
  ctx: TenantCtx,
  input: RegisterLiveAppInput,
): Promise<SelectPlayground> {
  const targetCheck = validateLiveTargetUrl(input.targetUrl, {
    allowLoopback: CONFIG.daedalus.allowLoopbackProxyTargets,
    hubPort: CONFIG.server.port,
  });
  if (!targetCheck.ok) {
    throw new PlaygroundError(targetCheck.reason, 400);
  }

  let resolvedSlug: string;
  if (input.slug !== undefined && input.slug.trim() !== '') {
    const check = validateSlug(input.slug);
    if (!check.ok) {
      throw new PlaygroundError(check.reason, 400);
    }
    resolvedSlug = check.slug;
  } else {
    resolvedSlug = generateSlugFromTitle(input.title);
  }

  const healthStatus = await probeLiveTargetUrl(targetCheck.normalized);
  const now = new Date();
  const expiresAt = defaultExpiryDate(input.ttlDays);
  const cleanTags = input.tags !== undefined ? normalizeTags(input.tags) : undefined;

  return getRawDb().transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(playgrounds)
      .where(eq(playgrounds.slug, resolvedSlug))
      .for('update')
      .limit(1);

    if (existing) {
      if (existing.organizationId !== ctx.orgId) {
        throw new PlaygroundError(`Slug "${resolvedSlug}" is already taken.`, 409);
      }
      if (existing.archivedAt !== null) {
        throw new PlaygroundError(
          `Slug "${resolvedSlug}" was archived and cannot be reused. Choose a new slug.`,
          409,
        );
      }
      if (existing.kind !== 'live') {
        throw new PlaygroundError(
          `Slug "${resolvedSlug}" is a static playground, not a live app.`,
          409,
        );
      }

      const targetChanged = existing.targetUrl !== targetCheck.normalized;
      const nextVersion = targetChanged ? existing.currentVersion + 1 : existing.currentVersion;

      const updateValues: Partial<typeof playgrounds.$inferInsert> = {
        title: input.title.trim() || existing.title,
        summary: input.summary !== undefined ? input.summary.trim() : existing.summary,
        project: input.project !== undefined ? input.project : existing.project,
        tags: cleanTags !== undefined ? cleanTags : existing.tags,
        targetUrl: targetCheck.normalized,
        stopHint: input.stopHint !== undefined ? input.stopHint : existing.stopHint,
        sourceMachine:
          input.sourceMachine !== undefined ? input.sourceMachine : existing.sourceMachine,
        sourceAgent: input.sourceAgent !== undefined ? input.sourceAgent : existing.sourceAgent,
        sourceSession:
          input.sourceSession !== undefined ? input.sourceSession : existing.sourceSession,
        healthStatus,
        lastCheckedAt: now,
        expiresAt: input.ttlDays !== undefined ? expiresAt : existing.expiresAt,
        currentVersion: nextVersion,
        updatedAt: now,
      };
      if (healthStatus === 'online') {
        updateValues.lastSeenOnlineAt = now;
      }

      const [updated] = await tx
        .update(playgrounds)
        .set(updateValues)
        .where(and(eq(playgrounds.id, existing.id), eq(playgrounds.organizationId, ctx.orgId)))
        .returning();

      if (!updated) {
        throw new PlaygroundError('Failed to update live app.', 400);
      }
      return updated;
    }

    const [created] = await tx
      .insert(playgrounds)
      .values({
        organizationId: ctx.orgId,
        slug: resolvedSlug,
        title: input.title.trim(),
        summary: input.summary?.trim() ?? '',
        kind: 'live',
        project: input.project?.trim() || null,
        tags: cleanTags ?? [],
        targetUrl: targetCheck.normalized,
        stopHint: input.stopHint?.trim() || null,
        sourceMachine: input.sourceMachine?.trim() || null,
        sourceAgent: input.sourceAgent?.trim() || null,
        sourceSession: input.sourceSession?.trim() || null,
        healthStatus,
        lastCheckedAt: now,
        lastSeenOnlineAt: healthStatus === 'online' ? now : null,
        expiresAt,
        currentVersion: 1,
        createdByKeyId: input.createdByKeyId ?? null,
      })
      .returning();

    if (!created) {
      throw new PlaygroundError('Failed to register live app.', 400);
    }
    return created;
  });
}

// =============================================================================
// Queries (Tenant-Scoped + Global Subdomain Lookup)
// =============================================================================

export interface ListPlaygroundsFilter {
  readonly kind?: PlaygroundKind;
  readonly project?: string;
  readonly search?: string;
  readonly keepForever?: boolean;
  readonly waitingReview?: boolean;
  readonly includeArchived?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export async function listPlaygrounds(
  ctx: TenantCtx,
  filter: ListPlaygroundsFilter = {},
): Promise<{ rows: PlaygroundSummary[]; total: number }> {
  const tdb = tenantDb(ctx);
  const conditions: SQL[] = [];

  if (!filter.includeArchived) {
    conditions.push(isNull(playgrounds.archivedAt));
  }
  if (filter.kind) {
    conditions.push(eq(playgrounds.kind, filter.kind));
  }
  if (filter.project) {
    conditions.push(eq(playgrounds.project, filter.project));
  }
  if (filter.keepForever !== undefined) {
    conditions.push(eq(playgrounds.keepForever, filter.keepForever));
  }
  if (filter.search && filter.search.trim() !== '') {
    const pattern = `%${filter.search.trim()}%`;
    const searchCond = or(
      ilike(playgrounds.title, pattern),
      ilike(playgrounds.slug, pattern),
      ilike(playgrounds.summary, pattern),
      ilike(playgrounds.project, pattern),
    );
    if (searchCond) conditions.push(searchCond);
  }

  const extra = conditions.length > 0 ? and(...conditions) : undefined;
  const limit = Math.max(1, Math.min(100, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);

  const allMatching = asTenantRows(
    playgrounds,
    await tdb.select(playgrounds, extra).orderBy(desc(playgrounds.updatedAt)),
  );

  if (allMatching.length === 0) {
    return { rows: [], total: 0 };
  }

  // Fetch latest reviews and open comment counts for this org's playgrounds.
  const allReviews = asTenantRows(
    playgroundReviews,
    await tdb.select(playgroundReviews).orderBy(desc(playgroundReviews.createdAt)),
  );
  const latestReviewByPlayground = new Map<string, SelectPlaygroundReview>();
  for (const rev of allReviews) {
    if (!latestReviewByPlayground.has(rev.playgroundId)) {
      latestReviewByPlayground.set(rev.playgroundId, rev);
    }
  }

  const openComments = asTenantRows(
    playgroundComments,
    await tdb.select(playgroundComments, eq(playgroundComments.resolved, false)),
  );
  const openCountByPlayground = new Map<string, number>();
  for (const comment of openComments) {
    openCountByPlayground.set(
      comment.playgroundId,
      (openCountByPlayground.get(comment.playgroundId) ?? 0) + 1,
    );
  }

  let enriched: PlaygroundSummary[] = allMatching.map((pg) => {
    const latest = latestReviewByPlayground.get(pg.id) ?? null;
    // Only surface review state that matches the current revision (T6).
    const boundReview = latest && latest.version === pg.currentVersion ? latest : null;
    return Object.assign({}, pg, {
      latestReview: boundReview,
      openCommentCount: openCountByPlayground.get(pg.id) ?? 0,
    });
  });

  if (filter.waitingReview) {
    enriched = enriched.filter((pg) => pg.latestReview?.status === 'pending');
  }

  const total = enriched.length;
  const rows = enriched.slice(offset, offset + limit);
  return { rows, total };
}

export async function getPlaygroundBySlug(
  ctx: TenantCtx,
  slug: string,
): Promise<SelectPlayground | null> {
  const tdb = tenantDb(ctx);
  const rows = await tdb.select(playgrounds, eq(playgrounds.slug, slug.toLowerCase())).limit(1);
  return asTenantRow(playgrounds, rows[0]);
}

/**
 * Global lookup by slug for subdomain preview dispatch ONLY.
 * Never expose to tenant-scoped API routes without org verification.
 */
export async function getPlaygroundForPreviewBySlug(
  slug: string,
): Promise<SelectPlayground | null> {
  const [row] = await getRawDb()
    .select()
    .from(playgrounds)
    .where(eq(playgrounds.slug, slug.toLowerCase()))
    .limit(1);
  return row ?? null;
}

export async function getRevisionForPreview(
  playgroundId: string,
  version: number,
): Promise<SelectPlaygroundRevision | null> {
  const [row] = await getRawDb()
    .select()
    .from(playgroundRevisions)
    .where(
      and(
        eq(playgroundRevisions.playgroundId, playgroundId),
        eq(playgroundRevisions.version, version),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listRevisions(
  ctx: TenantCtx,
  playgroundId: string,
): Promise<PlaygroundRevisionMeta[]> {
  const tdb = tenantDb(ctx);
  return getRawDb()
    .select({
      id: playgroundRevisions.id,
      version: playgroundRevisions.version,
      changelog: playgroundRevisions.changelog,
      sizeBytes: playgroundRevisions.sizeBytes,
      sha256: playgroundRevisions.sha256,
      purgedAt: playgroundRevisions.purgedAt,
      createdAt: playgroundRevisions.createdAt,
    })
    .from(playgroundRevisions)
    .where(tdb.scope(playgroundRevisions, eq(playgroundRevisions.playgroundId, playgroundId)))
    .orderBy(desc(playgroundRevisions.version));
}

export async function getRevisionHtml(
  ctx: TenantCtx,
  playgroundId: string,
  version: number,
): Promise<SelectPlaygroundRevision | null> {
  const tdb = tenantDb(ctx);
  const rows = await tdb
    .select(
      playgroundRevisions,
      and(
        eq(playgroundRevisions.playgroundId, playgroundId),
        eq(playgroundRevisions.version, version),
      ),
    )
    .limit(1);
  return asTenantRow(playgroundRevisions, rows[0]);
}

export async function listProjects(ctx: TenantCtx): Promise<string[]> {
  const tdb = tenantDb(ctx);
  const rows = await getRawDb()
    .selectDistinct({ project: playgrounds.project })
    .from(playgrounds)
    .where(tdb.scope(playgrounds, and(isNotNull(playgrounds.project), isNull(playgrounds.archivedAt))))
    .orderBy(playgrounds.project);
  return rows.map((r) => r.project).filter((p): p is string => p !== null && p.length > 0);
}

// =============================================================================
// Lifecycle Mutations (Keep Forever, Archive)
// =============================================================================

export async function setPlaygroundKeepForever(
  ctx: TenantCtx,
  slug: string,
  keepForever: boolean,
): Promise<SelectPlayground> {
  const pg = await getPlaygroundBySlug(ctx, slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);

  const tdb = tenantDb(ctx);
  const [updated] = await tdb
    .update(playgrounds, eq(playgrounds.id, pg.id), { keepForever, updatedAt: new Date() })
    .returning();
  if (!updated) throw new PlaygroundError('Failed to update playground.', 400);
  return updated;
}

export async function archivePlayground(ctx: TenantCtx, slug: string): Promise<SelectPlayground> {
  const pg = await getPlaygroundBySlug(ctx, slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
  if (pg.archivedAt !== null) return pg;

  const now = new Date();
  const tdb = tenantDb(ctx);
  const [updated] = await tdb
    .update(playgrounds, eq(playgrounds.id, pg.id), { archivedAt: now, updatedAt: now })
    .returning();
  if (!updated) throw new PlaygroundError('Failed to archive playground.', 400);

  await tdb.update(
    playgroundReviews,
    requireAnd(eq(playgroundReviews.playgroundId, pg.id), eq(playgroundReviews.status, 'pending')),
    { status: 'cancelled', updatedAt: now },
  );

  return updated;
}

// =============================================================================
// Reviews & Comments (Revision-Bound; Decisions Session-Only!)
// =============================================================================

export async function requestPlaygroundReview(
  ctx: TenantCtx,
  slug: string,
  prompt: string,
): Promise<{ playground: SelectPlayground; review: SelectPlaygroundReview }> {
  const pg = await getPlaygroundBySlug(ctx, slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
  if (pg.archivedAt !== null) {
    throw new PlaygroundError(`Cannot request review on archived playground: ${slug}`, 409);
  }

  const now = new Date();
  const tdb = tenantDb(ctx);

  // Cancel any older pending review on this playground before opening a new one.
  await tdb.update(
    playgroundReviews,
    requireAnd(eq(playgroundReviews.playgroundId, pg.id), eq(playgroundReviews.status, 'pending')),
    { status: 'cancelled', updatedAt: now },
  );

  const [review] = await tdb
    .insert(playgroundReviews, {
      playgroundId: pg.id,
      version: pg.currentVersion,
      prompt: prompt.trim(),
      status: 'pending',
    })
    .returning();

  if (!review) {
    throw new PlaygroundError('Failed to create review request.', 400);
  }

  await tdb.update(playgrounds, eq(playgrounds.id, pg.id), { updatedAt: now });
  return { playground: pg, review };
}

/**
 * Record a human reviewer's decision on a review.
 * MUST ONLY be called from authenticated browser session routes, never from
 * `/api/v1/*` or MCP (agents cannot approve their own work, S3).
 */
export async function decidePlaygroundReview(
  ctx: TenantCtx,
  input: {
    readonly slug: string;
    readonly reviewId?: string;
    readonly decision: 'approved' | 'changes_requested';
    readonly note?: string;
    readonly decidedByUserId: number;
  },
): Promise<SelectPlaygroundReview> {
  const pg = await getPlaygroundBySlug(ctx, input.slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${input.slug}`, 404);

  const tdb = tenantDb(ctx);
  let targetReview: SelectPlaygroundReview | null = null;

  if (input.reviewId) {
    const rows = await tdb
      .select(
        playgroundReviews,
        and(eq(playgroundReviews.id, input.reviewId), eq(playgroundReviews.playgroundId, pg.id)),
      )
      .limit(1);
    targetReview = asTenantRow(playgroundReviews, rows[0]);
  } else {
    // Look for latest pending review on currentVersion, or create an ad-hoc review record.
    const rows = await tdb
      .select(
        playgroundReviews,
        and(
          eq(playgroundReviews.playgroundId, pg.id),
          eq(playgroundReviews.version, pg.currentVersion),
          eq(playgroundReviews.status, 'pending'),
        ),
      )
      .orderBy(desc(playgroundReviews.createdAt))
      .limit(1);
    targetReview = asTenantRow(playgroundReviews, rows[0]);
  }

  const now = new Date();
  const cleanNote = input.note?.trim() || null;

  if (targetReview) {
    if (targetReview.version !== pg.currentVersion) {
      throw new PlaygroundError(
        `Review is bound to v${targetReview.version}, but playground is now at v${pg.currentVersion}.`,
        409,
      );
    }
    const [updated] = await tdb
      .update(playgroundReviews, eq(playgroundReviews.id, targetReview.id), {
        status: input.decision,
        decisionNote: cleanNote,
        decidedByUserId: input.decidedByUserId,
        decidedAt: now,
        updatedAt: now,
      })
      .returning();
    if (!updated) throw new PlaygroundError('Failed to update review.', 400);
    return updated;
  }

  // Direct human review without prior agent request_review call.
  const [created] = await tdb
    .insert(playgroundReviews, {
      playgroundId: pg.id,
      version: pg.currentVersion,
      prompt: '',
      status: input.decision,
      decisionNote: cleanNote,
      decidedByUserId: input.decidedByUserId,
      decidedAt: now,
    })
    .returning();
  if (!created) throw new PlaygroundError('Failed to record review decision.', 400);
  return created;
}

export async function getReviewById(
  ctx: TenantCtx,
  reviewId: string,
): Promise<{ review: SelectPlaygroundReview; playground: SelectPlayground } | null> {
  const tdb = tenantDb(ctx);
  const rows = await tdb.select(playgroundReviews, eq(playgroundReviews.id, reviewId)).limit(1);
  const review = asTenantRow(playgroundReviews, rows[0]);
  if (!review) return null;

  const pgRows = await tdb
    .select(playgrounds, eq(playgrounds.id, review.playgroundId))
    .limit(1);
  const playground = asTenantRow(playgrounds, pgRows[0]);
  if (!playground) return null;
  return { review, playground };
}

export async function cancelReviewById(
  ctx: TenantCtx,
  reviewId: string,
): Promise<SelectPlaygroundReview | null> {
  const tdb = tenantDb(ctx);
  const rows = await tdb.select(playgroundReviews, eq(playgroundReviews.id, reviewId)).limit(1);
  const review = asTenantRow(playgroundReviews, rows[0]);
  if (!review) return null;
  if (review.status !== 'pending') return review;

  const [updated] = await tdb
    .update(playgroundReviews, eq(playgroundReviews.id, reviewId), {
      status: 'cancelled',
      updatedAt: new Date(),
    })
    .returning();
  return updated ?? review;
}

export async function addPlaygroundComment(
  ctx: TenantCtx,
  input: {
    readonly slug: string;
    readonly body: string;
    readonly authorType: PlaygroundCommentAuthorType;
    readonly authorName: string;
    readonly version?: number;
    readonly viewport?: PlaygroundViewport | null;
    readonly reviewId?: string | null;
  },
): Promise<SelectPlaygroundComment> {
  const pg = await getPlaygroundBySlug(ctx, input.slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${input.slug}`, 404);

  const cleanBody = input.body.trim();
  if (cleanBody.length === 0) {
    throw new PlaygroundError('Comment body cannot be empty.', 400);
  }
  if (cleanBody.length > 10_000) {
    throw new PlaygroundError('Comment body exceeds 10,000 characters.', 400);
  }

  const tdb = tenantDb(ctx);
  const [comment] = await tdb
    .insert(playgroundComments, {
      playgroundId: pg.id,
      reviewId: input.reviewId ?? null,
      version: input.version ?? pg.currentVersion,
      authorType: input.authorType,
      authorName: input.authorName.trim() || (input.authorType === 'human' ? 'Reviewer' : 'Agent'),
      body: cleanBody,
      viewport: input.viewport ?? null,
    })
    .returning();

  if (!comment) throw new PlaygroundError('Failed to create comment.', 400);
  return comment;
}

export async function resolvePlaygroundComment(
  ctx: TenantCtx,
  slug: string,
  commentId: string,
  resolved: boolean,
): Promise<SelectPlaygroundComment> {
  const pg = await getPlaygroundBySlug(ctx, slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);

  const tdb = tenantDb(ctx);
  const [updated] = await tdb
    .update(
      playgroundComments,
      requireAnd(eq(playgroundComments.id, commentId), eq(playgroundComments.playgroundId, pg.id)),
      { resolved },
    )
    .returning();
  if (!updated) throw new PlaygroundError(`Comment not found: ${commentId}`, 404);
  return updated;
}

export interface PlaygroundFeedbackPayload {
  readonly playground: {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly kind: PlaygroundKind;
    readonly currentVersion: number;
    readonly archivedAt: Date | null;
  };
  readonly version: number;
  readonly review: SelectPlaygroundReview | null;
  readonly reviewStatus: PlaygroundReviewStatus | 'none';
  readonly comments: SelectPlaygroundComment[];
}

export async function getPlaygroundFeedback(
  ctx: TenantCtx,
  slug: string,
  version?: number,
): Promise<PlaygroundFeedbackPayload> {
  const pg = await getPlaygroundBySlug(ctx, slug);
  if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);

  const targetVersion = version ?? pg.currentVersion;
  const tdb = tenantDb(ctx);

  const reviewRows = await tdb
    .select(
      playgroundReviews,
      and(eq(playgroundReviews.playgroundId, pg.id), eq(playgroundReviews.version, targetVersion)),
    )
    .orderBy(desc(playgroundReviews.createdAt))
    .limit(1);
  const review = asTenantRow(playgroundReviews, reviewRows[0]);

  const comments = asTenantRows(
    playgroundComments,
    await tdb
      .select(
        playgroundComments,
        and(
          eq(playgroundComments.playgroundId, pg.id),
          eq(playgroundComments.version, targetVersion),
        ),
      )
      .orderBy(playgroundComments.createdAt),
  );

  return {
    playground: {
      id: pg.id,
      slug: pg.slug,
      title: pg.title,
      kind: pg.kind,
      currentVersion: pg.currentVersion,
      archivedAt: pg.archivedAt,
    },
    version: targetVersion,
    review,
    reviewStatus: review?.status ?? 'none',
    comments,
  };
}

export async function listPlaygroundReviews(
  ctx: TenantCtx,
  playgroundId: string,
): Promise<SelectPlaygroundReview[]> {
  const tdb = tenantDb(ctx);
  return asTenantRows(
    playgroundReviews,
    await tdb
      .select(playgroundReviews, eq(playgroundReviews.playgroundId, playgroundId))
      .orderBy(desc(playgroundReviews.createdAt))
      .limit(20),
  );
}

export async function listAllPlaygroundComments(
  ctx: TenantCtx,
  playgroundId: string,
): Promise<SelectPlaygroundComment[]> {
  const tdb = tenantDb(ctx);
  return asTenantRows(
    playgroundComments,
    await tdb
      .select(playgroundComments, eq(playgroundComments.playgroundId, playgroundId))
      .orderBy(playgroundComments.createdAt),
  );
}

// =============================================================================
// Worker Maintenance Jobs (Bounded Concurrency Health Probe + Expiry/Purge)
// =============================================================================

export async function probeActiveLivePlaygrounds(): Promise<{
  checked: number;
  online: number;
  offline: number;
}> {
  const activeLives = await getRawDb()
    .select()
    .from(playgrounds)
    .where(and(eq(playgrounds.kind, 'live'), isNull(playgrounds.archivedAt)));

  let online = 0;
  let offline = 0;
  const BATCH_SIZE = 5;

  for (let i = 0; i < activeLives.length; i += BATCH_SIZE) {
    const batch = activeLives.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (pg) => {
        if (!pg.targetUrl) return;
        const status = await probeLiveTargetUrl(pg.targetUrl);
        await recordLiveHealth(pg.id, status);
        if (status === 'online') online += 1;
        else offline += 1;
      }),
    );
  }

  return { checked: activeLives.length, online, offline };
}

export async function sweepExpiredAndPurgeArchived(): Promise<{
  archivedCount: number;
  purgedRevisions: number;
}> {
  const now = new Date();

  // 1. Archive expired playgrounds unless `keepForever` is true.
  const archived = await getRawDb()
    .update(playgrounds)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      and(
        isNull(playgrounds.archivedAt),
        eq(playgrounds.keepForever, false),
        lt(playgrounds.expiresAt, now),
      ),
    )
    .returning({ id: playgrounds.id });

  // Cancel any pending reviews on newly archived playgrounds.
  for (const row of archived) {
    await getRawDb()
      .update(playgroundReviews)
      .set({ status: 'cancelled', updatedAt: now })
      .where(
        and(eq(playgroundReviews.playgroundId, row.id), eq(playgroundReviews.status, 'pending')),
      );
  }

  // 2. Purge stored HTML from revisions of playgrounds archived longer than retention,
  //    keeping the playground tombstone row so the slug/origin is never reused (S8).
  const purgeCutoff = new Date(
    now.getTime() - CONFIG.daedalus.archivePurgeDays * 24 * 60 * 60 * 1000,
  );
  const oldArchived = await getRawDb()
    .select({ id: playgrounds.id })
    .from(playgrounds)
    .where(and(isNotNull(playgrounds.archivedAt), lt(playgrounds.archivedAt, purgeCutoff)));

  let purgedRevisions = 0;
  for (const row of oldArchived) {
    const purged = await getRawDb()
      .update(playgroundRevisions)
      .set({ html: '', sizeBytes: 0, purgedAt: now })
      .where(
        and(
          eq(playgroundRevisions.playgroundId, row.id),
          isNull(playgroundRevisions.purgedAt),
          sql`length(${playgroundRevisions.html}) > 0`,
        ),
      )
      .returning({ id: playgroundRevisions.id });
    purgedRevisions += purged.length;
  }

  return { archivedCount: archived.length, purgedRevisions };
}
