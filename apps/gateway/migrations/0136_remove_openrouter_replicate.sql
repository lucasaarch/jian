UPDATE model_defaults
SET provider_id = NULL, model_id = NULL, reasoning_effort = NULL, voice_name = NULL, spoken_language = NULL
WHERE provider_id IN (
  SELECT id FROM providers WHERE kind IN ('openrouter', 'replicate')
);
--> statement-breakpoint
DELETE FROM providers WHERE kind IN ('openrouter', 'replicate');
--> statement-breakpoint
ALTER TYPE provider_kind RENAME TO provider_kind_old;
--> statement-breakpoint
CREATE TYPE provider_kind AS ENUM ('openai', 'anthropic', 'google', 'groq', 'xai');
--> statement-breakpoint
ALTER TABLE providers
  ALTER COLUMN kind TYPE provider_kind USING kind::text::provider_kind;
--> statement-breakpoint
DROP TYPE provider_kind_old;
