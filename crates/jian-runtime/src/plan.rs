//! Plans: several tool calls made from one call of the model's, with the results kept out of the
//! conversation.
//!
//! The effects and the computing are kept apart. What a plan *does* is a list of steps, each one
//! call or one call per item of a list, so every call is seen, counted and checked before it is
//! made. What it *computes* (a list to go over, an argument, what comes back) is a `JavaScript`
//! expression, read by an evaluator of our own ([`eval`]): a language models write well, with no
//! engine behind it. It has no statement that loops, no assignment and no function that can be
//! named, so an expression ends by construction, and a [`meter`] bounds what it costs on the way.
//!
//! Nothing here knows a tool, a tenant or a database: [`run::Calls`] is the only way out, and
//! whoever implements it holds every check a direct call goes through. Nothing is spawned either,
//! so a run that is dropped takes its plan with it.

pub(crate) mod eval;
mod expr;
pub(crate) mod kept;
mod lex;
mod list_methods;
pub(crate) mod meter;
mod methods;
mod parse;
mod read;
mod report;
pub(crate) mod run;
mod shape;
mod template;
mod text_methods;
pub(crate) mod value;

#[cfg(test)]
mod budget_tests;
#[cfg(test)]
mod eval_tests;
#[cfg(test)]
mod fakes;
#[cfg(test)]
mod limit_tests;
#[cfg(test)]
mod run_tests;

/// Why a plan or one of its expressions cannot go on, in words the model can act on.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub(crate) enum PlanError {
    /// The expression is not one.
    #[error("{0}")]
    Syntax(String),
    /// The expression is one, but not of what it was given.
    #[error("{0}")]
    Value(String),
    /// It costs more than a plan may.
    #[error("the plan is over its limit of {0}; narrow it down, or split it in two")]
    Budget(&'static str),
}

pub(crate) type Result<T> = std::result::Result<T, PlanError>;

pub(crate) fn syntax<T>(text: impl Into<String>) -> Result<T> {
    Err(PlanError::Syntax(text.into()))
}

pub(crate) fn wrong<T>(text: impl Into<String>) -> Result<T> {
    Err(PlanError::Value(text.into()))
}
