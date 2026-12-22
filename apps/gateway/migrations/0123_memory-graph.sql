ALTER TABLE memories
 ADD COLUMN title text NOT NULL DEFAULT '',
 ADD COLUMN kind text NOT NULL DEFAULT 'fact',
 ADD COLUMN importance real NOT NULL DEFAULT 0.5,
 ADD COLUMN created_at timestamptz,
 ADD COLUMN valid_from timestamptz,
 ADD COLUMN valid_until timestamptz,
 ADD COLUMN disputed boolean NOT NULL DEFAULT false,
 ADD COLUMN aliases text[] NOT NULL DEFAULT '{}',
 ADD COLUMN generation uuid NOT NULL DEFAULT gen_random_uuid();
--> statement-breakpoint
UPDATE memories SET title=replace(replace(key,'-',' '),'_',' ');
--> statement-breakpoint
CREATE INDEX memory_titles ON memories USING gin(to_tsvector('simple',title));
--> statement-breakpoint
CREATE INDEX memory_subjects ON memories(profile_id,kind,updated_at DESC);
--> statement-breakpoint
CREATE INDEX memory_equivalent ON memories(profile_id,md5(lower(trim(content))));
--> statement-breakpoint
CREATE INDEX memory_sources ON messages(profile_id,run_id) WHERE role='user';
--> statement-breakpoint
CREATE TABLE memory_edges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 profile_id uuid NOT NULL, a_key text NOT NULL, b_key text NOT NULL,
 relation text NOT NULL DEFAULT 'related_to', strength real NOT NULL DEFAULT 0.75 CHECK(strength BETWEEN 0 AND 1),
 origin text NOT NULL DEFAULT 'owner', source_session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(), valid_until timestamptz,
 CHECK(a_key<>b_key),
 FOREIGN KEY(profile_id,a_key) REFERENCES memories(profile_id,key) ON DELETE CASCADE,
 FOREIGN KEY(profile_id,b_key) REFERENCES memories(profile_id,key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX memory_edge_current ON memory_edges(profile_id,a_key,b_key,relation) WHERE valid_until IS NULL;
--> statement-breakpoint
CREATE INDEX memory_out ON memory_edges(profile_id,a_key,strength DESC,id) WHERE valid_until IS NULL;
--> statement-breakpoint
CREATE INDEX memory_in ON memory_edges(profile_id,b_key,strength DESC,id) WHERE valid_until IS NULL;
--> statement-breakpoint
CREATE INDEX memory_edge_history ON memory_edges(profile_id,b_key,created_at);
--> statement-breakpoint
INSERT INTO memory_edges(profile_id,a_key,b_key,created_at,origin) SELECT profile_id,a_key,b_key,created_at,'legacy' FROM memory_links;
--> statement-breakpoint
DROP TABLE memory_links;
--> statement-breakpoint
CREATE TABLE memory_revisions (
 profile_id uuid NOT NULL,key text NOT NULL,version integer NOT NULL,
 title text NOT NULL,kind text NOT NULL,content text NOT NULL,importance real NOT NULL,aliases text[] NOT NULL,
 valid_from timestamptz,valid_until timestamptz,updated_at timestamptz NOT NULL,
 source_session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
 PRIMARY KEY(profile_id,key,version),
 FOREIGN KEY(profile_id,key) REFERENCES memories(profile_id,key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX memory_timeline ON memory_revisions(profile_id,updated_at DESC,key);
--> statement-breakpoint
INSERT INTO memory_revisions SELECT profile_id,key,version,title,kind,content,importance,aliases,valid_from,valid_until,updated_at,source_session_id FROM memories;
--> statement-breakpoint
CREATE TABLE memory_evidence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),profile_id uuid NOT NULL,key text NOT NULL,version integer NOT NULL,
 origin text NOT NULL,session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
 run_id uuid REFERENCES runs(id) ON DELETE SET NULL,message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(profile_id,key,version) REFERENCES memory_revisions(profile_id,key,version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX memory_evidence_run ON memory_evidence(profile_id,key,version,run_id);
--> statement-breakpoint
INSERT INTO memory_evidence(profile_id,key,version,origin,session_id,created_at) SELECT profile_id,key,version,'legacy',source_session_id,updated_at FROM memories;
--> statement-breakpoint
CREATE TABLE memory_aliases (
 profile_id uuid NOT NULL,key text NOT NULL,alias text NOT NULL,
 PRIMARY KEY(profile_id,alias,key),
 FOREIGN KEY(profile_id,key) REFERENCES memories(profile_id,key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX memory_alias_key ON memory_aliases(profile_id,key);
--> statement-breakpoint
CREATE INDEX memory_alias_search ON memory_aliases USING gin(to_tsvector('simple',alias));
--> statement-breakpoint
CREATE TABLE memory_conflicts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),profile_id uuid NOT NULL,key text NOT NULL,other text,proposal text NOT NULL,
 reason text NOT NULL,version integer NOT NULL,session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(profile_id,key) REFERENCES memories(profile_id,key) ON DELETE CASCADE,
 FOREIGN KEY(profile_id,other) REFERENCES memories(profile_id,key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX memory_pending ON memory_conflicts(profile_id,key,md5(proposal),reason);
--> statement-breakpoint
CREATE INDEX memory_other ON memory_conflicts(profile_id,other);
--> statement-breakpoint
CREATE TABLE memory_recalls (
 profile_id uuid NOT NULL,run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,key text NOT NULL,version integer NOT NULL,
 reason text NOT NULL,path jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(profile_id,run_id,key,version),
 FOREIGN KEY(profile_id,key,version) REFERENCES memory_revisions(profile_id,key,version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX memory_why ON memory_recalls(profile_id,key,created_at DESC);
--> statement-breakpoint
CREATE TABLE memory_jobs (
 profile_id uuid NOT NULL,key text NOT NULL,version integer NOT NULL,review_id uuid REFERENCES runs(id) ON DELETE SET NULL,available_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(profile_id,key),
 FOREIGN KEY(profile_id,key) REFERENCES memories(profile_id,key) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX memory_queue ON memory_jobs(profile_id,available_at);
--> statement-breakpoint
INSERT INTO memory_jobs(profile_id,key,version) SELECT profile_id,key,version FROM memories;
--> statement-breakpoint
CREATE FUNCTION clean_memory_paths() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM memory_recalls WHERE profile_id=OLD.profile_id AND
 (path @> jsonb_build_array(jsonb_build_object('source',OLD.key)) OR path @> jsonb_build_array(jsonb_build_object('target',OLD.key)));
 UPDATE memories m SET disputed=false WHERE m.profile_id=OLD.profile_id AND disputed AND NOT EXISTS
 (SELECT 1 FROM memory_conflicts c WHERE c.profile_id=m.profile_id AND (c.key=m.key OR c.other=m.key) AND c.reason='Contradiction' AND c.key<>OLD.key AND c.other IS DISTINCT FROM OLD.key);
 RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER clean_memory_paths AFTER DELETE ON memories FOR EACH ROW EXECUTE FUNCTION clean_memory_paths();
--> statement-breakpoint
CREATE INDEX memory_paths ON memory_recalls USING gin(path jsonb_path_ops);
--> statement-breakpoint
CREATE INDEX memory_disputed ON memories(profile_id,key) WHERE disputed;
