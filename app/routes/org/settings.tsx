import * as React from 'react';
import type { Route } from './+types/settings';
import { Form, data, useNavigation } from 'react-router';
import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { orgContext } from '#app/middleware/context';
import { getUser } from '#app/middleware/helpers';
import { getTenant } from '#app/middleware/tenant';
import { createApiKey, listApiKeys, revokeApiKey } from '#app/models/api-keys.server';
import { updateOrganization } from '#app/models/organizations.server';
import { OrgPermission } from '#app/types/permissions';
import { ConfirmAction } from '#app/components/confirm-action';
import { formatRelativeTime } from '#app/components/playground-badges';
import { RouteErrorBoundary } from '#app/components/route-error-boundary';
import { Badge } from '#app/components/ui/badge';
import { Button } from '#app/components/ui/button';

export { RouteErrorBoundary as ErrorBoundary };

export const handle = {
  title: 'Settings',
};

export function meta() {
  return [{ title: 'Settings | Daedalus' }];
}

const updateOrgSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Organization name must be at least 2 characters.')
    .max(100, 'Organization name must be 100 characters or fewer.'),
});

const createKeySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'API key name is required.')
    .max(100, 'API key name must be 100 characters or fewer.'),
});

export async function loader({ context }: Route.LoaderArgs) {
  const org = context.get(orgContext);
  const tenant = getTenant(context);

  if (!org) {
    throw new Response('Organization not found', { status: 404 });
  }

  const canEdit =
    tenant.isSuperadmin || tenant.permissions.includes(OrgPermission.SETTINGS_WRITE);
  const canManageApiKeys =
    tenant.isSuperadmin || tenant.orgRole === 'owner' || tenant.orgRole === 'admin';

  const keyList = canManageApiKeys
    ? await listApiKeys({ orgId: tenant.orgId }, { limit: 100, offset: 0 })
    : { rows: [], total: 0 };

  return {
    org: { id: org.id, name: org.name, slug: org.slug },
    canEdit,
    canManageApiKeys,
    apiKeys: keyList.rows.map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      revoked: k.revoked,
      lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
      expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
      createdAt: k.createdAt.toISOString(),
    })),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const org = context.get(orgContext);
  const tenant = getTenant(context);
  const user = getUser(context);

  if (!org) {
    return data({ ok: false as const, intent: '', error: 'Organization not found.' }, { status: 404 });
  }

  const formData = await request.formData();
  const intent = String(formData.get('intent') ?? '');

  if (intent === 'update-org') {
    const canEdit =
      tenant.isSuperadmin || tenant.permissions.includes(OrgPermission.SETTINGS_WRITE);
    if (!canEdit) {
      return data(
        {
          ok: false as const,
          intent: 'update-org' as const,
          error: 'You do not have permission to edit settings.',
        },
        { status: 403 },
      );
    }

    const parsed = updateOrgSchema.safeParse({ name: formData.get('name') });
    if (!parsed.success) {
      return data(
        {
          ok: false as const,
          intent: 'update-org' as const,
          error: parsed.error.issues[0]?.message ?? 'Invalid organization name.',
        },
        { status: 400 },
      );
    }

    await updateOrganization(org.id, { name: parsed.data.name });
    return {
      ok: true as const,
      intent: 'update-org' as const,
      message: 'Organization settings saved.',
    };
  }

  const canManageApiKeys =
    tenant.isSuperadmin || tenant.orgRole === 'owner' || tenant.orgRole === 'admin';

  if (intent === 'create-api-key') {
    if (!canManageApiKeys) {
      return data(
        {
          ok: false as const,
          intent: 'create-api-key' as const,
          error: 'Only organization admins can create API keys.',
        },
        { status: 403 },
      );
    }

    const parsed = createKeySchema.safeParse({ name: formData.get('name') });
    if (!parsed.success) {
      return data(
        {
          ok: false as const,
          intent: 'create-api-key' as const,
          error: parsed.error.issues[0]?.message ?? 'Invalid API key name.',
        },
        { status: 400 },
      );
    }

    const { key, record } = await createApiKey(
      { orgId: tenant.orgId },
      { name: parsed.data.name, createdBy: user.id },
    );

    return {
      ok: true as const,
      intent: 'create-api-key' as const,
      createdKey: {
        key,
        name: record.name,
        prefix: record.prefix,
      },
    };
  }

  if (intent === 'revoke-api-key') {
    if (!canManageApiKeys) {
      return data(
        {
          ok: false as const,
          intent: 'revoke-api-key' as const,
          error: 'Only organization admins can revoke API keys.',
        },
        { status: 403 },
      );
    }

    const keyId = String(formData.get('keyId') ?? '');
    if (!keyId) {
      return data(
        { ok: false as const, intent: 'revoke-api-key' as const, error: 'Missing API key ID.' },
        { status: 400 },
      );
    }

    const revoked = await revokeApiKey({ orgId: tenant.orgId }, keyId);
    if (!revoked) {
      return data(
        { ok: false as const, intent: 'revoke-api-key' as const, error: 'API key not found.' },
        { status: 404 },
      );
    }

    return {
      ok: true as const,
      intent: 'revoke-api-key' as const,
      message: `Revoked API key "${revoked.name}".`,
    };
  }

  return data({ ok: false as const, intent, error: 'Unknown action.' }, { status: 400 });
}

export default function OrgSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { org, canEdit, canManageApiKeys, apiKeys } = loaderData;
  const navigation = useNavigation();
  const [newKeyName, setNewKeyName] = React.useState('');
  const [copiedSecret, setCopiedSecret] = React.useState(false);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  React.useEffect(() => {
    if (actionData?.ok && actionData.intent === 'create-api-key') {
      // oxlint-disable-next-line react/set-state-in-effect -- clear key name input after server creates the key
      setNewKeyName('');
      // oxlint-disable-next-line react/set-state-in-effect -- reset copied status when a brand-new key is shown
      setCopiedSecret(false);
    }
  }, [actionData]);

  const submittingIntent =
    navigation.state === 'submitting' ? String(navigation.formData?.get('intent') ?? '') : '';
  const isUpdatingOrg = submittingIntent === 'update-org';
  const isCreatingKey = submittingIntent === 'create-api-key';

  const createdKey =
    actionData?.ok && actionData.intent === 'create-api-key' ? actionData.createdKey : null;

  const handleCopySecret = async (secret: string) => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopiedSecret(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedSecret(false);
        copyTimerRef.current = null;
      }, 2500);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
          Organization Settings
        </h1>
        <p className="mt-1 text-zinc-600 dark:text-zinc-400">
          Manage your organization details and agent API keys.
        </p>
      </div>

      {/* General Settings */}
      <div className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-700 dark:bg-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">General</h2>

        {actionData && actionData.intent === 'update-org' && !actionData.ok && (
          <div className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300">
            {actionData.error}
          </div>
        )}
        {actionData && actionData.intent === 'update-org' && actionData.ok && (
          <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/60 dark:text-emerald-300">
            {actionData.message}
          </div>
        )}

        <Form method="post" className="mt-4 max-w-lg space-y-4">
          <input type="hidden" name="intent" value="update-org" />
          <div>
            <label
              htmlFor="org-name"
              className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
            >
              Organization Name
            </label>
            <input
              key={org.name}
              id="org-name"
              name="name"
              type="text"
              required
              minLength={2}
              maxLength={100}
              defaultValue={org.name}
              disabled={!canEdit}
              className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm disabled:bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:disabled:bg-zinc-800"
            />
          </div>
          <div>
            <label
              htmlFor="org-slug"
              className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
            >
              URL Slug
            </label>
            <input
              id="org-slug"
              type="text"
              defaultValue={org.slug}
              disabled
              className="mt-1 block w-full rounded-md border border-zinc-300 bg-zinc-100 px-3 py-2 text-sm text-zinc-600 shadow-sm dark:border-zinc-600 dark:bg-zinc-900/60 dark:text-zinc-400"
            />
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Slug cannot be changed after creation.
            </p>
          </div>

          {canEdit ? (
            <Button type="submit" disabled={isUpdatingOrg}>
              {isUpdatingOrg && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isUpdatingOrg ? 'Saving...' : 'Save Changes'}
            </Button>
          ) : (
            <p className="text-sm text-amber-600 dark:text-amber-400">
              You don&apos;t have permission to edit settings.
            </p>
          )}
        </Form>
      </div>

      {/* API Keys (Org Admins / Owners) */}
      {canManageApiKeys && (
        <div className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-700 dark:bg-zinc-800">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                <KeyRound className="h-5 w-5" />
                API Keys
              </h2>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                Create scoped bearer keys for CLI tools and MCP agents publishing into this
                organization.
              </p>
            </div>
          </div>

          {actionData && actionData.intent === 'create-api-key' && !actionData.ok && (
            <div className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-300">
              {actionData.error}
            </div>
          )}

          {createdKey && (
            <div className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-800 dark:bg-emerald-950/60">
              <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                API key &ldquo;{createdKey.name}&rdquo; created
              </p>
              <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">
                Copy this secret now. For security, it will not be shown again.
              </p>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="flex-1 overflow-x-auto rounded border border-emerald-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 dark:border-emerald-900 dark:bg-zinc-950 dark:text-zinc-100">
                  {createdKey.key}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void handleCopySecret(createdKey.key);
                  }}
                >
                  {copiedSecret ? (
                    <>
                      <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="mr-1.5 h-3.5 w-3.5" />
                      Copy key
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}

          <Form method="post" className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-end">
            <input type="hidden" name="intent" value="create-api-key" />
            <div className="flex-1 max-w-md">
              <label
                htmlFor="api-key-name"
                className="block text-sm font-medium text-zinc-700 dark:text-zinc-300"
              >
                New Key Name
              </label>
              <input
                id="api-key-name"
                name="name"
                type="text"
                required
                maxLength={100}
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="e.g. dev-workstation-mcp"
                className="mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-sm dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <Button type="submit" disabled={isCreatingKey}>
              {isCreatingKey ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-1.5 h-4 w-4" />
              )}
              {isCreatingKey ? 'Creating...' : 'Create API Key'}
            </Button>
          </Form>

          <div className="mt-6">
            {apiKeys.length === 0 ? (
              <p className="rounded-md border border-dashed border-zinc-200 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                No API keys created yet.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-700">
                <table className="min-w-full divide-y divide-zinc-200 text-sm dark:divide-zinc-700">
                  <thead className="bg-zinc-50 dark:bg-zinc-900/60">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Name
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Prefix
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Status
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Last Used
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Created
                      </th>
                      <th className="px-4 py-2.5 text-right text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 bg-white dark:divide-zinc-700 dark:bg-zinc-800">
                    {apiKeys.map((apiKey) => (
                      <tr key={apiKey.id}>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                          {apiKey.name}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-xs text-zinc-800 dark:bg-zinc-700 dark:text-zinc-200">
                            {apiKey.prefix}...
                          </code>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          {apiKey.revoked ? (
                            <Badge variant="destructive">Revoked</Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            >
                              Active
                            </Badge>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-zinc-600 dark:text-zinc-400">
                          {apiKey.lastUsedAt ? formatRelativeTime(apiKey.lastUsedAt) : 'Never'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-zinc-600 dark:text-zinc-400">
                          {new Date(apiKey.createdAt).toLocaleDateString()}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          {!apiKey.revoked && (
                            <ConfirmAction
                              trigger={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                                >
                                  <Trash2 className="mr-1 h-3.5 w-3.5" />
                                  Revoke
                                </Button>
                              }
                              title={`Revoke "${apiKey.name}"?`}
                              description={`Any agents or scripts using key ${apiKey.prefix}... will immediately lose access. This cannot be undone.`}
                              formData={{ intent: 'revoke-api-key', keyId: apiKey.id }}
                              confirmText="Revoke Key"
                              confirmVariant="destructive"
                            />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
