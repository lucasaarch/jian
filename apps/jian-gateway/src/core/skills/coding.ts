export function codingSkill(shell: boolean) {
  return {
    name: 'coding',
    description:
      'Use when navigating a codebase, reading or searching files, reviewing a Git diff, editing code, or verifying a software change.',
    instructions: `# Work in a codebase

Use \`coding_workspace\` for the workspace root and relative paths. Start with \`list_directory\`, \`find_files\` and \`search_files\` to locate entry points and instructions such as AGENTS.md. Use \`git_status\` and \`git_diff\` to identify changes already in progress. Carry forward the user's edits.

Use \`read_file\` to read line ranges. Pass several paths together when reading related files. Follow nextOffset and nextColumn when a result is truncated, and use the supplied content digest as the expected version for edits.

- Use \`edit_file\` for exact replacements, including multiple replacements across related files. Match text from the file and provide the digest you read. An ambiguous match needs more surrounding text. A stale digest means reread and reconcile. Use replaceAll only when changing every occurrence is intended.
- Use \`write_file\` for a new file or an intentional whole-file rewrite. Creation is the default. Rewrites require the digest of the existing file.
- Use \`apply_patch\` for a unified diff against the workspace directory. Review the file list first. Start with checkOnly for a patch you did not generate or whose base may have changed. Prefer digest-checked edits for changes built from previous reads.
- Re-read the edited files or review the Git diff. Verify through the affected entry point when possible. Keep generated output and unrelated changes out of the diff.${
      shell
        ? '\n\nUse `shell` for repository commands and tests, with the project directory as cwd. Use `run_script` for short sh, Python, or Node.js helpers. Use a foreground call for short work and background for longer commands. Check background jobs with `process_output`, giving waitMs to wait for completion. Use `stop_process` to cancel jobs you started. Check exit code, output, and truncation before claiming verification. Commands execute with the gateway account’s OS permissions, so use project-local commands and scope changes to the requested files.'
        : ''
    }`,
  };
}
