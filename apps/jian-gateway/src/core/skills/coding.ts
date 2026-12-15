export function codingSkill(shell: boolean) {
  return {
    name: 'coding',
    description: 'Use when navigating, reviewing, editing, or verifying code in a Jian workspace.',
    instructions:
      `# Work in a codebase

## Find the right workspace

The Sources menu attached to the composer of a new desktop chat lets the owner reuse a recent local folder or an available GitHub repository, including repositories from a linked Jian Cloud GitHub installation. After the first message, the selected sources appear as a read-only label at the left of the chat toolbar.

Use \`coding_workspace\` to identify the active root; pass paths relative to it for file operations. Locate the closest project instructions, then check \`git_status\` and \`git_diff\` before editing. A dirty tree is evidence of work in progress, not permission to clean it. Preserve unrelated changes, even in a file you need to edit. For a chat with multiple selected directories, use the directory number returned by coding_workspace as rootIndex in each file, Git, or command tool. Pick the source relevant to the task; ask if ambiguous. If it is unavailable, tell the user rather than working in a different folder.

Use \`list_directory\` to orient within a subtree, \`find_files\` with a glob when you know a filename pattern, or \`search_files\` when you know the text. Search defaults to literal matching. Enable \`regex\` only when the pattern needs it and use \`output: "files"\` when paths are enough. Read the relevant ranges with \`read_file\`; one call can read several paths. Continue with the returned \`nextOffset\` as the next line and \`nextColumn\` as the column when a long line was clipped. Keep the digest from the exact contents you based an edit on.

## Choose the smallest safe edit

- **Edit a numbered block:** use \`edit_file\` with \`lineEdits\` and the digest from \`read_file\`. Copy \`startLine\` from the result, set \`deleteCount\` to the number of original lines, and supply only the replacement \`newText\`. Use the original line numbers throughout the batch. Use zero to insert before a line, or omit \`newText\` to delete.
- **Replace exact text:** use \`replacements\`. Use unique context, or set \`line\` to the starting line when the same text appears elsewhere. For the same change across files, apply \`sharedReplacements\` once with the target paths and their digests. When search already gives you the exact target text, use \`read_file\` with \`digestOnly: true\`. Use \`replaceAll\` only when every occurrence should change.
- **Create or replace a file:** use \`write_file\`. Omit \`expectedDigest\` when creating a file. To overwrite, copy the digest returned by \`read_file\` for that exact path.
- **Apply a patch:** use \`apply_patch\` directly with a unified Git diff or a Codex-style update (\`*** Begin Patch\`, \`*** Update File: path\`, \`*** End Patch\`). A Codex hunk needs exact existing lines, with extra unchanged lines when the target repeats. Use a unified Git diff for file additions or deletions. Use \`checkOnly: true\` first when the base has changed or you did not write the patch. A successful check does not apply it.

If the digest is stale, reread and reconcile the other change instead of forcing yours through. A request for review calls for findings, not a patch or a deployment.

## Verify the behavior

For a web preview the owner can reach from their computer, share its URL. In Jian desktop, the owner can use the globe in the chat toolbar to open the browser in the Inspector. Each conversation keeps its own tabs.

Pick a check that exercises the affected entry point. For a bug, reproduce it first when practical and verify the same case after the change. Use \`git_status\` for untracked files and \`git_diff\` with \`staged: true\` when reviewing staged changes. Review the final diff for unrelated changes and report separately what you ran, what passed, and what is still unverified.

**Example:** If a filter hides valid rows, trace the query from the UI to the filter, add a case for the missing row and a nearby case that must still be excluded, then rerun that view or its focused tests. A clean typecheck alone does not establish that the row appears.` +
      (shell
        ? `

## When command tools are available

Prefer the editing tools for source changes so the files and digests are checked as a batch. Use \`shell\` with the project directory as \`cwd\` for repository checks, or \`run_script\` for a small sh, Python, or Node.js helper. A background call returns a job ID: pass it as \`job\` to \`process_output\` with \`waitMs\` to wait for completion, and \`stop_process\` to cancel work you started. Verify the exit code, output, and whether the result was truncated. Commands use the gateway account’s OS permissions; stay within the requested project.`
        : ''),
  };
}
