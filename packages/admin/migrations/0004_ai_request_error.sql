-- The words a failed request carries, as a worker or the queue gave them (the reason is the
-- `error_reason` column). Part of the request's result: cleared with its answer.
ALTER TABLE ai_requests ADD COLUMN error_message text;
