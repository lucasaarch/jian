//! A command a plugin's tool runs on the machine an agent works on.
//!
//! A plugin never touches a machine: it builds the command (and what must be lent to it), and the
//! gateway runs it there. The command's environment is how a credential reaches it without being
//! in its text.

use crate::secret::Secret;

/// The key under which the host hands a plugin what its [`MachineCommand::cwd_check`] printed,
/// when it asks for the command again. The host removes the key from the model's input first, so
/// only the host's own answer is ever under it.
pub const MACHINE_CHECK_KEY: &str = "_checked";

/// One command to run on the agent's machine.
pub struct MachineCommand {
    /// The program and arguments, or the shell command's words when `direct_process` is false.
    pub argv: Vec<String>,
    /// Runs `argv[0]` directly, preserving argument boundaries, instead of passing a shell line.
    pub direct_process: bool,
    /// Environment variables of that one command: a credential goes here. Every value is masked
    /// in whatever the command prints and in every error, whether or not it is also in `mask`.
    pub env: Vec<(String, Secret)>,
    /// Other values the command may print that must never reach the model or a log (a token in
    /// another encoding).
    pub mask: Vec<Secret>,
    /// A read-only command line, with no credential in it, that the host runs first, in the same
    /// place. When it is set the host does not run `argv`: it runs this one, and asks the plugin
    /// again with what it printed under [`MACHINE_CHECK_KEY`] (`{ "exit": code, "output": text }`).
    /// It is how a plugin looks at a checkout before it lends anything to the command.
    pub cwd_check: Option<String>,
}

impl std::fmt::Debug for MachineCommand {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MachineCommand")
            .field("argv", &self.argv)
            .finish_non_exhaustive()
    }
}
