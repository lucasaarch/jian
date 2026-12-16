---
name: jian-code-readability
description: Write, document, and review maintainable Jian Desktop and Gateway code. Use when refactoring for human readability, documenting a module or contract, or simplifying dense logic, long functions, and duplicated rules.
---

# Jian code readability

Write for the maintainer who will read the diff and debug it later. Read the surrounding implementation and its callers before deciding where new logic belongs. Preserve the repository's naming and formatting conventions.

## Make the flow readable

- Group statements that do one thing and use a blank line where the responsibility changes. For example, separate input validation, the main operation, and its result or cleanup. Keep related lines together.
- Name values with the domain terms the caller uses. Give an important intermediate result a local name when that makes its meaning or the branch that consumes it evident. Expand dense expressions and nested ternaries into ordinary statements when a reader would have to decode them.
- Keep the main path visible. Use guard clauses for independent early exits. Make the order of state changes, network calls, and cleanup easy to trace. Remove branches, temporary state, and wrappers that serve no distinct purpose.
- Split a long function where responsibilities change or a block needs its own explanation. A useful helper has a clear purpose, explicit inputs, and a result or effect a caller can understand from its name. Keep single-use helpers close to their caller. Inline trivial helpers when that makes the sequence easier to follow.
- Keep a cohesive feature together when a maintainer benefits from reading it in one file. Organize a large module with sections that follow the feature's flow. Split at a meaningful dependency or responsibility boundary. Export only symbols with a caller outside the module.

## Share rules

Search for an existing helper before adding one. Extract a reusable utility when multiple callers implement the same rule and should change together. Keep it near the feature that owns the rule, and move it to a shared module when multiple features actually need it. Check caller-specific defaults, ordering, and failure behavior before consolidating.

## Document the contracts

For a substantial module, add a module-level comment that explains what it owns, where work enters, which callers share its operations, and where important state lives. Describe the path from input to outcome and name the invariants a maintainer needs to preserve. Section headings help readers navigate. The overview and comments explain what the headings leave open.

Document exported functions and internal helpers when a caller needs information beyond the types. Include relevant preconditions, defaults, units, scope, failure behavior, side effects, or lifetime. Explain why a transaction, ordering constraint, or compatibility rule exists and describe the observable failure that would follow from changing it. Use a concrete scenario when timing or state makes the rule easy to misunderstand.

Place a local comment at the decision that enforces a tricky rule. Let the code express routine steps. Keep the detailed explanation in one place and point to it from other callers when they depend on it. Check explanations against the real caller, schema, and tests. Update comments with the contract whenever behavior changes.

For example, when documenting the agent profile row lock, explain that an instruction tool edits a version it previously read. If two edits start from the same version, the first commit advances it and the second detects the conflict while holding the lock. Explain that profile and revision writes share the transaction so readers always have a snapshot for a committed version.

## Review the diff as a maintainer

Read the changed path from its normal entry point through the outcome. Check that a reader can see the happy path and failure behavior, understand each extracted helper, and identify where to change a shared rule. For a documented flow, check that the reader can explain what must hold and what would break if it changed. Keep cleanup local to the task. When refactoring, verify behavior through the relevant entry point with [Jian testing](../jian-testing/SKILL.md).
