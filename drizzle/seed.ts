// eslint-disable-next-line no-restricted-imports
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { users, organizations, organizationMembers } from './schema';
import { db, closePool } from './db';

const SEED_PASSWORD = 'password';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const SUPERADMIN_SEED = {
  email: process.env.SUPERADMIN_EMAIL?.trim() || 'superadmin@example.com',
  name: 'Super Admin',
  role: 'admin' as const,
  isSuperadmin: true,
  orgRole: 'owner' as const,
};

const DEV_ONLY_USERS = [
  {
    email: 'orgowner@example.com',
    name: 'Org Owner',
    role: 'admin' as const,
    isSuperadmin: false,
    orgRole: 'owner' as const,
  },
  {
    email: 'orgadmin@example.com',
    name: 'Org Admin',
    role: 'admin' as const,
    isSuperadmin: false,
    orgRole: 'admin' as const,
  },
  {
    email: 'orguser@example.com',
    name: 'Org User',
    role: 'editor' as const,
    isSuperadmin: false,
    orgRole: 'member' as const,
  },
  {
    email: 'viewer@example.com',
    name: 'Viewer',
    role: 'editor' as const,
    isSuperadmin: false,
    orgRole: 'viewer' as const,
  },
] as const;

async function main() {
  try {
    console.log('Seeding Daedalus database...');
    const defaultOrgSlug = process.env.DEFAULT_ORG_SLUG?.trim() || 'default';
    const defaultOrgName = process.env.DEFAULT_ORG_NAME?.trim() || 'Default Organization';

    const [org] = await db
      .insert(organizations)
      .values({
        name: defaultOrgName,
        slug: defaultOrgSlug,
      })
      .onConflictDoNothing()
      .returning();

    const orgId =
      org?.id ??
      (
        await db.query.organizations.findFirst({
          where: eq(organizations.slug, defaultOrgSlug),
        })
      )?.id;

    if (!orgId) {
      throw new Error(`Failed to create or find default organization (${defaultOrgSlug})`);
    }

    const explicitPassword = process.env.SUPERADMIN_PASSWORD?.trim();
    if (IS_PRODUCTION && !explicitPassword) {
      console.log('Production seed: SUPERADMIN_PASSWORD not set, skipping user creation.');
      return;
    }

    const passwordHash = await bcrypt.hash(explicitPassword || SEED_PASSWORD, 10);
    const seedUsers = IS_PRODUCTION ? [SUPERADMIN_SEED] : [SUPERADMIN_SEED, ...DEV_ONLY_USERS];

    for (const seedUser of seedUsers) {
      const [created] = await db
        .insert(users)
        .values({
          email: seedUser.email,
          name: seedUser.name,
          password: passwordHash,
          role: seedUser.role,
          isSuperadmin: seedUser.isSuperadmin,
        })
        .onConflictDoNothing()
        .returning();

      const userId =
        created?.id ??
        (
          await db.query.users.findFirst({
            where: eq(users.email, seedUser.email),
          })
        )?.id;

      if (userId) {
        await db
          .insert(organizationMembers)
          .values({
            userId,
            organizationId: orgId,
            role: seedUser.orgRole,
          })
          .onConflictDoNothing();
      }

      if (created) {
        const label = seedUser.isSuperadmin ? 'superadmin' : `org ${seedUser.orgRole}`;
        console.log(`Created ${label}: ${created.email}`);
      }
    }

    console.log('Database seeded successfully.');
  } catch (error) {
    console.error('Error seeding database:', error);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

main();
