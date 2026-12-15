---
name: built-in-skills
description: Use when changing a tool, screen, setting, limit, or behavior that a Jian agent may need to explain or act on.
---

# Built-in skills

Built-in instructions live in `apps/jian-gateway/src/core/skills/`. Search that directory for
the changed tool, label, or behavior and update the instructions in the same change. Verify tool
names against the gateway runtime and screen labels against `apps/jian`. A new tool needs
instructions where its schema and description alone leave agents without a workflow.

1. Keep one focused workflow per skill. Put its name, one-sentence trigger, and Markdown
   instructions in its TypeScript module. Register it in `builtinSkillNames` and
   `availableBuiltinSkills` in `builtin-skills.ts`.
2. Gate each skill on the capabilities passed by `src/core/runtime/agent-runtime.ts`. Use a
   conditional body when optional tools affect the workflow. See `coding.ts` for shell access
   and `memory-keeping.ts` for memory programs. The catalog and instructions must match the
   tools available in the current run.
3. Use exact tool and UI names, explain meaningful decisions and recovery steps, and give a way
   to verify the outcome. Write in English and use fictional examples.
4. Check discoverability with `search_skills` and loading with `load_skill` when those tools
   are available. Test any changed availability or conditional instructions through the skill
   library.

Run `pnpm --filter @jian/jian-gateway test tests/core/skills/builtin-skills.test.ts` for built-in
availability checks. Those tests cover capability gating. Compare changed prose with the code
for tool behavior, labels, and limits. To try a rebuilt local gateway from Desktop, use
**Restart local gateway** in the palette.
