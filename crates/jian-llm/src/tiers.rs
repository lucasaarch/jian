//! Which of a vendor's models is its small one, and which is the next one down from a model:
//! the work a subagent is handed is run on the newest model of its tier that costs no more than
//! the agent's own.
//!
//! Vendors say it in their model names, so the names are read here and nowhere else.

use jian_core::{ModelInfo, ProviderKind};

/// How much model a piece of work needs, least first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tier {
    /// A lookup, a summary, one file.
    Light,
    /// A bounded change.
    Standard,
    /// Hard or risky work: the agent's own model.
    Deep,
}

impl Tier {
    /// Every one, least first.
    pub const ALL: [Self; 3] = [Self::Light, Self::Standard, Self::Deep];
}

/// Whether a vendor sells this model as its small one. A vendor not named here sells none by name.
#[must_use]
pub fn is_light_model(provider: ProviderKind, model: &str) -> bool {
    let names: &[&str] = match provider {
        ProviderKind::Anthropic => &["haiku"],
        ProviderKind::OpenAi => &["luna", "mini", "nano"],
        ProviderKind::Google => &["flash-lite", "flash"],
        ProviderKind::Xai => &["mini", "fast"],
        _ => &[],
    };
    names.iter().any(|name| model.contains(name))
}

/// How much model the name of one says it is, for the vendors whose names say it: whole words, so
/// `gemini` is no `mini`. A family named for neither end is the middle one.
fn named_tier(model: &str) -> Tier {
    const LIGHT: [&str; 7] = ["haiku", "luna", "mini", "nano", "lite", "flash", "fast"];
    const DEEP: [&str; 7] = ["opus", "fable", "mythos", "pro", "astra", "heavy", "max"];
    let has = |names: &[&str]| {
        model
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|word| names.contains(&word))
    };
    if has(&LIGHT) {
        Tier::Light
    } else if has(&DEEP) {
        Tier::Deep
    } else {
        Tier::Standard
    }
}

/// How much model `model` of this vendor says it is, in its name. A vendor whose names do not
/// say it, or a server of the owner's own, has only middle ones.
#[must_use]
pub fn model_tier(kind: ProviderKind, model: &str) -> Tier {
    if reads_names(kind) {
        named_tier(model)
    } else {
        Tier::Standard
    }
}

/// Whether the names of this vendor's models say how big they are.
fn reads_names(kind: ProviderKind) -> bool {
    matches!(
        kind,
        ProviderKind::Anthropic
            | ProviderKind::OpenAi
            | ProviderKind::Google
            | ProviderKind::Xai
            | ProviderKind::OpenRouter
    )
}

/// The version in a model's name (`claude-haiku-4-5-20251001` is 4.5), a later one being greater. A
/// date is no version.
fn version(model: &str) -> Vec<u32> {
    model
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|digits| digits.parse().ok())
        .filter(|number| *number < 1_000)
        .take(2)
        .collect()
}

/// Whether a model answers a conversation in words. A vendor's list has models that draw, speak and
/// search beside those that do, and says so in their names where it says it nowhere else.
fn converses(model: &ModelInfo) -> bool {
    const OTHERS: [&str; 12] = [
        "embed",
        "tts",
        "audio",
        "image",
        "realtime",
        "transcribe",
        "whisper",
        "moderation",
        "search",
        "instruct",
        "live",
        "robotics",
    ];
    let speaks = &model.output_modalities;
    (speaks.is_empty() || speaks.iter().any(|kind| kind == "text"))
        && !OTHERS.iter().any(|other| model.id.contains(other))
        && model
            .lifecycle
            .as_deref()
            .is_none_or(|stage| stage != "deprecated" && stage != "retired")
}

/// The model of `listed` for a subagent's work of this tier, for an agent that answers with `own`:
/// the newest of that tier where it is below `own`, else `own` itself. Never one above it: what an
/// agent costs is its owner's choice, and work it hands on costs no more than its own.
#[must_use]
pub fn tier_model<'a>(
    provider: ProviderKind,
    own: &'a ModelInfo,
    listed: &'a [ModelInfo],
    tier: Tier,
) -> &'a ModelInfo {
    if !reads_names(provider) || tier >= named_tier(&own.id) {
        return own;
    }
    // Where both prices are known the names do not have the last word.
    let dearer = |model: &ModelInfo| {
        own.price
            .zip(model.price)
            .is_some_and(|(own, other)| other.rates.output > own.rates.output)
    };
    // A router lists every vendor's: the names are compared within one.
    let vendor = |id: &str| id.rsplit_once('/').map(|(vendor, _)| vendor.to_owned());
    listed
        .iter()
        // Of two of one version the first is taken: a vendor lists its newest first.
        .rev()
        .filter(|model| {
            named_tier(&model.id) == tier
                && converses(model)
                && !dearer(model)
                && vendor(&model.id) == vendor(&own.id)
        })
        .max_by_key(|model| version(&model.id))
        .unwrap_or(own)
}

#[cfg(test)]
mod tests {
    use jian_core::ModelPrice;

    use super::*;

    fn list(ids: &[&str]) -> Vec<ModelInfo> {
        let model = |id: &&str| ModelInfo {
            id: (*id).to_owned(),
            ..ModelInfo::default()
        };
        ids.iter().map(model).collect()
    }

    fn picks(provider: ProviderKind, ids: &[&str], own: &str) -> [String; 3] {
        let listed = list(ids);
        let own = listed.iter().find(|model| model.id == own).unwrap();
        Tier::ALL.map(|tier| tier_model(provider, own, &listed, tier).id.clone())
    }

    const CLAUDE: [&str; 7] = [
        "claude-fable-5-2",
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
        "claude-haiku-4-5-20251001",
        "claude-sonnet-4-5",
        "claude-opus-4-1",
    ];

    #[test]
    fn a_tier_is_the_newest_of_its_names_and_never_above_the_agents_own_model() {
        let of = |own| picks(ProviderKind::Anthropic, &CLAUDE, own);
        for own in ["claude-fable-5-2", "claude-opus-4-1"] {
            assert_eq!(of(own), ["claude-haiku-5-5", "claude-sonnet-5-5", own]);
        }
        for own in ["claude-sonnet-5-5", "claude-sonnet-4-5"] {
            assert_eq!(of(own), ["claude-haiku-5-5", own, own]);
        }
        let own = "claude-haiku-4-5-20251001";
        assert_eq!(of(own), [own, own, own]);
    }

    #[test]
    fn what_does_not_hold_a_conversation_is_no_tier_and_an_unsorted_list_is_read_by_version() {
        let ids = [
            "gpt-4o-mini-tts",
            "gpt-5-mini",
            "gpt-6-astra",
            "gpt-6-luna",
            "gpt-6",
            "gpt-image-7-mini",
            "gpt-5.5",
        ];
        let got = picks(ProviderKind::OpenAi, &ids, "gpt-6-astra");
        assert_eq!(got, ["gpt-6-luna", "gpt-6", "gpt-6-astra"]);
        let ids = ["gemini-3-pro", "gemini-3-flash", "gemini-4-flash-live"];
        let got = picks(ProviderKind::Google, &ids, "gemini-3-pro");
        assert_eq!(got, ["gemini-3-flash", "gemini-3-pro", "gemini-3-pro"]);
    }

    #[test]
    fn a_routers_other_vendors_and_a_server_of_the_owners_own_are_not_picked_from() {
        let ids = [
            "openai/gpt-6-luna",
            "anthropic/claude-opus-5-5",
            "anthropic/claude-haiku-5-5",
        ];
        let got = picks(ProviderKind::OpenRouter, &ids, "anthropic/claude-opus-5-5");
        assert_eq!(got[0], "anthropic/claude-haiku-5-5");
        assert_eq!(got[1], "anthropic/claude-opus-5-5");
        let ids = ["qwen-max", "qwen-mini"];
        assert_eq!(
            picks(ProviderKind::Ollama, &ids, "qwen-max"),
            ["qwen-max"; 3]
        );
    }

    #[test]
    fn a_model_that_costs_more_than_the_agents_own_is_not_picked_whatever_it_is_called() {
        let price = |output| {
            ModelPrice::read(|path| match path {
                "input" => Some(1.0),
                "output" => Some(output),
                _ => None,
            })
        };
        let mut listed = list(&["claude-opus-5-5", "claude-sonnet-6", "claude-sonnet-5-5"]);
        listed[0].price = price(20.0);
        listed[1].price = price(30.0);
        listed[2].price = price(10.0);
        let pick = tier_model(ProviderKind::Anthropic, &listed[0], &listed, Tier::Standard);
        assert_eq!(pick.id, "claude-sonnet-5-5");
    }

    #[test]
    fn a_model_the_vendor_is_taking_away_is_not_picked() {
        let mut listed = list(&["claude-opus-5-5", "claude-haiku-5-5"]);
        listed[1].lifecycle = Some("deprecated".to_owned());
        let pick = tier_model(ProviderKind::Anthropic, &listed[0], &listed, Tier::Light);
        assert_eq!(pick.id, "claude-opus-5-5");
    }
}
