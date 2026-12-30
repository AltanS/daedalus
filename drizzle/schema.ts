import type { RoleType, OrgRoleType } from '#drizzle/types/enums';
import { relations, type InferInsertModel, type InferSelectModel } from 'drizzle-orm';
import {
  pgTable,
  serial,
  text,
  integer,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  boolean,
  uuid,
  unique,
} from 'drizzle-orm/pg-core';

// Workflow tables from the orchestrator package.
// These have no organizationId column — host-app code that needs tenant scope
// filters via the JSONB `context->>'organizationId'` field.
import {
  workflows as _workflows,
  workflowOperations as _workflowOperations,
  workflowLocks as _workflowLocks,
} from '@sprqvntrs/workflows/schema';

export const workflows = _workflows;
export const workflowOperations = _workflowOperations;
export const workflowLocks = _workflowLocks;

export type PlaygroundKind = 'static' | 'live';
export type PlaygroundHealthStatus = 'online' | 'offline' | 'unknown';
export type PlaygroundReviewStatus = 'pending' | 'approved' | 'changes_requested' | 'cancelled';
export type PlaygroundCommentAuthorType = 'human' | 'agent';
export type PlaygroundViewport = 'full' | 'desktop' | 'tablet' | 'mobile';

// =============================================================================
// Organizations (Multi-Tenancy Core)
// =============================================================================

export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    settings: jsonb('settings').default({}).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [uniqueIndex('organizations_slug_idx').on(table.slug)],
);

export type InsertOrganization = InferInsertModel<typeof organizations>;
export type SelectOrganization = InferSelectModel<typeof organizations>;

export const organizationsRelations = relations(organizations, ({ many }) => ({
  members: many(organizationMembers),
  workflows: many(workflows),
  apiKeys: many(apiKeys),
  playgrounds: many(playgrounds),
  playgroundRevisions: many(playgroundRevisions),
  playgroundReviews: many(playgroundReviews),
  playgroundComments: many(playgroundComments),
}));

// =============================================================================
// Organization Members
// =============================================================================

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<OrgRoleType>().notNull().default('member'),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (table) => [
    unique('org_members_unique').on(table.organizationId, table.userId),
    index('org_members_user_idx').on(table.userId),
    index('org_members_org_idx').on(table.organizationId),
  ],
);

export type InsertOrganizationMember = InferInsertModel<typeof organizationMembers>;
export type SelectOrganizationMember = InferSelectModel<typeof organizationMembers>;

export const organizationMembersRelations = relations(organizationMembers, ({ one }) => ({
  organization: one(organizations, {
    fields: [organizationMembers.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [organizationMembers.userId],
    references: [users.id],
  }),
}));

// =============================================================================
// Users (Global - Not Tenant-Scoped)
// =============================================================================

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').unique().notNull(),
  deactivated: boolean('deactivated').default(false).notNull(),
  name: text('name').notNull(),
  password: text('password').notNull(),
  role: text('role').$type<RoleType>().default('editor').notNull(),
  isSuperadmin: boolean('is_superadmin').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export type InsertUser = InferInsertModel<typeof users>;
export type SelectUser = InferSelectModel<typeof users>;

export const usersRelations = relations(users, ({ many }) => ({
  organizationMemberships: many(organizationMembers),
  createdApiKeys: many(apiKeys),
  decidedReviews: many(playgroundReviews),
}));

// =============================================================================
// API Keys (Tenant-Scoped)
// =============================================================================

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    hash: text('hash').notNull(),
    lastUsedAt: timestamp('last_used_at'),
    expiresAt: timestamp('expires_at'),
    revoked: boolean('revoked').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    index('api_keys_org_idx').on(table.organizationId),
    index('api_keys_prefix_idx').on(table.prefix),
  ],
);

export type InsertApiKey = InferInsertModel<typeof apiKeys>;
export type SelectApiKey = InferSelectModel<typeof apiKeys>;

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  organization: one(organizations, {
    fields: [apiKeys.organizationId],
    references: [organizations.id],
  }),
  creator: one(users, {
    fields: [apiKeys.createdBy],
    references: [users.id],
  }),
}));

// =============================================================================
// Playgrounds (Tenant-Scoped; Slugs Globally Unique for Subdomain Origin Safety)
// =============================================================================

export const playgrounds = pgTable(
  'playgrounds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    summary: text('summary').default('').notNull(),
    kind: text('kind').$type<PlaygroundKind>().notNull(),
    project: text('project'),
    tags: jsonb('tags').$type<string[]>().default([]).notNull(),
    sourceMachine: text('source_machine'),
    sourceAgent: text('source_agent'),
    sourceSession: text('source_session'),
    targetUrl: text('target_url'),
    stopHint: text('stop_hint'),
    healthStatus: text('health_status')
      .$type<PlaygroundHealthStatus>()
      .default('unknown')
      .notNull(),
    lastCheckedAt: timestamp('last_checked_at'),
    lastSeenOnlineAt: timestamp('last_seen_online_at'),
    keepForever: boolean('keep_forever').default(false).notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    archivedAt: timestamp('archived_at'),
    currentVersion: integer('current_version').default(0).notNull(),
    createdByKeyId: uuid('created_by_key_id').references(() => apiKeys.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('playgrounds_org_idx').on(table.organizationId),
    index('playgrounds_org_updated_idx').on(table.organizationId, table.updatedAt),
    index('playgrounds_org_project_idx').on(table.organizationId, table.project),
    index('playgrounds_kind_archived_idx').on(table.kind, table.archivedAt),
  ],
);

export type InsertPlayground = InferInsertModel<typeof playgrounds>;
export type SelectPlayground = InferSelectModel<typeof playgrounds>;

export const playgroundsRelations = relations(playgrounds, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [playgrounds.organizationId],
    references: [organizations.id],
  }),
  createdByKey: one(apiKeys, {
    fields: [playgrounds.createdByKeyId],
    references: [apiKeys.id],
  }),
  revisions: many(playgroundRevisions),
  reviews: many(playgroundReviews),
  comments: many(playgroundComments),
}));

// =============================================================================
// Playground Revisions (Versioned Single-File HTML Snapshots)
// =============================================================================

export const playgroundRevisions = pgTable(
  'playground_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    playgroundId: uuid('playground_id')
      .notNull()
      .references(() => playgrounds.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    html: text('html').notNull(),
    changelog: text('changelog'),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    purgedAt: timestamp('purged_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    unique('playground_revisions_unique_version').on(table.playgroundId, table.version),
    index('playground_revisions_org_idx').on(table.organizationId),
    index('playground_revisions_playground_idx').on(table.playgroundId, table.version),
  ],
);

export type InsertPlaygroundRevision = InferInsertModel<typeof playgroundRevisions>;
export type SelectPlaygroundRevision = InferSelectModel<typeof playgroundRevisions>;

export const playgroundRevisionsRelations = relations(playgroundRevisions, ({ one }) => ({
  organization: one(organizations, {
    fields: [playgroundRevisions.organizationId],
    references: [organizations.id],
  }),
  playground: one(playgrounds, {
    fields: [playgroundRevisions.playgroundId],
    references: [playgrounds.id],
  }),
}));

// =============================================================================
// Playground Reviews (Version-Bound Review Requests + MCP Tasks Store)
// =============================================================================

export const playgroundReviews = pgTable(
  'playground_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    playgroundId: uuid('playground_id')
      .notNull()
      .references(() => playgrounds.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    prompt: text('prompt').default('').notNull(),
    status: text('status').$type<PlaygroundReviewStatus>().default('pending').notNull(),
    decisionNote: text('decision_note'),
    decidedByUserId: integer('decided_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('playground_reviews_org_idx').on(table.organizationId),
    index('playground_reviews_playground_version_idx').on(table.playgroundId, table.version),
    index('playground_reviews_status_idx').on(table.organizationId, table.status),
  ],
);

export type InsertPlaygroundReview = InferInsertModel<typeof playgroundReviews>;
export type SelectPlaygroundReview = InferSelectModel<typeof playgroundReviews>;

export const playgroundReviewsRelations = relations(playgroundReviews, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [playgroundReviews.organizationId],
    references: [organizations.id],
  }),
  playground: one(playgrounds, {
    fields: [playgroundReviews.playgroundId],
    references: [playgrounds.id],
  }),
  decidedBy: one(users, {
    fields: [playgroundReviews.decidedByUserId],
    references: [users.id],
  }),
  comments: many(playgroundComments),
}));

// =============================================================================
// Playground Comments (Version-Bound Human & Agent Discussion)
// =============================================================================

export const playgroundComments = pgTable(
  'playground_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    playgroundId: uuid('playground_id')
      .notNull()
      .references(() => playgrounds.id, { onDelete: 'cascade' }),
    reviewId: uuid('review_id').references(() => playgroundReviews.id, {
      onDelete: 'set null',
    }),
    version: integer('version').notNull(),
    authorType: text('author_type').$type<PlaygroundCommentAuthorType>().notNull(),
    authorName: text('author_name').notNull(),
    body: text('body').notNull(),
    viewport: text('viewport').$type<PlaygroundViewport>(),
    resolved: boolean('resolved').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('playground_comments_org_idx').on(table.organizationId),
    index('playground_comments_playground_idx').on(table.playgroundId, table.createdAt),
  ],
);

export type InsertPlaygroundComment = InferInsertModel<typeof playgroundComments>;
export type SelectPlaygroundComment = InferSelectModel<typeof playgroundComments>;

export const playgroundCommentsRelations = relations(playgroundComments, ({ one }) => ({
  organization: one(organizations, {
    fields: [playgroundComments.organizationId],
    references: [organizations.id],
  }),
  playground: one(playgrounds, {
    fields: [playgroundComments.playgroundId],
    references: [playgrounds.id],
  }),
  review: one(playgroundReviews, {
    fields: [playgroundComments.reviewId],
    references: [playgroundReviews.id],
  }),
}));

// =============================================================================
// Data Migrations (Global — tracks applied data migrations per environment)
// =============================================================================

export const dataMigrations = pgTable('data_migrations', {
  name: text('name').primaryKey(),
  appliedAt: timestamp('applied_at').defaultNow().notNull(),
});

export type InsertDataMigration = InferInsertModel<typeof dataMigrations>;
export type SelectDataMigration = InferSelectModel<typeof dataMigrations>;
