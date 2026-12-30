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
import {
  Form,
  Link,
  data,
  isRouteErrorResponse,
  useFetcher,
  useNavigation,
  useSearchParams,
} from 'react-router';
import {
  Archive,
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileCode2,
  Loader2,
  Maximize2,
  MessageSquare,
  Monitor,
  RefreshCw,
  Send,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import { z } from 'zod';
import { CONFIG } from '#app/config';
import { buildPlaygroundUrls } from '#app/lib/playground-security.server';
import { reportError } from '#app/lib/report-error';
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
import { OrgPermission, type OrgPermissionType } from '#app/types/permissions';
import type { PlaygroundViewport } from '#drizzle/schema';
import {
  CopyLinkButton,
  LiveHealthBadge,
  ReviewStatusBadge,
  formatRelativeTime,
} from '#app/components/playground-badges';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#app/components/ui/alert-dialog';
import { Badge } from '#app/components/ui/badge';
import { Button } from '#app/components/ui/button';

export const handle = {
  title: 'Playground Viewer',
};

export function meta({ loaderData }: Route.MetaArgs) {
  const title = loaderData?.playground?.title;
  return [{ title: title ? `${title} | Daedalus` : 'Playground | Daedalus' }];
}

function hasTenantPermission(
  tenant: ReturnType<typeof getTenant>,
  permission: OrgPermissionType,
): boolean {
  return tenant.isSuperadmin || tenant.permissions.includes(permission);
}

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

  const [revisions, reviews, comments] = await Promise.all([
    pg.kind === 'static' ? listRevisions({ orgId: tenant.orgId }, pg.id) : Promise.resolve([]),
    listPlaygroundReviews({ orgId: tenant.orgId }, pg.id),
    listAllPlaygroundComments({ orgId: tenant.orgId }, pg.id),
  ]);

  const url = new URL(request.url);
  const vParam = url.searchParams.get('v');
  const parsedVersion = vParam && /^\d+$/.test(vParam) ? Number(vParam) : null;
  const selectedVersion =
    pg.kind === 'static' &&
    parsedVersion !== null &&
    revisions.some((r) => r.version === parsedVersion)
      ? parsedVersion
      : pg.currentVersion;

  const currentVersionReview =
    reviews.find((r) => r.version === pg.currentVersion) ?? null;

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
    permissions: {
      canReview: hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_REVIEW),
      canWrite: hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_WRITE),
      canArchive: hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_ARCHIVE),
    },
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
    currentVersionReview: currentVersionReview
      ? {
          id: currentVersionReview.id,
          version: currentVersionReview.version,
          prompt: currentVersionReview.prompt,
          status: currentVersionReview.status,
          decisionNote: currentVersionReview.decisionNote,
          decidedAt: currentVersionReview.decidedAt
            ? currentVersionReview.decidedAt.toISOString()
            : null,
          createdAt: currentVersionReview.createdAt.toISOString(),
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
  if (!slug) {
    return data({ ok: false as const, intent: '', error: 'Missing slug' }, { status: 400 });
  }

  const formData = await request.formData();
  const intent = String(formData.get('intent') ?? '');

  try {
    if (intent === 'decide-review') {
      if (!hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_REVIEW)) {
        return data(
          { ok: false as const, intent, error: 'You do not have permission to submit reviews.' },
          { status: 403 },
        );
      }
      const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
      if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
      if (pg.archivedAt !== null) {
        return data(
          { ok: false as const, intent, error: 'Cannot review an archived playground.' },
          { status: 409 },
        );
      }

      const decisionRaw = String(formData.get('decision') ?? '');
      if (decisionRaw !== 'approved' && decisionRaw !== 'changes_requested') {
        return data({ ok: false as const, intent, error: 'Invalid decision' }, { status: 400 });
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
      return { ok: true as const, intent };
    }

    if (intent === 'add-comment') {
      if (!hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_REVIEW)) {
        return data(
          { ok: false as const, intent, error: 'You do not have permission to post comments.' },
          { status: 403 },
        );
      }
      const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
      if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
      if (pg.archivedAt !== null) {
        return data(
          { ok: false as const, intent, error: 'Comments are disabled for archived playgrounds.' },
          { status: 409 },
        );
      }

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
      return { ok: true as const, intent };
    }

    if (intent === 'toggle-resolve') {
      if (!hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_REVIEW)) {
        return data(
          { ok: false as const, intent, error: 'You do not have permission to update comments.' },
          { status: 403 },
        );
      }
      const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
      if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
      if (pg.archivedAt !== null) {
        return data(
          { ok: false as const, intent, error: 'Archived playgrounds cannot be modified.' },
          { status: 409 },
        );
      }

      const commentId = String(formData.get('commentId') ?? '');
      const resolved = formData.get('resolved') === 'true';
      if (commentId) {
        await resolvePlaygroundComment({ orgId: tenant.orgId }, slug, commentId, resolved);
      }
      return { ok: true as const, intent };
    }

    if (intent === 'toggle-keep') {
      if (!hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_WRITE)) {
        return data(
          {
            ok: false as const,
            intent,
            error: 'You do not have permission to update playgrounds.',
          },
          { status: 403 },
        );
      }
      const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
      if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
      if (pg.archivedAt !== null) {
        return data(
          { ok: false as const, intent, error: 'Archived playgrounds cannot be kept.' },
          { status: 409 },
        );
      }

      const keepForever = formData.get('keepForever') === 'true';
      await setPlaygroundKeepForever({ orgId: tenant.orgId }, slug, keepForever);
      return { ok: true as const, intent };
    }

    if (intent === 'archive') {
      if (!hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_ARCHIVE)) {
        return data(
          {
            ok: false as const,
            intent,
            error: 'You do not have permission to archive playgrounds.',
          },
          { status: 403 },
        );
      }
      await archivePlayground({ orgId: tenant.orgId }, slug);
      return { ok: true as const, intent };
    }

    if (intent === 'probe-health') {
      if (!hasTenantPermission(tenant, OrgPermission.PLAYGROUNDS_WRITE)) {
        return data(
          { ok: false as const, intent, error: 'You do not have permission to check live health.' },
          { status: 403 },
        );
      }
      const pg = await getPlaygroundBySlug({ orgId: tenant.orgId }, slug);
      if (!pg) throw new PlaygroundError(`Playground not found: ${slug}`, 404);
      if (pg.archivedAt !== null) {
        return data(
          { ok: false as const, intent, error: 'Archived playgrounds are no longer proxied.' },
          { status: 409 },
        );
      }
      if (pg.kind === 'live' && pg.targetUrl) {
        const status = await probeLiveTargetUrl(pg.targetUrl);
        await recordLiveHealth(pg.id, status);
      }
      return { ok: true as const, intent };
    }
  } catch (cause) {
    if (cause instanceof PlaygroundError) {
      return data({ ok: false as const, intent, error: cause.message }, { status: cause.status });
    }
    throw cause;
  }

  return data({ ok: false as const, intent, error: 'Unknown action' }, { status: 400 });
}

const VIEWPORT_WIDTHS = {
  full: '100%',
  desktop: '1280px',
  tablet: '768px',
  mobile: '390px',
} satisfies Record<PlaygroundViewport, string>;

interface CommentCardProps {
  comment: {
    id: string;
    version: number;
    authorType: string;
    authorName: string;
    body: string;
    viewport: string | null;
    resolved: boolean;
    createdAt: string;
  };
  canToggleResolve: boolean;
}

function CommentCard({ comment, canToggleResolve }: CommentCardProps) {
  const fetcher = useFetcher<{ ok?: boolean; error?: string }>();
  const isToggling = fetcher.state !== 'idle';

  return (
    <div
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
          <span className="text-[10px] text-zinc-500 dark:text-zinc-400">v{comment.version}</span>
          {comment.viewport && (
            <span className="rounded bg-zinc-100 px-1 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
              {comment.viewport}
            </span>
          )}
          <span
            className="text-[10px] text-zinc-500 dark:text-zinc-400"
            title={new Date(comment.createdAt).toLocaleString()}
          >
            {formatRelativeTime(comment.createdAt)}
          </span>
        </div>
        {canToggleResolve && (
          <fetcher.Form method="post">
            <input type="hidden" name="intent" value="toggle-resolve" />
            <input type="hidden" name="commentId" value={comment.id} />
            <input type="hidden" name="resolved" value={String(!comment.resolved)} />
            <button
              type="submit"
              disabled={isToggling}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              {isToggling && <Loader2 className="h-3 w-3 animate-spin" />}
              {comment.resolved ? 'Reopen' : 'Resolve'}
            </button>
          </fetcher.Form>
        )}
      </div>
      <p className="whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">{comment.body}</p>
      {fetcher.data && !fetcher.data.ok && fetcher.data.error && (
        <p className="mt-1.5 text-[11px] text-rose-600 dark:text-rose-400">{fetcher.data.error}</p>
      )}
    </div>
  );
}

export default function PlaygroundViewer({ loaderData, actionData }: Route.ComponentProps) {
  const {
    orgSlug,
    selectedVersion,
    permissions,
    playground,
    urls,
    revisions,
    currentVersionReview,
    comments,
  } = loaderData;
  const [, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const keepFetcher = useFetcher<{ ok?: boolean; error?: string }>();
  const probeFetcher = useFetcher<{ ok?: boolean; error?: string }>();
  const archiveFetcher = useFetcher<{ ok?: boolean; error?: string }>();

  const [viewport, setViewport] = React.useState<PlaygroundViewport>('full');
  const [barCollapsed, setBarCollapsed] = React.useState(false);
  const [feedbackOpen, setFeedbackOpen] = React.useState(false);
  const [archiveDialogOpen, setArchiveDialogOpen] = React.useState(false);
  const [commentDraft, setCommentDraft] = React.useState('');
  const [decisionNote, setDecisionNote] = React.useState('');

  const openCount = comments.filter((c) => !c.resolved).length;
  const isArchived = playground.archivedAt !== null;
  const isViewingLatest = selectedVersion === playground.currentVersion;
  const canDecide = isViewingLatest && !isArchived && permissions.canReview;
  const selectedRevision = revisions.find((r) => r.version === selectedVersion) ?? null;
  const isSelectedRevisionPurged =
    playground.kind === 'static' &&
    selectedRevision !== null &&
    selectedRevision.purgedAt !== null;

  const didInitFeedbackRef = React.useRef(false);
  React.useEffect(() => {
    if (didInitFeedbackRef.current) return;
    didInitFeedbackRef.current = true;
    if (
      window.innerWidth >= 768 &&
      (currentVersionReview?.status === 'pending' || openCount > 0)
    ) {
      // oxlint-disable-next-line react/set-state-in-effect -- open feedback panel by default on desktop viewports only after reading client width
      setFeedbackOpen(true);
    }
  }, [currentVersionReview?.status, openCount]);

  // Clear form drafts ONLY after the server confirms success (prevents data loss on failure).
  React.useEffect(() => {
    if (!actionData?.ok) return;
    if (actionData.intent === 'decide-review') {
      // oxlint-disable-next-line react/set-state-in-effect -- clear decision note after confirmed review decision
      setDecisionNote('');
    } else if (actionData.intent === 'add-comment') {
      // oxlint-disable-next-line react/set-state-in-effect -- clear comment draft after confirmed submission
      setCommentDraft('');
    }
  }, [actionData]);

  // Close archive confirmation dialog when archive fetcher finishes successfully.
  const prevArchiveStateRef = React.useRef(archiveFetcher.state);
  React.useEffect(() => {
    const wasBusy = prevArchiveStateRef.current !== 'idle';
    prevArchiveStateRef.current = archiveFetcher.state;
    if (wasBusy && archiveFetcher.state === 'idle' && archiveFetcher.data?.ok) {
      // oxlint-disable-next-line react/set-state-in-effect -- close archive dialog after server confirms archive
      setArchiveDialogOpen(false);
    }
  }, [archiveFetcher.state, archiveFetcher.data]);

  const submittingIntent =
    navigation.state !== 'idle' ? String(navigation.formData?.get('intent') ?? '') : '';
  const submittingDecision =
    submittingIntent === 'decide-review' ? String(navigation.formData?.get('decision') ?? '') : '';
  const isDeciding = submittingIntent === 'decide-review';
  const isAddingComment = submittingIntent === 'add-comment';
  const isKeeping = keepFetcher.state !== 'idle';
  const isProbing = probeFetcher.state !== 'idle';
  const isArchiving = archiveFetcher.state !== 'idle';

  const bannerError =
    (actionData && !actionData.ok ? actionData.error : null) ??
    (keepFetcher.data && !keepFetcher.data.ok ? keepFetcher.data.error : null) ??
    (probeFetcher.data && !probeFetcher.data.ok ? probeFetcher.data.error : null);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-950">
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
              aria-label="Back to Playgrounds"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h1 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {playground.title}
                </h1>
                {isArchived && (
                  <Badge variant="destructive" className="shrink-0 text-[11px]">
                    Archived
                  </Badge>
                )}
                {playground.kind === 'live' && (
                  <LiveHealthBadge
                    status={playground.healthStatus}
                    className="shrink-0 text-[11px]"
                  />
                )}
                {currentVersionReview && (
                  <ReviewStatusBadge
                    status={currentVersionReview.status}
                    showCancelled
                    className="shrink-0 text-[11px]"
                  />
                )}
              </div>
              <p className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                {playground.slug}
                {playground.project ? ` · ${playground.project}` : ''}
                {playground.sourceMachine ? ` · ${playground.sourceMachine}` : ''}
                {!playground.keepForever && !isArchived && (
                  <span title={`Expires ${new Date(playground.expiresAt).toLocaleString()}`}>
                    {` · expires ${formatRelativeTime(playground.expiresAt)}`}
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Center: Viewport + Version */}
          <div className="flex items-center gap-2">
            <div className="hidden sm:inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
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
                  aria-label={`Viewport ${label}`}
                  aria-pressed={viewport === id}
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
                    {r.purgedAt ? ' (purged)' : ''}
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

            <CopyLinkButton
              url={urls.viewUrl}
              label="Copy playground link"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            />

            {!isArchived && (
              <a
                href={urls.previewUrl}
                target="_blank"
                rel="noreferrer"
                title="Open preview subdomain directly"
                aria-label="Open preview subdomain directly"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}

            {playground.kind === 'static' && selectedRevision && !isSelectedRevisionPurged && (
              <a
                href={urls.downloadUrl}
                title="Download standalone .html file"
                aria-label="Download standalone HTML file"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            )}

            {!isArchived && permissions.canWrite && (
              <keepFetcher.Form method="post">
                <input type="hidden" name="intent" value="toggle-keep" />
                <input type="hidden" name="keepForever" value={String(!playground.keepForever)} />
                <button
                  type="submit"
                  disabled={isKeeping}
                  title={playground.keepForever ? 'Remove from Kept' : 'Keep forever'}
                  aria-label={playground.keepForever ? 'Remove from Kept' : 'Keep forever'}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-md border disabled:opacity-50 ${
                    playground.keepForever
                      ? 'border-blue-300 bg-blue-50 text-blue-600 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-400'
                      : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {isKeeping ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Bookmark
                      className="h-3.5 w-3.5"
                      fill={playground.keepForever ? 'currentColor' : 'none'}
                    />
                  )}
                </button>
              </keepFetcher.Form>
            )}

            {!isArchived && permissions.canArchive && (
              <AlertDialog open={archiveDialogOpen} onOpenChange={setArchiveDialogOpen}>
                <AlertDialogTrigger asChild>
                  <button
                    type="button"
                    title="Archive playground"
                    aria-label="Archive playground"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-rose-950"
                  >
                    <Archive className="h-3.5 w-3.5" />
                  </button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Archive playground?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Archiving permanently retires the slug{' '}
                      <code className="font-mono text-foreground">{playground.slug}</code> so it
                      can never be reused. Pending reviews are cancelled and live previews stop.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  {archiveFetcher.data && !archiveFetcher.data.ok && archiveFetcher.data.error && (
                    <div className="rounded-md bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                      {archiveFetcher.data.error}
                    </div>
                  )}
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={isArchiving}>Cancel</AlertDialogCancel>
                    <archiveFetcher.Form method="post">
                      <input type="hidden" name="intent" value="archive" />
                      <Button type="submit" variant="destructive" disabled={isArchiving}>
                        {isArchiving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        Archive permanently
                      </Button>
                    </archiveFetcher.Form>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}

            <button
              type="button"
              onClick={() => setBarCollapsed(true)}
              title="Collapse toolbar"
              aria-label="Collapse toolbar"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          </div>
        </header>
      )}

      {/* Main Split: Preview Iframe + Responsive Feedback Drawer/Rail */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 items-stretch justify-center overflow-auto p-0 sm:p-3">
          <div
            style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
            className={`h-full overflow-hidden bg-white shadow-sm dark:bg-zinc-900 ${
              viewport === 'full' ? '' : 'rounded-xl border border-zinc-300 dark:border-zinc-700'
            }`}
          >
            {isSelectedRevisionPurged ? (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                <FileCode2 className="h-10 w-10 text-zinc-400" />
                <h2 className="mt-3 text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Revision v{selectedVersion} was purged
                </h2>
                <p className="mt-1 max-w-sm text-sm text-zinc-600 dark:text-zinc-400">
                  Stored HTML for this archived revision was removed after retention expiry. Review
                  history and comments remain available in the feedback panel.
                </p>
              </div>
            ) : (
              /*
                Sandbox isolates the iframe in an opaque origin and intentionally
                omits `allow-top-navigation` so previews cannot redirect the hub
                tab (S6). Users who need full same-origin storage on a live app
                can open the isolated preview subdomain directly via Open Direct.
              */
              <iframe
                key={urls.previewUrl}
                src={urls.previewUrl}
                title={playground.title}
                sandbox="allow-scripts allow-forms allow-popups allow-downloads"
                className="h-full w-full border-0"
              />
            )}
          </div>
        </div>

        {feedbackOpen && (
          <aside className="fixed inset-0 z-40 flex flex-col bg-white dark:bg-zinc-900 md:static md:z-auto md:w-96 md:max-w-sm md:shrink-0 md:border-l md:border-zinc-200 dark:md:border-zinc-800">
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
                aria-label="Close feedback panel"
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {bannerError && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-300">
                  {bannerError}
                </div>
              )}

              {/* Retention / Archive Status */}
              {!playground.keepForever && !isArchived && (
                <div className="flex items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                  <span>Auto-archives</span>
                  <span
                    className="font-medium text-zinc-900 dark:text-zinc-100"
                    title={new Date(playground.expiresAt).toLocaleString()}
                  >
                    {formatRelativeTime(playground.expiresAt)}
                  </span>
                </div>
              )}

              {/* Live Server Info */}
              {playground.kind === 'live' && (
                <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      Live Target
                    </span>
                    {!isArchived && permissions.canWrite && (
                      <probeFetcher.Form method="post">
                        <input type="hidden" name="intent" value="probe-health" />
                        <button
                          type="submit"
                          disabled={isProbing}
                          className="inline-flex items-center gap-1 text-zinc-600 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-zinc-100"
                        >
                          <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
                          {isProbing ? 'Checking...' : 'Check'}
                        </button>
                      </probeFetcher.Form>
                    )}
                  </div>
                  <p className="break-all font-mono text-[11px] text-zinc-600 dark:text-zinc-400">
                    {playground.targetUrl}
                  </p>
                  {playground.stopHint && (
                    <p className="break-all font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      Stop: {playground.stopHint}
                    </p>
                  )}
                </div>
              )}

              {/* Review Decision Card (strictly bound to currentVersionReview) */}
              <div className="space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    Review (v{playground.currentVersion})
                  </span>
                  {currentVersionReview && (
                    <ReviewStatusBadge
                      status={currentVersionReview.status}
                      showCancelled
                      className="text-[11px]"
                    />
                  )}
                </div>

                {currentVersionReview?.prompt && (
                  <p className="whitespace-pre-wrap rounded-md bg-zinc-50 p-2 text-xs text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                    {currentVersionReview.prompt}
                  </p>
                )}

                {currentVersionReview?.decisionNote && (
                  <p className="whitespace-pre-wrap text-xs text-zinc-600 dark:text-zinc-400">
                    Decision note: {currentVersionReview.decisionNote}
                  </p>
                )}

                {canDecide ? (
                  <Form method="post" className="space-y-2">
                    <input type="hidden" name="intent" value="decide-review" />
                    {currentVersionReview && currentVersionReview.status === 'pending' && (
                      <input type="hidden" name="reviewId" value={currentVersionReview.id} />
                    )}
                    <textarea
                      name="note"
                      aria-label="Review decision note"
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
                        disabled={isDeciding}
                        className="bg-emerald-600 text-white hover:bg-emerald-700"
                      >
                        {isDeciding && submittingDecision === 'approved' ? (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="mr-1 h-3.5 w-3.5" />
                        )}
                        Approve
                      </Button>
                      <Button
                        type="submit"
                        name="decision"
                        value="changes_requested"
                        size="sm"
                        variant="destructive"
                        disabled={isDeciding}
                      >
                        {isDeciding && submittingDecision === 'changes_requested' && (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        )}
                        Request Changes
                      </Button>
                    </div>
                  </Form>
                ) : (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {isArchived
                      ? 'This playground is archived. Reviews are closed.'
                      : !permissions.canReview
                        ? 'You do not have permission to submit a review.'
                        : `Switch to the latest version (v${playground.currentVersion}) to submit a review.`}
                  </p>
                )}
              </div>

              {/* Comments Thread */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Comments ({comments.length})
                </h3>

                {comments.length === 0 ? (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">No comments yet.</p>
                ) : (
                  <div className="space-y-2">
                    {comments.map((comment) => (
                      <CommentCard
                        key={comment.id}
                        comment={comment}
                        canToggleResolve={!isArchived && permissions.canReview}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Add Comment Composer */}
            {!isArchived && permissions.canReview ? (
              <Form
                method="post"
                className="border-t border-zinc-200 p-3 dark:border-zinc-800"
              >
                <input type="hidden" name="intent" value="add-comment" />
                <input type="hidden" name="version" value={String(selectedVersion)} />
                <input type="hidden" name="viewport" value={viewport} />
                {currentVersionReview && selectedVersion === currentVersionReview.version && (
                  <input type="hidden" name="reviewId" value={currentVersionReview.id} />
                )}
                <div className="flex gap-2">
                  <textarea
                    name="body"
                    aria-label="Add a comment"
                    required
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    rows={2}
                    placeholder={`Comment on v${selectedVersion} (${viewport})...`}
                    className="flex-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={isAddingComment}
                    aria-label="Send comment"
                    className="self-end"
                  >
                    {isAddingComment ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
              </Form>
            ) : (
              <div className="border-t border-zinc-200 px-4 py-3 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                {isArchived
                  ? 'Comments are disabled for archived playgrounds.'
                  : 'You do not have permission to post comments.'}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

const errorDataMessageSchema = z.union([
  z.string().min(1),
  z.object({ message: z.string().min(1) }).transform((d) => d.message),
]);

export function ErrorBoundary({ error, params }: Route.ErrorBoundaryProps) {
  const orgSlug = params['orgSlug'];
  const backHref = orgSlug ? `/org/${orgSlug}/playgrounds` : '/dashboard';

  let heading = 'Something went wrong';
  let detail = 'An unexpected error occurred while loading this playground.';

  if (isRouteErrorResponse(error)) {
    heading = error.status === 404 ? 'Playground Not Found' : `${error.status} ${error.statusText}`;
    const parsed = errorDataMessageSchema.safeParse(error.data);
    detail = parsed.success
      ? parsed.data
      : error.status === 404
        ? 'This playground does not exist or belongs to another organization.'
        : 'Unable to load this playground.';
  } else {
    reportError(error, { boundary: 'playground-viewer', slug: params['slug'] ?? null });
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-zinc-50 px-4 dark:bg-zinc-950">
      <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <h1 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">{heading}</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{detail}</p>
        {import.meta.env.DEV && error instanceof Error && (
          <pre className="mt-4 overflow-auto rounded bg-zinc-100 p-3 text-left text-xs dark:bg-zinc-800">
            {error.message}
          </pre>
        )}
        <div className="mt-6">
          <Link
            to={backHref}
            className="inline-flex items-center gap-2 rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Playgrounds
          </Link>
        </div>
      </div>
    </div>
  );
}
