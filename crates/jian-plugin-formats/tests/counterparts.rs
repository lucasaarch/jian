//! The tools other apps' skills name, and which of them Jian has a tool for.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_plugin_formats::{COUNTERPARTS, FOREIGN_TOOLS, FileTree, mentions, read_plugin};

#[test]
fn finds_backticked_and_allowed_tools() {
    let text = "---\nname: check\nallowed-tools: Read, Grep\n---\nUse `Bash` to run the tests.\n";
    assert_eq!(mentions(text), ["Bash", "Grep", "Read"]);
}

#[test]
fn allowed_tools_as_a_yaml_list_and_with_arguments() {
    let text = "---\nname: check\nallowed-tools:\n  - Bash(git add:*)\n  - WebFetch\ndescription: Checks\n---\nBody.\n";
    assert_eq!(mentions(text), ["Bash", "WebFetch"]);
}

#[test]
fn ignores_plain_words() {
    assert!(mentions("Read the file and write it down, then Edit nothing.").is_empty());
    // Inside backticks a name must be a whole word.
    assert!(mentions("Run `Bashful` and `ReadMe`.").is_empty());
}

#[test]
fn without_counterpart_only_lists_what_jian_lacks() {
    let skill = "---\nname: notes\n---\nRun `Bash`, then `NotebookEdit` and `TodoWrite`.\n";
    let tree = FileTree::new([("skills/notes/SKILL.md".to_owned(), skill.to_owned())]);
    let bundle = read_plugin("notes", &tree).unwrap();
    let notes = &bundle.skills[0];
    assert_eq!(notes.mentions, ["Bash", "NotebookEdit", "TodoWrite"]);
    assert_eq!(notes.without_counterpart, ["NotebookEdit", "TodoWrite"]);
}

#[test]
fn every_counterpart_name_is_a_foreign_tool() {
    for counterpart in COUNTERPARTS {
        assert!(
            FOREIGN_TOOLS.contains(&counterpart.foreign),
            "{}",
            counterpart.foreign
        );
        assert!(!counterpart.jian.is_empty(), "{}", counterpart.foreign);
    }
}

#[test]
fn plan_tools_have_no_counterpart() {
    // Jian's `use_tools` batches calls; it is not a todo list, so the glossary must not offer it.
    for name in ["TodoWrite", "update_plan"] {
        assert!(FOREIGN_TOOLS.contains(&name));
        assert!(COUNTERPARTS.iter().all(|c| c.foreign != name), "{name}");
    }
}
