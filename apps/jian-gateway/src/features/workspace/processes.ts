/**
 * Run a bounded local workspace command. The turn signal and command deadline
 * both stop the process tree, including children started by a shell. Cloud
 * turns do not get access to these tools. Output keeps the last 20 KB so long
 * commands cannot exhaust the runtime's memory.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { delimiter } from 'node:path';
import type { ToolContext } from '#gateway/features/runtime/tools.js';

const outputLimit = 20_000;

function commandEnvironment() {
  // Keep unrelated secrets out while preserving the user's home and tool configuration.
  const selected = [
    'PATH',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'HOME',
    'USERPROFILE',
    'XDG_CONFIG_HOME',
    'SystemRoot',
    'ComSpec',
    'PATHEXT',
  ];
  const env = Object.fromEntries(
    selected.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
  env.HOME ??= homedir();
  if (process.platform !== 'win32') {
    env.PATH = [env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
      .filter(Boolean)
      .join(delimiter);
  }
  return { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
}

function stopTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.once('error', () => child.kill(signal));
      killer.unref();
    } else {
      process.kill(-child.pid, signal);
    }
  } catch {
    // The process group may have exited while the stop was being delivered.
  }
}

export async function runWorkspaceProcess(
  context: ToolContext,
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 30_000,
  maxOutputBytes = outputLimit,
  extraEnvironment: Record<string, string> = {},
) {
  context.signal.throwIfAborted();

  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([context.signal, deadline]);
  const child = spawn(command, args, {
    cwd,
    env: { ...commandEnvironment(), ...extraEnvironment },
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = Buffer.alloc(0);
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output = Buffer.concat([output, chunk]).subarray(-maxOutputBytes);
    });
  }

  let escalation: NodeJS.Timeout | undefined;
  function stop() {
    stopTree(child, 'SIGTERM');
    // On POSIX the shell can exit first and leave a child that ignored SIGTERM.
    if (process.platform !== 'win32')
      escalation = setTimeout(() => stopTree(child, 'SIGKILL'), 750).unref();
  }
  signal.addEventListener('abort', stop, { once: true });
  try {
    const [exitCode] = await once(child, 'close');
    context.signal.throwIfAborted();
    const text = output.toString('utf8');
    if (deadline.aborted) return { error: 'The command exceeded its deadline.', output: text };
    return { exitCode, output: text };
  } catch (error) {
    context.signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { error: 'The command or interpreter is not installed.' };
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    // Let the escalation run after the shell's close event if it was stopped.
    if (!signal.aborted) clearTimeout(escalation);
  }
}
