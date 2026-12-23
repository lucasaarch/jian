import type { Skill } from '@jian/contracts';

export const codingWork: Skill = {
  name: 'coding-work',
  description:
    'Use when asked to read, fix, change, review or explain code, run tests, or work with Git or GitHub on this machine.',
  instructions: `# Working on code

The file tools are in the \`files\` group and commands in the \`shell\` group; load both with
\`load_tools\` before you start.

## The tools, and what each is for

- \`find_files\` — files by name with a glob (\`**/*.ts\`), newest first. Skips \`.git\` and
  \`node_modules\`.
- \`search_files\` — contents by regular expression, the way ripgrep does, respecting
  \`.gitignore\`. Ask for paths only or counts first when a search may be broad.
  If the result is truncated, narrow the folder, glob or pattern before drawing conclusions.
- \`list_directory\` — what is in one folder.
- \`read_file\` — numbered lines, the first 2000 unless you give a range. Read the part you
  need, not the whole file.
- \`edit_file\` — replaces exact passages, all or nothing. Each \`oldString\` must match the
  file exactly, indentation included and line numbers excluded, and only once: include a
  line or two around it to make it unique.
- \`write_file\` — a new file, or replacing one entirely. For part of a file, use
  \`edit_file\`.
- \`run_command\` — builds, tests, linters, Git, anything else.

A file must be read in this run before you edit or overwrite it, and the edit is refused if
it changed since you read it. That is protecting someone else's change: read it again.

## Batch independent work

Request independent file reads and searches together in one step. Use anchor with
\`read_file\` to locate a literal symbol and limit for a narrow range. For a local command
that depends only on successful edits, include it after them in the same step when its
schema offers afterEdits, naming the exact paths. Check each result. Stop for a new
decision when a check fails. Reuse previous findings and report the changed paths,
decisions, checks and anything outstanding at task boundaries.

## The cycle

1. **Find** where the thing lives: \`search_files\` for a name or a message, \`find_files\`
   for a path. Read the callers, not only the definition.
2. **Read** enough to understand how it is done here. Follow the code around it: its naming,
   its error handling, its tests.
3. **Change** the least that does the job, with \`edit_file\`. One concern per change.
4. **Check** by running what the project uses: its tests, its type checker, its linter.
   Find them in \`package.json\`, the \`Makefile\` or the README before guessing.
5. **Report** what changed, where, and what you ran. A test you did not run is a test you
   say you did not run. A failure is reported with its output, not smoothed over.

## Verify interface changes in the running app

- Look in the repository instructions, README and scripts for the project’s dev command and
  any existing preview. Check the process output or listening ports and verify the URL belongs
  to this workspace before using it. Reuse a running preview that serves this checkout.
- If it is missing, start the project's documented dev server and read its startup output for
  the URL. Vite and other servers may choose a different port. Use loopback for a local
  preview. Open the exact route and state changed by the task.
- If the turn offers browser tools, use \`browser_control\` to interact or \`inspect_page\` to
  capture and inspect the result. Open the preview from a browser that can reach that machine.
  For a native app, use a connected machine's \`remote_computer\` if available and take a
  screenshot before acting. Look at the resulting screenshot, reproduce the reported behavior,
  and check relevant sizes or interaction states before reporting visual verification.
- Name the screen and what you observed. If you only checked code or ran automated tests,
  report which part of the running interface you could not see.

## Git and GitHub

- Look before acting: \`git status\`, \`git diff\`, \`git log --oneline -10\`.
- Commit only when asked. A message says what changed, in the style the repository's log
  already uses.
- Never force-push, rewrite published history, delete branches or reset away work unless
  the person asked for exactly that.
- Clone, fetch, pull and push of GitHub repositories go through \`github_git\` when the owner
  connected GitHub (\`github\` skill); everything local stays with \`git\`.
- Issues, pull requests, reviews and runs go through GitHub's MCP server: the one the GitHub
  integration attaches when the owner connected an account (\`github\` skill), or one the
  owner configured under Plugins. Search and load its tools first, and load
  \`github-mcp\` before create/update issue or PR calls (milestones, labels, common 422s).
  There is no \`gh\` in the image.

## Judgement

- Match the codebase, not your preferences. A new dependency needs a reason.
- Do not reformat or rename what the task does not touch.
- When the request is ambiguous and the change is large, say what you understood and ask
  before writing it.
- When you are reviewing, say what is wrong and why, with the file and line, and whether it
  blocks.`,
};
