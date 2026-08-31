import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const generationJobs = sqliteTable("generation_jobs", {
  generationId: text("generation_id").notNull(),
  ownerId: text("owner_id").notNull(),
  idea: text("idea").notNull(),
  model: text("model").notNull(),
  nextBatch: integer("next_batch").notNull().default(0),
  checkpointJson: text("checkpoint_json").notNull(),
  projectJson: text("project_json"),
  status: text("status").notNull(),
  errorText: text("error_text"),
  activeBatch: integer("active_batch"),
  activeToken: text("active_token"),
  activeStartedAt: text("active_started_at"),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  pk: primaryKey({ columns: [table.generationId] }),
  ownerUpdated: index("generation_jobs_owner_updated_idx").on(table.ownerId, table.updatedAt),
  oneRunningPerOwner: uniqueIndex("generation_jobs_one_running_per_owner_idx").on(table.ownerId).where(sql`${table.status} = 'running'`),
}));

export const requestRateLimits = sqliteTable("request_rate_limits", {
  bucketKey: text("bucket_key").notNull(),
  count: integer("count").notNull(),
  resetAt: integer("reset_at").notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.bucketKey] }),
}));
