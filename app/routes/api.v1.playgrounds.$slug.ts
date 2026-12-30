/**
 * REST API: GET / DELETE /api/v1/playgrounds/:slug
 */

import type { Route } from './+types/api.v1.playgrounds.$slug';
import { CONFIG } from '#app/config';
import { jsonError, requireApiKey } from '#app/lib/api-auth.server';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { getOrganizationById } from '#app/models/organizations.server';
import {
  PlaygroundError,
  archivePlayground,
  getPlaygroundBySlug,
  getRevisionHtml,
  listRevisions,
} from '#app/models/playgrounds.server';

export async function loader({ request, params }: Route.LoaderArgs) {
  const auth = await requireApiKey(request);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const pg = await getPlaygroundBySlug(auth.ctx, slug);
  if (!pg) throw jsonError(404, `playground not found: ${slug}`);

  const url = new URL(request.url);
  const includeHtml = url.searchParams.get('includeHtml') === 'true';
  const versionParam = url.searchParams.get('version');
  const parsedVersion = versionParam && /^\d+$/.test(versionParam) ? Number(versionParam) : undefined;

  const revisions = pg.kind === 'static' ? await listRevisions(auth.ctx, pg.id) : [];
  const htmlRev =
    includeHtml && pg.kind === 'static'
      ? await getRevisionHtml(auth.ctx, pg.id, parsedVersion ?? pg.currentVersion)
      : null;

  const org = await getOrganizationById(auth.ctx.orgId);
  const orgSlug = org?.slug ?? 'default';

  const urls = buildPlaygroundUrls({
    appUrl: CONFIG.app.url,
    previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
    orgSlug,
    slug: pg.slug,
    version: parsedVersion,
  });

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
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  try {
    const playground = await archivePlayground(auth.ctx, slug);
    return Response.json({ playground });
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw jsonError(cause.status, cause.message);
    }
    throw cause;
  }
}
