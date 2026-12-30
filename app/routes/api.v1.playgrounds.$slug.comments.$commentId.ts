/**
 * REST API: PATCH /api/v1/playgrounds/:slug/comments/:commentId
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.comments.$commentId';
import { z } from 'zod';
import { jsonError, parseJsonBody, requireApiKey } from '#app/lib/api-auth.server';
import { PlaygroundError, resolvePlaygroundComment } from '#app/models/playgrounds.server';

const resolveSchema = z.object({
  resolved: z.boolean(),
});

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'PATCH') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const slug = params['slug'];
  const commentId = params['commentId'];
  if (!slug || !commentId) throw jsonError(400, 'missing slug or commentId');

  const body = await parseJsonBody(request, resolveSchema);
  try {
    const comment = await resolvePlaygroundComment(auth.ctx, slug, commentId, body.resolved);
    return Response.json({ comment });
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw jsonError(cause.status, cause.message);
    }
    throw cause;
  }
}
