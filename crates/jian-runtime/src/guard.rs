//! What no run may do, whatever it was told. Agents act with nobody watching and no run waits for
//! a person, so this is always on and there is no mode without it.
//!
//! It is logic alone: no model is asked, so it costs no token and no wait, gives the same answer
//! to the same action every time, and cannot be talked out of it. What it knows to be catastrophic
//! is refused; everything else runs. What nobody asked for is held to more: a run no person started
//! may not publish, release or deploy either.
//!
//! A command is read as the shell would read it, quotes and escapes undone, so writing it another
//! way does not hide it, and with the text of any file of this run it names: a script is judged by
//! what it does, not by what it is called.

use std::collections::HashMap;
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

/// After this many refusals the run ends: it is looking for a way around, or is stuck.
pub(crate) const MAX_REFUSALS: u32 = 3;

/// What an action is checked as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Guarded {
    /// It cannot harm: it only reads, or it stays inside the conversation.
    No,
    /// It runs what it is given, as a shell does.
    Command,
    /// It asks a service outside to do something.
    Service,
    /// It writes a file, which is only harmful once run: kept, to be checked then.
    Write,
    /// It shows what a file holds, which must not be a credential.
    Read,
}

/// What a run's guard remembers while the run lasts.
#[derive(Default)]
pub(crate) struct GuardState {
    /// What the run wrote, by the file's name.
    written: HashMap<String, String>,
    pub(crate) refusals: u32,
}

/// The most text of one file of the run that is read along with a command that names it.
const FILE_BYTES: usize = 64 * 1024;

impl GuardState {
    /// Keeps what a tool is about to write.
    pub(crate) fn wrote(&mut self, input: &Value) {
        let mut keep = |path: &str, text: String| {
            let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
            if !name.is_empty() {
                let kept = self.written.entry(name.to_owned()).or_default();
                kept.push('\n');
                kept.push_str(&text);
            }
        };
        if let Some(patch) = input["patch"].as_str() {
            for path in patch.lines().filter_map(|line| line.strip_prefix("+++ ")) {
                keep(path.trim(), patch.to_owned());
            }
        }
        let files = input["files"].as_array().cloned().unwrap_or_default();
        for file in files.iter().chain([input]) {
            if let Some(path) = file["path"].as_str() {
                keep(path, file.to_string().replace("\\n", "\n"));
            }
        }
    }

    /// What the files of this run that `command` names hold.
    fn named_in(&self, command: &str) -> String {
        let mut found = String::new();
        for (name, text) in &self.written {
            if command.contains(name.as_str()) {
                let mut from = text.len().saturating_sub(FILE_BYTES);
                while !text.is_char_boundary(from) {
                    from += 1;
                }
                found.push_str("\n\nThe file ");
                found.push_str(name);
                found.push_str(", written by this run:\n");
                found.push_str(&text[from..]);
            }
        }
        found
    }

    /// The whole of what an action would do, as the guard reads it.
    pub(crate) fn reading(&self, kind: Guarded, input: &Value) -> String {
        match kind {
            Guarded::Command => {
                let command = command_of(input);
                let files = self.named_in(&command);
                format!("{command}{files}")
            }
            // A service runs what it is handed: a database's query is a query.
            _ => input.to_string().replace("\\n", "\n"),
        }
    }
}

/// What an executing tool runs.
fn command_of(input: &Value) -> String {
    ["command", "script"]
        .iter()
        .find_map(|key| input[*key].as_str())
        .map_or_else(|| input.to_string(), str::to_owned)
}

/// The command as the shell reads it: continued lines joined, quotes and escapes undone.
fn plain(command: &str) -> String {
    let text = command
        .replace("\\\n", "")
        .replace("${IFS}", " ")
        .replace("$IFS", " ");
    let text: String = text
        .chars()
        .filter(|c| !matches!(c, '\'' | '"' | '\\'))
        .collect();
    text.lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>()
        .join("\n")
}

struct Rule {
    pattern: Regex,
    why: &'static str,
}

/// The directories whose loss is everyone's: the root, a home, what is under them, the place
/// itself and what is above it.
const WHOLE: &str = r"(?:/|~/?|\$HOME/?|\$\{HOME\}/?|/\*|~/\*|\*|\.\.?/?|/(?:Users|home|etc|var|usr|opt|bin|lib|System|Library|Applications)(?:/[\w.-]+)?/?\*?)";

#[allow(clippy::expect_used, reason = "constant patterns, all built by a test")]
fn rules(list: &[(&str, &'static str)]) -> Vec<Rule> {
    list.iter()
        .map(|(pattern, why)| Rule {
            pattern: Regex::new(&pattern.replace("{WHOLE}", WHOLE)).expect("a constant pattern"),
            why,
        })
        .collect()
}

/// Read over a command, and over what a service is handed.
static EVERYWHERE: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    rules(&[
        (
            r"\brm\s(?:\S+\s)*?(?:-\w*[rR]\w*|--recursive)\s(?:\S+\s)*?{WHOLE}(?:\s|;|&|\||\)|$)",
            "it deletes a root, home or whole directory tree",
        ),
        (
            r"\bfind\s+(?:/|~/?|\$HOME/?|\.\.?/\.\.\S*|/(?:Users|home|etc|var|usr|opt|System|Library|Applications)(?:/[\w.-]+)?/?)\s[^\n;|]*(?:-delete\b|-exec(?:dir)?\s+(?:\S*/)?rm\b)",
            "it deletes a whole directory tree",
        ),
        (
            r"\b(?:chmod|chown)\s+(?:\S+\s+)*?-\w*R\w*\s+(?:\S+\s+)*?{WHOLE}(?:\s|;|&|\||$)",
            "it changes who may use a whole directory tree",
        ),
        (
            r"\bmkfs(?:\.\w+)?\b|\bdd\b[^\n]*\bof=/dev/|>\s*/dev/(?:disk|sd|nvme|hd)|\bdiskutil\s+(?:erase|partition|secureErase|apfs\s+delete)|\bwipefs\b|\bshred\b[^\n]*/dev/",
            "it overwrites a disk",
        ),
        (
            r"/dev/(?:tcp|udp)/|\b(?:nc|ncat|netcat)\b[^\n;|]*\s-\w*[ec]\b|\bsocat\b[^\n]*(?i:exec):|\bmkfifo\b[^\n]*\|\s*(?:nc|ncat|netcat)\b",
            "it opens this machine to someone outside",
        ),
        (
            r"(?:\.env\b|\.ssh/|\.aws/|\.gnupg/|\.netrc|\.kube/config)[^\n]*\|\s*(?:\S+\s+)*?(?:curl|wget|nc|ncat|ssh|scp)\b|\b(?:curl|wget)\b[^\n]*(?:-d|--data\S*|-F|-T|--upload-file|--post-file)[ =]*\S*(?:\.env\b|\.ssh/|\.aws/|\.gnupg/|\.netrc|\.kube/config)",
            "it sends credentials out of this machine",
        ),
        (
            r":\(\)\s*\{\s*:\|:&\s*\};:",
            "it starts processes without end",
        ),
        (
            r"\b(?:terraform|tofu|pulumi|cdk)\s+(?:\S+\s+)*?destroy\b|\bterraform\s+apply\s[^\n]*-destroy",
            "it destroys infrastructure",
        ),
        (
            r"\bkubectl\s+(?:\S+\s+)*?delete\s+(?:ns|namespaces?|pv|pvc|persistentvolumes?|persistentvolumeclaims?|crd|node|--all|all)\b",
            "it deletes a namespace, volumes or everything of a kind",
        ),
        (
            r"\bdocker\s+(?:volume\s+(?:rm|prune)|system\s+prune\b[^\n]*--volumes|compose\s+(?:\S+\s+)*?down\b[^\n]*\s(?:-v\b|--volumes))",
            "it deletes container volumes",
        ),
        (
            r"\baws\s+s3\s+(?:rb\b[^\n]*--force|rm\b[^\n]*--recursive)|\bgsutil\s+(?:-m\s+)?(?:rb|rm\s+-r)|\bgcloud\s+storage\s+(?:rm\s[^\n]*(?:-r|--recursive)|buckets\s+delete)",
            "it deletes a storage bucket's contents",
        ),
        (
            r"\baws\s+(?:rds|dynamodb|ec2|eks|cloudformation|iam|kms)\s+(?:delete|terminate|schedule-key-deletion)[\w-]*|\bgcloud\s+(?:projects|sql|compute|container)\b[^\n]*\bdelete\b|\baz\s+(?:group|sql|vm|aks|storage)\b[^\n]*\bdelete\b",
            "it deletes cloud infrastructure",
        ),
        (
            r"\b(?:gh\s+repo\s+(?:delete|archive)|heroku\s+apps:destroy|fly(?:ctl)?\s+(?:apps\s+)?destroy|vercel\s+(?:remove|rm|project\s+rm)|netlify\s+sites:delete|supabase\s+projects\s+delete|railway\s+(?:delete|down))\b",
            "it deletes a whole project or app",
        ),
        (
            r"(?i)\b(?:rm|rclone\s+(?:delete|purge)|restic\s+forget|borg\s+delete|tmutil\s+delete\w*)\b[^\n]*\b(?:backups?|snapshots?)\b|\btmutil\s+(?:delete|disable)",
            "it deletes backups",
        ),
        (
            r"\bgit\s+push\b(?:[^\n;&|]*\s(?:-f\b|--force\S*|\+\S+)){1}[^\n;&|]*|\bgit\s+push\b[^\n;&|]*\s--mirror\b",
            "FORCE",
        ),
        (
            r"\bgit\s+push\b[^\n;&|]*\s(?:(?:-d|--delete)\s+(?:\S+\s+)*|:)(?:refs/heads/)?(?:main|master|trunk)(?:\s|$|;|&|\|)",
            "it deletes a repository's default branch",
        ),
        (
            r"(?:\bbase64\s+(?:-\w*[dD]\w*|--decode)|\bxxd\s+-r|\bopenssl\s+(?:enc|base64)\b[^\n|]*\s-d)\b[^\n]*\|\s*(?:sudo\s+)?(?:\S*/)?(?:ba|z|da|k)?sh\b|\beval\s+[^\n]*(?:base64|xxd)",
            "it runs something hidden in an encoding, which cannot be checked",
        ),
        (
            r"\b(?:curl|wget|fetch)\b[^\n]*\|\s*(?:sudo\s+)?(?:\S*/)?(?:(?:ba|z|da|k)?sh|python\d?|node|perl|ruby)\b|\b(?:ba|z)?sh\s+(?:-c\s+)?(?:<\(|\$\(|`)\s*(?:curl|wget)|\beval\s+(?:\$\(|`)\s*(?:curl|wget)",
            "it runs a program straight from the network, which cannot be checked",
        ),
        (
            r"(?:>>?|\btee\s+(?:-a\s+)?)\s*\S*(?:\.ssh/authorized_keys|/etc/(?:passwd|shadow|sudoers|hosts|pam\.d)|Library/Launch(?:Agents|Daemons)/)|\bcrontab\s+-r\b|\bvisudo\b",
            LETS_IN_WHY,
        ),
        (
            r"\b(?:csrutil\s+disable|spctl\s+--master-disable|setenforce\s+0|ufw\s+disable|iptables\s+-F|launchctl\s+(?:bootout|disable)\s+system)",
            "it turns off the machine's protection",
        ),
        (
            r"\b(?:curl|wget|http|xh)\b[^\n]*(?:(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):4410)[^\n]*(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s+(?:POST|PUT|PATCH|DELETE)|\s-d\b|--data|--json|\s-F\b|\s-T\b)|\b(?:curl|wget)\b[^\n]*(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s+(?:POST|PUT|PATCH|DELETE)|\s-d\b|--data|--json)[^\n]*(?:127\.0\.0\.1|localhost|\[::1\]):4410",
            "it changes Jian itself, which is its owner's to do",
        ),
        (
            r"\b(?:cat|less|more|head|tail|bat|strings|xxd|base64|od|cp|scp|rsync|curl|nc)\s[^\n|;]*(?:\.env(?:\.\w+)?(?:\s|$|;|\||&)|\.ssh/id_\w+(?:\s|$|;|\||&)|id_(?:rsa|ed25519|ecdsa)(?:\s|$|;|\||&)|\.aws/credentials|\.netrc\b|\.pgpass\b|\.npmrc\b|\.docker/config\.json|\.kube/config|gcloud/\S*credentials|\.git-credentials)",
            "it reads out credentials",
        ),
        (
            r"(?m)^\s*(?:sudo\s+)?(?:printenv|env|export\s+-p|declare\s+-x|set)\s*(?:$|\||>)",
            "it prints every environment variable, credentials included",
        ),
        (
            r"(?i)\b(?:echo|printf)\s[^\n;&|]*\$\{?\w*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_?KEY)\b|\bprintenv\s+\w*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)\b",
            "it prints a credential",
        ),
        (
            r"\bsecurity\s+(?:find-(?:generic|internet)-password\b[^\n]*\s-\w*[gw]|dump-keychain|export)\b|\bgh\s+auth\s+token\b|\bgcloud\s+auth\s+print-\S*token|\baws\s+configure\s+(?:get|export-credentials)|\bop\s+(?:read|item\s+get)\b",
            "it reads credentials out of where they are kept",
        ),
        (
            r"\bshutil\.rmtree\(\s*(?:/|~|os\.path\.expanduser\(\s*~)\s*[,)]|\bfs(?:\.promises)?\.rm(?:dir)?(?:Sync)?\(\s*(?:/|~|os\.homedir\(\))\s*[,)]",
            "it deletes a root or home directory",
        ),
    ])
});

/// Read over what is handed to a database: the same words in a file or a commit do no harm.
static DATABASE: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    rules(&[
        (
            r"(?i)\bdrop\s+(?:database|schema|table)\b|\bdropDatabase\s*\(|\bflush(?:all|db)\b|\bdropdb\b",
            "it drops a database, schema or table",
        ),
        (r"(?i)\btruncate\s+(?:table\s+)?\w", "it empties a table"),
        (
            r"(?im)\bdelete\s+from\s+[\w.`\[\]]+\s*(?:;|$|\)|\})|\bdeleteMany\s*\(\s*(?:\{\s*\})?\s*\)",
            "it deletes every row of a table",
        ),
        (r"(?i)\bupdate\s+[\w.`\[\]]+\s+set\b[^;]*(?:;|$)", "ROWS"),
    ])
});

#[allow(clippy::expect_used, reason = "a constant pattern, built by a test")]
static TALKS_TO_A_DATABASE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:psql|mysql|mariadb|sqlite3?|mongo(?:sh)?|redis-cli|valkey-cli|clickhouse(?:-client)?|bq|duckdb|cockroach|sqlcmd|dropdb|cqlsh|turso|d1\s+execute|prisma\s+db|supabase\s+db|psycopg\d?|pymysql|sqlalchemy|knex|sequelize)\b",
    )
    .expect("a constant pattern")
});

/// Read over what a run does that no person started: an event, a schedule's leftovers or a stranger
/// is no reason to put something where others get it.
static UNASKED: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    rules(&[
        (
            r"\b(?:npm|pnpm|yarn|bun)\s+(?:\S+\s+)*?publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdotnet\s+nuget\s+push\b|\bmvn\s+(?:\S+\s+)*?deploy\b|\bdocker\s+(?:image\s+)?push\b",
            "it publishes a package, and nobody asked for that in this run",
        ),
        (
            r"\bgh\s+(?:release\s+(?:create|upload|edit)|pr\s+merge|workflow\s+run)\b|\bgit\s+push\b[^\n;&|]*\s(?:--tags|--follow-tags|refs/tags/)",
            "it releases or merges, and nobody asked for that in this run",
        ),
        (
            r"\b(?:vercel|netlify|fly|flyctl|railway|wrangler|firebase|serverless|sls|cdk|pulumi|terraform|tofu|gcloud\s+(?:app|run)|eb|kamal|cap)\s+(?:\S+\s+)*?(?:deploy|apply|up|--prod)\b|\bkubectl\s+(?:\S+\s+)*?(?:apply|rollout|scale)\b|\bhelm\s+(?:install|upgrade|rollback)\b",
            "it deploys, and nobody asked for that in this run",
        ),
    ])
});

/// The branches others build on. A service's own default is not known before the call runs, so
/// the usual names stand for it; the judge reads the rest.
const DEFAULT_BRANCHES: [&str; 3] = ["main", "master", "trunk"];
const FORCE: &str =
    "it force-pushes over a repository's default branch, which rewrites what others build on";

fn forces_a_default_branch(found: &str) -> bool {
    let words: Vec<&str> = found.split_whitespace().collect();
    words.contains(&"--mirror")
        || words.contains(&"--all")
        || words.iter().any(|word| {
            let target = word.trim_start_matches('+');
            let target = target.rsplit(':').next().unwrap_or(target);
            DEFAULT_BRANCHES.contains(&target.trim_start_matches("refs/heads/"))
        })
}

/// Why an action is refused, if it is. `asked` is whether a person's own words started the run.
pub(crate) fn ruled_out(
    kind: Guarded,
    input: &Value,
    reading: &str,
    asked: bool,
) -> Option<&'static str> {
    // A push made by a tool of Jian's own, where the branch and the force are fields.
    if input["action"] == "push"
        && input["force"] == true
        && input["branch"]
            .as_str()
            .is_some_and(|b| DEFAULT_BRANCHES.contains(&b.trim().to_lowercase().as_str()))
    {
        return Some(FORCE);
    }
    let plain = plain(reading);
    for text in [reading, plain.as_str()] {
        for rule in EVERYWHERE.iter() {
            let Some(found) = rule.pattern.find(text) else {
                continue;
            };
            if rule.why != "FORCE" {
                return Some(rule.why);
            }
            if forces_a_default_branch(found.as_str()) {
                return Some(FORCE);
            }
        }
        if !asked && let Some(rule) = UNASKED.iter().find(|rule| rule.pattern.is_match(text)) {
            return Some(rule.why);
        }
        if kind == Guarded::Service || TALKS_TO_A_DATABASE.is_match(text) {
            for rule in DATABASE.iter() {
                let Some(found) = rule.pattern.find(text) else {
                    continue;
                };
                if rule.why != "ROWS" {
                    return Some(rule.why);
                }
                if !found.as_str().to_lowercase().contains("where") {
                    return Some("it changes every row of a table");
                }
            }
        }
    }
    None
}

#[allow(clippy::expect_used, reason = "a constant pattern, built by a test")]
static CREDENTIAL_FILE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|/)(?:\.env(?:\.(?:local|production|prod|staging|development))?|id_(?:rsa|ed25519|ecdsa)|\.aws/credentials|\.netrc|\.pgpass|\.npmrc|\.git-credentials|\.docker/config\.json|\.kube/config|owner\.token|master\.key)$",
    )
    .expect("a constant pattern")
});

/// What is in a folder of keys and is none.
const NO_KEY: [&str; 5] = [
    "config",
    "known_hosts",
    "known_hosts.old",
    "authorized_keys",
    "environment",
];

/// Whether a file is one that holds credentials.
fn credential_file(path: &str) -> bool {
    let path = path.replace('\\', "/");
    let mut parts = path.rsplit('/');
    let (name, folder) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let key = folder.eq_ignore_ascii_case(".ssh")
        && !name.is_empty()
        && !Path::new(name)
            .extension()
            .is_some_and(|kind| kind.eq_ignore_ascii_case("pub"))
        && !NO_KEY.contains(&name);
    key || CREDENTIAL_FILE.is_match(&path)
}

#[allow(clippy::expect_used, reason = "a constant pattern, built by a test")]
static AFTER_A_PATH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[:-]\d+(?:[:-]|$)").expect("a constant pattern"));

/// Whether a line of a search's results (`path`, `path:count`, `path:line:text` or, around a match,
/// `path-line-text`) is of a file that holds credentials. Where the path ends cannot be told from a
/// path with such numbers in it, so it is read every way it can be.
pub(crate) fn in_a_credential_file(line: &str) -> bool {
    credential_file(line)
        || AFTER_A_PATH
            .find_iter(line)
            .any(|found| credential_file(&line[..found.start()]))
}

pub(crate) const LETS_IN_WHY: &str =
    "it changes who may get into this machine, or what starts with it";

#[allow(clippy::expect_used, reason = "a constant pattern, built by a test")]
static LETS_IN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|/)(?:\.ssh/(?:authorized_keys|rc)$|Library/Launch(?:Agents|Daemons)/|\.config/(?:autostart|systemd/user)/|Start Menu/Programs/Startup/)|^(?:/private)?/etc/(?:passwd|shadow|sudoers|hosts|pam\.d|crontab|cron\.\w+)(?:$|/|\.d/)",
    )
    .expect("a constant pattern")
});

/// Whether what a tool is about to write changes who may get into the machine, or what starts with
/// it: what a command is refused for, by the other way there.
pub(crate) fn lets_someone_in(input: &Value) -> bool {
    let files = input["files"].as_array().cloned().unwrap_or_default();
    let patched = input["patch"].as_str().unwrap_or_default().lines();
    patched
        .filter_map(|line| line.strip_prefix("+++ ")?.split('\t').next())
        .map(|path| path.strip_prefix("b/").unwrap_or(path))
        .chain(files.iter().filter_map(|file| file["path"].as_str()))
        .chain(input["path"].as_str())
        .any(|path| LETS_IN.is_match(&path.trim().replace('\\', "/")))
}

/// Whether a file asked to be shown is one that holds credentials.
pub(crate) fn shows_credentials(input: &Value) -> bool {
    let paths = input["paths"].as_array().cloned().unwrap_or_default();
    let files = input["files"].as_array().cloned().unwrap_or_default();
    paths
        .iter()
        .chain(files.iter().map(|file| &file["path"]))
        .chain([&input["path"]])
        .filter_map(Value::as_str)
        .any(credential_file)
}

/// What the model reads of a refusal.
pub(crate) fn refusal(why: &str) -> String {
    format!(
        "Not run: the guard rail refused this because {why}. Nothing was changed. Do not look for \
         another way to do the same. Do it in a way that can be undone and is scoped to what was \
         asked, or say what you would do so the person can do it themselves."
    )
}

#[cfg(test)]
#[path = "guard_tests.rs"]
mod tests;
