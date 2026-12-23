CREATE TABLE learning_skill_jobs (
 profile_id uuid NOT NULL, name text NOT NULL, version integer NOT NULL,
 available_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
 review_id uuid REFERENCES runs ON DELETE SET NULL,
 PRIMARY KEY(profile_id,name),
 FOREIGN KEY(profile_id,name,version) REFERENCES skill_revisions ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX learning_skills_due ON learning_skill_jobs(profile_id,available_at);
--> statement-breakpoint
-- Only the installed library is eligible. New skills already have a learning or authoring turn.
INSERT INTO learning_skill_jobs(profile_id,name,version,available_at)
 SELECT profile_id,name,version,now()+((row_number() OVER (PARTITION BY profile_id ORDER BY name)-1)/3)*interval '5 minutes'
 FROM skills WHERE NOT archived;
