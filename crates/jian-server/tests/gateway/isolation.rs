//! Tenant A against tenant B through the gateway: every route, every client request, every topic
//! and the worker socket, run from both sides on the other's data. Fixture: `jian-testkit`.
//!
//! The rule is that anything new on the gateway gets a test here. The first test makes that hard
//! to forget: it fails, saying what to add, when a route, a client request, a topic or a worker
//! message exists that this file does not account for.

use jian_protocol::client::{ClientRequest, Topic};
use jian_protocol::machine::WorkerMessage;
use jian_server::ROUTES;
use jian_testkit::TwoTenants;

use super::support::{Gateway, http_bytes, http_get, http_post};

/// This file, to check that a name in a table below is a test that exists.
const THIS_FILE: &str = include_str!("isolation.rs");
const ARTIFACTS_FILE: &str = include_str!("artifacts.rs");
const SHARING_FILE: &str = include_str!("artifact_sharing.rs");
const EXPORT_FILE: &str = include_str!("artifact_export.rs");
const CODEX_FILE: &str = include_str!("codex.rs");
const CONNECTORS_FILE: &str = include_str!("connectors.rs");
const PLUGIN_CONNECT_FILE: &str = include_str!("plugin_connect.rs");
const PLUGIN_CALLBACK_FILE: &str = include_str!("plugin_callback.rs");
const PLUGIN_CATALOG_FILE: &str = include_str!("plugin_catalog.rs");
const PROVIDERS_FILE: &str = include_str!("providers.rs");
const MEMORIES_FILE: &str = include_str!("memories.rs");
const PROJECTS_FILE: &str = include_str!("projects.rs");
const RUNS_FILE: &str = include_str!("runs.rs");
const MACHINES_FILE: &str = include_str!("machines.rs");
const MACHINE_ISOLATION_FILE: &str = include_str!("machine_isolation.rs");
const SCHEDULES_FILE: &str = include_str!("schedules.rs");
const WAKE_FILE: &str = include_str!("wake.rs");
const SKILLS_FILE: &str = include_str!("skills.rs");
const THREADS_FILE: &str = include_str!("threads.rs");
const USAGE_FILE: &str = include_str!("usage.rs");
const AGENT_CONNECTORS_FILE: &str = include_str!("agent_connectors.rs");
const PLUGIN_ITEMS_FILE: &str = include_str!("plugin_items.rs");
const CHANNELS_FILE: &str = include_str!("channels.rs");
const CHANNEL_PUSH_FILE: &str = include_str!("channel_push.rs");
const CHANNEL_CONNECT_FILE: &str = include_str!("channel_connect.rs");
const CHANNEL_WEBHOOK_FILE: &str = include_str!("channel_webhook.rs");
const PEOPLE_FILE: &str = include_str!("people.rs");
const CHANNEL_OWNER_FILE: &str = include_str!("channel_owner.rs");
const MARKETPLACES_FILE: &str = include_str!("marketplaces.rs");

pub async fn start() -> (Gateway, TwoTenants) {
    super::support::start(jian_server::Settings::default()).await
}

fn is_a_test_here(name: &str) -> bool {
    let declared = format!("async fn {name}(");
    THIS_FILE.contains(&declared)
        || ARTIFACTS_FILE.contains(&declared)
        || SHARING_FILE.contains(&declared)
        || EXPORT_FILE.contains(&declared)
        || CODEX_FILE.contains(&declared)
        || CONNECTORS_FILE.contains(&declared)
        || PLUGIN_CONNECT_FILE.contains(&declared)
        || PLUGIN_CALLBACK_FILE.contains(&declared)
        || PLUGIN_CATALOG_FILE.contains(&declared)
        || PROVIDERS_FILE.contains(&declared)
        || MEMORIES_FILE.contains(&declared)
        || PROJECTS_FILE.contains(&declared)
        || RUNS_FILE.contains(&declared)
        || MACHINES_FILE.contains(&declared)
        || MACHINE_ISOLATION_FILE.contains(&declared)
        || SCHEDULES_FILE.contains(&declared)
        || WAKE_FILE.contains(&declared)
        || SKILLS_FILE.contains(&declared)
        || USAGE_FILE.contains(&declared)
        || THREADS_FILE.contains(&declared)
        || AGENT_CONNECTORS_FILE.contains(&declared)
        || PLUGIN_ITEMS_FILE.contains(&declared)
        || CHANNELS_FILE.contains(&declared)
        || CHANNEL_PUSH_FILE.contains(&declared)
        || CHANNEL_CONNECT_FILE.contains(&declared)
        || CHANNEL_WEBHOOK_FILE.contains(&declared)
        || PEOPLE_FILE.contains(&declared)
        || CHANNEL_OWNER_FILE.contains(&declared)
        || MARKETPLACES_FILE.contains(&declared)
}

#[cfg(feature = "self-hosted")]
const PANEL_TEST: &str = "the_panel_is_the_same_public_files_for_every_caller";

/// Every route the router serves, and the test here that shows tenant B cannot use it on A's
/// data. Keyed by method and path; `jian_server::ROUTES` is the list it must match.
const ROUTE_TESTS: &[(&str, &str)] = &[
    ("GET /health", "health_reports_status_and_database_only"),
    #[cfg(feature = "self-hosted")]
    ("GET /", PANEL_TEST),
    #[cfg(feature = "self-hosted")]
    ("GET /assets/{*path}", PANEL_TEST),
    (
        "GET /v1/artifact-frame.html",
        "the_page_of_an_artifact_is_the_same_for_everyone_and_lets_nothing_out",
    ),
    ("GET /v1/me", "a_token_names_only_its_own_tenant_over_http"),
    ("POST /v1/auth/logout", "sessions_are_tenant_scoped"),
    ("GET /v1/providers", PROVIDERS_TEST),
    ("POST /v1/providers", PROVIDERS_TEST),
    ("PATCH /v1/providers/{id}", PROVIDERS_TEST),
    ("POST /v1/providers/{id}/activate", PROVIDERS_TEST),
    ("POST /v1/providers/{id}/revoke", PROVIDERS_TEST),
    ("GET /v1/providers/{id}/usage", PROVIDERS_TEST),
    ("GET /v1/providers/models", PROVIDERS_TEST),
    ("POST /v1/providers/{provider}/sign-in/start", CODEX_TEST),
    ("POST /v1/providers/{provider}/sign-in/complete", CODEX_TEST),
    (
        "POST /v1/providers/{provider}/sign-in/device/start",
        CODEX_DEVICE_TEST,
    ),
    (
        "GET /v1/providers/{provider}/sign-in/device/{id}",
        CODEX_DEVICE_TEST,
    ),
    ("GET /v1/agents", THREADS_TEST),
    ("POST /v1/agents", THREADS_TEST),
    ("GET /v1/agents/{id}", THREADS_TEST),
    ("PATCH /v1/agents/{id}", THREADS_TEST),
    ("POST /v1/agents/{id}/archive", THREADS_TEST),
    ("GET /v1/agents/{id}/threads", THREADS_TEST),
    ("GET /v1/agents/{id}/memories", MEMORIES_TEST),
    ("GET /v1/agents/{id}/memories/{key}", MEMORIES_TEST),
    ("PUT /v1/agents/{id}/memories/{key}", MEMORIES_TEST),
    ("DELETE /v1/agents/{id}/memories/{key}", MEMORIES_TEST),
    ("POST /v1/plugins/{plugin}/connect", PLUGIN_CONNECT_TEST),
    (
        "POST /v1/plugins/{plugin}/connect/finish",
        PLUGIN_CONNECT_TEST,
    ),
    (
        "GET /v1/plugins/{plugin}/connect/{account_ref}",
        PLUGIN_CALLBACK_TEST,
    ),
    (
        "GET /v1/public/plugin-callback/{plugin}/{tenant}/{account_ref}",
        "a_callback_reference_works_only_in_its_own_tenant_and_for_its_own_plugin",
    ),
    ("GET /v1/connector-accounts", CONNECTORS_TEST),
    ("GET /v1/connector-accounts/{id}", CONNECTORS_TEST),
    ("PATCH /v1/connector-accounts/{id}", CONNECTORS_TEST),
    ("DELETE /v1/connector-accounts/{id}", CONNECTORS_TEST),
    ("GET /v1/plugins/{plugin}/actions", ITEMS_ACTIONS_TEST),
    ("GET /v1/plugins", PLUGIN_CATALOG_TEST),
    ("GET /v1/plugins/{plugin}/accounts", PLUGIN_CATALOG_TEST),
    (
        "PUT /v1/plugins/{plugin}/accounts/{id}",
        PLUGIN_CATALOG_TEST,
    ),
    (
        "POST /v1/plugins/{plugin}/actions/{action}",
        ITEMS_REVIEW_TEST,
    ),
    ("POST /v1/plugins/{plugin}/threads", ITEMS_THREAD_TEST),
    ("GET /v1/plugins/{plugin}/threads", ITEMS_THREAD_TEST),
    ("POST /v1/agents/{id}/channels", CHANNELS_TEST),
    ("GET /v1/agents/{id}/channels", CHANNELS_TEST),
    ("GET /v1/channels/{id}", CHANNELS_TEST),
    ("POST /v1/channels/{id}/pairing", CHANNELS_TEST),
    ("POST /v1/channels/{id}/connect", CONNECT_TEST),
    ("GET /v1/public/channel-callback/{kind}", CONNECT_TEST),
    ("POST /v1/channels/{id}/disconnect", CHANNELS_TEST),
    ("POST /v1/channels/{id}/owner-code", OWNER_CODE_TEST),
    ("GET /v1/agents/{id}/people", PEOPLE_TEST),
    ("POST /v1/agents/{id}/people", PEOPLE_TEST),
    ("GET /v1/agents/{id}/people/{person}", PEOPLE_TEST),
    ("PATCH /v1/agents/{id}/people/{person}", PEOPLE_TEST),
    ("DELETE /v1/agents/{id}/people/{person}", PEOPLE_TEST),
    (
        "POST /v1/agents/{id}/people/{person}/identities",
        PEOPLE_TEST,
    ),
    (
        "DELETE /v1/agents/{id}/people/{person}/identities/{channel}/{address}",
        PEOPLE_TEST,
    ),
    ("GET /v1/agents/{id}/identity-requests", PEOPLE_TEST),
    (
        "POST /v1/agents/{id}/identity-requests/{request}/confirm",
        PEOPLE_TEST,
    ),
    (
        "POST /v1/agents/{id}/identity-requests/{request}/decline",
        PEOPLE_TEST,
    ),
    (
        "POST /v1/public/channels/{tenant}/{account}/webhook",
        CHANNEL_PUSH_TEST,
    ),
    ("POST /v1/public/channel-events/{kind}", CHANNEL_EVENTS_TEST),
    ("POST /v1/plugins/{plugin}/accounts", PLUGIN_ACCOUNT_TEST),
    ("GET /v1/skills", SKILLS_TEST),
    ("GET /v1/skills/plugins/{install}/{name}", MARKETPLACES_TEST),
    ("POST /v1/skills", SKILLS_TEST),
    ("POST /v1/skills/import", SKILLS_TEST),
    ("GET /v1/skills/{name}", SKILLS_TEST),
    ("PUT /v1/skills/{name}", SKILLS_TEST),
    ("PATCH /v1/skills/{name}", SKILLS_TEST),
    ("DELETE /v1/skills/{name}", SKILLS_TEST),
    ("GET /v1/skills/{name}/versions", SKILLS_TEST),
    (
        "PUT /v1/threads/{id}/agents/{agent_id}/machine",
        THREAD_MACHINE_TEST,
    ),
    ("GET /v1/agents/{id}/model", AGENT_MODEL_TEST),
    ("PUT /v1/agents/{id}/model", AGENT_MODEL_TEST),
    ("POST /v1/agents/{id}/events", WAKE_TEST),
    ("GET /v1/agents/{id}/proactivity", WAKE_TEST),
    ("PUT /v1/agents/{id}/proactivity", WAKE_TEST),
    ("GET /v1/agents/{id}/skills", SKILLS_TEST),
    ("PUT /v1/agents/{id}/skills/{name}", SKILLS_TEST),
    ("GET /v1/plugin-marketplaces", MARKETPLACES_TEST),
    ("POST /v1/plugin-marketplaces", MARKETPLACES_TEST),
    ("DELETE /v1/plugin-marketplaces/{id}", MARKETPLACES_TEST),
    (
        "POST /v1/plugin-marketplaces/{id}/refresh",
        MARKETPLACES_TEST,
    ),
    (
        "GET /v1/plugin-marketplaces/{id}/plugins/{name}",
        MARKETPLACES_TEST,
    ),
    (
        "POST /v1/plugin-marketplaces/{id}/plugins/{name}/install",
        MARKETPLACES_TEST,
    ),
    ("GET /v1/plugin-installs", MARKETPLACES_TEST),
    ("GET /v1/plugin-installs/{id}", MARKETPLACES_TEST),
    (
        "POST /v1/plugin-installs/{id}/machines/{machine}",
        MARKETPLACES_TEST,
    ),
    ("DELETE /v1/plugin-installs/{id}", MARKETPLACES_TEST),
    ("GET /v1/plugin-installs/{id}/update", MARKETPLACES_TEST),
    ("POST /v1/plugin-installs/{id}/update", MARKETPLACES_TEST),
    ("GET /v1/agents/{id}/plugin-skills", MARKETPLACES_TEST),
    (
        "PUT /v1/agents/{id}/plugin-skills/{install}/{skill}",
        MARKETPLACES_TEST,
    ),
    ("GET /v1/agents/{id}/connectors", AGENT_CONNECTORS_TEST),
    (
        "PUT /v1/agents/{id}/connectors/{account}",
        AGENT_CONNECTORS_TEST,
    ),
    (
        "GET /v1/agents/{id}/connectors/{account}/tools",
        AGENT_CONNECTORS_TEST,
    ),
    (
        "PUT /v1/agents/{id}/connectors/{account}/tools",
        AGENT_CONNECTORS_TEST,
    ),
    (
        "PUT /v1/agents/{id}/memories/{key}/links/{other}",
        MEMORIES_TEST,
    ),
    (
        "DELETE /v1/agents/{id}/memories/{key}/links/{other}",
        MEMORIES_TEST,
    ),
    ("GET /v1/artifacts", ARTIFACTS_TEST),
    ("POST /v1/artifacts", ARTIFACTS_TEST),
    ("GET /v1/artifacts/{id}", ARTIFACTS_TEST),
    ("PATCH /v1/artifacts/{id}", ARTIFACTS_TEST),
    ("DELETE /v1/artifacts/{id}", ARTIFACTS_TEST),
    ("GET /v1/artifacts/{id}/versions", ARTIFACTS_TEST),
    ("PUT /v1/artifacts/{id}/content", ARTIFACTS_TEST),
    ("POST /v1/artifacts/{id}/edits", ARTIFACTS_TEST),
    ("POST /v1/artifacts/{id}/duplicate", ARTIFACTS_TEST),
    ("GET /v1/artifacts/{id}/share", SHARING_TEST),
    ("PUT /v1/artifacts/{id}/share", SHARING_TEST),
    ("PUT /v1/artifacts/{id}/password", SHARING_TEST),
    ("POST /v1/artifacts/{id}/link", SHARING_TEST),
    ("GET /v1/artifacts/{id}/export", EXPORT_TEST),
    ("GET /v1/public/artifacts/{token}", SHARING_TEST),
    ("GET /v1/public/artifacts/{token}/export", EXPORT_TEST),
    ("POST /v1/public/artifacts/{token}/unlock", SHARING_TEST),
    ("GET /v1/artifact-folders", ARTIFACTS_TEST),
    ("POST /v1/artifact-folders", ARTIFACTS_TEST),
    ("PATCH /v1/artifact-folders/{id}", ARTIFACTS_TEST),
    ("DELETE /v1/artifact-folders/{id}", ARTIFACTS_TEST),
    ("GET /v1/projects", MEMORIES_TEST),
    ("POST /v1/projects", MEMORIES_TEST),
    ("GET /v1/projects/{id}", MEMORIES_TEST),
    ("PATCH /v1/projects/{id}", MEMORIES_TEST),
    ("DELETE /v1/projects/{id}", MEMORIES_TEST),
    ("GET /v1/projects/{id}/threads", PROJECTS_TEST),
    ("GET /v1/projects/{id}/repositories", PROJECTS_TEST),
    ("POST /v1/projects/{id}/repositories", PROJECTS_TEST),
    (
        "DELETE /v1/projects/{id}/repositories/{repository_id}",
        PROJECTS_TEST,
    ),
    ("GET /v1/projects/{id}/files", PROJECTS_TEST),
    ("POST /v1/projects/{id}/files", PROJECTS_TEST),
    ("GET /v1/projects/{id}/files/{file_id}", PROJECTS_TEST),
    ("DELETE /v1/projects/{id}/files/{file_id}", PROJECTS_TEST),
    ("GET /v1/threads/{id}/project", MEMORIES_TEST),
    ("PUT /v1/threads/{id}/project", MEMORIES_TEST),
    ("GET /v1/agents/{id}/schedules", SCHEDULES_TEST),
    ("POST /v1/agents/{id}/schedules", SCHEDULES_TEST),
    ("GET /v1/agents/{id}/schedules/{scheduleId}", SCHEDULES_TEST),
    (
        "PATCH /v1/agents/{id}/schedules/{scheduleId}",
        SCHEDULES_TEST,
    ),
    (
        "DELETE /v1/agents/{id}/schedules/{scheduleId}",
        SCHEDULES_TEST,
    ),
    ("GET /v1/agents/{id}/inbox", SCHEDULES_TEST),
    ("GET /v1/usage", USAGE_TEST),
    ("GET /v1/usage/daily", DAILY_TEST),
    ("GET /v1/threads/{id}/context", CONTEXT_TEST),
    ("GET /v1/threads", THREADS_TEST),
    ("POST /v1/threads", THREADS_TEST),
    ("GET /v1/threads/{id}", THREADS_TEST),
    ("PATCH /v1/threads/{id}", THREADS_TEST),
    ("DELETE /v1/threads/{id}", THREADS_TEST),
    ("POST /v1/threads/{id}/agents", THREADS_TEST),
    ("DELETE /v1/threads/{id}/agents/{agent_id}", THREADS_TEST),
    ("POST /v1/threads/{id}/attachments", THREADS_TEST),
    (
        "GET /v1/threads/{id}/attachments/{attachment_id}",
        THREADS_TEST,
    ),
    (
        "DELETE /v1/threads/{id}/attachments/{attachment_id}",
        THREADS_TEST,
    ),
    ("GET /v1/threads/{id}/messages", THREADS_TEST),
    ("POST /v1/threads/{id}/messages", THREADS_TEST),
    ("PATCH /v1/threads/{id}/messages/{message_id}", THREADS_TEST),
    (
        "DELETE /v1/threads/{id}/messages/{message_id}",
        THREADS_TEST,
    ),
    ("GET /v1/runs", RUNS_TEST),
    ("GET /v1/threads/{id}/runs", RUNS_TEST),
    ("POST /v1/threads/{id}/runs", RUNS_TEST),
    ("POST /v1/threads/{id}/compact", RUNS_TEST),
    ("POST /v1/threads/{id}/runs/{run_id}/stop", RUNS_TEST),
    (
        "GET /v1/threads/{id}/agents/{agent_id}/objective",
        OBJECTIVE_TEST,
    ),
    (
        "PUT /v1/threads/{id}/agents/{agent_id}/objective",
        OBJECTIVE_TEST,
    ),
    (
        "DELETE /v1/threads/{id}/agents/{agent_id}/objective",
        OBJECTIVE_TEST,
    ),
    ("GET /v1/threads/{id}/subagents", SUBAGENTS_TEST),
    (
        "POST /v1/threads/{id}/subagents/{child_id}/stop",
        SUBAGENTS_TEST,
    ),
    (
        "GET /v1/machines/connect",
        "a_worker_of_one_tenant_neither_gets_nor_answers_the_others_tasks",
    ),
    (
        "GET /v1/machines/plugin-packages/{install}/{commit}",
        "a_machine_can_read_only_its_workspaces_pinned_plugin_packages",
    ),
    (
        "GET /v1/ws",
        "client_requests_aimed_at_the_other_tenant_find_nothing",
    ),
];

/// The test that shows tenant B reaches no artifact or artifact folder of tenant A.
const ARTIFACTS_TEST: &str = "artifacts_and_folders_of_the_other_tenant_are_out_of_reach";

/// The test that shows tenant B can neither share, protect nor open a link of tenant A's artifact,
/// and that a link opens only the artifact of its own workspace.
const SHARING_TEST: &str = "links_and_passwords_of_artifacts_stay_inside_their_own_tenant";

/// The test that shows tenant B can download no artifact of tenant A, by id or by link.
const EXPORT_TEST: &str = "exports_of_artifacts_stay_inside_their_own_tenant";

/// The test that shows tenant B reaches no memory, project or thread-project link of tenant A.
const MEMORIES_TEST: &str = "memories_and_projects_of_the_other_tenant_are_out_of_reach";

/// The test that shows tenant B reaches no skill of tenant A's library, nor its agents' skills.
/// The test that shows tenant B reads and changes no model of tenant A's agents.
/// The test that shows tenant B does not say where an agent of tenant A works, nor on a machine of
/// its own.
const THREAD_MACHINE_TEST: &str =
    "where_an_agent_works_is_said_alone_with_it_and_is_out_of_reach_of_another_tenant";
const AGENT_MODEL_TEST: &str = "an_agents_model_is_out_of_reach_of_another_tenant";
const PLUGIN_CONNECT_TEST: &str = "tenant_b_cannot_finish_the_connect_tenant_a_started";
/// The test that shows a browser callback works only for its own tenant and plugin.
const PLUGIN_CALLBACK_TEST: &str =
    "a_callback_reference_works_only_in_its_own_tenant_and_for_its_own_plugin";
const CONNECTORS_TEST: &str = "connector_accounts_of_the_other_tenant_are_out_of_reach";
const SKILLS_TEST: &str = "skills_of_the_other_tenant_are_out_of_reach";
const MARKETPLACES_TEST: &str =
    "marketplaces_and_plugins_of_another_home_are_found_and_changed_by_nobody";
/// The test that shows tenant B reads and chooses nothing about the MCP servers of tenant A's
/// agents.
const AGENT_CONNECTORS_TEST: &str =
    "the_connectors_of_an_agent_of_the_other_tenant_are_out_of_reach";
/// The test that shows an action lists what the plugin declares, and nothing else.
const ITEMS_ACTIONS_TEST: &str = "an_unknown_action_is_a_404";
/// The test that shows tenant B cannot ask for a review with tenant A's account or agent.
const ITEMS_REVIEW_TEST: &str = "an_action_is_sent_once_per_version_and_never_with_the_items_words";
/// The test that shows tenant B cannot start or find threads of tenant A's account.
const ITEMS_THREAD_TEST: &str =
    "a_thread_started_from_an_item_is_linked_both_ways_and_is_the_workspaces_own";
/// The test that shows tenant B finds none of tenant A's agents' chat accounts, and that a
/// member who is not the agent's manager cannot pair or disconnect one.
/// The test that shows a push needs the channel's secret and never crosses to another workspace.
const CHANNEL_PUSH_TEST: &str =
    "a_push_enters_only_with_the_channels_secret_and_only_in_its_own_workspace";
const CHANNELS_TEST: &str = "a_channel_account_is_the_workspaces_own_and_paired_from_its_home";
/// The test that shows a connect flow installs an account and its session only in its tenant.
const CONNECT_TEST: &str = "connect_installs_an_account_and_keeps_its_session_in_its_tenant";
/// The test that shows another workspace gets no owner code for an account, and that only the
/// code waiting for that account names its creator.
const OWNER_CODE_TEST: &str = "only_the_owner_code_sent_back_from_the_chat_names_the_creator";
/// The test that shows a delivery to a channel's shared webhook is queued only for the tenants
/// that have an account at its address.
const CHANNEL_EVENTS_TEST: &str = "channel_events_are_queued_only_for_the_tenants_at_that_address";
/// The test that shows another workspace, another agent and a member who only sees the agent
/// reach none of its people or identity requests.
const PEOPLE_TEST: &str =
    "the_people_of_an_agent_are_invisible_to_other_agents_and_other_workspaces";
/// The test that shows an account tenant A adds is not listed for tenant B.
const PLUGIN_ACCOUNT_TEST: &str =
    "a_plugin_that_wants_unique_names_gets_them_whatever_the_capitals";
/// The test that shows tenant B neither lists nor changes the accounts of tenant A, and sees
/// the same catalog.
const PLUGIN_CATALOG_TEST: &str = "the_accounts_of_the_other_tenant_are_not_listed_or_changed";

/// The test that shows tenant B reaches no file or repository of tenant A's projects.
const PROJECTS_TEST: &str =
    "the_files_and_repositories_of_the_other_tenants_projects_are_out_of_reach";

/// The test that shows tenant B reaches no schedule or inbox event of tenant A.
const SCHEDULES_TEST: &str =
    "a_schedule_fires_into_its_agents_inbox_once_and_never_into_another_tenants";

/// The test that shows a workspace's usage and limits are its own and bind only it.
const USAGE_TEST: &str = "usage_is_each_workspaces_own_and_a_workspace_over_its_limit_is_refused";

/// The tests that show a workspace's spending, and a conversation's, are its own people's to see.
const DAILY_TEST: &str = "what_was_spent_by_day_is_the_owners_to_see_and_of_their_own_home";
const CONTEXT_TEST: &str = "how_full_a_conversation_is_shows_only_inside_its_own_home";

/// The test that shows tenant B reaches no agent, thread or message of tenant A.
const RUNS_TEST: &str = "a_thread_has_one_active_run_per_agent_and_the_home_starts_and_stops_it";
/// The test that shows tenant B and a member outside the thread reach no objective of tenant A.
const OBJECTIVE_TEST: &str =
    "an_objective_is_set_and_dropped_in_its_thread_and_out_of_reach_of_another_tenant";
/// The test that shows tenant B and a member outside the thread reach no subagent of tenant A.
const SUBAGENTS_TEST: &str =
    "a_threads_subagents_are_listed_and_stopped_in_it_and_out_of_reach_of_another_tenant";
const THREADS_TEST: &str = "agents_threads_and_messages_of_the_other_tenant_are_out_of_reach";

/// The test that shows tenant B reaches no model provider account of tenant A, and no key.
const PROVIDERS_TEST: &str = "provider_accounts_of_the_other_tenant_are_out_of_reach";

/// The test that shows a ChatGPT sign-in of tenant A cannot be finished by tenant B.
const CODEX_TEST: &str = "a_chatgpt_sign_in_belongs_to_the_workspace_that_started_it";
const CODEX_DEVICE_TEST: &str = "a_chatgpt_device_sign_in_belongs_to_the_workspace_that_started_it";

/// Which test here covers a client request. No wildcard arm: a new `ClientRequest` does not
/// compile until it is listed, and the listing has to name a test that exists (a sample of it
/// goes in `every_client_request_has_an_isolation_test`).
fn request_test(request: &ClientRequest) -> &'static str {
    match request {
        ClientRequest::ListMachines { .. }
        | ClientRequest::IssueMachine { .. }
        | ClientRequest::RotateMachine { .. }
        | ClientRequest::RevokeMachine { .. }
        | ClientRequest::ListDevices { .. }
        | ClientRequest::IssueDevice { .. }
        | ClientRequest::RotateDevice { .. }
        | ClientRequest::RevokeDevice { .. } => {
            "client_requests_aimed_at_the_other_tenant_find_nothing"
        }
        ClientRequest::Subscribe { .. } | ClientRequest::Unsubscribe { .. } => {
            "a_delta_reaches_only_its_own_tenants_subscribers"
        }
    }
}

/// The same for the topics a client can follow.
fn topic_test(topic: Topic) -> &'static str {
    match topic {
        Topic::Machines => "a_delta_reaches_only_its_own_tenants_subscribers",
        Topic::Threads => "the_owners_session_and_token_hear_every_thread_on_one_feed",
        Topic::Projects => "the_home_hears_of_its_projects_on_one_feed",
        Topic::Artifacts => "the_home_hears_of_its_artifacts_on_one_feed",
        Topic::Skills => "a_change_to_the_library_is_heard_by_the_homes_clients",
    }
}

/// The same for what a worker says. Only `Result` carries something another tenant could aim at
/// (a task id); the others are read and ignored by the gateway today, so a message that starts to
/// do something with an id of its own needs its entry here when it does.
fn worker_message_test(message: &WorkerMessage) -> &'static str {
    match message {
        WorkerMessage::Hello(_) | WorkerMessage::Result(_) => {
            "a_worker_of_one_tenant_neither_gets_nor_answers_the_others_tasks"
        }
        WorkerMessage::Output(_)
        | WorkerMessage::ForwardState(_)
        | WorkerMessage::ChannelOpen { .. }
        | WorkerMessage::ChannelClose { .. }
        | WorkerMessage::UiState { .. }
        | WorkerMessage::Ping { .. }
        | WorkerMessage::Pong { .. } => "ignored by the gateway: nothing to cross",
    }
}

/// The method and path of an entry of `ROUTES`, without its note. Compared whole: by its start,
/// `GET /v1/providers` would answer for every route under it.
fn served(route: &str) -> &str {
    route.split_once(" (").map_or(route, |(served, _)| served)
}

#[tokio::test]
async fn every_route_request_and_topic_has_an_isolation_test() {
    // The list of routes is kept by hand next to the router (axum cannot list them), so this
    // pins both ways: no route without a test here, no test here for a route that is gone.
    for route in ROUTES {
        assert!(
            ROUTE_TESTS.iter().any(|(key, _)| served(route) == *key),
            "the route `{route}` has no isolation test: add one in \
             crates/jian-server/tests/gateway/isolation.rs and list it in ROUTE_TESTS"
        );
    }
    let (gateway, _tenants) = start().await;
    for (key, test) in ROUTE_TESTS {
        assert!(
            ROUTES.iter().any(|route| served(route) == *key),
            "ROUTE_TESTS lists `{key}`, which jian_server::ROUTES does not"
        );
        assert!(is_a_test_here(test), "`{test}` is not a test in this file");
        // And the route is really served: a path ROUTES names that the router lacks is a 404.
        let path = key.split(' ').nth(1).unwrap();
        // No file has the pattern's name: the panel's own test fetches a real one.
        if path.starts_with("/assets/") {
            continue;
        }
        // A link that is not there is a 404 with a JSON body; a route the router lacks has none.
        let (status, body) = http_get(gateway.addr, path, None).await;
        assert!(
            status != 404 || body.contains("not_found"),
            "{key}: {status} {body}"
        );
    }

    let samples = [
        ClientRequest::ListMachines {
            cursor: None,
            limit: None,
        },
        ClientRequest::IssueMachine { name: "x".into() },
        ClientRequest::RotateMachine { id: "x".into() },
        ClientRequest::RevokeMachine { id: "x".into() },
        ClientRequest::ListDevices {
            cursor: None,
            limit: None,
        },
        ClientRequest::IssueDevice { name: "x".into() },
        ClientRequest::RotateDevice { id: "x".into() },
        ClientRequest::RevokeDevice { id: "x".into() },
        ClientRequest::Subscribe {
            topic: Topic::Machines,
            resume: None,
        },
        ClientRequest::Unsubscribe {
            topic: Topic::Machines,
        },
    ];
    for request in &samples {
        let test = request_test(request);
        assert!(
            is_a_test_here(test),
            "{request:?}: `{test}` is not a test in this file"
        );
    }
    assert!(is_a_test_here(topic_test(Topic::Machines)));
    assert!(is_a_test_here(topic_test(Topic::Threads)));
    assert!(is_a_test_here(topic_test(Topic::Projects)));
    assert!(is_a_test_here(topic_test(Topic::Artifacts)));
    assert!(is_a_test_here(topic_test(Topic::Skills)));
    // Compiling this is the check: a new worker message must be listed in `worker_message_test`.
    let _: fn(&WorkerMessage) -> &'static str = worker_message_test;
    gateway.stop().await;
}

#[cfg(feature = "self-hosted")]
#[tokio::test]
async fn the_panel_is_the_same_public_files_for_every_caller() {
    let (gateway, tenants) = start().await;
    for path in ["/", "/assets/theme-init.js"] {
        let (status, public) = http_get(gateway.addr, path, None).await;
        assert_eq!(status, 200, "{path}: {public}");
        for side in [&tenants.a, &tenants.b] {
            let (status, body) = http_get(gateway.addr, path, Some(&side.device_token)).await;
            assert_eq!(status, 200, "{path}");
            assert_eq!(body, public, "{path}");
            assert!(!body.contains(side.id.as_str()), "{path}");
        }
    }
    gateway.stop().await;
}

#[tokio::test]
async fn the_page_of_an_artifact_is_the_same_for_everyone_and_lets_nothing_out() {
    let (gateway, tenants) = start().await;
    let path = "/v1/artifact-frame.html";
    let (status, public) = http_get(gateway.addr, path, None).await;
    assert_eq!(status, 200, "{public}");
    for side in [&tenants.a, &tenants.b] {
        let token = &side.session;
        let (_, head, body) = http_bytes(gateway.addr, "GET", path, token, None).await;
        assert_eq!(String::from_utf8(body).unwrap(), public);
        let head = head.to_ascii_lowercase();
        assert!(
            head.contains("content-security-policy: sandbox allow-scripts; default-src 'none'")
        );
        assert!(head.contains("frame-src 'none'"));
        assert!(!head.contains("set-cookie"));
    }
    gateway.stop().await;
}

/// Health says nothing about any tenant, nor what the edition is: every edition answers alike.
#[tokio::test]
async fn health_reports_status_and_database_only() {
    let (gateway, tenants) = start().await;
    let (status, body) = http_get(gateway.addr, "/health", None).await;
    assert_eq!(status, 200);
    for side in [&tenants.a, &tenants.b] {
        assert!(!body.contains(side.id.as_str()), "{body}");
    }
    assert_eq!(body, r#"{"status":"ok","database":"up"}"#);
    gateway.stop().await;
}

#[tokio::test]
async fn a_token_names_only_its_own_tenant_over_http() {
    let (gateway, tenants) = start().await;
    let addr = gateway.addr;
    for (actor, victim) in tenants.crossings() {
        for token in [
            &actor.owner_token,
            &actor.machine_token,
            &actor.device_token,
        ] {
            // A tenant named in the query, as a caller might try, is not read.
            let path = format!("/v1/me?tenant={}", victim.id);
            let (status, body) = http_get(addr, &path, Some(token)).await;
            assert_eq!(status, 200);
            assert!(
                body.contains(&format!(r#""tenant":"{}""#, actor.id)),
                "{body}"
            );
            assert!(!body.contains(victim.id.as_str()), "{body}");
        }
        // A token that is not the actor's, with the actor's name in the path, opens the victim
        // and nothing more.
        let (_, body) = http_get(addr, "/v1/me", Some(&victim.owner_token)).await;
        assert!(
            body.contains(&format!(r#""tenant":"{}""#, victim.id)),
            "{body}"
        );
    }
    // Revoking A's phone cuts it off and leaves B's phone alone.
    gateway
        .db
        .revoke_device(&tenants.a.ctx, &tenants.a.device_id())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        http_get(addr, "/v1/me", Some(&tenants.a.device_token))
            .await
            .0,
        401
    );
    assert_eq!(
        http_get(addr, "/v1/me", Some(&tenants.b.device_token))
            .await
            .0,
        200
    );
    gateway.stop().await;
}

#[tokio::test]
async fn a_session_opens_only_its_own_home() {
    let (gateway, tenants) = start().await;
    for (actor, victim) in tenants.crossings() {
        for (tenant, session) in [
            (&actor, actor.session.as_str()),
            (&victim, victim.session.as_str()),
        ] {
            let (status, body) = http_get(gateway.addr, "/v1/me", Some(session)).await;
            assert_eq!(status, 200, "{body}");
            assert!(
                body.contains(&format!(r#""tenant":"{}""#, tenant.id)),
                "{body}"
            );
        }
        for path in ["/v1/members", "/v1/invites"] {
            let (status, body) = http_get(gateway.addr, path, Some(&actor.session)).await;
            assert_eq!(status, 404, "{path}: {body}");
        }
    }
    gateway.stop().await;
}

#[tokio::test]
async fn sessions_are_tenant_scoped() {
    let (gateway, tenants) = start().await;
    let (actor, victim) = (&tenants.a, &tenants.b);
    let logged_out = http_post(
        gateway.addr,
        "/v1/auth/logout",
        Some(&actor.session),
        &serde_json::json!({}),
    )
    .await;
    assert_eq!(logged_out.0, 204, "{}", logged_out.1);
    assert_eq!(
        http_get(gateway.addr, "/v1/me", Some(&actor.session))
            .await
            .0,
        401
    );
    assert_eq!(
        http_get(gateway.addr, "/v1/me", Some(&victim.session))
            .await
            .0,
        200
    );
    gateway.stop().await;
}

/// The test that shows tenant A's events wake no agent of tenant B, and that a webhook with
/// another workspace's token reaches nobody's box.
const WAKE_TEST: &str = "an_event_of_one_tenant_never_wakes_the_agent_of_another";
