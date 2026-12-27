-- Waking: a worker whose machine sleeps can be woken when there is work for it.

-- whether the server may ask for its machine to be woken (a wake relay stands at its nudge address)
ALTER TABLE ai_workers ADD COLUMN can_wake boolean NOT NULL DEFAULT false;
-- how long a wake may take before the worker is given up on
ALTER TABLE ai_workers ADD COLUMN wake_timeout_seconds integer NOT NULL DEFAULT 90;
-- when the wake now under way was first sent, cleared by the worker's next answer or heartbeat
ALTER TABLE ai_workers ADD COLUMN waking_since bigint;
-- since when its machine has been found asleep, cleared the same way
ALTER TABLE ai_workers ADD COLUMN asleep_since bigint;
