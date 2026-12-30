/**
 * E2E scenarios for the tenant-db wrapper against the Daedalus `playgrounds` table.
 *
 * Usage: bun scripts/e2e-tenant-db.ts
 */

import { eq } from 'drizzle-orm';
import { asTenantRows, getRawDb, tenantDb } from '#drizzle/tenant-db';
import { closePool } from '#drizzle/db';
import { organizations, playgrounds } from '#drizzle/schema';

const SUITE = 'tenant-db E2E (Daedalus)';
let failed = 0;
let testOrgAId: string | null = null;
let testOrgBId: string | null = null;

function ok(name: string): void {
  console.log(`  ✓ ${name}`);
}

function fail(name: string, detail: string): void {
  failed += 1;
  console.log(`  ✗ ${name}\n      ${detail}`);
}

async function setup(): Promise<{ orgA: string; orgB: string }> {
  const db = getRawDb();
  const suffix = `e2e-${Date.now()}`;
  const [a] = await db
    .insert(organizations)
    .values({ name: `Org A ${suffix}`, slug: `org-a-${suffix}` })
    .returning();
  const [b] = await db
    .insert(organizations)
    .values({ name: `Org B ${suffix}`, slug: `org-b-${suffix}` })
    .returning();
  if (!a || !b) throw new Error('Failed to create test orgs');
  testOrgAId = a.id;
  testOrgBId = b.id;
  return { orgA: a.id, orgB: b.id };
}

async function cleanup(): Promise<void> {
  const db = getRawDb();
  if (testOrgAId) await db.delete(organizations).where(eq(organizations.id, testOrgAId));
  if (testOrgBId) await db.delete(organizations).where(eq(organizations.id, testOrgBId));
}

async function main(): Promise<void> {
  console.log(`[${SUITE}] starting`);
  const expiresAt = new Date(Date.now() + 86_400_000);
  try {
    const { orgA, orgB } = await setup();
    const tdbA = tenantDb({ orgId: orgA });
    const tdbB = tenantDb({ orgId: orgB });
    const ts = Date.now();

    const [rowA] = await tdbA
      .insert(playgrounds, { slug: `a-${ts}`, title: 'A-only', kind: 'static', expiresAt })
      .returning();
    const [rowB] = await tdbB
      .insert(playgrounds, { slug: `b-${ts}`, title: 'B-only', kind: 'static', expiresAt })
      .returning();

    if (rowA?.organizationId === orgA && rowB?.organizationId === orgB) ok('insert auto-stamps orgId');
    else fail('insert auto-stamps orgId', 'mismatch');

    const aRows = asTenantRows(playgrounds, await tdbA.select(playgrounds));
    if (aRows.length === 1 && aRows[0]?.organizationId === orgA) ok('select isolates tenant');
    else fail('select isolates tenant', `got ${aRows.length} rows`);

    await tdbA.update(playgrounds, eq(playgrounds.id, rowB!.id), { title: 'PWNED' });
    const [bAfter] = await getRawDb()
      .select()
      .from(playgrounds)
      .where(eq(playgrounds.id, rowB!.id))
      .limit(1);
    if (bAfter?.title === 'B-only') ok('cross-tenant UPDATE is a no-op');
    else fail('cross-tenant UPDATE is a no-op', `title=${bAfter?.title}`);

    // SAFETY: intentionally construct a forbidden payload to exercise runtime organizationId strip.
    const smuggled = { title: 'updated', organizationId: orgB } as never;
    await tdbA.update(playgrounds, eq(playgrounds.id, rowA!.id), smuggled);
    const [aAfter] = await getRawDb()
      .select()
      .from(playgrounds)
      .where(eq(playgrounds.id, rowA!.id))
      .limit(1);
    if (aAfter?.organizationId === orgA && aAfter.title === 'updated') {
      ok('organizationId stripped from UPDATE values');
    } else {
      fail('organizationId stripped from UPDATE values', `orgId=${aAfter?.organizationId}`);
    }
  } finally {
    await cleanup();
    await closePool();
  }

  if (failed === 0) {
    console.log(`[${SUITE}] ALL PASS`);
    process.exit(0);
  }
  console.log(`[${SUITE}] ${failed} FAILURE(S)`);
  process.exit(1);
}

main().catch(async (cause) => {
  console.error(`[${SUITE}] ERROR:`, cause);
  await cleanup().catch(() => undefined);
  await closePool().catch(() => undefined);
  process.exit(1);
});
