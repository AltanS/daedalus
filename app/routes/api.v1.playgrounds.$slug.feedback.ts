/**
 * REST API: GET / POST /api/v1/playgrounds/:slug/feedback
 *
 * - GET: read latest version-bound review verdict and comments
 * - POST: open a review request (`request_review`)
 *
 * Decisions (`approved` / `changes_requested`) are NEVER accepted here — only
 * authenticated browser sessions can decide reviews (S3).
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.feedback';
import {
  jsonError,
  parseJsonBody,
  requireApiKey,
  resolveApiOrgScope,
} from '#app/lib/api-auth.server';
import {
  parsePositiveInt4,
  requestReviewSchema,
  withPlaygroundJsonErrors,
} from '#app/lib/playground-schemas';
import { buildConfiguredPlaygroundUrls } from '#app/lib/playground-security.server';
import { getPlaygroundFeedback, requestPlaygroundReview } from '#app/models/playgrounds.server';

export async function loader({ request, params }: Route.LoaderArgs) {
  const auth = await requireApiKey(request);
  const { orgId, orgSlug } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const url = new URL(request.url);
  const versionParam = url.searchParams.get('version');
  const parsedVersion = parsePositiveInt4(versionParam);
  if (versionParam !== null && versionParam.trim() !== '' && parsedVersion === undefined) {
    throw jsonError(400, 'invalid version query parameter');
  }

  return withPlaygroundJsonErrors(async () => {
    const feedback = await getPlaygroundFeedback({ orgId }, slug, parsedVersion);

    return Response.json({
      ...feedback,
      ...buildConfiguredPlaygroundUrls(orgSlug, feedback.playground.slug, feedback.version),
    });
  });
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const { orgId, orgSlug } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const body = await parseJsonBody(request, requestReviewSchema);

  return withPlaygroundJsonErrors(async () => {
    const { playground, review } = await requestPlaygroundReview({ orgId }, slug, body.prompt);

    return Response.json(
      {
        review,
        ...buildConfiguredPlaygroundUrls(orgSlug, playground.slug, review.version),
      },
      { status: 201 },
    );
  });
}
