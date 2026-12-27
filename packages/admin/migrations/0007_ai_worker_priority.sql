-- The order AI workers are given work in: the lowest number first, and by name among equals.
ALTER TABLE ai_workers ADD COLUMN priority integer NOT NULL DEFAULT 1;
