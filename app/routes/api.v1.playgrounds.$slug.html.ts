/**
 * REST API: POST /api/v1/playgrounds/:slug/html
 *
 * Raw `text/html` upload endpoint so scripts or `curl --data-binary @file.html`
 * can publish large single-file playgrounds without JSON-encoding HTML into an
 * LLM tool call (Fable T5).
 *
 * Metadata can be passed via query params (`?title=...&project=...&changelog=...`).
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.html';
import { CONFIG } from '#app/config';
import { jsonError, requireApiKey } from '#app/lib/api-auth.server';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { getOrganizationById } from '#app/models/organizations.server';
import { PlaygroundError, publishStaticPlayground } from '#app/models/playgrounds.server';

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST' && request.method !== 'PUT') {
    throw jsonError(405, 'method not allowed');
  }

  const auth = await requireApiKey(request);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
    const declared = Number(contentLengthHeader);
    if (declared > CONFIG.daedalus.maxHtmlBytes) {
      throw jsonError(
        413,
        `HTML payload exceeds limit (${CONFIG.daedalus.maxHtmlBytes} bytes).`,
      );
    }
  }

  const html = await request.text();
  if (Buffer.byteLength(html, 'utf8') > CONFIG.daedalus.maxHtmlBytes) {
    throw jsonError(413, `HTML payload exceeds limit (${CONFIG.daedalus.maxHtmlBytes} bytes).`);
  }

  const url = new URL(request.url);
  const title = url.searchParams.get('title')?.trim() || slug;
  const summary = url.searchParams.get('summary') ?? undefined;
  const project = url.searchParams.get('project') || undefined;
  const changelog = url.searchParams.get('changelog') || undefined;
  const sourceMachine = url.searchParams.get('sourceMachine') || undefined;
  const sourceAgent = url.searchParams.get('sourceAgent') || undefined;
  const tagsParam = url.searchParams.get('tags');
  const tags = tagsParam ? tagsParam.split(',').map((t) => t.trim()).filter(Boolean) : undefined;
  const ttlParam = url.searchParams.get('ttlDays');
  const ttlDays = ttlParam && /^\d+$/.test(ttlParam) ? Number(ttlParam) : undefined;

  try {
    const result = await publishStaticPlayground(auth.ctx, {
      slug,
      title,
      html,
      summary,
      project,
      tags,
      changelog,
      sourceMachine,
      sourceAgent,
      ttlDays,
      createdByKeyId: auth.apiKey.id,
    });
    const org = await getOrganizationById(auth.ctx.orgId);
    const orgSlug = org?.slug ?? 'default';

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
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      throw jsonError(cause.status, cause.message);
    }
    throw cause;
  }
}
