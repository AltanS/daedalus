import { type RouteConfig, route, layout, index } from '@react-router/dev/routes';

export default [
  // =============================================================================
  // Public Routes (No Auth Required)
  // =============================================================================
  route('/healthcheck', 'routes/healthcheck.ts'),

  // =============================================================================
  // REST API v1 (Bearer token auth, JSON only; no review decide endpoint!)
  // =============================================================================
  route('/api/v1/api-keys', 'routes/api.v1.api-keys.ts'),
  route('/api/v1/api-keys/:id', 'routes/api.v1.api-keys.$id.ts'),

  // Playground endpoints — static subpaths before dynamic params
  route('/api/v1/playgrounds', 'routes/api.v1.playgrounds.ts'),
  route('/api/v1/playgrounds/:slug', 'routes/api.v1.playgrounds.$slug.ts'),
  route('/api/v1/playgrounds/:slug/html', 'routes/api.v1.playgrounds.$slug.html.ts'),
  route('/api/v1/playgrounds/:slug/feedback', 'routes/api.v1.playgrounds.$slug.feedback.ts'),
  route('/api/v1/playgrounds/:slug/comments', 'routes/api.v1.playgrounds.$slug.comments.ts'),
  route(
    '/api/v1/playgrounds/:slug/comments/:commentId',
    'routes/api.v1.playgrounds.$slug.comments.$commentId.ts',
  ),

  // Workflow endpoints — static routes MUST precede dynamic :id routes
  route('/api/v1/workflows', 'routes/api.v1.workflows.ts'),
  route('/api/v1/workflows/stats', 'routes/api.v1.workflows.stats.ts'),
  route('/api/v1/workflows/audit-tenancy', 'routes/api.v1.workflows.audit-tenancy.ts'),
  route('/api/v1/workflows/:id', 'routes/api.v1.workflows.$id.ts'),
  route('/api/v1/workflows/:id/operations', 'routes/api.v1.workflows.$id.operations.ts'),
  route('/api/v1/workflows/:id/context', 'routes/api.v1.workflows.$id.context.ts'),
  route('/api/v1/workflows/:id/cancel', 'routes/api.v1.workflows.$id.cancel.ts'),

  // User endpoints (superadmin only)
  route('/api/v1/users', 'routes/api.v1.users.ts'),
  route('/api/v1/users/by-email/:email', 'routes/api.v1.users.by-email.$email.ts'),
  route('/api/v1/users/:id', 'routes/api.v1.users.$id.ts'),

  // Org endpoints (superadmin only)
  route('/api/v1/orgs', 'routes/api.v1.orgs.ts'),
  route('/api/v1/orgs/:idOrSlug', 'routes/api.v1.orgs.$idOrSlug.ts'),
  route('/api/v1/orgs/:idOrSlug/members', 'routes/api.v1.orgs.$idOrSlug.members.ts'),

  // DB admin endpoints (superadmin only)
  route('/api/v1/admin/db/check', 'routes/api.v1.admin.db.check.ts'),
  route('/api/v1/admin/db/pool', 'routes/api.v1.admin.db.pool.ts'),
  route('/api/v1/admin/db/tables', 'routes/api.v1.admin.db.tables.ts'),
  route('/api/v1/admin/db/describe/:table', 'routes/api.v1.admin.db.describe.$table.ts'),
  route('/api/v1/admin/db/query', 'routes/api.v1.admin.db.query.ts'),

  layout('routes/_public.tsx', { id: '_public' }, [
    index('routes/index.tsx'),
    route('/login', 'routes/login.tsx'),
    route('/logout', 'routes/logout.tsx'),
    route('/register', 'routes/register.tsx'),
    route('/forgot-password', 'routes/forgot-password.tsx'),
    route('/terms', 'routes/legal/terms.tsx'),
    route('/privacy', 'routes/legal/privacy.tsx'),
    route('*', 'routes/$.tsx'),
  ]),

  // =============================================================================
  // Authenticated Routes (Auth Required, No Org Context)
  // =============================================================================
  layout('routes/_auth.tsx', { id: '_auth' }, [
    route('/dashboard', 'routes/dashboard.tsx'),
    route('/select-org', 'routes/select-org.tsx'),
    route('/create-org', 'routes/create-org.tsx'),

    layout('routes/_super.tsx', { id: '_super' }, [
      route('/super/orgs', 'routes/super/orgs.tsx'),
      route('/super/users', 'routes/super/users.tsx'),
    ]),
  ]),

  // =============================================================================
  // Organization-Scoped Routes (Auth + Org Context Required)
  // =============================================================================
  layout('routes/_auth.tsx', { id: '_auth_org' }, [
    layout('routes/org/_tenant.tsx', { id: '_tenant' }, [
      // Safe HTML attachment download (session-authenticated, outside shell layout)
      route(
        '/org/:orgSlug/playgrounds/:slug/download',
        'routes/org/playgrounds/$slug.download.ts',
      ),

      // Full-screen Viewer & Review Shell (uses full viewport width/height without sidebar chrome)
      route('/org/:orgSlug/playgrounds/:slug', 'routes/org/playgrounds/$slug.tsx'),

      layout('routes/org/_layout.tsx', { id: '_org_layout' }, [
        route('/org/:orgSlug/playgrounds', 'routes/org/playgrounds/index.tsx'),
        route('/org/:orgSlug/dashboard', 'routes/org/dashboard.tsx'),
        route('/org/:orgSlug/profile', 'routes/org/profile.tsx'),
        route('/org/:orgSlug/settings', 'routes/org/settings.tsx'),
        route('/org/:orgSlug/workflows', 'routes/org/workflows.tsx'),

        layout('routes/org/_admin.tsx', { id: '_org_admin' }, [
          route('/org/:orgSlug/users', 'routes/org/users/index.tsx'),
          route('/org/:orgSlug/users/invite', 'routes/org/users/invite.tsx'),
        ]),
      ]),
    ]),
  ]),
] satisfies RouteConfig;
