/**
 * Daedalus Playgrounds Library (`/org/:orgSlug/playgrounds`).
 *
 * All agent-supplied fields render strictly as React text nodes (no HTML injection, S7).
 */

import type { Route } from './+types/index';
import { Form, Link, useSearchParams } from 'react-router';
import {
  Bookmark,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCode2,
  Globe,
  MessageSquare,
  Search,
  Server,
  AlertCircle,
} from 'lucide-react';
import { CONFIG } from '#app/config';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { getTenant } from '#app/middleware/tenant';
import {
  archivePlayground,
  listPlaygrounds,
  listProjects,
  setPlaygroundKeepForever,
} from '#app/models/playgrounds.server';
import { RouteErrorBoundary } from '#app/components/route-error-boundary';
import { Badge } from '#app/components/ui/badge';
import { Button } from '#app/components/ui/button';
import { Input } from '#app/components/ui/input';

export { RouteErrorBoundary as ErrorBoundary };

export const handle = {
  title: 'Playgrounds',
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenant = getTenant(context);
  const orgSlug = params['orgSlug'] ?? 'default';
  const url = new URL(request.url);

  const tab = url.searchParams.get('tab') || 'all';
  const project = url.searchParams.get('project') || undefined;
  const search = url.searchParams.get('q') || undefined;

  const filter = {
    kind: tab === 'static' ? ('static' as const) : tab === 'live' ? ('live' as const) : undefined,
    waitingReview: tab === 'review' ? true : undefined,
    keepForever: tab === 'kept' ? true : undefined,
    includeArchived: tab === 'archived',
    project,
    search,
    limit: 100,
  };

  const [{ rows, total }, projects] = await Promise.all([
    listPlaygrounds({ orgId: tenant.orgId }, filter),
    listProjects({ orgId: tenant.orgId }),
  ]);

  const filteredRows =
    tab === 'archived' ? rows.filter((row) => row.archivedAt !== null) : rows;

  return {
    orgSlug,
    tab,
    project: project ?? '',
    search: search ?? '',
    projects,
    total,
    playgrounds: filteredRows.map((row) => {
      const urls = buildPlaygroundUrls({
        appUrl: CONFIG.app.url,
        previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
        orgSlug,
        slug: row.slug,
      });
      return {
        id: row.id,
        slug: row.slug,
        title: row.title,
        summary: row.summary,
        kind: row.kind,
        project: row.project,
        tags: row.tags,
        sourceMachine: row.sourceMachine,
        healthStatus: row.healthStatus,
        currentVersion: row.currentVersion,
        keepForever: row.keepForever,
        archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
        updatedAt: row.updatedAt.toISOString(),
        reviewStatus: row.latestReview?.status ?? 'none',
        openCommentCount: row.openCommentCount,
        viewUrl: urls.viewUrl,
        previewUrl: urls.previewUrl,
        downloadUrl: urls.downloadUrl,
      };
    }),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const tenant = getTenant(context);
  const formData = await request.formData();
  const intent = String(formData.get('intent') ?? '');
  const slug = String(formData.get('slug') ?? '');
  if (!slug) return { ok: false };

  if (intent === 'toggle-keep') {
    const nextValue = formData.get('keepForever') === 'true';
    await setPlaygroundKeepForever({ orgId: tenant.orgId }, slug, nextValue);
    return { ok: true };
  }

  if (intent === 'archive') {
    await archivePlayground({ orgId: tenant.orgId }, slug);
    return { ok: true };
  }

  return { ok: false };
}

function formatRelative(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function ReviewStatusBadge({ status }: { status: string }) {
  if (status === 'pending') {
    return (
      <Badge variant="outline" className="gap-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
        <Clock className="h-3 w-3" />
        Waiting review
      </Badge>
    );
  }
  if (status === 'approved') {
    return (
      <Badge variant="outline" className="gap-1 border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 className="h-3 w-3" />
        Approved
      </Badge>
    );
  }
  if (status === 'changes_requested') {
    return (
      <Badge variant="outline" className="gap-1 border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300">
        <AlertCircle className="h-3 w-3" />
        Changes requested
      </Badge>
    );
  }
  return null;
}

const TABS = [
  { id: 'all', label: 'All' },
  { id: 'review', label: 'Waiting Review' },
  { id: 'static', label: 'Static HTML' },
  { id: 'live', label: 'Live Servers' },
  { id: 'kept', label: 'Kept' },
  { id: 'archived', label: 'Archived' },
] as const;

export default function PlaygroundsLibrary({ loaderData }: Route.ComponentProps) {
  const { orgSlug, tab, project, search, projects, playgrounds } = loaderData;
  const [, setSearchParams] = useSearchParams();

  const updateFilter = (next: { tab?: string; project?: string; q?: string }) => {
    const params = new URLSearchParams();
    const t = next.tab ?? tab;
    const p = next.project ?? project;
    const q = next.q ?? search;
    if (t && t !== 'all') params.set('tab', t);
    if (p) params.set('project', p);
    if (q) params.set('q', q);
    setSearchParams(params);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            Playgrounds
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Single-file HTML artifacts and live web servers published by your fleet agents.
          </p>
        </div>
        <div className="text-xs text-zinc-500 dark:text-zinc-400">
          {playgrounds.length} shown
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap gap-1.5">
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => updateFilter({ tab: item.id })}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <Form method="get" className="flex flex-col gap-2 sm:flex-row">
          {tab !== 'all' && <input type="hidden" name="tab" value={tab} />}
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-400" />
            <Input
              name="q"
              defaultValue={search}
              placeholder="Search title, slug, or summary..."
              className="pl-9"
            />
          </div>
          {projects.length > 0 && (
            <select
              name="project"
              defaultValue={project}
              onChange={(e) => updateFilter({ project: e.target.value })}
              className="h-9 rounded-md border border-zinc-200 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            >
              <option value="">All projects</option>
              {projects.map((proj) => (
                <option key={proj} value={proj}>
                  {proj}
                </option>
              ))}
            </select>
          )}
          <Button type="submit" variant="secondary" size="sm" className="h-9">
            Filter
          </Button>
        </Form>
      </div>

      {/* Cards Grid */}
      {playgrounds.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-10 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <FileCode2 className="mx-auto h-10 w-10 text-zinc-400" />
          <h2 className="mt-3 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No playgrounds match this view
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Publish one from any agent via MCP (<code className="font-mono">publish_playground</code>)
            or CLI (<code className="font-mono">bun run cli playground publish</code>).
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {playgrounds.map((pg) => (
            <div
              key={pg.id}
              className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-5 shadow-sm transition-shadow hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      to={`/org/${orgSlug}/playgrounds/${pg.slug}`}
                      className="block truncate text-base font-semibold text-zinc-900 hover:underline dark:text-zinc-100"
                    >
                      {pg.title}
                    </Link>
                    <p className="truncate font-mono text-xs text-zinc-500 dark:text-zinc-400">
                      {pg.slug}
                    </p>
                  </div>
                  <Form method="post">
                    <input type="hidden" name="intent" value="toggle-keep" />
                    <input type="hidden" name="slug" value={pg.slug} />
                    <input type="hidden" name="keepForever" value={String(!pg.keepForever)} />
                    <button
                      type="submit"
                      title={pg.keepForever ? 'Remove from Kept' : 'Keep forever (skip auto-expiry)'}
                      className={`rounded-md p-1.5 transition-colors ${
                        pg.keepForever
                          ? 'bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-400'
                          : 'text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <Bookmark className="h-4 w-4" fill={pg.keepForever ? 'currentColor' : 'none'} />
                    </button>
                  </Form>
                </div>

                {pg.summary && (
                  <p className="line-clamp-2 text-sm text-zinc-600 dark:text-zinc-400">
                    {pg.summary}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  {pg.kind === 'static' ? (
                    <Badge variant="secondary" className="gap-1">
                      <FileCode2 className="h-3 w-3" />
                      Static v{pg.currentVersion}
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className={`gap-1 ${
                        pg.healthStatus === 'online'
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'
                      }`}
                    >
                      <Globe className="h-3 w-3" />
                      Live · {pg.healthStatus}
                    </Badge>
                  )}

                  <ReviewStatusBadge status={pg.reviewStatus} />

                  {pg.project && <Badge variant="outline">{pg.project}</Badge>}
                  {pg.archivedAt && <Badge variant="destructive">Archived</Badge>}
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-zinc-100 pt-3 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <div className="flex items-center gap-3">
                  <span>{formatRelative(pg.updatedAt)}</span>
                  {pg.sourceMachine && (
                    <span className="inline-flex items-center gap-1">
                      <Server className="h-3 w-3" />
                      {pg.sourceMachine}
                    </span>
                  )}
                  {pg.openCommentCount > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="h-3 w-3" />
                      {pg.openCommentCount}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={pg.previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="Open preview subdomain directly"
                    className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                  <Link
                    to={`/org/${orgSlug}/playgrounds/${pg.slug}`}
                    className="font-medium text-zinc-900 hover:underline dark:text-zinc-100"
                  >
                    Open
                  </Link>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
