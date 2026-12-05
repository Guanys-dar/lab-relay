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
import type { D1Database } from "./env";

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

export interface IdempotencyRecord {
  statusCode: number;
  responseJson: string;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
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
    cachedDatasets: parseJson<string[]>(row.cached_datasets_json, []),
    visible: Number(row.visible) === 1,
    updatedAt: String(row.updated_at),
    updatedVia: row.updated_via as ActorVia,
  };
}

export function mapQuestRow(row: Record<string, unknown>): Quest {
  const rawFlags = parseJson<string[]>(row.flags_json, []);
  const flags = rawFlags.filter((f): f is QuestFlag => f === "returned");
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    ...(row.owner_name ? { ownerName: String(row.owner_name) } : {}),
    assigneeId: row.assignee_id ? String(row.assignee_id) : null,
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
    assigneeGpuId: row.assignee_gpu_id ? String(row.assignee_gpu_id) : null,
    state: row.state as QuestState,
    phase: (row.phase as QuestPhase | null) ?? null,
    flags,
    claimPlan: (row.claim_plan as ClaimPlan | null) ?? null,
    claimNote: row.claim_note ? String(row.claim_note) : null,
    version: Number(row.version),
    spec: parseJson<QuestSpec>(row.spec_json, {} as QuestSpec),
    pledges: parseJson<PublisherPledges>(row.pledges_json, {
      codeDebuggedAndSmokePassed: false,
      dependenciesAccessible: false,
    }),
    parentQuestId: row.parent_quest_id ? String(row.parent_quest_id) : null,
    reusesEnvFrom: row.reuses_env_from ? String(row.reuses_env_from) : null,
    latestPrecheck: parseJson<PrecheckReport | null>(row.latest_precheck_json, null),
    returnInfo: parseJson<ReturnInfo | null>(row.return_info_json, null),
    progress: parseJson<QuestProgress | null>(row.progress_json, null),
    submission: parseJson<Submission | null>(row.submission_json, null),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    publishedAt: row.published_at ? String(row.published_at) : null,
    claimedAt: row.claimed_at ? String(row.claimed_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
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
      events: parseJson<WebhookEventType[]>(row.events_json, []),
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

export async function nextQuestId(db: D1Database): Promise<string> {
  const row = await db
    .prepare(
      `INSERT INTO sequences (name, value) VALUES ('quest', 1)
       ON CONFLICT(name) DO UPDATE SET value = value + 1
       RETURNING value`,
    )
    .first<{ value: number }>();
  const num = Number(row?.value ?? 1);
  return `LR-${String(num).padStart(4, "0")}`;
}

export async function getUserCount(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS cnt FROM users").first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function getUserById(db: D1Database, id: string): Promise<User | null> {
  const row = await db
    .prepare("SELECT id, username, display_name, role, title, created_at FROM users WHERE id = ?")
    .bind(id)
    .first();
  return row ? mapUserRow(row) : null;
}

export async function getUserRowByUsername(db: D1Database, username: string): Promise<UserRow | null> {
  const row = await db
    .prepare(
      "SELECT id, username, display_name, role, title, password_hash, created_at FROM users WHERE username = ?",
    )
    .bind(username)
    .first<UserRow>();
  return row ?? null;
}

export async function listUsers(db: D1Database): Promise<User[]> {
  const { results } = await db
    .prepare(
      `SELECT id, username, display_name, role, title, created_at
       FROM users
       ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, created_at ASC`,
    )
    .all();
  return results.map(mapUserRow);
}

export async function listInvites(db: D1Database): Promise<Invite[]> {
  const { results } = await db
    .prepare(
      `SELECT i.*, u1.display_name AS created_by_name, u2.display_name AS used_by_name
       FROM invites i
       LEFT JOIN users u1 ON u1.id = i.created_by
       LEFT JOIN users u2 ON u2.id = i.used_by
       ORDER BY i.created_at DESC`,
    )
    .all();
  return results.map(mapInviteRow);
}

export async function getInviteByCode(db: D1Database, code: string): Promise<Invite | null> {
  const row = await db
    .prepare(
      `SELECT i.*, u1.display_name AS created_by_name, u2.display_name AS used_by_name
       FROM invites i
       LEFT JOIN users u1 ON u1.id = i.created_by
       LEFT JOIN users u2 ON u2.id = i.used_by
       WHERE i.code = ?`,
    )
    .bind(code)
    .first();
  return row ? mapInviteRow(row) : null;
}

export async function listTokensForUser(db: D1Database, userId: string): Promise<PersonalToken[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, name, prefix, last_used_at, revoked_at, created_at
       FROM tokens
       WHERE user_id = ?
       ORDER BY created_at DESC`,
    )
    .bind(userId)
    .all();
  return results.map(mapTokenRow);
}

export async function listGpusForViewer(db: D1Database, viewerUserId: string): Promise<GpuProfile[]> {
  const { results } = await db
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
    .bind(viewerUserId)
    .all();
  return results.map(mapGpuRow);
}

export async function getGpuById(db: D1Database, id: string): Promise<GpuProfile | null> {
  const row = await db
    .prepare(
      `SELECT g.*, u.display_name AS owner_name
       FROM gpus g
       JOIN users u ON u.id = g.user_id
       WHERE g.id = ?`,
    )
    .bind(id)
    .first();
  return row ? mapGpuRow(row) : null;
}

export async function findUserPrimaryGpu(
  db: D1Database,
  userId: string,
  label?: string,
  gpuModel?: string,
): Promise<GpuProfile | null> {
  const mine = (await listGpusForViewer(db, userId)).filter((g) => g.userId === userId);
  if (mine.length === 0) return null;
  if (label?.trim()) {
    const byLabel = mine.find((g) => g.label === label.trim());
    if (byLabel) return byLabel;
  }
  if (mine.length === 1) return mine[0];
  if (gpuModel?.trim()) {
    const byModel = mine.find((g) => g.gpuModel.toLowerCase() === gpuModel.trim().toLowerCase());
    if (byModel) return byModel;
  }
  return mine[0];
}

export async function listAllQuests(db: D1Database): Promise<Quest[]> {
  const { results } = await db
    .prepare(
      `SELECT q.*, u1.display_name AS owner_name, u2.display_name AS assignee_name
       FROM quests q
       JOIN users u1 ON u1.id = q.owner_id
       LEFT JOIN users u2 ON u2.id = q.assignee_id
       ORDER BY q.updated_at DESC, q.id DESC`,
    )
    .all();
  return results.map(mapQuestRow);
}

export async function getQuestById(db: D1Database, id: string): Promise<Quest | null> {
  const row = await db
    .prepare(
      `SELECT q.*, u1.display_name AS owner_name, u2.display_name AS assignee_name
       FROM quests q
       JOIN users u1 ON u1.id = q.owner_id
       LEFT JOIN users u2 ON u2.id = q.assignee_id
       WHERE q.id = ?`,
    )
    .bind(id)
    .first();
  return row ? mapQuestRow(row) : null;
}

export async function insertQuestAndEvent(
  db: D1Database,
  quest: Quest,
  event: QuestEvent,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO quests (
          id, owner_id, assignee_id, assignee_gpu_id, state, phase, flags_json,
          claim_plan, claim_note, version, spec_json, pledges_json,
          parent_quest_id, reuses_env_from, latest_precheck_json, return_info_json,
          progress_json, submission_json, created_at, updated_at, published_at,
          claimed_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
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
      ),
    db
      .prepare(
        `INSERT INTO quest_events (id, quest_id, actor_id, type, summary, payload_json, via, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        event.id,
        event.questId,
        event.actorId,
        event.type,
        event.summary,
        event.payload ? JSON.stringify(event.payload) : null,
        event.via,
        event.createdAt,
      ),
  ]);
}

export async function updateQuestAndEventWithVersionCheck(
  db: D1Database,
  quest: Quest,
  expectedVersion: number,
  event: QuestEvent,
): Promise<boolean> {
  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE quests SET
          assignee_id = ?, assignee_gpu_id = ?, state = ?, phase = ?, flags_json = ?,
          claim_plan = ?, claim_note = ?, version = ?, spec_json = ?, pledges_json = ?,
          parent_quest_id = ?, reuses_env_from = ?, latest_precheck_json = ?, return_info_json = ?,
          progress_json = ?, submission_json = ?, updated_at = ?, published_at = ?,
          claimed_at = ?, completed_at = ?
        WHERE id = ? AND version = ?`,
      )
      .bind(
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
      ),
    db
      .prepare(
        `INSERT INTO quest_events (id, quest_id, actor_id, type, summary, payload_json, via, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM quests WHERE id = ? AND version = ?)`,
      )
      .bind(
        event.id,
        event.questId,
        event.actorId,
        event.type,
        event.summary,
        event.payload ? JSON.stringify(event.payload) : null,
        event.via,
        event.createdAt,
        quest.id,
        quest.version,
      ),
  ]);

  return Number(updateRes.meta.changes ?? 0) === 1;
}

export async function listQuestEvents(db: D1Database, questId: string): Promise<QuestEvent[]> {
  const { results } = await db
    .prepare(
      `SELECT e.*, u.display_name AS actor_name
       FROM quest_events e
       JOIN users u ON u.id = e.actor_id
       WHERE e.quest_id = ?
       ORDER BY e.created_at ASC, e.rowid ASC`,
    )
    .bind(questId)
    .all();

  return results.map((row) => ({
    id: String(row.id),
    questId: String(row.quest_id),
    actorId: String(row.actor_id),
    ...(row.actor_name ? { actorName: String(row.actor_name) } : {}),
    type: row.type as QuestEventType,
    summary: String(row.summary),
    ...(row.payload_json
      ? { payload: parseJson<Record<string, unknown>>(row.payload_json, {}) }
      : {}),
    via: row.via as ActorVia,
    createdAt: String(row.created_at),
  }));
}

export async function listWebhooksForUser(db: D1Database, userId: string): Promise<WebhookConfig[]> {
  const { results } = await db
    .prepare("SELECT * FROM webhooks WHERE user_id = ? ORDER BY created_at DESC")
    .bind(userId)
    .all();
  return results.map((r) => mapWebhookRow(r).config);
}

export async function getWebhookRecordById(
  db: D1Database,
  id: string,
): Promise<WebhookRecord | null> {
  const row = await db.prepare("SELECT * FROM webhooks WHERE id = ?").bind(id).first();
  return row ? mapWebhookRow(row) : null;
}

export async function listEnabledWebhooksWithOwnerRole(
  db: D1Database,
): Promise<Array<WebhookRecord & { ownerRole: UserRole }>> {
  const { results } = await db
    .prepare(
      `SELECT w.*, u.role AS owner_role
       FROM webhooks w
       JOIN users u ON u.id = w.user_id
       WHERE w.enabled = 1`,
    )
    .all();
  return results.map((row) => ({
    ...mapWebhookRow(row),
    ownerRole: row.owner_role as UserRole,
  }));
}

export async function recordWebhookDelivery(
  db: D1Database,
  webhookId: string,
  statusCode: number | null,
  error: string | null,
  nowIso: string = new Date().toISOString(),
): Promise<void> {
  await db
    .prepare(
      "UPDATE webhooks SET last_triggered_at = ?, last_status_code = ?, last_error = ? WHERE id = ?",
    )
    .bind(nowIso, statusCode, error, webhookId)
    .run();
}

export async function getIdempotencyRecord(
  db: D1Database,
  scopeKey: string,
  nowIso: string = new Date().toISOString(),
): Promise<IdempotencyRecord | null> {
  const row = await db
    .prepare(
      "SELECT status_code, response_json FROM idempotency_keys WHERE scope_key = ? AND expires_at > ?",
    )
    .bind(scopeKey, nowIso)
    .first<{ status_code: number; response_json: string }>();
  if (!row) return null;
  return { statusCode: Number(row.status_code), responseJson: String(row.response_json) };
}

export async function saveIdempotencyRecord(
  db: D1Database,
  params: {
    scopeKey: string;
    userId: string;
    method: string;
    path: string;
    statusCode: number;
    responseJson: string;
    ttlMs?: number;
  },
): Promise<void> {
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + (params.ttlMs ?? 24 * 3600 * 1000)).toISOString();
  await db
    .prepare(
      `INSERT OR REPLACE INTO idempotency_keys
        (scope_key, user_id, method, path, status_code, response_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.scopeKey,
      params.userId,
      params.method,
      params.path,
      params.statusCode,
      params.responseJson,
      createdAt,
      expiresAt,
    )
    .run();
}
