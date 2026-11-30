//! What a provider says about one of its models. The lists themselves are never kept here: they
//! are read from the provider's own account when asked (see `jian-llm`), because the models an
//! account may call change with its plan, and a list written into the code is stale the day a
//! vendor ships.

/// What is known of one model. Every field but the id may be missing: a vendor that does not say
/// is a gap, never a guess.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModelInfo {
    /// The provider's own id for it, which is what a request sends.
    pub id: String,
    /// What a person calls it.
    pub name: Option<String>,
    /// The most tokens of prompt and answer together, in tokens.
    pub context_window: Option<u32>,
    /// The most tokens it writes in one answer, in tokens.
    pub max_output_tokens: Option<u32>,
    /// What it reads: `text`, `image`, `pdf`, `audio`, `video`.
    pub input_modalities: Vec<String>,
    /// What it writes, in the same words.
    pub output_modalities: Vec<String>,
    /// The reasoning levels it takes, weakest first (`low`, `medium`, `high`...).
    pub reasoning_efforts: Vec<String>,
    /// The family the vendor files it under, when it says.
    pub line: Option<String>,
    /// Where it is in its life (`active`, `deprecated`...), when the vendor says.
    pub lifecycle: Option<String>,
    /// Whether it calls tools, when that is said.
    pub tools: Option<bool>,
    /// What its tokens cost, when that is known.
    pub price: Option<ModelPrice>,
}

/// What a model's tokens cost, in millionths of a dollar for a million of them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TokenRates {
    /// Prompt tokens neither read from the cache nor written to it.
    pub input: u64,
    /// Tokens the model writes, thinking included.
    pub output: u64,
    /// Prompt tokens read from the cache.
    pub cache_read: u64,
    /// Prompt tokens written to a cache that lasts minutes.
    pub cache_write: u64,
}

/// A vendor's list price of a model. A subscription is not billed by it, and what it would have
/// cost is still worth knowing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelPrice {
    /// What every call costs, but for [`Self::long`].
    pub rates: TokenRates,
    /// What a call costs whose whole prompt is over [`LONG_PROMPT`] tokens, where that is more.
    pub long: Option<TokenRates>,
}

/// The tokens of one call, which do not overlap but for the last.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BilledTokens {
    /// Prompt tokens neither read from the cache nor written to it.
    pub input: u64,
    /// Tokens the model wrote.
    pub output: u64,
    /// Prompt tokens read from the cache.
    pub cache_read: u64,
    /// Prompt tokens written to the cache.
    pub cache_write: u64,
    /// How many of [`Self::cache_write`] were written to be kept for an hour.
    pub cache_write_hour: u64,
}

/// Past how many tokens of prompt a model may cost more.
pub const LONG_PROMPT: u64 = 200_000;

impl ModelPrice {
    /// The price models.dev gives a model, where it gives one. `read` is the number at a path under
    /// the model's `cost`, in dollars for a million tokens (`input`, `context_over_200k/input`).
    pub fn read(read: impl Fn(&str) -> Option<f64>) -> Option<Self> {
        let rates = |under: &str| {
            let rate = |name: &str| micros(read(&format!("{under}{name}"))?);
            let input = rate("input")?;
            Some(TokenRates {
                input,
                output: rate("output")?,
                // A vendor that names no price for its cache charges it as any prompt.
                cache_read: rate("cache_read").unwrap_or(input),
                cache_write: rate("cache_write").unwrap_or(input),
            })
        };
        Some(Self {
            rates: rates("")?,
            long: rates("context_over_200k/"),
        })
    }

    /// What a call cost, in millionths of a dollar. What is written to be kept for an hour costs
    /// twice the prompt's price: one vendor writes such a cache, and that is its price on every
    /// model of it.
    #[must_use]
    pub fn cost(&self, tokens: &BilledTokens) -> u64 {
        let prompt = tokens
            .input
            .saturating_add(tokens.cache_read)
            .saturating_add(tokens.cache_write);
        let rates = match &self.long {
            Some(long) if prompt > LONG_PROMPT => long,
            _ => &self.rates,
        };
        let hour = tokens.cache_write_hour.min(tokens.cache_write);
        let parts = [
            (tokens.input, rates.input),
            (tokens.output, rates.output),
            (tokens.cache_read, rates.cache_read),
            (tokens.cache_write - hour, rates.cache_write),
            (hour, rates.input.saturating_mul(2)),
        ];
        let total: u128 = parts
            .iter()
            .map(|(count, rate)| u128::from(*count) * u128::from(*rate))
            .sum();
        u64::try_from((total + 500_000) / 1_000_000).unwrap_or(u64::MAX)
    }
}

/// Dollars as millionths of one. Nothing that is not a price passes for one.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "checked to be a price: not negative and far under what the number holds"
)]
fn micros(dollars: f64) -> Option<u64> {
    (dollars.is_finite() && (0.0..=1_000_000.0).contains(&dollars))
        .then(|| (dollars * 1_000_000.0).round() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Opus 5.5 as models.dev has it, in dollars for a million tokens.
    fn opus() -> ModelPrice {
        ModelPrice::read(|path| match path {
            "input" => Some(4.0),
            "output" => Some(20.0),
            "cache_read" => Some(0.2),
            "cache_write" => Some(5.0),
            _ => None,
        })
        .unwrap()
    }

    #[test]
    fn a_call_that_writes_to_both_caches_costs_each_at_its_own_price() {
        let tokens = BilledTokens {
            input: 1_000,
            output: 2_000,
            cache_read: 100_000,
            cache_write: 50_000,
            cache_write_hour: 20_000,
        };
        // 4,000 + 40,000 + 20,000 + 30,000 x 5 + 20,000 x 8.
        assert_eq!(opus().cost(&tokens), 374_000);
        let minutes = BilledTokens {
            cache_write_hour: 0,
            ..tokens
        };
        assert_eq!(opus().cost(&minutes), 314_000);
        // More kept for an hour than was written is what was written.
        let odd = BilledTokens {
            cache_write_hour: 90_000,
            ..tokens
        };
        assert_eq!(opus().cost(&odd), 64_000 + 400_000);
        assert_eq!(opus().cost(&BilledTokens::default()), 0);
        let most = BilledTokens {
            input: u64::MAX,
            output: u64::MAX,
            cache_read: u64::MAX,
            cache_write: u64::MAX,
            cache_write_hour: u64::MAX,
        };
        assert_eq!(opus().cost(&most), u64::MAX);
    }

    #[test]
    fn a_long_prompt_costs_what_the_vendor_says_of_long_ones() {
        let price = ModelPrice::read(|path| {
            Some(match path {
                "input" => 1.0,
                "output" => 10.0,
                "context_over_200k/input" => 2.0,
                "context_over_200k/output" => 15.0,
                _ => return None,
            })
        })
        .unwrap();
        let call = |input| BilledTokens {
            input,
            output: 1_000_000,
            ..BilledTokens::default()
        };
        assert_eq!(price.cost(&call(200_000)), 10_200_000);
        assert_eq!(price.cost(&call(200_001)), 15_400_002);
        // A cache with no price of its own is prompt.
        assert_eq!(price.rates.cache_read, price.rates.input);
    }

    #[test]
    fn what_is_no_price_is_none() {
        for bad in [f64::NAN, f64::INFINITY, -1.0, 1e12] {
            assert_eq!(ModelPrice::read(|_| Some(bad)), None);
        }
        assert_eq!(
            ModelPrice::read(|path| (path == "input").then_some(1.0)),
            None
        );
        let free = ModelPrice::read(|_| Some(0.0)).unwrap();
        assert_eq!(free.rates, TokenRates::default());
    }
}
