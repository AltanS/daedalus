/**
 * Daedalus Viewer & Review Shell (`/org/:orgSlug/playgrounds/:slug`).
 *
 * Security invariants enforced here:
 * - Review decisions (`approve` / `changes_requested`) live ONLY in this
 *   session-authenticated route action (never on `/api/v1`, S3).
 * - `authorType: 'human'` is derived strictly from the logged-in user session.
 * - Preview `<iframe>` uses `sandbox` WITHOUT `allow-top-navigation` so a
 *   preview subdomain cannot redirect the hub tab to a fake login page (S6).
 * - All agent-supplied text renders as plain React text nodes (S7).
 */

import * as React from 'react';
import type { Route } from './+types/$slug';
import { Form, Link, useSearchParams } from 'react-router';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  Globe,
  Maximize2,
  MessageSquare,
  Monitor,
  RefreshCw,
  Send,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import { CONFIG } from '#app/config';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { getUser } from '#app/middleware/helpers';
import { getTenant } from '#app/middleware/tenant';
import {
  PlaygroundError,
  addPlaygroundComment,
  archivePlayground,
  decidePlaygroundReview,
  getPlaygroundBySlug,
  listAllPlaygroundComments,
  listPlaygroundReviews,
  listRevisions,
  probeLiveTargetUrl,
  recordLiveHealth,
  resolvePlaygroundComment,
  setPlaygroundKeepForever,
} from '#app/models/playgrounds.server';
import type { PlaygroundViewport } from '#drizzle/schema';
import { RouteErrorBoundary } from '#app/components/route-error-boundary';
import { Badge } from '#app/components/ui/badge';
import { Button } from '#app/components/ui/button';

export { RouteErrorBoundary as ErrorBoundary };

export const handle = {
  title: 'Playground Viewer',
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const tenant = getTenant(context);
  const orgSlug = params['orgSlug'] ?? 'default';
  const slug = params['slug'];
  if (!slug) throw new Response('Missing slug', { status: 400 });

  const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
  if (!pg) throw new Response('Playground not found', { status: 404 });

  // On-demand health refresh for live apps if older than 30s (T9).
  let healthStatus = pg.healthStatus;
  if (
    pg.kind === 'live' &&
    pg.archivedAt === null &&
    pg.targetUrl &&
    (!pg.lastCheckedAt || Date.now() - pg.lastCheckedAt.getTime() > 30_000)
  ) {
    healthStatus = await probeLiveTargetUrl(pg.targetUrl);
    await recordLiveHealth(pg.id, healthStatus);
  }

  const url = new URL(request.url);
  const vParam = url.searchParams.get('v');
  const selectedVersion =
    vParam && /^\d+$/.test(vParam) ? Number(vParam) : pg.currentVersion;

  const [revisions, reviews, comments] = await Promise.all([
    pg.kind === 'static' ? listRevisions({ orgId: tenant.orgId }, pg.id) : Promise.resolve([]),
    listPlaygroundReviews({ orgId: tenant.orgId }, pg.id),
    listAllPlaygroundComments({ orgId: tenant.orgId }, pg.id),
  ]);

  const currentVersionReview =
    reviews.find((r) => r.version === pg.currentVersion) ?? null;
  const activeReview =
    reviews.find((r) => r.version === selectedVersion) ?? currentVersionReview;

  const urls = buildPlaygroundUrls({
    appUrl: CONFIG.app.url,
    previewBaseDomain: CONFIG.daedalus.previewBaseDomain,
    orgSlug,
    slug: pg.slug,
    version: pg.kind === 'static' ? selectedVersion : undefined,
  });

  return {
    orgSlug,
    selectedVersion,
    playground: {
      id: pg.id,
      slug: pg.slug,
      title: pg.title,
      summary: pg.summary,
      kind: pg.kind,
      project: pg.project,
      tags: pg.tags,
      sourceMachine: pg.sourceMachine,
      sourceAgent: pg.sourceAgent,
      targetUrl: pg.targetUrl,
      stopHint: pg.stopHint,
      healthStatus,
      keepForever: pg.keepForever,
      archivedAt: pg.archivedAt ? pg.archivedAt.toISOString() : null,
      expiresAt: pg.expiresAt.toISOString(),
      currentVersion: pg.currentVersion,
    },
    urls,
    revisions: revisions.map((r) => ({
      version: r.version,
      changelog: r.changelog,
      sizeBytes: r.sizeBytes,
      purgedAt: r.purgedAt ? r.purgedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    })),
    activeReview: activeReview
      ? {
          id: activeReview.id,
          version: activeReview.version,
          prompt: activeReview.prompt,
          status: activeReview.status,
          decisionNote: activeReview.decisionNote,
          decidedAt: activeReview.decidedAt ? activeReview.decidedAt.toISOString() : null,
          createdAt: activeReview.createdAt.toISOString(),
        }
      : null,
    comments: comments.map((c) => ({
      id: c.id,
      version: c.version,
      authorType: c.authorType,
      authorName: c.authorName,
      body: c.body,
      viewport: c.viewport,
      resolved: c.resolved,
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

function parseViewport(raw: FormDataEntryValue | null): PlaygroundViewport | null {
  if (raw === 'full' || raw === 'desktop' || raw === 'tablet' || raw === 'mobile') {
    return raw;
  }
  return null;
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const tenant = getTenant(context);
  const user = getUser(context);
  const slug = params['slug'];
  if (!slug) return { ok: false, error: 'Missing slug' };

  const formData = await request.formData();
  const intent = String(formData.get('intent') ?? '');

  try {
    if (intent === 'decide-review') {
      const decisionRaw = String(formData.get('decision') ?? '');
      if (decisionRaw !== 'approved' && decisionRaw !== 'changes_requested') {
        return { ok: false, error: 'Invalid decision' };
      }
      const reviewId = String(formData.get('reviewId') ?? '') || undefined;
      const note = String(formData.get('note') ?? '');
      await decidePlaygroundReview(
        { orgId: tenant.orgId },
        {
          slug,
          reviewId,
          decision: decisionRaw,
          note,
          decidedByUserId: user.id,
        },
      );
      return { ok: true };
    }

    if (intent === 'add-comment') {
      const body = String(formData.get('body') ?? '');
      const versionRaw = String(formData.get('version') ?? '');
      const version = /^\d+$/.test(versionRaw) ? Number(versionRaw) : undefined;
      const viewport = parseViewport(formData.get('viewport'));
      const reviewId = String(formData.get('reviewId') ?? '') || null;

      await addPlaygroundComment(
        { orgId: tenant.orgId },
        {
          slug,
          body,
          authorType: 'human',
          authorName: user.name || user.email,
          version,
          viewport,
          reviewId,
        },
      );
      return { ok: true };
    }

    if (intent === 'toggle-resolve') {
      const commentId = String(formData.get('commentId') ?? '');
      const resolved = formData.get('resolved') === 'true';
      if (commentId) {
        await resolvePlaygroundComment({ orgId: tenant.orgId }, slug, commentId, resolved);
      }
      return { ok: true };
    }

    if (intent === 'toggle-keep') {
      const keepForever = formData.get('keepForever') === 'true';
      await setPlaygroundKeepForever({ orgId: tenant.orgId }, slug, keepForever);
      return { ok: true };
    }

    if (intent === 'archive') {
      await archivePlayground({ orgId: tenant.orgId }, slug);
      return { ok: true };
    }

    if (intent === 'probe-health') {
      const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
      if (pg?.kind === 'live' && pg.targetUrl) {
        const status = await probeLiveTargetUrl(pg.targetUrl);
        await recordLiveHealth(pg.id, status);
      }
      return { ok: true };
    }
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      return { ok: false, error: cause.message };
    }
    throw cause;
  }

  return { ok: false, error: 'Unknown action' };
}

const VIEWPORT_WIDTHS = {
  full: '100%',
  desktop: '1280px',
  tablet: '768px',
  mobile: '390px',
} satisfies Record<PlaygroundViewport, string>;

export default function PlaygroundViewer({ loaderData, actionData }: Route.ComponentProps) {
  const { orgSlug, selectedVersion, playground, urls, revisions, activeReview, comments } =
    loaderData;
  const [, setSearchParams] = useSearchParams();

  const [viewport, setViewport] = React.useState<PlaygroundViewport>('full');
  const [barCollapsed, setBarCollapsed] = React.useState(false);
  const [feedbackOpen, setFeedbackOpen] = React.useState(
    activeReview?.status === 'pending' || comments.some((c) => !c.resolved),
  );
  const [commentDraft, setCommentDraft] = React.useState('');
  const [decisionNote, setDecisionNote] = React.useState('');

  const openCount = comments.filter((c) => !c.resolved).length;
  const isViewingLatest = selectedVersion === playground.currentVersion;
  const canDecide = isViewingLatest && playground.archivedAt === null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-950">
      {/* Collapsible Top Chrome */}
      {barCollapsed ? (
        <div className="flex items-center justify-between border-b border-zinc-200 bg-white px-3 py-1 dark:border-zinc-800 dark:bg-zinc-900">
          <span className="truncate text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {playground.title}
          </span>
          <button
            type="button"
            onClick={() => setBarCollapsed(false)}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            Show toolbar
          </button>
        </div>
      ) : (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to={`/org/${orgSlug}/playgrounds`}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
              title="Back to Playgrounds"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {playground.title}
                </h1>
                {playground.kind === 'live' && (
                  <Badge
                    variant="outline"
                    className={`shrink-0 gap-1 text-[11px] ${
                      playground.healthStatus === 'online'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'
                    }`}
                  >
                    <Globe className="h-3 w-3" />
                    {playground.healthStatus}
                  </Badge>
                )}
                {activeReview && activeReview.version === playground.currentVersion && (
                  <Badge
                    variant="outline"
                    className={`shrink-0 text-[11px] ${
                      activeReview.status === 'pending'
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : activeReview.status === 'approved'
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : activeReview.status === 'changes_requested'
                            ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            : ''
                    }`}
                  >
                    {activeReview.status === 'pending'
                      ? 'Waiting review'
                      : activeReview.status === 'approved'
                        ? 'Approved'
                        : activeReview.status === 'changes_requested'
                          ? 'Changes requested'
                          : activeReview.status}
                  </Badge>
                )}
              </div>
              <p className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {playground.slug}
                {playground.project ? ` · ${playground.project}` : ''}
                {playground.sourceMachine ? ` · ${playground.sourceMachine}` : ''}
              </p>
            </div>
          </div>

          {/* Center: Viewport + Version */}
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
              {(
                [
                  { id: 'full', icon: Maximize2, label: 'Full' },
                  { id: 'desktop', icon: Monitor, label: '1280px' },
                  { id: 'tablet', icon: Tablet, label: '768px' },
                  { id: 'mobile', icon: Smartphone, label: '390px' },
                ] as const
              ).map(({ id, icon: Icon, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setViewport(id)}
                  title={label}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    viewport === id
                      ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden lg:inline">{label}</span>
                </button>
              ))}
            </div>

            {playground.kind === 'static' && revisions.length > 0 && (
              <select
                aria-label="Select revision"
                value={String(selectedVersion)}
                onChange={(e) => setSearchParams({ v: e.target.value })}
                className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {revisions.map((r) => (
                  <option key={r.version} value={String(r.version)}>
                    v{r.version}
                    {r.version === playground.currentVersion ? ' (latest)' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Right Actions */}
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={feedbackOpen ? 'default' : 'outline'}
              onClick={() => setFeedbackOpen((v) => !v)}
              className="h-8 gap-1.5 text-xs"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Feedback
              {openCount > 0 && (
                <span className="rounded-full bg-zinc-200 px-1.5 text-[10px] text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100">
                  {openCount}
                </span>
              )}
            </Button>

            <a
              href={urls.previewUrl}
              target="_blank"
              rel="noreferrer"
              title="Open preview subdomain directly"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>

            {playground.kind === 'static' && (
              <a
                href={urls.downloadUrl}
                title="Download standalone .html file"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            )}

            <Form method="post">
              <input type="hidden" name="intent" value="toggle-keep" />
              <input type="hidden" name="keepForever" value={String(!playground.keepForever)} />
              <button
                type="submit"
                title={playground.keepForever ? 'Remove from Kept' : 'Keep forever'}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md border ${
                  playground.keepForever
                    ? 'border-blue-300 bg-blue-50 text-blue-600 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-400'
                    : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                <Bookmark
                  className="h-3.5 w-3.5"
                  fill={playground.keepForever ? 'currentColor' : 'none'}
                />
              </button>
            </Form>

            {playground.archivedAt === null && (
              <Form method="post">
                <input type="hidden" name="intent" value="archive" />
                <button
                  type="submit"
                  title="Archive playground"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-rose-950"
                >
                  <Archive className="h-3.5 w-3.5" />
                </button>
              </Form>
            )}

            <button
              type="button"
              onClick={() => setBarCollapsed(true)}
              title="Collapse toolbar"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          </div>
        </header>
      )}

      {/* Main Split: Preview Iframe + Feedback Rail */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 items-stretch justify-center overflow-auto p-0 sm:p-3">
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
            className={`h-full overflow-hidden bg-white shadow-sm dark:bg-zinc-900 ${
              viewport === 'full' ? '' : 'rounded-xl border border-zinc-300 dark:border-zinc-700'
            }`}
          >
            {/*
              Sandbox isolates the iframe in an opaque origin and intentionally
              omits `allow-top-navigation` so previews cannot redirect the hub
              tab (S6). Users who need full same-origin storage on a live app
              can open the isolated preview subdomain directly via Open Direct.
            */}
            <iframe
              key={urls.previewUrl}
              src={urls.previewUrl}
              title={playground.title}
              sandbox="allow-scripts allow-forms allow-popups allow-downloads"
              className="h-full w-full border-0"
            />
          </div>
        </div>

        {feedbackOpen && (
          <aside className="flex w-full max-w-sm shrink-0 flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Review &amp; Feedback
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Viewing v{selectedVersion}
                  {!isViewingLatest ? ` (latest is v${playground.currentVersion})` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFeedbackOpen(false)}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {actionData && !actionData.ok && actionData.error && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-300">
                  {actionData.error}
                </div>
              )}

              {/* Live Server Info */}
              {playground.kind === 'live' && (
                <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      Live Target
                    </span>
                    <Form method="post">
                      <input type="hidden" name="intent" value="probe-health" />
                      <button
                        type="submit"
                        className="inline-flex items-center gap-1 text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Check
                      </button>
                    </Form>
                  </div>
                  <p className="break-all font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                    {playground.targetUrl}
                  </p>
                  {playground.stopHint && (
                    <p className="break-all font-mono text-[11px] text-zinc-500">
                      Stop: {playground.stopHint}
                    </p>
                  )}
                </div>
              )}

              {/* Review Decision Card */}
              <div className="space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Review (v{playground.currentVersion})
                  </span>
                  {activeReview && activeReview.version === playground.currentVersion && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {activeReview.status === 'pending' && <Clock className="h-3 w-3 text-amber-500" />}
                      {activeReview.status === 'approved' && (
                        <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                      )}
                      {activeReview.status === 'changes_requested' && (
                        <AlertCircle className="h-3 w-3 text-rose-500" />
                      )}
                      {activeReview.status}
                    </span>
                  )}
                </div>

                {activeReview?.prompt && (
                  <p className="whitespace-pre-wrap rounded-md bg-zinc-50 p-2 text-xs text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                    {activeReview.prompt}
                  </p>
                )}

                {activeReview?.decisionNote && (
                  <p className="whitespace-pre-wrap text-xs text-zinc-600 dark:text-zinc-400">
                    Decision note: {activeReview.decisionNote}
                  </p>
                )}

                {canDecide ? (
                  <Form
                    method="post"
                    onSubmit={() => setDecisionNote('')}
                    className="space-y-2"
                  >
                    <input type="hidden" name="intent" value="decide-review" />
                    {activeReview && activeReview.status === 'pending' && (
                      <input type="hidden" name="reviewId" value={activeReview.id} />
                    )}
                    <textarea
                      name="note"
                      value={decisionNote}
                      onChange={(e) => setDecisionNote(e.target.value)}
                      rows={2}
                      placeholder="Optional summary note for the agent..."
                      className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="submit"
                        name="decision"
                        value="approved"
                        size="sm"
                        className="bg-emerald-600 text-white hover:bg-emerald-700"
                      >
                        <Check className="mr-1 h-3.5 w-3.5" />
                        Approve
                      </Button>
                      <Button
                        type="submit"
                        name="decision"
                        value="changes_requested"
                        size="sm"
                        variant="destructive"
                      >
                        Request Changes
                      </Button>
                    </div>
                  </Form>
                ) : (
                  <p className="text-xs text-zinc-500">
                    Switch to the latest version (v{playground.currentVersion}) to submit a review.
                  </p>
                )}
              </div>

              {/* Comments Thread */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  Comments ({comments.length})
                </h3>

                {comments.length === 0 ? (
                  <p className="text-xs text-zinc-500">No comments yet.</p>
                ) : (
                  <div className="space-y-2">
                    {comments.map((comment) => (
                      <div
                        key={comment.id}
                        className={`rounded-lg border p-3 text-xs ${
                          comment.resolved
                            ? 'border-zinc-200 bg-zinc-50/70 opacity-70 dark:border-zinc-800 dark:bg-zinc-950/60'
                            : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950'
                        }`}
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                              {comment.authorName}
                            </span>
                            <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                              {comment.authorType}
                            </Badge>
                            <span className="text-[10px] text-zinc-500">v{comment.version}</span>
                            {comment.viewport && (
                              <span className="rounded bg-zinc-100 px-1 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                                {comment.viewport}
                              </span>
                            )}
                          </div>
                          <Form method="post">
                            <input type="hidden" name="intent" value="toggle-resolve" />
                            <input type="hidden" name="commentId" value={comment.id} />
                            <input type="hidden" name="resolved" value={String(!comment.resolved)} />
                            <button
                              type="submit"
                              className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                            >
                              {comment.resolved ? 'Reopen' : 'Resolve'}
                            </button>
                          </Form>
                        </div>
                        <p className="whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
                          {comment.body}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Add Comment Composer */}
            <Form
              method="post"
              onSubmit={() => setCommentDraft('')}
              className="border-t border-zinc-200 p-3 dark:border-zinc-800"
            >
              <input type="hidden" name="intent" value="add-comment" />
              <input type="hidden" name="version" value={String(selectedVersion)} />
              <input type="hidden" name="viewport" value={viewport} />
              {activeReview && <input type="hidden" name="reviewId" value={activeReview.id} />}
              <div className="flex gap-2">
                <textarea
                  name="body"
                  required
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  rows={2}
                  placeholder={`Comment on v${selectedVersion} (${viewport})...`}
                  className="flex-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <Button type="submit" size="sm" className="self-end">
                  <Send className="h-3.5 w-3.5" />
                </Button>
              </div>
            </Form>
          </aside>
        )}
      </div>
    </div>
  );
}
