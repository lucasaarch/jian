DELETE FROM providers WHERE kind IN ('ollama', 'openai-compatible');
--> statement-breakpoint
ALTER TABLE providers DROP COLUMN base_url;
--> statement-breakpoint

ALTER TYPE provider_kind RENAME TO provider_kind_old;
--> statement-breakpoint
CREATE TYPE provider_kind AS ENUM (
  'openai', 'anthropic', 'google', 'openrouter', 'replicate', 'groq', 'xai'
);
--> statement-breakpoint
ALTER TABLE providers
  ALTER COLUMN kind TYPE provider_kind USING kind::text::provider_kind;
--> statement-breakpoint
DROP TYPE provider_kind_old;
