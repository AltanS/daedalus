/**
 * REST API: GET / POST /api/v1/playgrounds
 *
 * Bearer API-key authenticated. Agents publish static playgrounds or register
 * live fleet web servers here.
 */

import type { Route } from './+types/api.v1.playgrounds';
import { z } from 'zod';
import { CONFIG } from '#app/config';
import { jsonError, parseJsonBody, requireApiKey } from '#app/lib/api-auth.server';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { getOrganizationById } from '#app/models/organizations.server';
import {
  PlaygroundError,
  listPlaygrounds,
  publishStaticPlayground,
  registerLiveApp,
} from '#app/models/playgrounds.server';

const createPlaygroundBodySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('static'),
    slug: z.string().trim().min(3).max(63).optional(),
    title: z.string().trim().min(1).max(200),
    html: z.string().min(1),
    summary: z.string().max(1000).optional(),
    project: z.string().trim().max(100).optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
    changelog: z.string().max(500).optional(),
    sourceMachine: z.string().trim().max(120).optional(),
    sourceAgent: z.string().trim().max(120).optional(),
    sourceSession: z.string().trim().max(120).optional(),
    ttlDays: z.number().int().min(1).max(365).optional(),
  }),
  z.object({
    kind: z.literal('live'),
    slug: z.string().trim().min(3).max(63).optional(),
    title: z.string().trim().min(1).max(200),
    targetUrl: z.string().trim().min(1),
    summary: z.string().max(1000).optional(),
    project: z.string().trim().max(100).optional(),
    tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
    stopHint: z.string().trim().max(300).optional(),
    sourceMachine: z.string().trim().max(120).optional(),
    sourceAgent: z.string().trim().max(120).optional(),
    sourceSession: z.string().trim().max(120).optional(),
    ttlDays: z.number().int().min(1).max(365).optional(),
  }),
]);

export async function loader({ request }: Route.LoaderArgs) {
  const auth = await requireApiKey(request);
  const url = new URL(request.url);
  const kindParam = url.searchParams.get('kind');
  const kind = kindParam === 'static' || kindParam === 'live' ? kindParam : undefined;
  const project = url.searchParams.get('project') || undefined;
  const search = url.searchParams.get('search') || undefined;
  const waitingReview = url.searchParams.get('waitingReview') === 'true' ? true : undefined;
  const keepForever =
    url.searchParams.get('keepForever') === 'true'
      ? true
      : url.searchParams.get('keepForever') === 'false'
        ? false
        : undefined;
  const includeArchived = url.searchParams.get('includeArchived') === 'true';
  const limit = Number(url.searchParams.get('limit') ?? '50');
  const offset = Number(url.searchParams.get('offset') ?? '0');

  const { rows, total } = await listPlaygrounds(auth.ctx, {
    kind,
    project,
    search,
    waitingReview,
    keepForever,
    includeArchived,
    limit: Number.isFinite(limit) ? limit : 50,
    offset: Number.isFinite(offset) ? offset : 0,
  });

  const org = await getOrganizationById(auth.ctx.orgId);
  const orgSlug = org?.slug ?? 'default';

  const data = rows.map((row) => {
    const urls = buildPlaygroundUrls({
      appUrl: CONFIG.app.url,
      previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
      orgSlug,
      slug: row.slug,
    });
    return Object.assign({}, row, urls);
  });

  return Response.json({
    data,
    total,
    limit: Number.isFinite(limit) ? limit : 50,
    offset: Number.isFinite(offset) ? offset : 0,
  });
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    throw jsonError(405, 'method not allowed');
  }

  const auth = await requireApiKey(request);
  const body = await parseJsonBody(request, createPlaygroundBodySchema);
  const org = await getOrganizationById(auth.ctx.orgId);
  const orgSlug = org?.slug ?? 'default';

  try {
    if (body.kind === 'static') {
      const result = await publishStaticPlayground(auth.ctx, {
        ...body,
        createdByKeyId: auth.apiKey.id,
      });
      return Response.json(
        {
          playground: result.playground,
          revision: result.revision,
          deduplicated: result.deduplicated,
          ...buildPlaygroundUrls({
            appUrl: CONFIG.app.url,
            previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
            orgSlug,
            slug: result.playground.slug,
          }),
        },
        { status: 201 },
      );
    }

    const playground = await registerLiveApp(auth.ctx, {
      ...body,
      createdByKeyId: auth.apiKey.id,
    });
    return Response.json(
      {
        playground,
        ...buildPlaygroundUrls({
          appUrl: CONFIG.app.url,
          previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
          orgSlug,
          slug: playground.slug,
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
