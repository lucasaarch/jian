-- Preserve a library on installations with no agents for recovery, without granting it to future agents.
ALTER TABLE skills RENAME TO legacy_skills;
--> statement-breakpoint
CREATE TABLE skills (
  profile_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL,
  instructions text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  origin jsonb,
  written_by text,
  author_profile_id uuid REFERENCES profiles(id) ON DELETE SET NULL,
  shared_from jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, name)
);
--> statement-breakpoint
INSERT INTO skills (profile_id,name,description,instructions,version,origin,written_by,author_profile_id,created_at,updated_at)
SELECT p.id,s.name,s.description,s.instructions,s.version,s.origin,s.written_by,s.author_profile_id,s.created_at,s.updated_at
FROM legacy_skills s JOIN profiles p ON s.author_profile_id = p.id OR s.author_profile_id IS NULL;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM profiles) OR NOT EXISTS (SELECT 1 FROM legacy_skills) THEN
    DROP TABLE legacy_skills;
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE profile_skill_settings (
  profile_id uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  disabled jsonb NOT NULL
);
--> statement-breakpoint
INSERT INTO profile_skill_settings (profile_id,disabled)
SELECT p.id, COALESCE((SELECT jsonb_agg(n) FROM jsonb_array_elements_text(g.value) AS names(n)
  WHERE NOT EXISTS (SELECT 1 FROM skills s WHERE s.name=n AND s.profile_id<>p.id)
     OR EXISTS (SELECT 1 FROM skills s WHERE s.name=n AND s.profile_id=p.id)), '[]'::jsonb)
FROM profiles p CROSS JOIN gateway_settings g WHERE g.key='disabledSkills';
--> statement-breakpoint
DELETE FROM gateway_settings WHERE key='disabledSkills';
--> statement-breakpoint
ALTER TABLE memories ADD COLUMN shared_from jsonb;
