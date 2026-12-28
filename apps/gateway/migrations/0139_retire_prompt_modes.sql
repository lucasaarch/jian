ALTER TABLE "sessions" DROP COLUMN "ponytail_mode", DROP COLUMN "caveman_mode";
--> statement-breakpoint
DELETE FROM session_loads WHERE kind = 'skill' AND name IN ('ponytail','ponytail-review','caveman');
--> statement-breakpoint
UPDATE profile_skill_settings SET disabled = disabled - 'ponytail' - 'ponytail-review' - 'caveman'
WHERE disabled ?| ARRAY['ponytail','ponytail-review','caveman'];
