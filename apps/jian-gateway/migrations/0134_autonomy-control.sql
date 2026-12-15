ALTER TABLE "runs" ADD COLUMN "autonomy" jsonb;
--> statement-breakpoint
UPDATE "sessions"
SET "objective" = "objective" || jsonb_build_object(
  'status', CASE "objective"->>'status' WHEN 'open' THEN 'active' WHEN 'done' THEN 'completed' ELSE "objective"->>'status' END,
  'continuations', CASE
    WHEN jsonb_typeof("objective"->'continuations') = 'number'
      THEN least(25, greatest(0, trunc(("objective"->>'continuations')::numeric)))
    ELSE 0
  END
)
WHERE jsonb_typeof("objective") = 'object'
  AND "objective"->>'status' IN ('open', 'done', 'blocked', 'cancelled');
--> statement-breakpoint
UPDATE "sessions" SET "protection" = 'auto' WHERE "protection" = 'ask';
--> statement-breakpoint
-- Existing sessions enqueue deferred constraint triggers during the backfill.
SET CONSTRAINTS sessions_gateway_change IMMEDIATE;
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_protection";
--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "protection" SET DEFAULT 'auto';
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_protection" CHECK ("sessions"."protection" IN ('auto', 'full'));
--> statement-breakpoint
SET CONSTRAINTS sessions_gateway_change DEFERRED;
