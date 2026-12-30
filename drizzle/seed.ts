// eslint-disable-next-line no-restricted-imports
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { users, organizations, organizationMembers } from './schema';
import { db, client } from './db';

const SEED_PASSWORD = 'password';

const SEED_USERS = [
  {
    email: process.env.SUPERADMIN_EMAIL || 'superadmin@example.com',
    name: 'Super Admin',
    role: 'admin' as const,
    isSuperadmin: true,
    orgRole: 'owner' as const,
  },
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
    const passwordHash = await bcrypt.hash(process.env.SUPERADMIN_PASSWORD || SEED_PASSWORD, 10);

    const [org] = await db
      .insert(organizations)
      .values({
        name: 'Default Organization',
        slug: 'default',
      })
      .onConflictDoNothing()
      .returning();

    const orgId =
      org?.id ??
      (
        await db.query.organizations.findFirst({
          where: eq(organizations.slug, 'default'),
        })
      )?.id;

    if (!orgId) {
      throw new Error('Failed to create or find default organization');
    }

    for (const seedUser of SEED_USERS) {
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
    await client.end();
  }
}

main();
