import type { Route } from './+types/profile';
import { Link } from 'react-router';
import { ArrowLeft, Building2, ChevronRight, Layers } from 'lucide-react';
import { getUser } from '#app/middleware/helpers';
import { getUserOrganizations } from '#app/models/organizations.server';
import { RouteErrorBoundary } from '#app/components/route-error-boundary';
import { ThemeToggle } from '#app/components/theme-toggle';
import { UserAccountMenu } from '#app/components/user-account-menu';

export { RouteErrorBoundary as ErrorBoundary };

export const handle = {
  title: 'Profile',
};

export function meta() {
  return [{ title: 'Profile | Daedalus' }];
}

export async function loader({ context }: Route.LoaderArgs) {
  const user = getUser(context);
  const memberships = await getUserOrganizations(user.id);

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      isSuperadmin: user.isSuperadmin,
      createdAt: user.createdAt.toISOString(),
    },
    organizations: memberships.map((m) => ({
      id: m.organization.id,
      name: m.organization.name,
      slug: m.organization.slug,
      role: m.role,
    })),
  };
}

export default function Profile({ loaderData }: Route.ComponentProps) {
  const { user, organizations } = loaderData;

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-900">
      <header className="sticky top-0 z-40 flex h-16 items-center justify-between border-b border-zinc-200 bg-white/90 px-4 backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-950/90">
        <Link
          to="/dashboard"
          className="flex items-center gap-3 font-medium hover:opacity-80 transition-opacity"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary">
            <Layers className="h-5 w-5 text-primary-foreground" />
          </div>
          <span className="text-lg font-semibold text-foreground">Daedalus</span>
        </Link>
        <div className="flex items-center gap-2">
          <UserAccountMenu user={user} />
          <ThemeToggle />
        </div>
      </header>

      <div className="mx-auto max-w-3xl px-4 py-10 space-y-6">
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-2 text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Dashboard
        </Link>

        <div>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Profile</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Your account details and organization memberships.
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-700 dark:bg-zinc-800">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Account Information
          </h2>
          <dl className="mt-4 divide-y divide-zinc-100 text-sm dark:divide-zinc-700">
            <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Name</dt>
              <dd className="font-medium text-zinc-900 dark:text-zinc-100">{user.name}</dd>
            </div>
            <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Email</dt>
              <dd className="font-medium text-zinc-900 dark:text-zinc-100">{user.email}</dd>
            </div>
            <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Role</dt>
              <dd className="flex items-center gap-2">
                <span className="inline-flex rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-800 dark:bg-zinc-700 dark:text-zinc-200">
                  {user.role}
                </span>
                {user.isSuperadmin && (
                  <span className="inline-flex rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-800 dark:bg-purple-900 dark:text-purple-200">
                    Superadmin
                  </span>
                )}
              </dd>
            </div>
            <div className="flex flex-col gap-1 py-3 sm:flex-row sm:justify-between">
              <dt className="text-zinc-500 dark:text-zinc-400">Member Since</dt>
              <dd className="text-zinc-900 dark:text-zinc-100">
                {new Date(user.createdAt).toLocaleDateString()}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-700 dark:bg-zinc-800">
          <h2 className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            <Building2 className="h-4 w-4" />
            Organizations ({organizations.length})
          </h2>
          {organizations.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
              You are not a member of any organizations yet.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-700">
              {organizations.map((org) => (
                <li key={org.id} className="py-3">
                  <Link
                    to={`/org/${org.slug}/playgrounds`}
                    className="group flex items-center justify-between"
                  >
                    <div>
                      <p className="font-medium text-zinc-900 group-hover:underline dark:text-zinc-100">
                        {org.name}
                      </p>
                      <p className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
                        {org.slug} · {org.role}
                      </p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
