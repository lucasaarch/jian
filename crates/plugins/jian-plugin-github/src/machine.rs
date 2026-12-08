//! `git` as a tool that runs on the agent's machine: clone, fetch, pull and push of a repository
//! the installation reaches, with the installation's token lent to that one command.
//!
//! The command is only made here (see [`git`]): the gateway runs it on the run's machine.
//! It picks nothing the account does not own (a repository on another owner builds no command and
//! asks for no token), looks at a checkout's origin before any token exists, and hands the token
//! over as environment, never in the command's text.

use jian_plugin_api::{AccountContext, MACHINE_CHECK_KEY, MachineCommand, Secret};
use serde_json::{Value, json};

use crate::config::Config;
use crate::error::GithubError;
use crate::git::{self, Request};
use crate::token;

/// The tool's name inside the plugin; the model calls it `github_git`.
pub const GIT_TOOL: &str = "git";

/// The tool, as the account declares it.
#[must_use]
pub fn def() -> jian_plugin_api::ToolDef {
    jian_plugin_api::ToolDef {
        name: GIT_TOOL,
        description: "Clones, fetches, pulls or pushes a repository the GitHub installation reaches, on this agent's machine, with a token never stored or shown. Use plain git for the rest."
            .to_owned(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["clone", "fetch", "pull", "push"] },
                "repository": { "type": "string", "description": "owner/name" },
                "path": { "type": "string", "description": "The checkout; the repository's name when left out." },
                "branch": { "type": "string" },
                "tag": { "type": "string", "description": "push only: a tag instead of a branch" },
                "depth": { "type": "integer", "description": "clone only" },
                "rebase": { "type": "boolean", "description": "pull only" },
                "force": { "type": "boolean", "description": "push of a branch only: with a lease" }
            },
            "required": ["action", "repository"]
        }),
        read_only: false,
        machine: true,
        keywords: &[],
    }
}

fn secret(text: &str) -> Secret {
    Secret::new(text)
}

/// The command for `input` on the installation in `ctx`.
///
/// For a checkout that exists the first answer is the look at its origin
/// ([`MachineCommand::cwd_check`]) and nothing else; the command comes when the host asks again
/// with what the look printed.
pub(crate) async fn command<'a>(
    ctx: &'a AccountContext<'a>,
    input: &'a Value,
) -> Result<MachineCommand, GithubError> {
    let request = Request::parse(input)?;
    let config = Config::parse(&ctx.account().config)?;
    let on_owner = request
        .repo
        .split_once('/')
        .is_some_and(|(owner, _)| owner.eq_ignore_ascii_case(&config.login));
    if !on_owner {
        return Err(GithubError::Input(format!(
            "no GitHub account this agent reaches is on the owner of {}",
            request.repo
        )));
    }
    let base = git::web_base(&config.api_base);
    let mut urls = Vec::new();
    if !request.is_clone() {
        let Some(seen) = input.get(MACHINE_CHECK_KEY) else {
            // Before any token exists: a checkout of another repository is refused on what this
            // look prints.
            return Ok(MachineCommand {
                argv: Vec::new(),
                direct_process: false,
                env: Vec::new(),
                mask: Vec::new(),
                cwd_check: Some(git::origin_script(&request.path)),
            });
        };
        let output = seen["output"].as_str().unwrap_or_default();
        if seen["exit"].as_i64() != Some(0) {
            return Err(GithubError::Input(
                git::problem(output, &request.repo)
                    .unwrap_or_else(|| format!("cannot read the checkout at {}", request.path)),
            ));
        }
        urls = git::origin_urls(output);
        git::check_origin(&request, &base, &urls)?;
    }
    let token = token::bearer(ctx, &config, None).await?;
    let plan = git::plan(&request, &base, token.expose(), &urls);
    Ok(MachineCommand {
        argv: plan.argv,
        direct_process: false,
        env: plan
            .env
            .iter()
            .map(|(name, value)| (name.clone(), secret(value)))
            .collect(),
        mask: plan.secrets.iter().map(|text| secret(text)).collect(),
        cwd_check: None,
    })
}

/// What a failed git command means for `input`'s repository.
pub(crate) fn failure(input: &Value, output: &str) -> Option<String> {
    let repo = input["repository"].as_str()?;
    git::problem(output, repo)
}
