/**
 * Safe HTML attachment download from the hub origin.
 *
 * Sends `Content-Disposition: attachment`, `Content-Security-Policy: sandbox`,
 * and `X-Content-Type-Options: nosniff` so downloaded HTML can never execute
 * on the hub origin (S7).
 */

import type { Route } from './+types/$slug.download';
import { getTenant } from '#app/middleware/tenant';
import { getPlaygroundBySlug, getRevisionHtml } from '#app/models/playgrounds.server';

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenant = getTenant(context);
  const slug = params['slug'];
  if (!slug) {
    throw new Response('Missing slug', { status: 400 });
  }

  const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
  if (!pg || pg.kind !== 'static') {
    throw new Response('Static playground not found', { status: 404 });
  }

  const url = new URL(request.url);
  const versionParam = url.searchParams.get('v');
  const version =
    versionParam && /^\d+$/.test(versionParam) ? Number(versionParam) : pg.currentVersion;

  const rev = await getRevisionHtml({ orgId: tenant.orgId }, pg.id, version);
  if (!rev || rev.purgedAt !== null) {
    throw new Response('Revision not found or purged', { status: 404 });
  }

  const safeFilename = `${pg.slug}-v${rev.version}.html`;
  return new Response(rev.html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeFilename}"`,
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
