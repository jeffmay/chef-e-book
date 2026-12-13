-- The admin database: server users, grants, groups, licenses and traced AI jobs.
-- Times are epoch milliseconds (bigint). Ids are 12-character nanoids unless noted.
-- Needs Postgres 15 or later (UNIQUE NULLS NOT DISTINCT).

-- A per-server account. Grants, groups, contacts and (through groups) licenses belong to it.
CREATE TABLE server_users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE,
  -- argon2id PHC string; absent for a server user reachable only through its book users
  password_hash text,
  -- the TOTP secret, encrypted (AES-256-GCM) with a key kept in the server_keys store
  totp_secret_enc text,
  totp_confirmed_at bigint,
  -- the server user the first-run wizard created: never deleted, demoted or disabled
  is_bootstrap boolean NOT NULL DEFAULT false,
  created_at bigint NOT NULL,
  created_by text REFERENCES server_users (id) ON DELETE SET NULL,
  disabled_at bigint
);
CREATE UNIQUE INDEX server_users_one_bootstrap ON server_users (is_bootstrap) WHERE is_bootstrap;

-- Book users this server has seen, written by the sync server (their accounts live in user docs).
CREATE TABLE book_users (
  id text PRIMARY KEY,
  username text,
  created_at bigint NOT NULL,
  last_seen_at bigint NOT NULL
);
CREATE INDEX book_users_username ON book_users (username);

-- At most one server user per book user; a server user may have many book users.
CREATE TABLE server_user_links (
  book_user_id text PRIMARY KEY REFERENCES book_users (id) ON DELETE CASCADE,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  linked_at bigint NOT NULL,
  linked_via text NOT NULL CHECK (linked_via IN ('license', 'code', 'admin'))
);
CREATE INDEX server_user_links_server_user ON server_user_links (server_user_id);

-- One-time codes that link another book user to a server user. Only hashes are kept.
CREATE TABLE link_codes (
  code_hash text PRIMARY KEY,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  -- the book user or server user that made the code
  created_by text NOT NULL,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL
);

-- One-time links to set a password and enroll TOTP. Only hashes are kept.
CREATE TABLE setup_tokens (
  token_hash text PRIMARY KEY,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  created_by text REFERENCES server_users (id) ON DELETE SET NULL,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL
);

-- Server users who share licenses and AI usage (a family).
CREATE TABLE groups (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  created_at bigint NOT NULL,
  created_by text REFERENCES server_users (id) ON DELETE SET NULL
);

CREATE TABLE group_members (
  group_id text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  added_at bigint NOT NULL,
  added_by text REFERENCES server_users (id) ON DELETE SET NULL,
  PRIMARY KEY (group_id, server_user_id)
);
CREATE INDEX group_members_server_user ON group_members (server_user_id);

-- A role over a scope: `role/*`, `role/group:<id>` or `role/server_user:<id>`.
CREATE TABLE grants (
  id text PRIMARY KEY,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('monitor', 'maintainer', 'manager', 'owner')),
  scope_kind text NOT NULL CHECK (scope_kind IN ('global', 'group', 'server_user')),
  scope_id text,
  granted_by text REFERENCES server_users (id) ON DELETE SET NULL,
  created_at bigint NOT NULL,
  CHECK ((scope_kind = 'global') = (scope_id IS NULL)),
  UNIQUE NULLS NOT DISTINCT (server_user_id, role, scope_kind, scope_id)
);
CREATE INDEX grants_server_user ON grants (server_user_id);

-- Email addresses and phone numbers, verified with a code.
CREATE TABLE contacts (
  id text PRIMARY KEY,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('email', 'phone')),
  value text NOT NULL,
  verified_at bigint,
  code_hash text,
  code_expires_at bigint,
  attempts integer NOT NULL DEFAULT 0,
  created_at bigint NOT NULL,
  UNIQUE (server_user_id, kind, value)
);

-- What a license allows. An absent limit means no limit.
CREATE TABLE license_kinds (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  max_jobs_per_month integer,
  max_tokens_per_month bigint,
  max_concurrent_jobs integer,
  created_at bigint NOT NULL,
  retired_at bigint
);
INSERT INTO license_kinds (id, name, description, created_at)
VALUES (
  '---unlimited',
  'unlimited',
  'No limits on usage.',
  (extract(epoch FROM now()) * 1000)::bigint
);

CREATE TABLE license_requests (
  id text PRIMARY KEY,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  book_user_id text NOT NULL,
  license_kind_id text NOT NULL REFERENCES license_kinds (id),
  contact_id text REFERENCES contacts (id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'withdrawn')),
  created_at bigint NOT NULL,
  decided_at bigint,
  decided_by text REFERENCES server_users (id) ON DELETE SET NULL
);
CREATE INDEX license_requests_status ON license_requests (status, created_at);

-- A license held by a group, past (ends_at in the past) or present.
CREATE TABLE group_licenses (
  id text PRIMARY KEY,
  group_id text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  license_kind_id text NOT NULL REFERENCES license_kinds (id),
  starts_at bigint NOT NULL,
  ends_at bigint,
  granted_by text REFERENCES server_users (id) ON DELETE SET NULL,
  request_id text REFERENCES license_requests (id) ON DELETE SET NULL
);
CREATE INDEX group_licenses_group ON group_licenses (group_id);

-- One run of a server AI feature, made of steps (one model prompt each).
CREATE TABLE ai_jobs (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('organize_ingredients', 'interpret_instructions')),
  book_user_id text NOT NULL,
  server_user_id text REFERENCES server_users (id) ON DELETE SET NULL,
  -- the group billed, and the license it ran under
  group_id text REFERENCES groups (id) ON DELETE SET NULL,
  license_id text REFERENCES group_licenses (id) ON DELETE SET NULL,
  book_id text NOT NULL,
  book_name text,
  model text NOT NULL,
  state text NOT NULL CHECK (state IN ('running', 'paused', 'stopped', 'done', 'failed')),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  prompt_tokens bigint NOT NULL DEFAULT 0,
  answer_tokens bigint NOT NULL DEFAULT 0,
  -- when the prompts and answers were deleted (usage is kept)
  results_deleted_at bigint
);
CREATE INDEX ai_jobs_state ON ai_jobs (state, created_at);
CREATE INDEX ai_jobs_group ON ai_jobs (group_id, created_at);
CREATE INDEX ai_jobs_server_user ON ai_jobs (server_user_id, created_at);

CREATE TABLE ai_job_steps (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES ai_jobs (id) ON DELETE CASCADE,
  model text NOT NULL,
  system text,
  prompt text,
  answer text,
  error_reason text,
  total_ms integer,
  load_ms integer,
  prompt_tokens integer NOT NULL DEFAULT 0,
  answer_tokens integer NOT NULL DEFAULT 0,
  started_at bigint NOT NULL,
  finished_at bigint
);
CREATE INDEX ai_job_steps_job ON ai_job_steps (job_id, started_at);

-- Admin console sessions. Only the token's hash is kept.
CREATE TABLE admin_sessions (
  token_hash text PRIMARY KEY,
  server_user_id text NOT NULL REFERENCES server_users (id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  ip text
);
CREATE INDEX admin_sessions_server_user ON admin_sessions (server_user_id);

-- Every console change and AI job state change. Kept when the actor is removed.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_server_user_id text,
  action text NOT NULL,
  target_kind text NOT NULL,
  target_id text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  at bigint NOT NULL
);
CREATE INDEX audit_log_at ON audit_log (at);
