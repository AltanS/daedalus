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
import { z } from 'zod';
import { CONFIG } from '#app/config';
import { jsonError, parseJsonBody, requireApiKey } from '#app/lib/api-auth.server';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { getOrganizationById } from '#app/models/organizations.server';
import {
  PlaygroundError,
  getPlaygroundFeedback,
  requestPlaygroundReview,
} from '#app/models/playgrounds.server';

const requestReviewBodySchema = z.object({
  prompt: z.string().max(2000).default(''),
});

export async function loader({ request, params }: Route.LoaderArgs) {
  const auth = await requireApiKey(request);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const url = new URL(request.url);
  const versionParam = url.searchParams.get('version');
  const parsedVersion = versionParam && /^\d+$/.test(versionParam) ? Number(versionParam) : undefined;

  try {
    const feedback = await getPlaygroundFeedback(auth.ctx, slug, parsedVersion);
    const org = await getOrganizationById(auth.ctx.orgId);
    const orgSlug = org?.slug ?? 'default';

    return Response.json({
      ...feedback,
      ...buildPlaygroundUrls({
        appUrl: CONFIG.app.url,
        previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
        orgSlug,
        slug: feedback.playground.slug,
        version: feedback.version,
      }),
    });
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw jsonError(cause.status, cause.message);
    }
    throw cause;
  }
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const body = await parseJsonBody(request, requestReviewBodySchema);
  try {
    const { playground, review } = await requestPlaygroundReview(auth.ctx, slug, body.prompt);
    const org = await getOrganizationById(auth.ctx.orgId);
    const orgSlug = org?.slug ?? 'default';

    return Response.json(
      {
        review,
        ...buildPlaygroundUrls({
          appUrl: CONFIG.app.url,
          previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
          orgSlug,
          slug: playground.slug,
          version: review.version,
        }),
      },
      { status: 201 },
    );
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw jsonError(cause.status, cause.message);
    }
    throw cause;
  }
}
