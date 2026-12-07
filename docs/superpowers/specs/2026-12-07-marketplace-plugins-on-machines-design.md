# Marketplace plugins on machines

The gateway owns the installation record, the approved version and agent settings. The machine
selected for the conversation owns the files and executes supported hooks in the project's
working directory. A Cloud worker follows the same contract as a connected desktop worker.

Keep the lightweight marketplace preview. During install or update, resolve the full package at
the pinned source commit and store enough information to deliver that version without the user's
Cloud session. The package must preserve regular binary files and executable bits. Never run
anything during download or extraction.

Use a versioned worker protocol and tenant-bound access to packages. The worker validates the
package and installs it atomically into a versioned directory outside the project. Sync on demand
before a run, and allow the owner to prepare a machine from the plugin page. A worker reports
readiness after the files are in place. An offline or unready worker contributes no marketplace
Skills, tools or hooks to its run. Keep Jian's native plugins independent of this path.

Installing or updating through the app authorizes supported hooks to run automatically. Translate
only explicitly mapped events and command schemas. Report unsupported hook types in the preview.
The worker receives the plugin identity and mapped event, and uses the conversation's execution
directory. It enforces the same task deadlines and cancellation as other machine commands.

A gateway-only installation would run hooks away from the project. An unrelated download tool
would leave installation and authorization up to the agent. Worker synchronization keeps both in
the installation and machine lifecycle.
