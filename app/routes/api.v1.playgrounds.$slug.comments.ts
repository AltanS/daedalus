/**
 * REST API: POST /api/v1/playgrounds/:slug/comments
 *
 * Always stamps `authorType: 'agent'` derived from API-key auth (S3).
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.comments';
import {
  jsonError,
  parseJsonBody,
  requireApiKey,
  resolveApiOrgScope,
} from '#app/lib/api-auth.server';
import { addCommentSchema, withPlaygroundJsonErrors } from '#app/lib/playground-schemas';
import { addPlaygroundComment } from '#app/models/playgrounds.server';

export async function loader(): Promise<Response> {
  throw jsonError(405, 'method not allowed');
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const { orgId } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const body = await parseJsonBody(request, addCommentSchema);

  return withPlaygroundJsonErrors(async () => {
    const comment = await addPlaygroundComment(
      { orgId },
      {
        slug,
        body: body.body,
        authorType: 'agent',
        authorName: auth.apiKey.name,
        version: body.version,
        viewport: body.viewport ?? null,
      },
    );
    return Response.json({ comment }, { status: 201 });
  });
}
