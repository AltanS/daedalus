/**
 * REST API: GET / POST /api/v1/playgrounds
 *
 * Bearer API-key authenticated. Agents publish static playgrounds or register
 * live fleet web servers here.
 */

import type { Route } from './+types/api.v1.playgrounds';
import {
  jsonError,
  parseJsonBody,
  requireApiKey,
  resolveApiOrgScope,
} from '#app/lib/api-auth.server';
import { paginatedJson, parsePaginationParams } from '#app/lib/pagination.server';
import { createPlaygroundBodySchema, withPlaygroundJsonErrors } from '#app/lib/playground-schemas';
import { buildConfiguredPlaygroundUrls } from '#app/lib/playground-security.server';
import {
  listPlaygrounds,
  publishStaticPlayground,
  registerLiveApp,
} from '#app/models/playgrounds.server';

export async function loader({ request }: Route.LoaderArgs) {
  const auth = await requireApiKey(request);
  const { orgId, orgSlug } = await resolveApiOrgScope(request, auth);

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
  const archivedOnly = url.searchParams.get('archivedOnly') === 'true' ? true : undefined;
  const pagination = parsePaginationParams(url.searchParams);

  const { rows, total } = await listPlaygrounds(
    { orgId },
    {
      kind,
      project,
      search,
      waitingReview,
      keepForever,
      includeArchived,
      archivedOnly,
      limit: pagination.limit,
      offset: pagination.offset,
    },
  );

  const data = rows.map((row) => {
    const urls = buildConfiguredPlaygroundUrls(orgSlug, row.slug);
    return Object.assign({}, row, urls);
  });

  return paginatedJson({
    data,
    total,
    limit: pagination.limit,
    offset: pagination.offset,
  });
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    throw jsonError(405, 'method not allowed');
  }

  const auth = await requireApiKey(request);
  const { orgId, orgSlug } = await resolveApiOrgScope(request, auth);
  const body = await parseJsonBody(request, createPlaygroundBodySchema);
  const createdByKeyId = auth.isSynthetic ? null : auth.apiKey.id;

  return withPlaygroundJsonErrors(async () => {
    if (body.kind === 'static') {
      const result = await publishStaticPlayground(
        { orgId },
        {
          ...body,
          createdByKeyId,
        },
      );
      return Response.json(
        {
          playground: result.playground,
          revision: result.revision,
          deduplicated: result.deduplicated,
          ...buildConfiguredPlaygroundUrls(orgSlug, result.playground.slug),
        },
        { status: 201 },
      );
    }

    const playground = await registerLiveApp(
      { orgId },
      {
        ...body,
        createdByKeyId,
      },
    );
    return Response.json(
      {
        playground,
        ...buildConfiguredPlaygroundUrls(orgSlug, playground.slug),
      },
      { status: 201 },
    );
  });
}
