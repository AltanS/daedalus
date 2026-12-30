import type { Route } from './+types/index';
import { Link, data } from 'react-router';
import { z } from 'zod';
import { orgContext } from '#app/middleware/context';
import { getUser } from '#app/middleware/helpers';
import { getTenant } from '#app/middleware/tenant';
import {
  getOrganizationMembers,
  getUserOrganizationMembership,
  removeOrganizationMember,
} from '#app/models/organizations.server';
import { OrgPermission } from '#app/types/permissions';
import { ConfirmAction } from '#app/components/confirm-action';
import { RouteErrorBoundary } from '#app/components/route-error-boundary';

export { RouteErrorBoundary as ErrorBoundary };

export const handle = {
  title: 'Users',
};

export function meta() {
  return [{ title: 'Users | Daedalus' }];
}

export async function loader({ context, params }: Route.LoaderArgs) {
  const tenant = getTenant(context);
  const user = getUser(context);
  const org = context.get(orgContext);

  if (!org) {
    throw new Response('Organization not found', { status: 404 });
  }

  const members = await getOrganizationMembers(org.id);

  return {
    members: members.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      joinedAt: m.joinedAt ? m.joinedAt.toISOString() : null,
    })),
    currentUserId: user.id,
    orgSlug: params.orgSlug,
    canInvite: tenant.isSuperadmin || tenant.permissions.includes(OrgPermission.MEMBERS_INVITE),
    canManage: tenant.isSuperadmin || tenant.permissions.includes(OrgPermission.MEMBERS_MANAGE),
  };
}

const removeMemberSchema = z.object({
  userId: z.coerce.number().int().positive(),
});

export async function action({ request, context }: Route.ActionArgs) {
  const tenant = getTenant(context);
  const currentUser = getUser(context);
  const org = context.get(orgContext);

  if (!org) {
    return data({ ok: false, error: 'Organization not found.' }, { status: 404 });
  }

  const canManage =
    tenant.isSuperadmin || tenant.permissions.includes(OrgPermission.MEMBERS_MANAGE);
  if (!canManage) {
    return data(
      { ok: false, error: 'You do not have permission to manage members.' },
      { status: 403 },
    );
  }

  const formData = await request.formData();
  const intent = String(formData.get('intent') ?? '');

  if (intent !== 'remove-member') {
    return data({ ok: false, error: 'Unknown action.' }, { status: 400 });
  }

  const parsed = removeMemberSchema.safeParse({ userId: formData.get('userId') });
  if (!parsed.success) {
    return data({ ok: false, error: 'Invalid member ID.' }, { status: 400 });
  }

  const targetUserId = parsed.data.userId;
  if (targetUserId === currentUser.id) {
    return data(
      { ok: false, error: 'You cannot remove yourself from the organization.' },
      { status: 400 },
    );
  }

  const membership = await getUserOrganizationMembership(targetUserId, org.id);
  if (!membership) {
    return data({ ok: false, error: 'Member not found in this organization.' }, { status: 404 });
  }

  if (membership.role === 'owner') {
    return data(
      { ok: false, error: 'Organization owners cannot be removed.' },
      { status: 400 },
    );
  }

  await removeOrganizationMember(org.id, targetUserId);
  return { ok: true };
}

export default function OrgUsers({ loaderData }: Route.ComponentProps) {
  const { members, currentUserId, orgSlug, canInvite, canManage } = loaderData;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Users</h1>
          <p className="mt-1 text-zinc-600 dark:text-zinc-400">
            Manage your organization&apos;s users.
          </p>
        </div>
        {canInvite && (
          <Link
            to={`/org/${orgSlug}/users/invite`}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Invite User
          </Link>
        )}
      </div>

      <div className="mt-6 overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-700">
        <table className="min-w-full divide-y divide-zinc-200 dark:divide-zinc-700">
          <thead className="bg-zinc-50 dark:bg-zinc-800">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Member
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Role
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Joined
              </th>
              {canManage && (
                <th className="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 bg-white dark:divide-zinc-700 dark:bg-zinc-800">
            {members.map((member) => {
              const canRemove =
                canManage && member.role !== 'owner' && member.userId !== currentUserId;
              return (
                <tr key={member.id}>
                  <td className="whitespace-nowrap px-6 py-4">
                    <div>
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">
                        {member.name}
                        {member.userId === currentUserId && (
                          <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                            (you)
                          </span>
                        )}
                      </div>
                      <div className="text-sm text-zinc-500 dark:text-zinc-400">
                        {member.email}
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        member.role === 'owner'
                          ? 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200'
                          : member.role === 'admin'
                            ? 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200'
                            : 'bg-zinc-100 text-zinc-800 dark:bg-zinc-700 dark:text-zinc-200'
                      }`}
                    >
                      {member.role}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-zinc-600 dark:text-zinc-400">
                    {member.joinedAt ? new Date(member.joinedAt).toLocaleDateString() : '-'}
                  </td>
                  {canManage && (
                    <td className="whitespace-nowrap px-6 py-4 text-right text-sm">
                      {canRemove && (
                        <ConfirmAction
                          trigger={
                            <button
                              type="button"
                              className="text-red-600 hover:underline dark:text-red-400"
                            >
                              Remove
                            </button>
                          }
                          title={`Remove ${member.name}?`}
                          description={`This removes ${member.name} (${member.email}) from the organization. They will lose access immediately.`}
                          formData={{ intent: 'remove-member', userId: member.userId }}
                          confirmText="Remove Member"
                          confirmVariant="destructive"
                        />
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
