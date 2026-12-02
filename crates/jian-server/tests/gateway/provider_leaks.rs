//! The generic crates ask `jian-llm` what a model provider can do; none of them names one.

use std::path::{Path, PathBuf};

/// The vocabulary of model vendors, products and model families.
const VENDORS: [&str; 9] = [
    "anthropic",
    "openai",
    "chatgpt",
    "codex",
    "claude",
    "haiku",
    "sonnet",
    "opus",
    "gemini",
];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn the_server_has_no_model_provider_branches() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut found = Vec::new();
    for name in ["jian-server", "jian-store", "jian-runtime", "jian-protocol"] {
        let mut files = Vec::new();
        rust_files(&crates.join(name).join("src"), &mut files);
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap().to_lowercase();
            for (line, text) in text.lines().enumerate() {
                if VENDORS.iter().any(|word| text.contains(word)) {
                    found.push(format!("{}:{}", file.display(), line + 1));
                }
            }
        }
    }
    assert!(
        found.is_empty(),
        "model providers are named in:\n{}",
        found.join("\n")
    );
}
