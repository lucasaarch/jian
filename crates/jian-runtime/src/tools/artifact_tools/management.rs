//! Finding and organizing artifacts, in the run's conversation and project.

mod catalog;
mod folders;
mod organize;

use std::sync::Arc;

use crate::tool::Tool;

pub(super) use super::{ArtifactEvent, actor, announce, not_found, spec, text};

pub(super) fn tools() -> Vec<Arc<dyn Tool>> {
    [catalog::tools(), organize::tools(), folders::tools()].concat()
}
