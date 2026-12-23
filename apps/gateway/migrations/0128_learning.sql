CREATE TABLE learning_settings (
 profile_id uuid PRIMARY KEY REFERENCES profiles ON DELETE CASCADE,
 model jsonb, daily_tokens bigint CHECK (daily_tokens>0), next_review timestamptz NOT NULL DEFAULT now(),
 maintenance_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE learning_experiences (
 id uuid PRIMARY KEY REFERENCES runs ON DELETE CASCADE,
 profile_id uuid NOT NULL REFERENCES profiles ON DELETE CASCADE,
 sanitized_input text, steps jsonb NOT NULL DEFAULT '[]', priority integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL, attempts integer NOT NULL DEFAULT 0,
 review_id uuid REFERENCES runs ON DELETE SET NULL, outcome text, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX learning_due ON learning_experiences(profile_id,available_at) WHERE outcome IS NULL;
--> statement-breakpoint
CREATE INDEX learning_claims ON learning_experiences(review_id) WHERE review_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE learning_review_items (
 review_id uuid REFERENCES runs ON DELETE CASCADE, item text NOT NULL, source_id uuid REFERENCES runs ON DELETE CASCADE,
 generation uuid, version integer, progress integer NOT NULL DEFAULT 0,partial_note text, read_at timestamptz, outcome text,
 PRIMARY KEY(review_id,item)
);
--> statement-breakpoint
CREATE INDEX learning_origins ON learning_review_items(source_id);
--> statement-breakpoint
CREATE TABLE memory_suppressions (
 profile_id uuid REFERENCES profiles ON DELETE CASCADE, fingerprint text NOT NULL, forgotten_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(profile_id,fingerprint)
);
--> statement-breakpoint
CREATE TABLE learning_candidates (
 profile_id uuid REFERENCES profiles ON DELETE CASCADE, topic text NOT NULL, source_id uuid REFERENCES runs ON DELETE CASCADE,
 kind text NOT NULL, detail text NOT NULL, validated boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(profile_id,topic,source_id)
);
--> statement-breakpoint
CREATE TABLE learning_changes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), review_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
 kind text NOT NULL, name text NOT NULL, version integer NOT NULL, reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(review_id,kind,name,version)
);
--> statement-breakpoint
CREATE TABLE skill_revisions (
 profile_id uuid NOT NULL,name text NOT NULL,version integer NOT NULL,description text NOT NULL,instructions text NOT NULL,
 created_at timestamptz NOT NULL, PRIMARY KEY(profile_id,name,version),
 FOREIGN KEY(profile_id,name) REFERENCES skills ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO skill_revisions SELECT profile_id,name,version,description,instructions,updated_at FROM skills;
--> statement-breakpoint
CREATE FUNCTION record_skill_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO skill_revisions VALUES(NEW.profile_id,NEW.name,NEW.version,NEW.description,NEW.instructions,NEW.updated_at);
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER version_skill AFTER INSERT OR UPDATE OF version ON skills FOR EACH ROW EXECUTE FUNCTION record_skill_version();
--> statement-breakpoint
CREATE TABLE skill_usage (
 run_id uuid REFERENCES runs ON DELETE CASCADE, profile_id uuid NOT NULL, name text NOT NULL, version integer NOT NULL,
 applied boolean NOT NULL DEFAULT false, validated boolean NOT NULL DEFAULT false,
 FOREIGN KEY(profile_id,name,version) REFERENCES skill_revisions ON DELETE CASCADE,
 PRIMARY KEY(run_id,name,version)
);
--> statement-breakpoint
ALTER TABLE memory_jobs ADD COLUMN attempts integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE memory_jobs SET review_id=null, available_at=now();
--> statement-breakpoint
INSERT INTO memory_jobs(profile_id,key,version) SELECT profile_id,key,version FROM memories WHERE valid_until IS NULL AND NOT disputed ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO learning_settings(profile_id) SELECT id FROM profiles;
--> statement-breakpoint
CREATE INDEX skill_discovery ON skills USING gin(to_tsvector('simple',name||' '||description));

--> statement-breakpoint
ALTER TABLE memory_recalls ADD COLUMN useful boolean;
--> statement-breakpoint
CREATE INDEX memory_feedback ON memory_recalls(profile_id,key,version) WHERE useful IS NOT NULL;
--> statement-breakpoint
CREATE INDEX learning_profiles_due ON learning_experiences(available_at,profile_id) WHERE outcome IS NULL;
--> statement-breakpoint
CREATE INDEX learning_candidates_expiry ON learning_candidates(created_at);
--> statement-breakpoint
ALTER TABLE skills ADD COLUMN archived boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE learning_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles ON DELETE CASCADE,
 review_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE, name text NOT NULL, version integer NOT NULL,
 reason text NOT NULL, decision text,
 FOREIGN KEY(profile_id,name,version) REFERENCES skill_revisions ON DELETE CASCADE,
 UNIQUE(profile_id,name,version)
);
