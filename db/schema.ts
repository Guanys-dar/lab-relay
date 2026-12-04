import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  codeUrl: text("code_url").notNull(),
  codeRevision: text("code_revision").notNull(),
  datasetUrl: text("dataset_url").notNull(),
  datasetRevision: text("dataset_revision").notNull(),
  environment: text("environment").notNull(),
  command: text("command").notNull(),
  gpuType: text("gpu_type").notNull(),
  gpuCount: integer("gpu_count").notNull(),
  vramGb: integer("vram_gb").notNull(),
  estimatedHours: real("estimated_hours").notNull(),
  maxHours: real("max_hours").notNull(),
  deadline: text("deadline"),
  resultRequirement: text("result_requirement").notNull(),
  ownerId: text("owner_id").notNull(),
  ownerName: text("owner_name").notNull(),
  assigneeId: text("assignee_id"),
  assigneeName: text("assignee_name"),
  status: text("status").notNull().default("open"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  resultUrl: text("result_url"),
  resultNote: text("result_note"),
  version: integer("version").notNull().default(0),
  mutationId: text("mutation_id").notNull(),
}, (table) => [index("tasks_status_created_idx").on(table.status, table.createdAt)]);

export const taskEvents = sqliteTable("task_events", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull().references(() => tasks.id),
  taskVersion: integer("task_version").notNull().default(0),
  actorName: text("actor_name").notNull(),
  type: text("type").notNull(),
  body: text("body").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("task_events_task_created_idx").on(table.taskId, table.createdAt)]);

export const identities = sqliteTable("identities", {
  id: text("id").primaryKey(),
  displayName: text("display_name").notNull(),
  recoveryHash: text("recovery_hash").notNull().unique(),
  createdAt: integer("created_at").notNull(),
});

export const identitySessions = sqliteTable("identity_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
}, (table) => [index("identity_sessions_user_idx").on(table.userId), index("identity_sessions_expiry_idx").on(table.expiresAt)]);

export const identityRateLimits = sqliteTable("identity_rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: integer("reset_at").notNull(),
}, (table) => [index("identity_rate_limits_expiry_idx").on(table.resetAt)]);
