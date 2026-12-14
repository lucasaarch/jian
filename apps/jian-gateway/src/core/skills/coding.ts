export function codingSkill(shell: boolean) {
  return {
    name: 'coding',
    description: 'Use when navigating, reviewing, editing, or verifying code in a Jian workspace.',
    instructions:
      `# Work in a codebase

## Find the right workspace

The Sources menu in a new desktop chat lets the owner reuse a recent local folder or an available GitHub repository.

Use \`coding_workspace\` to identify the active root; pass paths relative to it for file operations. Locate the closest project instructions, then check \`git_status\` and \`git_diff\` before editing. A dirty tree is evidence of work in progress, not permission to clean it. Preserve unrelated changes, even in a file you need to edit. For a chat with multiple selected directories, use the directory number returned by coding_workspace as rootIndex in each file, Git, or command tool. Pick the source relevant to the task; ask if ambiguous. If it is unavailable, tell the user rather than working in a different folder.

Use \`list_directory\`, \`find_files\`, or \`search_files\` to trace a symbol or error from the entry point to its implementation and tests. Read the relevant ranges with \`read_file\`; one call can read several paths. Continue from \`nextOffset\` or \`nextColumn\` when a result is truncated. Keep the digest from the exact contents you based an edit on.

## Choose the smallest safe edit

- **Modify existing text:** use \`edit_file\` with exact replacements and the returned \`expectedDigest\`. If a match is ambiguous, include more surrounding text; use \`replaceAll\` only when every occurrence should change.
- **Create or replace a file:** use \`write_file\`. Creation is the default; to rewrite an existing file, provide its \`expectedDigest\`.
- **Apply a unified diff:** inspect its touched paths and use \`apply_patch\` with \`checkOnly: true\` first when the base has changed or you did not write the patch. A successful check does not apply it.

If the digest is stale, reread and reconcile the other change instead of forcing yours through. A request for review calls for findings, not a patch or a deployment.

## Verify the behavior

Pick a check that exercises the affected entry point. For a bug, reproduce it first when practical and verify the same case after the change. Review the final diff for unrelated changes and report separately what you ran, what passed, and what is still unverified.

**Example:** If a filter hides valid rows, trace the query from the UI to the filter, add a case for the missing row and a nearby case that must still be excluded, then rerun that view or its focused tests. A clean typecheck alone does not establish that the row appears.` +
      (shell
        ? `

## When command tools are available

Use \`shell\` with the project directory as \`cwd\` for repository checks, or \`run_script\` for a small sh, Python, or Node.js helper. A background call returns a job ID: use \`process_output\` with \`waitMs\` to wait for completion, and \`stop_process\` to cancel work you started. Verify the exit code, output, and whether the result was truncated. Commands use the gateway account’s OS permissions; stay within the requested project.`
        : ''),
  };
}
