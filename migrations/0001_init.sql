-- Lab Relay v2.1 initial schema for Cloudflare D1 (matches server/db.ts v2)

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

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_keys(expires_at);
