/**
 * REST API: POST / PUT /api/v1/playgrounds/:slug/html
 *
 * Raw `text/html` upload endpoint so scripts or `curl --data-binary @file.html`
 * can publish large single-file playgrounds without JSON-encoding HTML into an
 * LLM tool call (Fable T5).
 *
 * Metadata can be passed via query params (`?title=...&project=...&changelog=...`).
 * Omitting `?title` preserves the existing title on updates (or falls back to
 * the slug on initial creation).
 */

import type { Route } from './+types/api.v1.playgrounds.$slug.html';
import { z } from 'zod';
import { CONFIG } from '#app/config';
import { jsonError, requireApiKey, resolveApiOrgScope } from '#app/lib/api-auth.server';
import {
  parsePositiveInt4,
  rawHtmlUploadMetadataSchema,
  withPlaygroundJsonErrors,
} from '#app/lib/playground-schemas';
import { buildConfiguredPlaygroundUrls } from '#app/lib/playground-security.server';
import { publishStaticPlayground } from '#app/models/playgrounds.server';

async function readTextWithByteLimit(request: Request, maxBytes: number): Promise<string> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
    const declared = Number(contentLengthHeader.trim());
    if (declared > maxBytes) {
      throw jsonError(413, `HTML payload exceeds limit (${maxBytes} bytes).`);
    }
  }

  if (!request.body) {
    return '';
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    let chunk = await reader.read();
    while (!chunk.done) {
      if (chunk.value) {
        totalBytes += chunk.value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw jsonError(413, `HTML payload exceeds limit (${maxBytes} bytes).`);
        }
        chunks.push(chunk.value);
      }
      chunk = await reader.read();
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes).toString('utf8');
}

export async function loader(): Promise<Response> {
  throw jsonError(405, 'method not allowed');
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST' && request.method !== 'PUT') {
    throw jsonError(405, 'method not allowed');
  }

  const auth = await requireApiKey(request);
  const { orgId, orgSlug } = await resolveApiOrgScope(request, auth);
  const slug = params['slug'];
  if (!slug) throw jsonError(400, 'missing slug');

  const url = new URL(request.url);
  const rawTitle = url.searchParams.get('title')?.trim();
  const rawTags = url.searchParams.get('tags');
  const rawTtl = url.searchParams.get('ttlDays');
  const parsedTtl =
    rawTtl !== null && rawTtl.trim() !== '' ? parsePositiveInt4(rawTtl) : undefined;
  if (rawTtl !== null && rawTtl.trim() !== '' && parsedTtl === undefined) {
    throw jsonError(400, 'invalid ttlDays query parameter');
  }

  const metadataResult = rawHtmlUploadMetadataSchema.safeParse({
    title: rawTitle && rawTitle.length > 0 ? rawTitle : undefined,
    summary: url.searchParams.get('summary') ?? undefined,
    project: url.searchParams.get('project') || undefined,
    changelog: url.searchParams.get('changelog') || undefined,
    sourceMachine: url.searchParams.get('sourceMachine') || undefined,
    sourceAgent: url.searchParams.get('sourceAgent') || undefined,
    sourceSession: url.searchParams.get('sourceSession') || undefined,
    tags: rawTags
      ? rawTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : undefined,
    ttlDays: parsedTtl,
  });

  if (!metadataResult.success) {
    throw jsonError(400, z.prettifyError(metadataResult.error));
  }

  const html = await readTextWithByteLimit(request, CONFIG.daedalus.maxHtmlBytes);
  const meta = metadataResult.data;

  return withPlaygroundJsonErrors(async () => {
    const result = await publishStaticPlayground(
      { orgId },
      {
        slug,
        title: meta.title,
        html,
        summary: meta.summary,
        project: meta.project,
        tags: meta.tags,
        changelog: meta.changelog,
        sourceMachine: meta.sourceMachine,
        sourceAgent: meta.sourceAgent,
        sourceSession: meta.sourceSession,
        ttlDays: meta.ttlDays,
        createdByKeyId: auth.isSynthetic ? null : auth.apiKey.id,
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
  });
}
