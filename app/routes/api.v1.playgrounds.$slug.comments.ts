/**
 * REST API: POST /api/v1/playgrounds/:slug/comments
 *
 * Always stamps `authorType: 'agent'` derived from API-key auth (S3).
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.comments';
import { z } from 'zod';
import { jsonError, parseJsonBody, requireApiKey } from '#app/lib/api-auth.server';
import { PlaygroundError, addPlaygroundComment } from '#app/models/playgrounds.server';

const addCommentSchema = z.object({
  body: z.string().trim().min(1).max(10_000),
  version: z.number().int().positive().optional(),
  viewport: z.enum(['full', 'desktop', 'tablet', 'mobile']).optional(),
});

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const body = await parseJsonBody(request, addCommentSchema);
  try {
    const comment = await addPlaygroundComment(auth.ctx, {
      slug,
      body: body.body,
      authorType: 'agent',
      authorName: auth.apiKey.name,
      version: body.version,
      viewport: body.viewport ?? null,
    });
    return Response.json({ comment }, { status: 201 });
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw jsonError(cause.status, cause.message);
    }
    throw cause;
  }
}
