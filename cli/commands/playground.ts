/**
 * CLI commands for Daedalus playgrounds (`bun run cli playground ...`).
 */

import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { Command } from 'commander';
import type { JsonObject } from '#app/lib/json';
import { output, outputJson, printField, printSection, printSuccess } from '../lib/output';
import { transport } from '../lib/transport';
import { playgroundColumns } from '../lib/formatters/playground';
import {
  playgroundArchiveSchema,
  playgroundFeedbackSchema,
  playgroundListSchema,
  playgroundPublishSchema,
} from '../lib/schemas';
import type { OutputFormat } from '../lib/types';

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
    .option('--archived', 'Include archived playgrounds')
    .option('-f, --format <format>', 'Output format: table, json, ids', 'table')
    .option('-l, --limit <n>', 'Limit results', '25')
    .action(
      async (opts: {
        org: string;
        kind?: string;
        project?: string;
        search?: string;
        waitingReview?: boolean;
        archived?: boolean;
        format: OutputFormat;
        limit: string;
      }) => {
        const result = await transport.get('/api/v1/playgrounds', playgroundListSchema, {
          org: opts.org,
          kind: opts.kind,
          project: opts.project,
          search: opts.search,
          waitingReview: opts.waitingReview ? 'true' : undefined,
          includeArchived: opts.archived ? 'true' : undefined,
          limit: opts.limit,
        });
        output(opts.format, result.data, playgroundColumns, {
          total: result.total,
          limit: result.limit,
          offset: result.offset,
        });
      },
    );

  cmd
    .command('publish <file>')
    .description('Publish a single-file HTML playground')
    .requiredOption('--title <title>', 'Playground title')
    .option('--slug <slug>', 'Optional DNS-safe slug (updates existing slug if already yours)')
    .option('--project <name>', 'Project grouping name')
    .option('--summary <text>', 'Short summary')
    .option('--changelog <text>', 'Revision changelog note')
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
          changelog?: string;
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
        if (opts.changelog) body.changelog = opts.changelog;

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
    .option('--stop-hint <cmd>', 'Hint for stopping the server on its host')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(
      async (opts: {
        title: string;
        target: string;
        slug?: string;
        project?: string;
        stopHint?: string;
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
        if (opts.stopHint) body.stopHint = opts.stopHint;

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
    .command('feedback <slug>')
    .description('Show review decision and comments for a playground')
    .option('--org <slug>', 'Organization slug (local DirectTransport only)', 'default')
    .option('-f, --format <format>', 'Output format: table, json', 'table')
    .action(async (slug: string, opts: { org: string; format: OutputFormat }) => {
      const res = await transport.get(
        `/api/v1/playgrounds/${encodeURIComponent(slug)}/feedback`,
        playgroundFeedbackSchema,
        { org: opts.org },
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
        console.log(`  ${tag} ${comment.authorName} [${comment.authorType}]${vp}: ${comment.body}`);
      }
    });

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
