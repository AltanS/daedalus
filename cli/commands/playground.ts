/**
 * CLI commands for Daedalus playgrounds (`bun run cli playground ...`).
 */

import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { Command } from 'commander';
import { z } from 'zod';
import type { JsonObject } from '#app/lib/json';
import {
  formatDate,
  output,
  outputJson,
  printField,
  printSection,
  printSuccess,
} from '../lib/output';
import { CliApiError, transport } from '../lib/transport';
import { playgroundColumns } from '../lib/formatters/playground';
import {
  playgroundArchiveSchema,
  playgroundCommentRowSchema,
  playgroundFeedbackSchema,
  playgroundListSchema,
  playgroundPublishSchema,
  playgroundReviewRowSchema,
  playgroundRevisionMetaSchema,
  playgroundRowSchema,
} from '../lib/schemas';
import type { OutputFormat } from '../lib/types';

const playgroundDetailSchema = z.object({
  playground: playgroundRowSchema,
  revisions: z.array(playgroundRevisionMetaSchema),
  html: z.string().nullable().optional(),
  viewUrl: z.string(),
  previewUrl: z.string(),
  downloadUrl: z.string(),
});

const playgroundReviewRequestSchema = z.object({
  review: playgroundReviewRowSchema,
  viewUrl: z.string(),
  previewUrl: z.string(),
  downloadUrl: z.string(),
});

const playgroundCommentResponseSchema = z.object({
  comment: playgroundCommentRowSchema,
});

const viewportSchema = z.enum(['full', 'desktop', 'tablet', 'mobile']);

function parsePositiveIntFlag(raw: string, flagName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliApiError(`${flagName} must be a positive integer`, 0);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CliApiError(`${flagName} must be a positive integer`, 0);
  }
  return value;
}

function parseNonNegativeIntFlag(raw: string, flagName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliApiError(`${flagName} must be a non-negative integer`, 0);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new CliApiError(`${flagName} must be a non-negative integer`, 0);
  }
  return value;
}

function parseTagsFlag(raw: string): string[] {
  return raw
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

export function registerPlaygroundCommands(program: Command): void {
  const cmd = program.command('playground').description('Manage playgrounds and live web servers');

  cmd
    .command('list')
    .description('List playgrounds and live apps')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('--kind <kind>', 'Filter by kind (static|live)')
    .option('--project <name>', 'Filter by project')
    .option('--search <query>', 'Search title, slug, summary')
    .option('--waiting-review', 'Only show playgrounds waiting for review')
    .option('--keep-forever', 'Only show playgrounds marked keep-forever')
    .option('--archived', 'Include archived playgrounds')
    .option('-f, --format <format>', 'Output format: table, json, ids', 'table')
    .option('-l, --limit <n>', 'Limit results', '25')
    .option('--offset <n>', 'Offset for pagination', '0')
    .action(
      async (opts: {
        org: string;
        kind?: string;
        project?: string;
        search?: string;
        waitingReview?: boolean;
        keepForever?: boolean;
        archived?: boolean;
        format: OutputFormat;
        limit: string;
        offset: string;
      }) => {
        const limit = parsePositiveIntFlag(opts.limit, '--limit');
        const offset = parseNonNegativeIntFlag(opts.offset, '--offset');
        const result = await transport.get('/api/v1/playgrounds', playgroundListSchema, {
          org: opts.org,
          kind: opts.kind,
          project: opts.project,
          search: opts.search,
          waitingReview: opts.waitingReview ? 'true' : undefined,
          keepForever: opts.keepForever ? 'true' : undefined,
          includeArchived: opts.archived ? 'true' : undefined,
          limit,
          offset,
        });
        output(opts.format, result.data, playgroundColumns, {
          total: result.total,
          limit: result.limit,
          offset: result.offset,
        });
      },
    );

  cmd
    .command('get <slug>')
    .description('Get playground details and revision history')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('--version <n>', 'Inspect a specific revision version')
    .option('--include-html', 'Include raw HTML source for static playgrounds')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (
        slug: string,
        opts: {
          org: string;
          version?: string;
          includeHtml?: boolean;
          format: OutputFormat;
        },
      ) => {
        const version = opts.version ? parsePositiveIntFlag(opts.version, '--version') : undefined;
        const res = await transport.get(
          `/api/v1/playgrounds/${encodeURIComponent(slug)}`,
          playgroundDetailSchema,
          {
            org: opts.org,
            version,
            includeHtml: opts.includeHtml ? 'true' : undefined,
          },
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSection(`Playground: ${res.playground.slug}`);
        printField('Title', res.playground.title);
        printField('Kind', res.playground.kind);
        printField('Project', res.playground.project);
        printField('Tags', res.playground.tags.length > 0 ? res.playground.tags.join(', ') : null);
        printField('Summary', res.playground.summary || null);
        printField('Current Version', `v${res.playground.currentVersion}`);
        printField('Keep Forever', res.playground.keepForever);
        if (res.playground.kind === 'live') {
          printField('Target URL', res.playground.targetUrl);
          printField('Health', res.playground.healthStatus);
          printField('Stop Hint', res.playground.stopHint);
        }
        printField('Expires At', formatDate(res.playground.expiresAt));
        if (res.playground.archivedAt) {
          printField('Archived At', formatDate(res.playground.archivedAt));
        }
        printField('Review URL', res.viewUrl);
        printField('Preview URL', res.previewUrl);
        printField('Download URL', res.downloadUrl);

        if (res.revisions.length > 0) {
          printSection(`Revisions (${res.revisions.length})`);
          for (const rev of res.revisions) {
            const note = rev.changelog ? `  ${rev.changelog}` : '';
            const purged = rev.purgedAt ? '  [purged]' : '';
            console.log(`  v${rev.version}  ${rev.sizeBytes}B  ${formatDate(rev.createdAt)}${note}${purged}`);
          }
        }
        if (opts.includeHtml && res.html !== undefined) {
          printSection('HTML');
          console.log(res.html ?? '(purged)');
        }
      },
    );

  cmd
    .command('publish <file>')
    .description('Publish a single-file HTML playground')
    .requiredOption('--title <title>', 'Playground title')
    .option('--slug <slug>', 'Optional DNS-safe slug (updates existing slug if already yours)')
    .option('--project <name>', 'Project grouping name')
    .option('--summary <text>', 'Short summary')
    .option('--tags <tags>', 'Comma-separated tags')
    .option('--changelog <text>', 'Revision changelog note')
    .option('--ttl-days <n>', 'Retention TTL in days (1-365)')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (
        file: string,
        opts: {
          title: string;
          slug?: string;
          project?: string;
          summary?: string;
          tags?: string;
          changelog?: string;
          ttlDays?: string;
          org: string;
          format: OutputFormat;
        },
      ) => {
        const html = readFileSync(file, 'utf8');
        const body: JsonObject = {
          kind: 'static',
          title: opts.title,
          html,
          sourceMachine: hostname(),
          sourceAgent: 'cli',
        };
        if (opts.slug) body.slug = opts.slug;
        if (opts.project) body.project = opts.project;
        if (opts.summary) body.summary = opts.summary;
        if (opts.tags) {
          const tags = parseTagsFlag(opts.tags);
          if (tags.length > 0) body.tags = tags;
        }
        if (opts.changelog) body.changelog = opts.changelog;
        if (opts.ttlDays) body.ttlDays = parsePositiveIntFlag(opts.ttlDays, '--ttl-days');

        const res = await transport.post(
          `/api/v1/playgrounds?org=${encodeURIComponent(opts.org)}`,
          playgroundPublishSchema,
          body,
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSuccess(
          `Published ${res.playground.slug} (v${res.playground.currentVersion})${res.deduplicated ? ' [unchanged]' : ''}`,
        );
        printField('Review URL', res.viewUrl);
        printField('Preview URL', res.previewUrl);
      },
    );

  cmd
    .command('register-live')
    .description('Register a live fleet web server behind a Daedalus subdomain')
    .requiredOption('--title <title>', 'Live app title')
    .requiredOption('--target <url>', 'Literal IP target URL (e.g. http://100.64.0.5:5173)')
    .option('--slug <slug>', 'Optional DNS-safe slug')
    .option('--project <name>', 'Project grouping name')
    .option('--summary <text>', 'Short summary')
    .option('--tags <tags>', 'Comma-separated tags')
    .option('--stop-hint <cmd>', 'Hint for stopping the server on its host')
    .option('--ttl-days <n>', 'Retention TTL in days (1-365)')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (opts: {
        title: string;
        target: string;
        slug?: string;
        project?: string;
        summary?: string;
        tags?: string;
        stopHint?: string;
        ttlDays?: string;
        org: string;
        format: OutputFormat;
      }) => {
        const body: JsonObject = {
          kind: 'live',
          title: opts.title,
          targetUrl: opts.target,
          sourceMachine: hostname(),
          sourceAgent: 'cli',
        };
        if (opts.slug) body.slug = opts.slug;
        if (opts.project) body.project = opts.project;
        if (opts.summary) body.summary = opts.summary;
        if (opts.tags) {
          const tags = parseTagsFlag(opts.tags);
          if (tags.length > 0) body.tags = tags;
        }
        if (opts.stopHint) body.stopHint = opts.stopHint;
        if (opts.ttlDays) body.ttlDays = parsePositiveIntFlag(opts.ttlDays, '--ttl-days');

        const res = await transport.post(
          `/api/v1/playgrounds?org=${encodeURIComponent(opts.org)}`,
          playgroundPublishSchema,
          body,
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSuccess(
          `Registered live app ${res.playground.slug} (${res.playground.healthStatus})`,
        );
        printField('Review URL', res.viewUrl);
        printField('Live URL', res.previewUrl);
      },
    );

  cmd
    .command('request-review <slug>')
    .description('Request human review on the current playground version')
    .option('--prompt <text>', 'Optional review prompt or focus notes', '')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (
        slug: string,
        opts: { prompt: string; org: string; format: OutputFormat },
      ) => {
        const res = await transport.post(
          `/api/v1/playgrounds/${encodeURIComponent(slug)}/feedback?org=${encodeURIComponent(opts.org)}`,
          playgroundReviewRequestSchema,
          { prompt: opts.prompt },
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSuccess(`Requested review for ${slug} (v${res.review.version})`);
        printField('Review ID', res.review.id);
        printField('Status', res.review.status);
        printField('Review URL', res.viewUrl);
      },
    );

  cmd
    .command('feedback <slug>')
    .description('Show review decision and comments for a playground')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('--version <n>', 'Inspect feedback for a specific version')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (
        slug: string,
        opts: { org: string; version?: string; format: OutputFormat },
      ) => {
        const version = opts.version ? parsePositiveIntFlag(opts.version, '--version') : undefined;
        const res = await transport.get(
          `/api/v1/playgrounds/${encodeURIComponent(slug)}/feedback`,
          playgroundFeedbackSchema,
          { org: opts.org, version },
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSection(`Feedback: ${res.playground.slug} (v${res.version})`);
        printField('Review Status', res.reviewStatus);
        if (res.review?.decisionNote) {
          printField('Decision Note', res.review.decisionNote);
        }
        printField('Comments', String(res.comments.length));
        for (const comment of res.comments) {
          const tag = comment.resolved ? '[resolved]' : '[open]';
          const vp = comment.viewport ? ` (${comment.viewport})` : '';
          console.log(
            `  ${tag} ${comment.id} ${comment.authorName} [${comment.authorType}]${vp}: ${comment.body}`,
          );
        }
      },
    );

  cmd
    .command('comment <slug>')
    .description('Post an agent comment on a playground')
    .requiredOption('--body <text>', 'Comment body text')
    .option('--version <n>', 'Target revision version (defaults to current)')
    .option('--viewport <viewport>', 'Viewport context (full|desktop|tablet|mobile)')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (
        slug: string,
        opts: {
          body: string;
          version?: string;
          viewport?: string;
          org: string;
          format: OutputFormat;
        },
      ) => {
        const payload: JsonObject = { body: opts.body };
        if (opts.version) {
          payload.version = parsePositiveIntFlag(opts.version, '--version');
        }
        if (opts.viewport) {
          const parsedViewport = viewportSchema.safeParse(opts.viewport);
          if (!parsedViewport.success) {
            throw new CliApiError(
              `Invalid --viewport "${opts.viewport}": expected full, desktop, tablet, or mobile`,
              0,
            );
          }
          payload.viewport = parsedViewport.data;
        }

        const res = await transport.post(
          `/api/v1/playgrounds/${encodeURIComponent(slug)}/comments?org=${encodeURIComponent(opts.org)}`,
          playgroundCommentResponseSchema,
          payload,
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSuccess(`Added comment ${res.comment.id} on ${slug} (v${res.comment.version})`);
      },
    );

  cmd
    .command('resolve-comment <slug> <commentId>')
    .description('Resolve or reopen a playground comment')
    .option('--reopen', 'Reopen the comment instead of resolving it')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (
        slug: string,
        commentId: string,
        opts: { reopen?: boolean; org: string; format: OutputFormat },
      ) => {
        const res = await transport.patch(
          `/api/v1/playgrounds/${encodeURIComponent(slug)}/comments/${encodeURIComponent(commentId)}?org=${encodeURIComponent(opts.org)}`,
          playgroundCommentResponseSchema,
          { resolved: !opts.reopen },
        );
        if (opts.format === 'json') {
          outputJson(res);
          return;
        }
        printSuccess(
          `${res.comment.resolved ? 'Resolved' : 'Reopened'} comment ${res.comment.id} on ${slug}`,
        );
      },
    );

  cmd
    .command('archive <slug>')
    .description('Archive a playground or live app')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .action(async (slug: string, opts: { org: string }) => {
      const res = await transport.delete(
        `/api/v1/playgrounds/${encodeURIComponent(slug)}`,
        playgroundArchiveSchema,
        { org: opts.org },
      );
      printSuccess(`Archived ${res.playground.slug}`);
    });
}
