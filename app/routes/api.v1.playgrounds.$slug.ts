/**
 * REST API: GET / DELETE /api/v1/playgrounds/:slug
 */

import type { Route } from './+types/api.v1.playgrounds.$slug';
import { jsonError, requireApiKey, resolveApiOrgScope } from '#app/lib/api-auth.server';
import { parsePositiveInt4, withPlaygroundJsonErrors } from '#app/lib/playground-schemas';
import { buildConfiguredPlaygroundUrls } from '#app/lib/playground-security.server';
import {
  archivePlayground,
  getPlaygroundBySlug,
  getRevisionHtml,
  listRevisions,
} from '#app/models/playgrounds.server';

export async function loader({ request, params }: Route.LoaderArgs) {
  const auth = await requireApiKey(request);
  const { orgId, orgSlug } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const pg = await getPlaygroundBySlug({ orgId }, slug);
  if (!pg) throw jsonError(404, `playground not found: ${slug}`);

  const url = new URL(request.url);
  const includeHtml = url.searchParams.get('includeHtml') === 'true';
  const versionParam = url.searchParams.get('version');
  const parsedVersion = parsePositiveInt4(versionParam);
  if (versionParam !== null && versionParam.trim() !== '' && parsedVersion === undefined) {
    throw jsonError(400, 'invalid version query parameter');
  }

  const revisions = pg.kind === 'static' ? await listRevisions({ orgId }, pg.id) : [];
  const htmlRev =
    includeHtml && pg.kind === 'static'
      ? await getRevisionHtml({ orgId }, pg.id, parsedVersion ?? pg.currentVersion)
      : null;

  const urls = buildConfiguredPlaygroundUrls(orgSlug, pg.slug, parsedVersion);

  if (includeHtml) {
    return Response.json({
      playground: pg,
      revisions,
      html: htmlRev?.purgedAt ? null : (htmlRev?.html ?? null),
      viewUrl: urls.viewUrl,
      previewUrl: urls.previewUrl,
      downloadUrl: urls.downloadUrl,
    });
  }
  return Response.json({
    playground: pg,
    revisions,
    viewUrl: urls.viewUrl,
    previewUrl: urls.previewUrl,
    downloadUrl: urls.downloadUrl,
  });
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'DELETE') {
    throw jsonError(405, 'method not allowed');
  }
  const auth = await requireApiKey(request);
  const { orgId } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  return withPlaygroundJsonErrors(async () => {
    const playground = await archivePlayground({ orgId }, slug);
    return Response.json({ playground });
  });
}
