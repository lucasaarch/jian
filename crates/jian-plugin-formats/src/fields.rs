//! What a server asks the owner for: the `${…}` placeholders in its URL and headers. They are
//! kept as written and only reported; nothing here expands one.

use serde::{Deserialize, Serialize};

/// A value the owner fills in at install.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    /// The placeholder's name as written: `ACME_TOKEN`, or `user_config.team`.
    pub key: String,
    /// What to call it on screen: the name, without `user_config.`.
    pub label: String,
    /// Whether the value goes to the vault: it is in a header, or its name says it is a secret.
    pub secret: bool,
    /// The default the placeholder gives (`${HOST:-mcp.acme.test}`).
    pub default: Option<String>,
}

const USER_CONFIG: &str = "user_config.";
const SECRET_WORDS: [&str; 4] = ["TOKEN", "KEY", "SECRET", "PASSWORD"];

/// Adds the placeholders of `text` to `fields`, once each: one used twice is secret if either use
/// is, and keeps its first default.
pub(crate) fn scan(text: &str, in_header: bool, fields: &mut Vec<Field>) {
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        rest = &rest[start + 2..];
        let Some(end) = rest.find('}') else {
            return;
        };
        if let Some(field) = placeholder(&rest[..end], in_header) {
            match fields.iter_mut().find(|known| known.key == field.key) {
                Some(known) => {
                    known.secret |= field.secret;
                    if known.default.is_none() {
                        known.default = field.default;
                    }
                }
                None => fields.push(field),
            }
        }
        rest = &rest[end + 1..];
    }
}

fn placeholder(inner: &str, in_header: bool) -> Option<Field> {
    let word = |name: &str, extra: &str| {
        !name.is_empty()
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || extra.contains(c))
    };
    let (key, label, default) = match inner.strip_prefix(USER_CONFIG) {
        Some(label) if word(label, "-") => (inner, label, None),
        Some(_) => return None,
        None => {
            let (name, default) = match inner.split_once(":-") {
                Some((name, default)) => (name, Some(default.to_owned())),
                None => (inner, None),
            };
            if !word(name, "") {
                return None;
            }
            (name, name, default)
        }
    };
    let upper = label.to_ascii_uppercase();
    Some(Field {
        key: key.to_owned(),
        label: label.to_owned(),
        secret: in_header || SECRET_WORDS.iter().any(|word| upper.contains(word)),
        default,
    })
}
