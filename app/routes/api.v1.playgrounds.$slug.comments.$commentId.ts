/**
 * REST API: PATCH /api/v1/playgrounds/:slug/comments/:commentId
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.comments.$commentId';
import {
  jsonError,
  parseJsonBody,
  requireApiKey,
  resolveApiOrgScope,
} from '#app/lib/api-auth.server';
import { resolveCommentSchema, withPlaygroundJsonErrors } from '#app/lib/playground-schemas';
import { resolvePlaygroundComment } from '#app/models/playgrounds.server';

export async function loader(): Promise<Response> {
  throw jsonError(405, 'method not allowed');
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'PATCH') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const { orgId } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  const commentId = params['commentId'];
  if (!slug || !commentId) throw jsonError(400, 'missing slug or commentId');

  const body = await parseJsonBody(request, resolveCommentSchema);

  return withPlaygroundJsonErrors(async () => {
    const comment = await resolvePlaygroundComment({ orgId }, slug, commentId, body.resolved);
    return Response.json({ comment });
  });
}
