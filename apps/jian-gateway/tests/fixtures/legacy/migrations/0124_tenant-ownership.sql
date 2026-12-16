-- Tenant ownership is stored on every domain row; existing local data stays with local.--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "profile_revisions" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "profile_revisions" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "remote_machines" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "remote_machines" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "remote_machines" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "remote_machines" ADD CONSTRAINT "remote_machines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "remote_tasks" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "remote_tasks" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "remote_tasks" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "remote_tasks" ADD CONSTRAINT "remote_tasks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "providers" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "providers" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "providers" ADD CONSTRAINT "providers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "gateway_secrets" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "gateway_secrets" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "gateway_secrets" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_secrets" ADD CONSTRAINT "gateway_secrets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "secret_entries" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "secret_entries" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "secret_entries" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_entries" ADD CONSTRAINT "secret_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "secret_fields" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "secret_fields" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "secret_fields" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_fields" ADD CONSTRAINT "secret_fields_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "secret_agents" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "secret_agents" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "secret_agents" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_agents" ADD CONSTRAINT "secret_agents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "mcp_servers" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "mcp_servers" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "skills" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "skills" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "mcp_secret_moves" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "mcp_secret_moves" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "mcp_secret_moves" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_secret_moves" ADD CONSTRAINT "mcp_secret_moves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "ssh_keys" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "ssh_keys" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "ssh_keys" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ssh_keys" ADD CONSTRAINT "ssh_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "github_installations" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "github_installations" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "github_installations" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "github_installation_states" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "github_installation_states" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "github_installation_states" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "github_installation_states" ADD CONSTRAINT "github_installation_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "github_installation_requests" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "github_installation_requests" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "github_installation_requests" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "github_installation_requests" ADD CONSTRAINT "github_installation_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "github_reviews" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "github_reviews" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "github_reviews" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "github_reviews" ADD CONSTRAINT "github_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "x_accounts" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "x_accounts" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "x_accounts" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "x_accounts" ADD CONSTRAINT "x_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "x_connect_states" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "x_connect_states" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "x_connect_states" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "x_connect_states" ADD CONSTRAINT "x_connect_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "model_defaults" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "model_defaults" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "model_defaults" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "model_defaults" ADD CONSTRAINT "model_defaults_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "projects" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "sessions" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "session_worktrees" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "session_worktrees" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "session_worktrees" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "session_worktrees" ADD CONSTRAINT "session_worktrees_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "artifact_folders" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "artifact_folders" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "artifact_folders" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "artifact_folders" ADD CONSTRAINT "artifact_folders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "session_artifacts" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "session_artifacts" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "session_artifacts" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "session_artifacts" ADD CONSTRAINT "session_artifacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "session_artifact_versions" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "session_artifact_versions" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "session_artifact_versions" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "session_artifact_versions" ADD CONSTRAINT "session_artifact_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "runs" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "runs" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "messages" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "memories" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "memories" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "push_subscriptions" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "push_subscriptions" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "schedules" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "schedules" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "workspace_snapshots" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "workspace_snapshots" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "workspace_snapshots" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_snapshots" ADD CONSTRAINT "workspace_snapshots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "session_loads" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "session_loads" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "session_loads" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "session_loads" ADD CONSTRAINT "session_loads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "pull_watchers" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "pull_watchers" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "pull_watchers" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_watchers" ADD CONSTRAINT "pull_watchers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "schedule_runs" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "schedule_runs" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "gateway_settings" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "gateway_settings" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "gateway_settings" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_settings" ADD CONSTRAINT "gateway_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "decision_usage" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "decision_usage" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "decision_usage" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "decision_usage" ADD CONSTRAINT "decision_usage_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "memory_links" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "memory_links" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "memory_links" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_links" ADD CONSTRAINT "memory_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "memory_projects" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "memory_projects" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "memory_projects" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_projects" ADD CONSTRAINT "memory_projects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "checkpoints" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "checkpoints" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD CONSTRAINT "checkpoints_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "artifacts" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "artifacts" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "leases" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "leases" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "leases" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "leases" ADD CONSTRAINT "leases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "mail" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "mail" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "mail" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mail" ADD CONSTRAINT "mail_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "secrets" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "secrets" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "secrets" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "release_reads" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "release_reads" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "release_reads" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "release_reads" ADD CONSTRAINT "release_reads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "channels" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "channels" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "email_bindings" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "email_bindings" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "email_bindings" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "email_bindings" ADD CONSTRAINT "email_bindings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "email_threads" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "email_threads" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "email_threads" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "email_threads" ADD CONSTRAINT "email_threads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "email_log" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "email_log" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "email_log" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "email_log" ADD CONSTRAINT "email_log_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "email_domains" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "email_domains" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "email_domains" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "email_domains" ADD CONSTRAINT "email_domains_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "contacts" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "contacts" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "people" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "errands" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "errands" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "errands" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "deliveries" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "deliveries" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "channel_connections" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "channel_connections" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_connections" ADD CONSTRAINT "channel_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "channel_auth" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "channel_auth" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "channel_auth" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_auth" ADD CONSTRAINT "channel_auth_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "channel_inbox" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "channel_inbox" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "channel_inbox" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_inbox" ADD CONSTRAINT "channel_inbox_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "events" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "media_assets" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "media_assets" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "devices" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "device_pairings" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "device_pairings" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "device_pairings" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "device_pairings" ADD CONSTRAINT "device_pairings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "file_links" ADD COLUMN "tenant_id" text;--> statement-breakpoint
UPDATE "file_links" SET "tenant_id" = 'local';--> statement-breakpoint
ALTER TABLE "file_links" ALTER COLUMN "tenant_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "file_links" ADD CONSTRAINT "file_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "secret_fields" DROP CONSTRAINT "secret_fields_env_name_key";--> statement-breakpoint
CREATE UNIQUE INDEX "secret_fields_tenant_env" ON "secret_fields" USING btree ("tenant_id", "env_name");--> statement-breakpoint
DO $$ DECLARE pk_name text; BEGIN
  SELECT conname INTO pk_name FROM pg_constraint
  WHERE conrelid = '"github_installation_requests"'::regclass AND contype = 'p';
  EXECUTE format('ALTER TABLE "github_installation_requests" DROP CONSTRAINT %I', pk_name);
END $$;--> statement-breakpoint
ALTER TABLE "github_installation_requests" ADD CONSTRAINT "github_installation_requests_pkey" PRIMARY KEY ("tenant_id", "github_user_id");--> statement-breakpoint
DO $$ DECLARE pk_name text; BEGIN
  SELECT conname INTO pk_name FROM pg_constraint
  WHERE conrelid = '"model_defaults"'::regclass AND contype = 'p';
  EXECUTE format('ALTER TABLE "model_defaults" DROP CONSTRAINT %I', pk_name);
END $$;--> statement-breakpoint
ALTER TABLE "model_defaults" ADD CONSTRAINT "model_defaults_pkey" PRIMARY KEY ("tenant_id", "role");--> statement-breakpoint
DO $$ DECLARE pk_name text; BEGIN
  SELECT conname INTO pk_name FROM pg_constraint
  WHERE conrelid = '"push_subscriptions"'::regclass AND contype = 'p';
  EXECUTE format('ALTER TABLE "push_subscriptions" DROP CONSTRAINT %I', pk_name);
END $$;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("tenant_id", "endpoint");--> statement-breakpoint
DO $$ DECLARE pk_name text; BEGIN
  SELECT conname INTO pk_name FROM pg_constraint
  WHERE conrelid = '"gateway_settings"'::regclass AND contype = 'p';
  EXECUTE format('ALTER TABLE "gateway_settings" DROP CONSTRAINT %I', pk_name);
END $$;--> statement-breakpoint
ALTER TABLE "gateway_settings" ADD CONSTRAINT "gateway_settings_pkey" PRIMARY KEY ("tenant_id", "key");--> statement-breakpoint
DO $$ DECLARE pk_name text; BEGIN
  SELECT conname INTO pk_name FROM pg_constraint
  WHERE conrelid = '"decision_usage"'::regclass AND contype = 'p';
  EXECUTE format('ALTER TABLE "decision_usage" DROP CONSTRAINT %I', pk_name);
END $$;--> statement-breakpoint
ALTER TABLE "decision_usage" ADD CONSTRAINT "decision_usage_pkey" PRIMARY KEY ("tenant_id", "day", "use");--> statement-breakpoint
DO $$ DECLARE pk_name text; BEGIN
  SELECT conname INTO pk_name FROM pg_constraint
  WHERE conrelid = '"release_reads"'::regclass AND contype = 'p';
  EXECUTE format('ALTER TABLE "release_reads" DROP CONSTRAINT %I', pk_name);
END $$;--> statement-breakpoint
ALTER TABLE "release_reads" ADD CONSTRAINT "release_reads_pkey" PRIMARY KEY ("tenant_id", "scope");--> statement-breakpoint
DROP INDEX "github_reviews_auto_once";--> statement-breakpoint
CREATE UNIQUE INDEX "github_reviews_auto_once" ON "github_reviews" USING btree ("tenant_id", "repository", "number", "head_sha") WHERE "trigger" = 'auto';--> statement-breakpoint
DROP INDEX "x_accounts_x_user_id";--> statement-breakpoint
CREATE UNIQUE INDEX "x_accounts_x_user_id" ON "x_accounts" USING btree ("tenant_id", "x_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_tokens_one_active" ON "tenant_tokens" USING btree ("tenant_id") WHERE "revoked_at" IS NULL;
