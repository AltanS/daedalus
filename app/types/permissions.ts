import { z } from 'zod';

export const OrgPermission = {
  PLAYGROUNDS_READ: 'playgrounds:read',
  PLAYGROUNDS_WRITE: 'playgrounds:write',
  PLAYGROUNDS_REVIEW: 'playgrounds:review',
  PLAYGROUNDS_ARCHIVE: 'playgrounds:archive',

  MEMBERS_INVITE: 'members:invite',
  MEMBERS_MANAGE: 'members:manage',

  SETTINGS_READ: 'settings:read',
  SETTINGS_WRITE: 'settings:write',
} as const;

export type OrgPermissionType = (typeof OrgPermission)[keyof typeof OrgPermission];

export const orgRoleSchema = z.enum(['owner', 'admin', 'member', 'viewer']);
export type OrgRole = z.infer<typeof orgRoleSchema>;

export const OrgRoleHierarchy = {
  owner: 100,
  admin: 75,
  member: 50,
  viewer: 25,
} satisfies Record<OrgRole, number>;

export const OrgRolePermissions = {
  owner: Object.values(OrgPermission),
  admin: [
    OrgPermission.PLAYGROUNDS_READ,
    OrgPermission.PLAYGROUNDS_WRITE,
    OrgPermission.PLAYGROUNDS_REVIEW,
    OrgPermission.PLAYGROUNDS_ARCHIVE,
    OrgPermission.MEMBERS_INVITE,
    OrgPermission.MEMBERS_MANAGE,
    OrgPermission.SETTINGS_READ,
    OrgPermission.SETTINGS_WRITE,
  ],
  member: [
    OrgPermission.PLAYGROUNDS_READ,
    OrgPermission.PLAYGROUNDS_WRITE,
    OrgPermission.PLAYGROUNDS_REVIEW,
    OrgPermission.PLAYGROUNDS_ARCHIVE,
    OrgPermission.SETTINGS_READ,
  ],
  viewer: [OrgPermission.PLAYGROUNDS_READ, OrgPermission.SETTINGS_READ],
} satisfies Record<OrgRole, OrgPermissionType[]>;

export function getPermissionsForRole(role: OrgRole): OrgPermissionType[] {
  return OrgRolePermissions[role] || [];
}

export function roleHasPermission(role: OrgRole, permission: OrgPermissionType): boolean {
  const permissions: readonly OrgPermissionType[] = OrgRolePermissions[role] ?? [];
  return permissions.includes(permission);
}

export function hasMinimumRole(userRole: OrgRole, requiredRole: OrgRole): boolean {
  return OrgRoleHierarchy[userRole] >= OrgRoleHierarchy[requiredRole];
}
