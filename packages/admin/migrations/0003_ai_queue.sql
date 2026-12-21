-- The AI queue (docs/serverless-plan.md PRs 9 to 11): workers that run next to each model server
-- and pull requests, and the requests they pull.

-- A worker is made in the console, which shows its secret once; only the secret's hash is kept.
CREATE TABLE ai_workers (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  secret_hash text NOT NULL UNIQUE,
  -- the models it can run (a JSON array of names)
  models jsonb NOT NULL DEFAULT '[]',
  max_concurrency integer NOT NULL CHECK (max_concurrency >= 1),
  -- up while heartbeats arrive; a scheduled sweep marks a silent worker down
  status text NOT NULL DEFAULT 'down' CHECK (status IN ('up', 'down')),
  -- what its model server reports holding in memory now (a JSON array of names)
  loaded_models jsonb NOT NULL DEFAULT '[]',
  last_heartbeat_at bigint,
  -- a disabled worker's secret is refused
  disabled_at bigint,
  created_at bigint NOT NULL,
  secret_rotated_at bigint NOT NULL
);

-- One model request of a job, waiting for a worker or being run by one. Steps are pure (a prompt in,
-- an answer out), so a request whose worker went silent may be run again by another.
CREATE TABLE ai_requests (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES ai_jobs (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('organize_ingredients', 'interpret_instructions')),
  payload jsonb NOT NULL,
  model text NOT NULL,
  -- the worker that should run it if it can; any other worker may steal it when this one is down
  preferred_worker_id text REFERENCES ai_workers (id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed')),
  claimed_by text REFERENCES ai_workers (id) ON DELETE SET NULL,
  lease_expires_at bigint,
  attempts integer NOT NULL DEFAULT 0,
  answer jsonb,
  -- an AiFailureReason
  error_reason text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  finished_at bigint
);
CREATE INDEX ai_requests_queue ON ai_requests (state, created_at);
CREATE INDEX ai_requests_job ON ai_requests (job_id, created_at);
CREATE INDEX ai_requests_claimed_by ON ai_requests (claimed_by) WHERE claimed_by IS NOT NULL;

-- Which request a step answered, when it was a worker that ran it.
ALTER TABLE ai_job_steps ADD COLUMN request_id text REFERENCES ai_requests (id) ON DELETE SET NULL;
