/**
 * Daedalus MCP tool registry and 2025-11-25 Tasks store.
 *
 * Exposes 10 focused tools over `POST /api/mcp` and `bun run mcp`:
 * - whoami
 * - publish_playground (upsert static single-file HTML)
 * - register_live_app (upsert IP-literal fleet dev server)
 * - list_playgrounds
 * - get_playground
 * - request_review (supports 2025-11-25 MCP Tasks via execution.taskSupport: 'optional')
 * - get_feedback
 * - add_comment (always authorType: 'agent')
 * - resolve_comment
 * - archive_playground
 *
 * Review decisions (`approved` / `changes_requested`) are intentionally NOT
 * exposed via MCP or `/api/v1` — only authenticated human reviewers in the web
 * UI can decide reviews.
 */

import { z } from 'zod';
import { CONFIG } from '#app/config';
import type { ApiKeyAuth } from '#app/lib/api-auth.server';
import type { JsonValue } from '#app/lib/json';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import {
  McpToolError,
  createMcpServer,
  createMcpToolDefiner,
  normalizeToolOutput,
  type McpServer,
  type McpTaskRecord,
  type McpTaskStore,
} from '#app/lib/mcp/protocol.server';
import { getOrganizationById } from '#app/models/organizations.server';
import {
  PlaygroundError,
  addPlaygroundComment,
  archivePlayground,
  cancelReviewById,
  getPlaygroundBySlug,
  getPlaygroundFeedback,
  getReviewById,
  getRevisionHtml,
  listPlaygrounds,
  listRevisions,
  publishStaticPlayground,
  registerLiveApp,
  requestPlaygroundReview,
  resolvePlaygroundComment,
} from '#app/models/playgrounds.server';
import type { SelectPlaygroundReview } from '#drizzle/schema';

const TASK_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const TASK_POLL_INTERVAL_MS = 5_000;

const emptyInputSchema = z.strictObject({});
const uuidSchema = z.string().uuid();

function resolveCreatedByKeyId(caller: ApiKeyAuth): string | null {
  if (caller.apiKey.id === 'local-stdio') return null;
  const parsed = uuidSchema.safeParse(caller.apiKey.id);
  return parsed.success ? parsed.data : null;
}

function toJsonValue<TValue>(value: TValue): JsonValue {
  // SAFETY: JSON round-trip normalizes Dates and strips undefined keys into a pure JsonValue.
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function wrapModelError(cause: unknown): never {
  if (cause instanceof PlaygroundError) {
    throw new McpToolError(cause.message);
  }
  throw cause;
}

async function resolveOrgSlugForCaller(caller: ApiKeyAuth): Promise<string> {
  const org = await getOrganizationById(caller.ctx.orgId);
  return org?.slug ?? 'default';
}

function urlsFor(orgSlug: string, slug: string, version?: number) {
  return buildPlaygroundUrls({
    appUrl: CONFIG.app.url,
    previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
    orgSlug,
    slug,
    version,
  });
}

function reviewToTaskRecord(
  review: SelectPlaygroundReview,
  slug: string,
  orgSlug: string,
  ttlOverride?: number,
): McpTaskRecord {
  const urls = urlsFor(orgSlug, slug, review.version);
  const status: McpTaskRecord['status'] =
    review.status === 'pending'
      ? 'working'
      : review.status === 'cancelled'
        ? 'cancelled'
        : 'completed';
  const statusMessage =
    review.status === 'pending'
      ? `Waiting for human review of ${slug} (v${review.version}) at ${urls.viewUrl}`
      : review.status === 'approved'
        ? `Approved (${slug} v${review.version})`
        : review.status === 'changes_requested'
          ? `Changes requested (${slug} v${review.version})`
          : `Review cancelled (${slug} v${review.version})`;

  const baseRecord: McpTaskRecord =
    status === 'working'
      ? {
          taskId: review.id,
          status,
          statusMessage,
          createdAt: review.createdAt.toISOString(),
          lastUpdatedAt: review.updatedAt.toISOString(),
          ttl: ttlOverride ?? TASK_DEFAULT_TTL_MS,
          pollInterval: TASK_POLL_INTERVAL_MS,
        }
      : {
          taskId: review.id,
          status,
          statusMessage,
          createdAt: review.createdAt.toISOString(),
          lastUpdatedAt: review.updatedAt.toISOString(),
          ttl: ttlOverride ?? TASK_DEFAULT_TTL_MS,
        };

  return baseRecord;
}

const defineTool = createMcpToolDefiner<ApiKeyAuth>();

const whoamiTool = defineTool({
  name: 'whoami',
  title: 'Current API key and organization',
  description:
    'Return the active organization, API key metadata, and Daedalus hub URLs for the current bearer token.',
  inputSchema: emptyInputSchema,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(_input, { caller }) {
    const org = await getOrganizationById(caller.ctx.orgId);
    return toJsonValue({
      organization: org
        ? { id: org.id, slug: org.slug, name: org.name }
        : { id: caller.ctx.orgId, slug: null, name: null },
      apiKey: {
        id: caller.apiKey.id,
        name: caller.apiKey.name,
        prefix: caller.apiKey.prefix,
      },
      isSuperadmin: caller.isSuperadmin,
      appUrl: CONFIG.app.url,
      previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
    });
  },
});

const publishPlaygroundTool = defineTool({
  name: 'publish_playground',
  title: 'Publish or update a static HTML playground',
  description:
    'Publish a self-contained single-file HTML playground (or push a new version to an existing slug). HTML is capped at 2 MiB by default; for large HTML files, upload raw bytes via POST /api/v1/playgrounds/:slug/html with Content-Type: text/html instead of passing HTML through tool arguments. Returns stable viewUrl (review shell) and previewUrl (isolated subdomain).',
  inputSchema: z.object({
    title: z.string().trim().min(1).max(200),
    html: z.string().min(1),
    slug: z.string().trim().min(3).max(63).optional(),
    summary: z.string().max(1000).optional(),
    project: z.string().trim().max(100).optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
    changelog: z.string().max(500).optional(),
    sourceMachine: z.string().trim().max(120).optional(),
    sourceAgent: z.string().trim().max(120).optional(),
    sourceSession: z.string().trim().max(120).optional(),
    ttlDays: z.number().int().min(1).max(365).optional(),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  async handler(input, { caller }) {
    try {
      const result = await publishStaticPlayground(caller.ctx, {
        ...input,
        createdByKeyId: resolveCreatedByKeyId(caller),
      });
      const orgSlug = await resolveOrgSlugForCaller(caller);
      const urls = urlsFor(orgSlug, result.playground.slug);
      return toJsonValue({
        id: result.playground.id,
        slug: result.playground.slug,
        title: result.playground.title,
        kind: result.playground.kind,
        version: result.revision.version,
        deduplicated: result.deduplicated,
        sizeBytes: result.revision.sizeBytes,
        expiresAt: result.playground.expiresAt,
        ...urls,
      });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const registerLiveAppTool = defineTool({
  name: 'register_live_app',
  title: 'Register or update a live web server',
  description:
    'Register a fleet web server (e.g. Vite dev server) behind a clean Daedalus subdomain with HTTP and WebSocket proxying. targetUrl must use a literal Tailscale IP (100.64.x.x or fd7a:115c:a1e0::...).',
  inputSchema: z.object({
    title: z.string().trim().min(1).max(200),
    targetUrl: z.string().trim().min(1),
    slug: z.string().trim().min(3).max(63).optional(),
    summary: z.string().max(1000).optional(),
    project: z.string().trim().max(100).optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
    stopHint: z.string().trim().max(300).optional(),
    sourceMachine: z.string().trim().max(120).optional(),
    sourceAgent: z.string().trim().max(120).optional(),
    sourceSession: z.string().trim().max(120).optional(),
    ttlDays: z.number().int().min(1).max(365).optional(),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  async handler(input, { caller }) {
    try {
      const pg = await registerLiveApp(caller.ctx, {
        ...input,
        createdByKeyId: resolveCreatedByKeyId(caller),
      });
      const orgSlug = await resolveOrgSlugForCaller(caller);
      const urls = urlsFor(orgSlug, pg.slug);
      return toJsonValue({
        id: pg.id,
        slug: pg.slug,
        title: pg.title,
        kind: pg.kind,
        targetUrl: pg.targetUrl,
        healthStatus: pg.healthStatus,
        expiresAt: pg.expiresAt,
        ...urls,
      });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const listPlaygroundsTool = defineTool({
  name: 'list_playgrounds',
  title: 'List playgrounds and live apps',
  description:
    'List playgrounds and live web servers for the authenticated organization with optional filters.',
  inputSchema: z.object({
    kind: z.enum(['static', 'live']).optional(),
    project: z.string().trim().min(1).optional(),
    search: z.string().trim().min(1).optional(),
    waitingReview: z.boolean().optional(),
    keepForever: z.boolean().optional(),
    includeArchived: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(25),
    offset: z.number().int().min(0).default(0),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(input, { caller }) {
    const { rows, total } = await listPlaygrounds(caller.ctx, input);
    const orgSlug = await resolveOrgSlugForCaller(caller);
    const data = rows.map((row) => {
      const urls = urlsFor(orgSlug, row.slug);
      return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        summary: row.summary,
        kind: row.kind,
        project: row.project,
        tags: row.tags,
        sourceMachine: row.sourceMachine,
        healthStatus: row.healthStatus,
        currentVersion: row.currentVersion,
        keepForever: row.keepForever,
        archivedAt: row.archivedAt,
        reviewStatus: row.latestReview?.status ?? 'none',
        openCommentCount: row.openCommentCount,
        updatedAt: row.updatedAt,
        viewUrl: urls.viewUrl,
        previewUrl: urls.previewUrl,
        downloadUrl: urls.downloadUrl,
      };
    });
    return toJsonValue({
      data,
      total,
      limit: input.limit,
      offset: input.offset,
    });
  },
});

const getPlaygroundTool = defineTool({
  name: 'get_playground',
  title: 'Get playground details',
  description:
    'Fetch metadata, revision list, and optionally the HTML source of a static playground.',
  inputSchema: z.object({
    slug: z.string().trim().min(1),
    version: z.number().int().positive().optional(),
    includeHtml: z.boolean().default(false),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(input, { caller }) {
    const pg = await getPlaygroundBySlug(caller.ctx, input.slug);
    if (!pg) {
      throw new McpToolError(`Playground not found: ${input.slug}`);
    }
    const orgSlug = await resolveOrgSlugForCaller(caller);
    const revisions = pg.kind === 'static' ? await listRevisions(caller.ctx, pg.id) : [];
    const targetVersion = input.version ?? pg.currentVersion;
    const htmlRev =
      input.includeHtml && pg.kind === 'static'
        ? await getRevisionHtml(caller.ctx, pg.id, targetVersion)
        : null;

    const urls = urlsFor(orgSlug, pg.slug, input.version);
    if (input.includeHtml) {
      return toJsonValue({
        playground: pg,
        revisions,
        html: htmlRev?.purgedAt ? null : (htmlRev?.html ?? null),
        viewUrl: urls.viewUrl,
        previewUrl: urls.previewUrl,
        downloadUrl: urls.downloadUrl,
      });
    }
    return toJsonValue({
      playground: pg,
      revisions,
      viewUrl: urls.viewUrl,
      previewUrl: urls.previewUrl,
      downloadUrl: urls.downloadUrl,
    });
  },
});

const requestReviewTool = defineTool({
  name: 'request_review',
  title: 'Request human review on current version',
  description:
    'Open a version-bound review request for the reviewer in Daedalus. Supports MCP Tasks (pass params.task to wait asynchronously until approved or changes requested); otherwise poll get_feedback.',
  inputSchema: z.object({
    slug: z.string().trim().min(1),
    prompt: z.string().max(2000).default(''),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  execution: { taskSupport: 'optional' },
  async handler(input, { caller, taskRequest }) {
    try {
      const { playground, review } = await requestPlaygroundReview(
        caller.ctx,
        input.slug,
        input.prompt,
      );
      const orgSlug = await resolveOrgSlugForCaller(caller);

      if (taskRequest !== undefined) {
        return {
          kind: 'mcp_task',
          task: reviewToTaskRecord(review, playground.slug, orgSlug, taskRequest.ttl),
        };
      }

      const urls = urlsFor(orgSlug, playground.slug, review.version);
      return toJsonValue({
        reviewId: review.id,
        slug: playground.slug,
        version: review.version,
        status: review.status,
        prompt: review.prompt,
        ...urls,
        nextStep:
          'Share viewUrl with the reviewer. Call get_feedback once they approve or request changes.',
      });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const getFeedbackTool = defineTool({
  name: 'get_feedback',
  title: 'Read review decision and comments',
  description:
    'Read the current review verdict (pending, approved, changes_requested, cancelled, none), decision note, and all comments for a playground.',
  inputSchema: z.object({
    slug: z.string().trim().min(1),
    version: z.number().int().positive().optional(),
  }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  async handler(input, { caller }) {
    try {
      const feedback = await getPlaygroundFeedback(caller.ctx, input.slug, input.version);
      const orgSlug = await resolveOrgSlugForCaller(caller);
      return toJsonValue({
        ...feedback,
        ...urlsFor(orgSlug, feedback.playground.slug, feedback.version),
      });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const addCommentTool = defineTool({
  name: 'add_comment',
  title: 'Add an agent comment',
  description:
    'Post an agent reply or status note on a playground (always recorded as authorType: "agent").',
  inputSchema: z.object({
    slug: z.string().trim().min(1),
    body: z.string().trim().min(1).max(10_000),
    version: z.number().int().positive().optional(),
    viewport: z.enum(['full', 'desktop', 'tablet', 'mobile']).optional(),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  async handler(input, { caller }) {
    try {
      const comment = await addPlaygroundComment(caller.ctx, {
        slug: input.slug,
        body: input.body,
        authorType: 'agent',
        authorName: caller.apiKey.name,
        version: input.version,
        viewport: input.viewport ?? null,
      });
      return toJsonValue({ comment });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const resolveCommentTool = defineTool({
  name: 'resolve_comment',
  title: 'Resolve or reopen a comment',
  description: 'Mark a playground comment resolved (or reopen it with resolved: false).',
  inputSchema: z.object({
    slug: z.string().trim().min(1),
    commentId: z.string().uuid(),
    resolved: z.boolean().default(true),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  async handler(input, { caller }) {
    try {
      const comment = await resolvePlaygroundComment(
        caller.ctx,
        input.slug,
        input.commentId,
        input.resolved,
      );
      return toJsonValue({ comment });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const archivePlaygroundTool = defineTool({
  name: 'archive_playground',
  title: 'Archive a playground or live app',
  description:
    'Archive a static playground or stop proxying a live app. Archived slugs are permanently retired so origin state is never reused.',
  inputSchema: z.object({
    slug: z.string().trim().min(1),
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  async handler(input, { caller }) {
    try {
      const pg = await archivePlayground(caller.ctx, input.slug);
      return toJsonValue({
        id: pg.id,
        slug: pg.slug,
        archivedAt: pg.archivedAt,
      });
    } catch (cause) {
      wrapModelError(cause);
    }
  },
});

const daedalusTaskStore: McpTaskStore<ApiKeyAuth> = {
  async getTask(taskId, caller) {
    const found = await getReviewById(caller.ctx, taskId);
    if (!found) return null;
    const orgSlug = await resolveOrgSlugForCaller(caller);
    return reviewToTaskRecord(found.review, found.playground.slug, orgSlug);
  },

  async getTaskResult(taskId, caller) {
    const found = await getReviewById(caller.ctx, taskId);
    if (!found) return { state: 'not_found' };
    const orgSlug = await resolveOrgSlugForCaller(caller);
    if (found.review.status === 'pending') {
      return {
        state: 'pending',
        task: reviewToTaskRecord(found.review, found.playground.slug, orgSlug),
      };
    }
    const feedback = await getPlaygroundFeedback(
      caller.ctx,
      found.playground.slug,
      found.review.version,
    );
    return {
      state: 'ready',
      result: normalizeToolOutput(
        toJsonValue({
          ...feedback,
          ...urlsFor(orgSlug, found.playground.slug, found.review.version),
        }),
      ),
    };
  },

  async cancelTask(taskId, caller) {
    const found = await getReviewById(caller.ctx, taskId);
    if (!found) return { state: 'not_found' };
    const orgSlug = await resolveOrgSlugForCaller(caller);
    if (found.review.status !== 'pending') {
      return {
        state: 'terminal',
        task: reviewToTaskRecord(found.review, found.playground.slug, orgSlug),
      };
    }
    const cancelled = await cancelReviewById(caller.ctx, taskId);
    if (!cancelled) return { state: 'not_found' };
    if (cancelled.status !== 'cancelled') {
      return {
        state: 'terminal',
        task: reviewToTaskRecord(cancelled, found.playground.slug, orgSlug),
      };
    }
    return {
      state: 'cancelled',
      task: reviewToTaskRecord(cancelled, found.playground.slug, orgSlug),
    };
  },
};

export function createDaedalusMcpServer(): McpServer<ApiKeyAuth> {
  return createMcpServer({
    name: 'daedalus',
    version: '0.1.0',
    instructions:
      'Daedalus Playground & Live-Preview Hub MCP server. Publish single-file HTML playgrounds with publish_playground, register fleet dev servers with register_live_app, open version-bound reviews with request_review, and read human feedback with get_feedback.',
    tools: [
      whoamiTool,
      publishPlaygroundTool,
      registerLiveAppTool,
      listPlaygroundsTool,
      getPlaygroundTool,
      requestReviewTool,
      getFeedbackTool,
      addCommentTool,
      resolveCommentTool,
      archivePlaygroundTool,
    ],
    taskStore: daedalusTaskStore,
  });
}
