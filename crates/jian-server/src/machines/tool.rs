//! The tool that runs a plugin's command on the machine an agent works on: one for each
//! [`machine`](jian_plugin_api::ToolDef::machine) tool a plugin declares, named
//! `{plugin}_{tool}`, serving every account of the plugin the agent reaches.
//!
//! The plugin builds the command ([`Plugin::machine_command`]); this runs it. The accounts are
//! tried in order and the first that builds a command for the input is the one used, so a
//! credential is only ever lent by the account the plugin says the input is for. A plugin that
//! wants to look at the place first (a checkout's origin) says so with
//! [`MachineCommand::cwd_check`]: the look runs with no environment, and the plugin is asked
//! again with what it printed. What the model reads and what is logged never holds a value the
//! command was lent: every environment value and every `mask` entry is replaced in the output
//! and in the errors, and nothing here logs either.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_plugin_api::{
    AccountContext, AccountRef, MACHINE_CHECK_KEY, MachineCommand, Plugin, PluginRegistry, ToolDef,
};
use jian_runtime::{Guarded, Tool, ToolEnv};
use serde_json::{Value, json};

use crate::connectors::plugin_host::ServerHost;
use crate::connectors::plugin_tools::interned;

/// A command may run this long, a clone of a large repository included.
const COMMAND_TIMEOUT_MS: u64 = 10 * 60 * 1000;
/// Looking at a place is quick.
const CHECK_TIMEOUT_MS: u64 = 30 * 1000;
/// An environment value shorter than this is no credential, and masking it would tear up any text
/// that holds it (`0`, `never`).
const MIN_MASKED_ENV_CHARS: usize = 6;
const MASK: &str = "[redacted]";

/// The tool, for the accounts of one plugin that one agent reaches.
pub(crate) struct MachineTool {
    name: &'static str,
    spec: ToolSpec,
    plugin: Arc<dyn Plugin>,
    tool: &'static str,
    accounts: Vec<AccountRef>,
    http: reqwest::Client,
    allow_internal: bool,
    registry: PluginRegistry,
    relay: crate::RelayClient,
}

/// What came of asking one account for the command.
enum Outcome {
    /// The account is not the one the input is for; try the next.
    NotFor(String),
    /// The account took it: this is the answer.
    Done(Result<String, String>),
}

impl MachineTool {
    pub(crate) fn new(
        plugin: Arc<dyn Plugin>,
        def: &ToolDef,
        accounts: Vec<AccountRef>,
        (http, allow_internal): (reqwest::Client, bool),
        (registry, relay): (PluginRegistry, crate::RelayClient),
    ) -> Self {
        let name = format!("{}_{}", plugin.id(), def.name);
        Self {
            spec: ToolSpec {
                name: name.clone(),
                description: def.description.clone(),
                input_schema: def.input_schema.clone(),
                cache: false,
            },
            name: interned(&name),
            tool: def.name,
            plugin,
            accounts,
            http,
            allow_internal,
            registry,
            relay,
        }
    }

    async fn run(&self, input: &Value, env: &ToolEnv<'_>) -> Result<String, String> {
        // Only the host's own look ever sits under this key: a model cannot forge one.
        let mut asked = input.clone();
        if let Some(map) = asked.as_object_mut() {
            map.remove(MACHINE_CHECK_KEY);
        }
        let machine = env.machine.get().await.map_err(|e| e.to_string())?;
        let mut first = None;
        for account in &self.accounts {
            let host = ServerHost {
                db: env.db,
                ctx: env.ctx,
                plugin: self.plugin.id(),
                account: &account.id,
                http: &self.http,
                allow_internal: self.allow_internal,
                registry: &self.registry,
                relay: &self.relay,
                held: None,
            };
            let context = AccountContext::new(&host, account, self.plugin.permissions());
            match self.on(&context, machine.as_ref(), &asked).await {
                Outcome::Done(answer) => return answer,
                Outcome::NotFor(why) => {
                    first.get_or_insert(why);
                }
            }
        }
        Err(first.unwrap_or_else(|| "no account of this agent can run it".to_owned()))
    }

    async fn on(
        &self,
        context: &AccountContext<'_>,
        machine: &dyn jian_exec::Machine,
        asked: &Value,
    ) -> Outcome {
        let mut asked = asked.clone();
        let mut command = match self
            .plugin
            .machine_command(context, self.tool, &asked)
            .await
        {
            Ok(command) => command,
            Err(error) => return Outcome::NotFor(error.0),
        };
        // From here the account is the one: what goes wrong is the answer, not a reason to try
        // another account's credential.
        if let Some(look) = command.cwd_check.take() {
            let seen = match machine.shell(&look, CHECK_TIMEOUT_MS).await {
                Ok(seen) => seen,
                Err(error) => return Outcome::Done(Err(error.to_string())),
            };
            asked[MACHINE_CHECK_KEY] = json!({ "exit": seen.exit_code, "output": seen.output });
            // What the first command hid, so a plugin's error text about the second is masked too.
            let hidden = masked(&command);
            command = match self
                .plugin
                .machine_command(context, self.tool, &asked)
                .await
            {
                Ok(command) if command.cwd_check.is_none() => command,
                Ok(_) => {
                    return Outcome::Done(Err(
                        "the plugin asked to look at the place twice".to_owned()
                    ));
                }
                Err(error) => return Outcome::Done(Err(redact(&error.0, &hidden))),
            };
        }
        Outcome::Done(self.execute(machine, &command, &asked).await)
    }

    async fn execute(
        &self,
        machine: &dyn jian_exec::Machine,
        command: &MachineCommand,
        asked: &Value,
    ) -> Result<String, String> {
        let masked = masked(command);
        let lent: BTreeMap<String, String> = command
            .env
            .iter()
            .map(|(name, value)| (name.clone(), value.expose().to_owned()))
            .collect();
        let done = if command.direct_process {
            let (program, args) = command
                .argv
                .split_first()
                .filter(|(program, _)| !program.is_empty())
                .ok_or_else(|| "the plugin made an empty process command".to_owned())?;
            if command.cwd_check.is_some() {
                return Err("a direct process cannot use a shell cwd check".to_owned());
            }
            machine
                .process(program, args, &lent, COMMAND_TIMEOUT_MS)
                .await
        } else {
            let line = command_line(&command.argv)?;
            machine
                .shell_with_env(&line, &lent, COMMAND_TIMEOUT_MS)
                .await
        }
        .map_err(|error| redact(&error.to_string(), &masked))?;
        let output = redact(&done.output, &masked);
        if done.exit_code == Some(0) {
            return Ok(if output.trim().is_empty() {
                "done".to_owned()
            } else {
                output
            });
        }
        Err(
            match self.plugin.machine_failure(self.tool, asked, &output) {
                Some(said) => format!("{said}\n\n{output}"),
                None => output,
            },
        )
    }
}

/// Everything the command was lent or told to hide, longest first so a value that holds another
/// is replaced whole.
fn masked(command: &MachineCommand) -> Vec<String> {
    let mut values: Vec<String> = command
        .env
        .iter()
        .map(|(_, value)| value.expose())
        .filter(|value| value.chars().count() >= MIN_MASKED_ENV_CHARS)
        .chain(command.mask.iter().map(jian_plugin_api::Secret::expose))
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect();
    values.sort_by_key(|value| std::cmp::Reverse(value.len()));
    values.dedup();
    values
}

/// `text` without any of `secrets`.
pub(crate) fn redact(text: &str, secrets: &[String]) -> String {
    secrets.iter().fold(text.to_owned(), |clean, secret| {
        clean.replace(secret.as_str(), MASK)
    })
}

/// The argument vector as one command line that `/bin/sh` and PowerShell read the same: plain
/// words bare, words with a space or a path separator in double quotes. An argument holding
/// anything a shell could read specially is refused rather than quoted, so a plugin's checks are
/// the only thing between its input and the shell.
fn command_line(argv: &[String]) -> Result<String, String> {
    let mut line = String::new();
    for arg in argv {
        let plain = |b: u8| b.is_ascii_alphanumeric() || b"._/:=-+@".contains(&b);
        let quotable = |b: u8| plain(b) || b" \\,".contains(&b);
        if arg.is_empty() || !arg.bytes().all(quotable) || arg.ends_with('\\') {
            return Err("the plugin made an argument a shell could read specially".to_owned());
        }
        if !line.is_empty() {
            line.push(' ');
        }
        if arg.bytes().all(plain) {
            line.push_str(arg);
        } else {
            line.push('"');
            line.push_str(arg);
            line.push('"');
        }
    }
    Ok(line)
}

impl Tool for MachineTool {
    fn name(&self) -> &'static str {
        self.name
    }

    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn needs_machine(&self) -> bool {
        true
    }

    fn guarded(&self) -> Guarded {
        Guarded::Service
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(self.run(input, env))
    }
}

#[cfg(test)]
mod tests {
    use jian_plugin_api::Secret;

    use super::*;

    fn command(env: &[(&str, &str)], mask: &[&str]) -> MachineCommand {
        MachineCommand {
            argv: Vec::new(),
            direct_process: false,
            env: env
                .iter()
                .map(|(name, value)| ((*name).to_owned(), Secret::new(*value)))
                .collect(),
            mask: mask.iter().map(|value| Secret::new(*value)).collect(),
            cwd_check: None,
        }
    }

    #[test]
    fn every_lent_value_and_every_mask_is_replaced_and_short_settings_are_not() {
        let made = command(
            &[
                ("TOKEN", "ghs_secret-token"),
                ("GIT_CONFIG_COUNT", "1"),
                ("GIT_TERMINAL_PROMPT", "0"),
            ],
            &["c2VjcmV0", "ghs_secret"],
        );
        let secrets = masked(&made);
        let shown = redact(
            "pushed 1 of 10 with ghs_secret-token (c2VjcmV0) and ghs_secret",
            &secrets,
        );
        assert_eq!(
            shown,
            "pushed 1 of 10 with [redacted] ([redacted]) and [redacted]"
        );
    }

    #[test]
    fn a_value_that_holds_another_is_replaced_whole() {
        let made = command(&[("H", "AUTHORIZATION: basic abcdef")], &["abcdef"]);
        let shown = redact("sent AUTHORIZATION: basic abcdef", &masked(&made));
        assert_eq!(shown, "sent [redacted]");
    }

    #[test]
    fn a_command_line_carries_only_what_a_shell_reads_the_same() {
        let line =
            |args: &[&str]| command_line(&args.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>());
        assert_eq!(
            line(&["git", "-C", "my dir", "push", "a:b"]).as_deref(),
            Ok("git -C \"my dir\" push a:b")
        );
        for bad in [
            "$(id)", "a;b", "a\"b", "`x`", "a|b", "", "a b\\", "~/x", "a>b",
        ] {
            assert!(line(&["git", bad]).is_err(), "{bad:?}");
        }
    }
}
