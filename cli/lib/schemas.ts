import { createSelectSchema } from 'drizzle-zod';
import { z } from 'zod';

import {
  apiKeys,
  organizationMembers,
  organizations,
  playgroundComments,
  playgroundReviews,
  playgroundRevisions,
  playgrounds,
  users,
  workflowOperations,
  workflows,
} from '#drizzle/schema';

import type { JsonValue } from './transport';

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const jsonObjectSchema = z.record(z.string(), jsonValueSchema);

export type DecodedJson =
  | { kind: 'null' }
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'array'; items: JsonValue[] }
  | { kind: 'object'; entries: Array<[string, JsonValue]> };

export function classifyJson(value: JsonValue): DecodedJson {
  if (z.null().safeParse(value).success) return { kind: 'null' };

  const asString = z.string().safeParse(value);
  if (asString.success) return { kind: 'string', value: asString.data };

  const asNumber = z.number().safeParse(value);
  if (asNumber.success) return { kind: 'number', value: asNumber.data };

  const asBoolean = z.boolean().safeParse(value);
  if (asBoolean.success) return { kind: 'boolean', value: asBoolean.data };

  const asArray = z.array(jsonValueSchema).safeParse(value);
  if (asArray.success) return { kind: 'array', items: asArray.data };

  return { kind: 'object', entries: Object.entries(jsonObjectSchema.parse(value)) };
}

export function hasJsonPayload(value: JsonValue): boolean {
  const decoded = classifyJson(value);
  return decoded.kind === 'object' && decoded.entries.length > 0;
}

const timestamp = z.coerce.date();
const nullableTimestamp = z.coerce.date().nullable();

export function paginatedSchema<TItem>(item: z.ZodType<TItem>) {
  return z.object({
    data: z.array(item),
    total: z.number(),
    limit: z.number(),
    offset: z.number(),
  });
}

export const workflowRowSchema = createSelectSchema(workflows, {
  context: jsonValueSchema,
  createdAt: timestamp,
  startedAt: nullableTimestamp,
  completedAt: nullableTimestamp,
});
export type WorkflowRow = z.infer<typeof workflowRowSchema>;

export const operationRowSchema = createSelectSchema(workflowOperations, {
  result: jsonValueSchema,
  createdAt: timestamp,
  startedAt: nullableTimestamp,
  completedAt: nullableTimestamp,
});
export type OperationRow = z.infer<typeof operationRowSchema>;

export const apiKeyRowSchema = createSelectSchema(apiKeys, {
  lastUsedAt: nullableTimestamp,
  expiresAt: nullableTimestamp,
  createdAt: timestamp,
}).omit({ hash: true });
export type ApiKeyRow = z.infer<typeof apiKeyRowSchema>;

export const organizationRowSchema = createSelectSchema(organizations, {
  settings: jsonValueSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type OrganizationRow = z.infer<typeof organizationRowSchema>;

export const userRowSchema = createSelectSchema(users, {
  createdAt: timestamp,
  updatedAt: timestamp,
}).omit({ password: true });
export type UserRow = z.infer<typeof userRowSchema>;

export const memberRowSchema = createSelectSchema(organizationMembers, {
  joinedAt: timestamp,
}).extend({
  user: z.object({ id: z.number(), name: z.string(), email: z.string() }),
});
export type MemberRow = z.infer<typeof memberRowSchema>;

export const playgroundReviewRowSchema = createSelectSchema(playgroundReviews, {
  decidedAt: nullableTimestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type PlaygroundReviewRow = z.infer<typeof playgroundReviewRowSchema>;

export const playgroundCommentRowSchema = createSelectSchema(playgroundComments, {
  createdAt: timestamp,
});
export type PlaygroundCommentRow = z.infer<typeof playgroundCommentRowSchema>;

export const playgroundRevisionMetaSchema = createSelectSchema(playgroundRevisions, {
  purgedAt: nullableTimestamp,
  createdAt: timestamp,
}).omit({ html: true, organizationId: true, playgroundId: true });

export const playgroundRowSchema = createSelectSchema(playgrounds, {
  tags: z.array(z.string()),
  lastCheckedAt: nullableTimestamp,
  lastSeenOnlineAt: nullableTimestamp,
  expiresAt: timestamp,
  archivedAt: nullableTimestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
}).extend({
  latestReview: playgroundReviewRowSchema.nullable().optional(),
  openCommentCount: z.number().optional(),
  viewUrl: z.string().optional(),
  previewUrl: z.string().optional(),
  downloadUrl: z.string().optional(),
});
export type PlaygroundRow = z.infer<typeof playgroundRowSchema>;

export const playgroundListSchema = paginatedSchema(playgroundRowSchema);

export const playgroundPublishSchema = z.object({
  playground: playgroundRowSchema,
  revision: playgroundRevisionMetaSchema.optional(),
  deduplicated: z.boolean().optional(),
  viewUrl: z.string(),
  previewUrl: z.string(),
  downloadUrl: z.string(),
});

export const playgroundFeedbackSchema = z.object({
  playground: z.object({
    id: z.string(),
    slug: z.string(),
    title: z.string(),
    kind: z.enum(['static', 'live']),
    currentVersion: z.number(),
    archivedAt: nullableTimestamp,
  }),
  version: z.number(),
  review: playgroundReviewRowSchema.nullable(),
  reviewStatus: z.enum(['pending', 'approved', 'changes_requested', 'cancelled', 'none']),
  comments: z.array(playgroundCommentRowSchema),
  viewUrl: z.string(),
  previewUrl: z.string(),
});

export const playgroundArchiveSchema = z.object({
  playground: playgroundRowSchema,
});

export const workflowListSchema = paginatedSchema(workflowRowSchema);
export const operationListSchema = paginatedSchema(operationRowSchema);
export const apiKeyListSchema = paginatedSchema(apiKeyRowSchema);
export const organizationListSchema = paginatedSchema(organizationRowSchema);
export const userListSchema = paginatedSchema(userRowSchema);
export const memberListSchema = paginatedSchema(memberRowSchema);

export const workflowDetailSchema = z.object({
  workflow: workflowRowSchema,
  operations: z.array(operationRowSchema).optional(),
});

export const workflowCancelSchema = z.object({ workflow: workflowRowSchema });

export const workflowStatsSchema = z.object({
  total: z.number(),
  byStatus: z.record(z.string(), z.number()),
  byType: z.record(z.string(), z.number()),
});

export const workflowTenancyAuditSchema = z.object({
  totals: z.array(z.object({ organizationId: z.string().nullable(), count: z.number() })),
  missing: z.number(),
  orphans: z.array(z.string()),
});

export const apiKeyRevokeSchema = z.object({ record: apiKeyRowSchema.nullable() });
export const userDetailSchema = z.object({ user: userRowSchema });
export const organizationDetailSchema = z.object({
  org: organizationRowSchema,
  members: z.array(memberRowSchema).optional(),
});
export const organizationDeleteSchema = z.object({ deleted: z.boolean() });

export const dbCheckSchema = z.object({
  connected: z.boolean(),
  database: z.string(),
  user: z.string(),
  serverTime: timestamp,
});

export const dbPoolSchema = z.object({
  total: z.number(),
  idle: z.number(),
  waiting: z.number(),
  instanceNote: z.string().optional(),
});

export const dbTablesSchema = z.object({
  data: z.array(z.object({ tableName: z.string(), size: z.string() })),
});

export const dbDescribeSchema = z.object({
  columns: z.array(
    z.object({
      columnName: z.string(),
      dataType: z.string(),
      isNullable: z.string(),
      columnDefault: z.string().nullable(),
    }),
  ),
});

export const dbQuerySchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())),
  fields: z.array(z.string()),
});

export const workflowContextSchema = jsonValueSchema;
