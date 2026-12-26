-- The nudge: an idle AI worker sends nothing, and the server calls it when there is work.

-- where the server nudges it; a worker without one asks for work by itself
ALTER TABLE ai_workers ADD COLUMN nudge_url text;
-- set when a nudge goes unanswered, cleared by the next answer or heartbeat
ALTER TABLE ai_workers ADD COLUMN unreachable_since bigint;
-- when workers were last nudged for this request, so the app's polls do not do it every second
ALTER TABLE ai_requests ADD COLUMN nudged_at bigint;
