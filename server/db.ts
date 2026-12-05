import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ActorVia,
  ClaimPlan,
  GpuAvailabilityStatus,
  GpuProfile,
  Invite,
  PersonalToken,
  PrecheckReport,
  PublisherPledges,
  Quest,
  QuestEvent,
  QuestEventType,
  QuestFlag,
  QuestPhase,
  QuestProgress,
  QuestSpec,
  QuestState,
  ReturnInfo,
  Submission,
  User,
  UserRole,
  WebhookConfig,
  WebhookEventType,
  WebhookProvider,
} from "../shared";

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  title: string | null;
  password_hash: string;
  created_at: string;
}

export interface WebhookRecord {
  config: WebhookConfig;
  secret: string | null;
}

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    const resolved = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new DatabaseSync(dbPath, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });

  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");

  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sequences (
      name TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
      title TEXT,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY,
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
      note TEXT,
      expires_at TEXT NOT NULL,
      used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invites_created_by ON invites(created_by);

    CREATE TABLE IF NOT EXISTS tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      last_used_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);

    CREATE TABLE IF NOT EXISTS gpus (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT,
      gpu_model TEXT NOT NULL,
      gpu_count INTEGER NOT NULL CHECK (gpu_count >= 1),
      vram_gb REAL NOT NULL CHECK (vram_gb > 0),
      free_disk_gb REAL NOT NULL CHECK (free_disk_gb >= 0),
      status TEXT NOT NULL CHECK (status IN ('idle_now', 'idle_nights', 'queued', 'busy')),
      note TEXT,
      cached_datasets_json TEXT NOT NULL DEFAULT '[]',
      visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
      updated_at TEXT NOT NULL,
      updated_via TEXT NOT NULL CHECK (updated_via IN ('human', 'agent'))
    );
    CREATE INDEX IF NOT EXISTS idx_gpus_user ON gpus(user_id);
    CREATE INDEX IF NOT EXISTS idx_gpus_status ON gpus(status, visible);

    CREATE TABLE IF NOT EXISTS quests (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      assignee_gpu_id TEXT REFERENCES gpus(id) ON DELETE SET NULL,
      state TEXT NOT NULL CHECK (state IN ('draft', 'open', 'claimed', 'reviewing', 'done', 'cancelled')),
      phase TEXT CHECK (phase IS NULL OR phase IN ('preparing', 'queued', 'smoking', 'running', 'collecting')),
      flags_json TEXT NOT NULL DEFAULT '[]',
      claim_plan TEXT CHECK (claim_plan IS NULL OR claim_plan IN ('immediate', 'queued', 'tonight', 'weekend')),
      claim_note TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      spec_json TEXT NOT NULL,
      pledges_json TEXT NOT NULL,
      parent_quest_id TEXT REFERENCES quests(id) ON DELETE SET NULL,
      reuses_env_from TEXT,
      latest_precheck_json TEXT,
      return_info_json TEXT,
      progress_json TEXT,
      submission_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      published_at TEXT,
      claimed_at TEXT,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_quests_state ON quests(state, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_quests_owner ON quests(owner_id);
    CREATE INDEX IF NOT EXISTS idx_quests_assignee ON quests(assignee_id);

    CREATE TABLE IF NOT EXISTS quest_events (
      id TEXT PRIMARY KEY,
      quest_id TEXT NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload_json TEXT,
      via TEXT NOT NULL CHECK (via IN ('human', 'agent')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quest_events_quest ON quest_events(quest_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('feishu', 'generic')),
      url TEXT NOT NULL,
      secret TEXT,
      events_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      last_triggered_at TEXT,
      last_status_code INTEGER,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_webhooks_user ON webhooks(user_id);
    CREATE INDEX IF NOT EXISTS idx_webhooks_enabled ON webhooks(enabled);
  `);
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error when already rolled back
    }
    throw err;
  }
}

export function nextQuestId(db: DatabaseSync): string {
  db.prepare(
    `INSERT INTO sequences (name, value) VALUES ('quest', 1)
     ON CONFLICT(name) DO UPDATE SET value = value + 1`,
  ).run();
  const row = db
    .prepare("SELECT value FROM sequences WHERE name = 'quest'")
    .get() as { value: number };
  return `LR-${String(row.value).padStart(4, "0")}`;
}

export function syncQuestSequence(db: DatabaseSync, minValue: number): void {
  db.prepare(
    `INSERT INTO sequences (name, value) VALUES ('quest', ?)
     ON CONFLICT(name) DO UPDATE SET value = MAX(value, excluded.value)`,
  ).run(minValue);
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapUserRow(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role as UserRole,
    ...(row.title ? { title: String(row.title) } : {}),
    createdAt: String(row.created_at),
  };
}

export function getUserCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number };
  return Number(row.cnt);
}

export function getUserById(db: DatabaseSync, id: string): User | null {
  const row = db
    .prepare("SELECT id, username, display_name, role, title, created_at FROM users WHERE id = ?")
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserRowByUsername(db: DatabaseSync, username: string): UserRow | null {
  const row = db
    .prepare(
      "SELECT id, username, display_name, role, title, password_hash, created_at FROM users WHERE username = ?",
    )
    .get(username) as UserRow | undefined;
  return row ?? null;
}

export function listUsers(db: DatabaseSync): User[] {
  const rows = db
    .prepare(
      `SELECT id, username, display_name, role, title, created_at
       FROM users
       ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, created_at ASC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapUserRow);
}

export function mapInviteRow(row: Record<string, unknown>): Invite {
  return {
    code: String(row.code),
    createdBy: String(row.created_by),
    ...(row.created_by_name ? { createdByName: String(row.created_by_name) } : {}),
    role: row.role as UserRole,
    ...(row.note ? { note: String(row.note) } : {}),
    expiresAt: String(row.expires_at),
    usedBy: row.used_by ? String(row.used_by) : null,
    usedByName: row.used_by_name ? String(row.used_by_name) : null,
    usedAt: row.used_at ? String(row.used_at) : null,
    createdAt: String(row.created_at),
  };
}

export function listInvites(db: DatabaseSync): Invite[] {
  const rows = db
    .prepare(
      `SELECT i.*, u1.display_name AS created_by_name, u2.display_name AS used_by_name
       FROM invites i
       LEFT JOIN users u1 ON u1.id = i.created_by
       LEFT JOIN users u2 ON u2.id = i.used_by
       ORDER BY i.created_at DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapInviteRow);
}

export function getInviteByCode(db: DatabaseSync, code: string): Invite | null {
  const row = db
    .prepare(
      `SELECT i.*, u1.display_name AS created_by_name, u2.display_name AS used_by_name
       FROM invites i
       LEFT JOIN users u1 ON u1.id = i.created_by
       LEFT JOIN users u2 ON u2.id = i.used_by
       WHERE i.code = ?`,
    )
    .get(code) as Record<string, unknown> | undefined;
  return row ? mapInviteRow(row) : null;
}

export function mapTokenRow(row: Record<string, unknown>): PersonalToken {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    prefix: String(row.prefix),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  };
}

export function listTokensForUser(db: DatabaseSync, userId: string): PersonalToken[] {
  const rows = db
    .prepare(
      `SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at
       FROM tokens
       WHERE user_id = ?
       ORDER BY created_at DESC`,
    )
    .all(userId) as Record<string, unknown>[];
  return rows.map(mapTokenRow);
}

export function mapGpuRow(row: Record<string, unknown>): GpuProfile {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    ...(row.owner_name ? { ownerName: String(row.owner_name) } : {}),
    ...(row.label ? { label: String(row.label) } : {}),
    gpuModel: String(row.gpu_model),
    gpuCount: Number(row.gpu_count),
    vramGb: Number(row.vram_gb),
    freeDiskGb: Number(row.free_disk_gb),
    status: row.status as GpuAvailabilityStatus,
    ...(row.note ? { note: String(row.note) } : {}),
    cachedDatasets: parseJson<string[]>(row.cached_datasets_json as string, []),
    visible: Number(row.visible) === 1,
    updatedAt: String(row.updated_at),
    updatedVia: row.updated_via as ActorVia,
  };
}

export function listGpusForViewer(db: DatabaseSync, viewerUserId: string): GpuProfile[] {
  const rows = db
    .prepare(
      `SELECT g.*, u.display_name AS owner_name
       FROM gpus g
       JOIN users u ON u.id = g.user_id
       WHERE g.visible = 1 OR g.user_id = ?
       ORDER BY
         CASE g.status
           WHEN 'idle_now' THEN 0
           WHEN 'idle_nights' THEN 1
           WHEN 'queued' THEN 2
           ELSE 3
         END,
         g.updated_at DESC`,
    )
    .all(viewerUserId) as Record<string, unknown>[];
  return rows.map(mapGpuRow);
}

export function getGpuById(db: DatabaseSync, id: string): GpuProfile | null {
  const row = db
    .prepare(
      `SELECT g.*, u.display_name AS owner_name
       FROM gpus g
       JOIN users u ON u.id = g.user_id
       WHERE g.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapGpuRow(row) : null;
}

export function findUserPrimaryGpu(
  db: DatabaseSync,
  userId: string,
  label?: string,
): GpuProfile | null {
  if (label?.trim()) {
    const byLabel = db
      .prepare(
        `SELECT g.*, u.display_name AS owner_name
         FROM gpus g
         JOIN users u ON u.id = g.user_id
         WHERE g.user_id = ? AND g.label = ?
         ORDER BY g.updated_at DESC
         LIMIT 1`,
      )
      .get(userId, label.trim()) as Record<string, unknown> | undefined;
    if (byLabel) return mapGpuRow(byLabel);
  }
  const latest = db
    .prepare(
      `SELECT g.*, u.display_name AS owner_name
       FROM gpus g
       JOIN users u ON u.id = g.user_id
       WHERE g.user_id = ?
       ORDER BY g.updated_at DESC
       LIMIT 1`,
    )
    .get(userId) as Record<string, unknown> | undefined;
  return latest ? mapGpuRow(latest) : null;
}

export function mapQuestRow(row: Record<string, unknown>): Quest {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    ...(row.owner_name ? { ownerName: String(row.owner_name) } : {}),
    assigneeId: row.assignee_id ? String(row.assignee_id) : null,
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
    assigneeGpuId: row.assignee_gpu_id ? String(row.assignee_gpu_id) : null,
    state: row.state as QuestState,
    phase: (row.phase as QuestPhase | null) ?? null,
    flags: parseJson<QuestFlag[]>(row.flags_json as string, []),
    claimPlan: (row.claim_plan as ClaimPlan | null) ?? null,
    claimNote: row.claim_note ? String(row.claim_note) : null,
    version: Number(row.version),
    spec: parseJson<QuestSpec>(row.spec_json as string, {} as QuestSpec),
    pledges: parseJson<PublisherPledges>(row.pledges_json as string, {
      codeDebuggedAndSmokePassed: false,
      dependenciesAccessible: false,
    }),
    parentQuestId: row.parent_quest_id ? String(row.parent_quest_id) : null,
    reusesEnvFrom: row.reuses_env_from ? String(row.reuses_env_from) : null,
    latestPrecheck: parseJson<PrecheckReport | null>(
      row.latest_precheck_json as string | null,
      null,
    ),
    returnInfo: parseJson<ReturnInfo | null>(row.return_info_json as string | null, null),
    progress: parseJson<QuestProgress | null>(row.progress_json as string | null, null),
    submission: parseJson<Submission | null>(row.submission_json as string | null, null),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    publishedAt: row.published_at ? String(row.published_at) : null,
    claimedAt: row.claimed_at ? String(row.claimed_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

export function listAllQuests(db: DatabaseSync): Quest[] {
  const rows = db
    .prepare(
      `SELECT q.*, u1.display_name AS owner_name, u2.display_name AS assignee_name
       FROM quests q
       JOIN users u1 ON u1.id = q.owner_id
       LEFT JOIN users u2 ON u2.id = q.assignee_id
       ORDER BY q.updated_at DESC, q.id DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapQuestRow);
}

export function getQuestById(db: DatabaseSync, id: string): Quest | null {
  const row = db
    .prepare(
      `SELECT q.*, u1.display_name AS owner_name, u2.display_name AS assignee_name
       FROM quests q
       JOIN users u1 ON u1.id = q.owner_id
       LEFT JOIN users u2 ON u2.id = q.assignee_id
       WHERE q.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapQuestRow(row) : null;
}

export function insertQuest(db: DatabaseSync, quest: Quest): void {
  db.prepare(
    `INSERT INTO quests (
      id, owner_id, assignee_id, assignee_gpu_id, state, phase, flags_json,
      claim_plan, claim_note, version, spec_json, pledges_json,
      parent_quest_id, reuses_env_from, latest_precheck_json, return_info_json,
      progress_json, submission_json, created_at, updated_at, published_at,
      claimed_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    quest.id,
    quest.ownerId,
    quest.assigneeId,
    quest.assigneeGpuId ?? null,
    quest.state,
    quest.phase,
    JSON.stringify(quest.flags),
    quest.claimPlan,
    quest.claimNote ?? null,
    quest.version,
    JSON.stringify(quest.spec),
    JSON.stringify(quest.pledges),
    quest.parentQuestId,
    quest.reusesEnvFrom,
    quest.latestPrecheck ? JSON.stringify(quest.latestPrecheck) : null,
    quest.returnInfo ? JSON.stringify(quest.returnInfo) : null,
    quest.progress ? JSON.stringify(quest.progress) : null,
    quest.submission ? JSON.stringify(quest.submission) : null,
    quest.createdAt,
    quest.updatedAt,
    quest.publishedAt,
    quest.claimedAt,
    quest.completedAt,
  );
}

export function updateQuestWithVersionCheck(
  db: DatabaseSync,
  quest: Quest,
  expectedVersion: number,
): boolean {
  const res = db
    .prepare(
      `UPDATE quests SET
        assignee_id = ?,
        assignee_gpu_id = ?,
        state = ?,
        phase = ?,
        flags_json = ?,
        claim_plan = ?,
        claim_note = ?,
        version = ?,
        spec_json = ?,
        pledges_json = ?,
        parent_quest_id = ?,
        reuses_env_from = ?,
        latest_precheck_json = ?,
        return_info_json = ?,
        progress_json = ?,
        submission_json = ?,
        updated_at = ?,
        published_at = ?,
        claimed_at = ?,
        completed_at = ?
      WHERE id = ? AND version = ?`,
    )
    .run(
      quest.assigneeId,
      quest.assigneeGpuId ?? null,
      quest.state,
      quest.phase,
      JSON.stringify(quest.flags),
      quest.claimPlan,
      quest.claimNote ?? null,
      quest.version,
      JSON.stringify(quest.spec),
      JSON.stringify(quest.pledges),
      quest.parentQuestId,
      quest.reusesEnvFrom,
      quest.latestPrecheck ? JSON.stringify(quest.latestPrecheck) : null,
      quest.returnInfo ? JSON.stringify(quest.returnInfo) : null,
      quest.progress ? JSON.stringify(quest.progress) : null,
      quest.submission ? JSON.stringify(quest.submission) : null,
      quest.updatedAt,
      quest.publishedAt,
      quest.claimedAt,
      quest.completedAt,
      quest.id,
      expectedVersion,
    );
  return Number(res.changes) === 1;
}

export function insertQuestEvent(db: DatabaseSync, event: QuestEvent): void {
  db.prepare(
    `INSERT INTO quest_events (
      id, quest_id, actor_id, type, summary, payload_json, via, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.id,
    event.questId,
    event.actorId,
    event.type,
    event.summary,
    event.payload ? JSON.stringify(event.payload) : null,
    event.via,
    event.createdAt,
  );
}

export function listQuestEvents(db: DatabaseSync, questId: string): QuestEvent[] {
  const rows = db
    .prepare(
      `SELECT e.*, u.display_name AS actor_name
       FROM quest_events e
       JOIN users u ON u.id = e.actor_id
       WHERE e.quest_id = ?
       ORDER BY e.created_at ASC, e.rowid ASC`,
    )
    .all(questId) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: String(row.id),
    questId: String(row.quest_id),
    actorId: String(row.actor_id),
    ...(row.actor_name ? { actorName: String(row.actor_name) } : {}),
    type: row.type as QuestEventType,
    summary: String(row.summary),
    ...(row.payload_json
      ? { payload: parseJson<Record<string, unknown>>(row.payload_json as string, {}) }
      : {}),
    via: row.via as ActorVia,
    createdAt: String(row.created_at),
  }));
}

export function mapWebhookRow(row: Record<string, unknown>): WebhookRecord {
  const secret = row.secret ? String(row.secret) : null;
  return {
    secret,
    config: {
      id: String(row.id),
      userId: String(row.user_id),
      name: String(row.name),
      provider: row.provider as WebhookProvider,
      url: String(row.url),
      hasSecret: Boolean(secret),
      events: parseJson<WebhookEventType[]>(row.events_json as string, []),
      enabled: Number(row.enabled) === 1,
      lastTriggeredAt: row.last_triggered_at ? String(row.last_triggered_at) : null,
      lastStatusCode:
        row.last_status_code !== null && row.last_status_code !== undefined
          ? Number(row.last_status_code)
          : null,
      lastError: row.last_error ? String(row.last_error) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    },
  };
}

export function listWebhooksForUser(db: DatabaseSync, userId: string): WebhookConfig[] {
  const rows = db
    .prepare(
      `SELECT * FROM webhooks WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(userId) as Record<string, unknown>[];
  return rows.map((r) => mapWebhookRow(r).config);
}

export function getWebhookRecordById(db: DatabaseSync, id: string): WebhookRecord | null {
  const row = db
    .prepare("SELECT * FROM webhooks WHERE id = ?")
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapWebhookRow(row) : null;
}

export function listEnabledWebhooksWithOwnerRole(
  db: DatabaseSync,
): Array<WebhookRecord & { ownerRole: UserRole }> {
  const rows = db
    .prepare(
      `SELECT w.*, u.role AS owner_role
       FROM webhooks w
       JOIN users u ON u.id = w.user_id
       WHERE w.enabled = 1`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((row) => ({
    ...mapWebhookRow(row),
    ownerRole: row.owner_role as UserRole,
  }));
}

export function recordWebhookDelivery(
  db: DatabaseSync,
  webhookId: string,
  statusCode: number | null,
  error: string | null,
  nowIso: string = new Date().toISOString(),
): void {
  db.prepare(
    `UPDATE webhooks
     SET last_triggered_at = ?, last_status_code = ?, last_error = ?
     WHERE id = ?`,
  ).run(nowIso, statusCode, error, webhookId);
}
