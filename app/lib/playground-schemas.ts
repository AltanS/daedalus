/**
 * Shared Zod schemas, bounded integer parser, domain error, and JSON error
 * wrapper for Daedalus playgrounds.
 *
 * Intentionally free of `.server` imports so both server routes and shared
 * client/CLI code can import schemas safely.
 */

import { z } from 'zod';

export const PG_INT4_MAX = 2_147_483_647;

export type PlaygroundErrorStatus = 400 | 404 | 409 | 410 | 413;

export class PlaygroundError extends Error {
  constructor(
    message: string,
    readonly status: PlaygroundErrorStatus = 400,
  ) {
    super(message);
    this.name = 'PlaygroundError';
  }
}

/**
 * Parse a positive PostgreSQL `int4` (`1 <= n <= 2_147_483_647`) from raw text.
 * Returns `undefined` for missing, non-numeric, zero, negative, or overflowing values.
 */
export function parsePositiveInt4(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > PG_INT4_MAX) {
    return undefined;
  }
  return value;
}

/**
 * Execute an async playground operation and translate `PlaygroundError` into a
 * standard `{ error, code }` JSON `Response`.
 */
export async function withPlaygroundJsonErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw new Response(
        JSON.stringify({ error: cause.message, code: String(cause.status) }),
        {
          status: cause.status,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }
    throw cause;
  }
}

export const playgroundKindSchema = z.enum(['static', 'live']);
export const playgroundViewportSchema = z.enum(['full', 'desktop', 'tablet', 'mobile']);
export const playgroundVersionSchema = z.number().int().min(1).max(PG_INT4_MAX);
export const playgroundTagsSchema = z.array(z.string().trim().min(1).max(48)).max(20);

export const publishStaticPlaygroundSchema = z.object({
  slug: z.string().trim().min(3).max(63).optional(),
  title: z.string().trim().min(1).max(200),
  html: z.string().min(1),
  summary: z.string().max(1000).optional(),
  project: z.string().trim().max(100).optional(),
  tags: playgroundTagsSchema.optional(),
  changelog: z.string().max(500).optional(),
  sourceMachine: z.string().trim().max(120).optional(),
  sourceAgent: z.string().trim().max(120).optional(),
  sourceSession: z.string().trim().max(120).optional(),
  ttlDays: z.number().int().min(1).max(365).optional(),
});

export const registerLiveAppSchema = z.object({
  slug: z.string().trim().min(3).max(63).optional(),
  title: z.string().trim().min(1).max(200),
  targetUrl: z.string().trim().min(1),
  summary: z.string().max(1000).optional(),
  project: z.string().trim().max(100).optional(),
  tags: playgroundTagsSchema.optional(),
  stopHint: z.string().trim().max(300).optional(),
  sourceMachine: z.string().trim().max(120).optional(),
  sourceAgent: z.string().trim().max(120).optional(),
  sourceSession: z.string().trim().max(120).optional(),
  ttlDays: z.number().int().min(1).max(365).optional(),
});

export const createPlaygroundBodySchema = z.discriminatedUnion('kind', [
  publishStaticPlaygroundSchema.extend({ kind: z.literal('static') }),
  registerLiveAppSchema.extend({ kind: z.literal('live') }),
]);

export const rawHtmlUploadMetadataSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().max(1000).optional(),
  project: z.string().trim().max(100).optional(),
  changelog: z.string().max(500).optional(),
  sourceMachine: z.string().trim().max(120).optional(),
  sourceAgent: z.string().trim().max(120).optional(),
  sourceSession: z.string().trim().max(120).optional(),
  tags: playgroundTagsSchema.optional(),
  ttlDays: z.number().int().min(1).max(365).optional(),
});

export const requestReviewSchema = z.object({
  prompt: z.string().max(2000).default(''),
});

export const addCommentSchema = z.object({
  body: z.string().trim().min(1).max(10_000),
  version: playgroundVersionSchema.optional(),
  viewport: playgroundViewportSchema.optional(),
});

export const resolveCommentSchema = z.object({
  resolved: z.boolean(),
});

export type PublishStaticPlaygroundBody = z.infer<typeof publishStaticPlaygroundSchema>;
export type RegisterLiveAppBody = z.infer<typeof registerLiveAppSchema>;
export type CreatePlaygroundBody = z.infer<typeof createPlaygroundBodySchema>;
export type RawHtmlUploadMetadata = z.infer<typeof rawHtmlUploadMetadataSchema>;
export type RequestReviewBody = z.infer<typeof requestReviewSchema>;
export type AddCommentBody = z.infer<typeof addCommentSchema>;
export type ResolveCommentBody = z.infer<typeof resolveCommentSchema>;
