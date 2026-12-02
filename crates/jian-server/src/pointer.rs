//! What an agent's pointer looks like, on the screen and in a page: its name, and its own color.

use jian_store::{AgentId, Database, TenantCtx};

/// The colors of the bots the panel draws, as its `bot/colors.ts` has them.
const BOTS: [(&str, &str); 13] = [
    ("pearl", "#f6f6fa"),
    ("violet", "#8b6cf6"),
    ("sky", "#4fb3f6"),
    ("mint", "#4fd6a6"),
    ("lime", "#a8d93a"),
    ("lemon", "#ffd43d"),
    ("tangerine", "#ff9238"),
    ("coral", "#ff6457"),
    ("rose", "#ff78b8"),
    ("graphite", "#454a5c"),
    ("red", "#e5363c"),
    ("brown", "#8a5733"),
    ("green", "#35a852"),
];
/// For an agent with another picture, or none: as far from one another as eight hues get, and all
/// read on the dark rim a pointer is drawn with.
const OTHERS: [&str; 8] = [
    "#4299ff", "#ff6b5e", "#34c77b", "#b57bff", "#ff9f2e", "#19c2d1", "#ff5fa8", "#e5c02b",
];
const MAX_NAME_CHARS: usize = 40;

/// An agent's pointer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPointer {
    /// What is written beside it.
    pub name: String,
    /// `#rrggbb`.
    pub color: String,
}

impl AgentPointer {
    /// The pointer of `agent`.
    pub async fn of(db: &Database, ctx: &TenantCtx, agent: &AgentId) -> Self {
        let found = db.agent_for_run(ctx, agent).await.unwrap_or_else(|error| {
            tracing::warn!(%error, "could not read an agent to draw its pointer");
            None
        });
        let (name, avatar) =
            found.map_or_else(Default::default, |agent| (agent.name, agent.avatar));
        Self {
            name: label(&name),
            color: color(agent.as_str(), avatar.as_deref()).to_owned(),
        }
    }
}

fn label(name: &str) -> String {
    let name: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
    if name.is_empty() {
        "Agent".to_owned()
    } else {
        name
    }
}

fn color(agent: &str, avatar: Option<&str>) -> &'static str {
    let parts = avatar.and_then(|avatar| avatar.strip_prefix("bot:"));
    let named = parts.and_then(|parts| {
        parts
            .split('&')
            .find_map(|part| part.strip_prefix("color="))
    });
    let bot = named.and_then(|name| BOTS.iter().find(|(id, _)| *id == name));
    bot.map_or_else(
        || {
            let hash = agent.bytes().fold(0u32, |hash, byte| {
                hash.wrapping_mul(31).wrapping_add(byte.into())
            });
            OTHERS[hash as usize % OTHERS.len()]
        },
        |(_, color)| color,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pointer_is_the_color_of_its_bot_and_otherwise_always_the_same() {
        assert_eq!(
            color("a", Some("bot:shape=cat&color=mint&eyes=dot")),
            "#4fd6a6"
        );
        for other in [None, Some("data:image/png;base64,x"), Some("bot:color=new")] {
            assert_eq!(color("agt_1", other), color("agt_1", None));
            assert!(OTHERS.contains(&color("agt_1", other)));
        }
        assert_eq!(label("  Mira "), "Mira");
        assert_eq!(label(" "), "Agent");
        assert_eq!(label(&"á".repeat(90)).chars().count(), MAX_NAME_CHARS);
    }
}
