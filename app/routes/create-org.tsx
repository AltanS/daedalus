import type { Route } from './+types/create-org';
import { useEffect } from 'react';
import { Form, Link, redirect, useLocation, useNavigation } from 'react-router';
import { Layers, Loader2 } from 'lucide-react';
import { z } from 'zod';
import { getUser } from '#app/middleware/helpers';
import { useFormField } from '#app/hooks/use-form-field';
import {
  createOrganizationWithOwner,
  generateSlug,
  getUserMembershipsForSession,
  isSlugAvailable,
} from '#app/models/organizations.server';
import { sessionStorage } from '#app/services/session.server';
import { useClearForm } from '#app/utils/form-storage';
import { ThemeToggle } from '#app/components/theme-toggle';
import { UserAccountMenu } from '#app/components/user-account-menu';

export const handle = {
  title: 'Create Organization',
};

export function meta() {
  return [{ title: 'Create Organization | Daedalus' }];
}

/** Fields the create-organization form submits. */
const createOrgFormSchema = z.object({
  name: z.string().trim().min(2),
  slug: z.string().trim().optional().default(''),
});

export async function loader({ context }: Route.LoaderArgs) {
  const user = getUser(context);
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      hasMemberships: (user.memberships?.length ?? 0) > 0,
    },
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const user = getUser(context);
  const formData = await request.formData();

  const fields = createOrgFormSchema.safeParse(Object.fromEntries(formData));
  if (!fields.success) {
    return { error: 'Organization name must be at least 2 characters.' };
  }
  const { name } = fields.data;

  // Generate slug if not provided
  const slug = fields.data.slug || generateSlug(name);

  // Validate slug format
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return { error: 'Slug can only contain lowercase letters, numbers, and hyphens.' };
  }

  // Check slug availability
  const available = await isSlugAvailable(slug);
  if (!available) {
    return { error: 'This URL slug is already taken. Please choose another.' };
  }

  // Create organization with user as owner
  const org = await createOrganizationWithOwner({ name, slug }, user.id);

  // Update session with new membership
  const session = await sessionStorage.getSession(request.headers.get('cookie'));
  const sessionUser = session.get('user');

  if (sessionUser) {
    const memberships = await getUserMembershipsForSession(user.id);
    session.set('user', {
      ...sessionUser,
      memberships,
      currentOrgId: org.id,
      currentOrgSlug: org.slug,
    });
  }

  return redirect(`/org/${org.slug}/playgrounds`, {
    headers: {
      'Set-Cookie': await sessionStorage.commitSession(session),
    },
  });
}

export default function CreateOrg({ loaderData, actionData }: Route.ComponentProps) {
  const { user } = loaderData;
  const location = useLocation();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === 'submitting';

  const [persistedName, setPersistedName] = useFormField('create-org', 'name', '');
  const [persistedSlug, setPersistedSlug] = useFormField('create-org', 'slug', '');
  const clearForm = useClearForm('create-org');

  // Clear persisted data only when navigating away after a successful redirect.
  useEffect(() => {
    if (
      navigation.state === 'loading' &&
      navigation.formAction &&
      navigation.location?.pathname !== location.pathname
    ) {
      clearForm();
    }
  }, [navigation.state, navigation.formAction, navigation.location?.pathname, location.pathname, clearForm]);

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 dark:bg-zinc-900">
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

      <div className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-md">
          <div className="rounded-lg border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-800">
            <h1 className="mb-2 text-center text-2xl font-bold text-zinc-900 dark:text-zinc-100">
              Create Organization
            </h1>

            <p className="mb-6 text-center text-sm text-zinc-600 dark:text-zinc-400">
              Create a new organization to group playgrounds, live previews, and API keys.
            </p>

            {actionData?.error && (
              <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300">
                {actionData.error}
              </div>
            )}

            <Form method="post" className="space-y-4">
              <div>
                <label
                  htmlFor="name"
                  className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Organization Name
                </label>
                <input
                  type="text"
                  id="name"
                  name="name"
                  required
                  minLength={2}
                  value={persistedName}
                  onChange={(e) => setPersistedName(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-zinc-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
                  placeholder="My Organization"
                />
              </div>

              <div>
                <label
                  htmlFor="slug"
                  className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
                >
                  URL Slug (optional)
                </label>
                <div className="mt-1 flex rounded-md shadow-sm">
                  <span className="inline-flex items-center rounded-l-md border border-r-0 border-zinc-300 bg-zinc-50 px-3 text-sm text-zinc-500 dark:border-zinc-600 dark:bg-zinc-900/60 dark:text-zinc-400">
                    /org/
                  </span>
                  <input
                    type="text"
                    id="slug"
                    name="slug"
                    pattern="[a-z0-9-]+"
                    value={persistedSlug}
                    onChange={(e) => setPersistedSlug(e.target.value)}
                    className="block w-full rounded-r-md border border-zinc-300 bg-white px-3 py-2 text-zinc-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
                    placeholder="my-org"
                  />
                </div>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Leave blank to auto-generate from name.
                </p>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
              >
                {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {isSubmitting ? 'Creating...' : 'Create Organization'}
              </button>
            </Form>

            <div className="mt-6 border-t border-zinc-200 pt-6 text-center dark:border-zinc-700">
              <Link
                to="/dashboard"
                className="text-sm text-blue-600 hover:underline dark:text-blue-400"
              >
                {user.hasMemberships ? 'Back to organizations' : 'Back to dashboard'}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
