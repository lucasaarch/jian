import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { delimiter } from 'node:path';
import type { CodingWorkspace } from '../../../core/runtime/coding-tools.js';

const maxOutput = 24_000;
const maxJobs = 32;
const maxRunning = 4;
const retentionMs = 10 * 60_000;

type CommandResult = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  unavailable?: boolean;
};

function selectedEnv(): NodeJS.ProcessEnv {
  const allowed =
    /^(PATH|PATHEXT|HOME|USER|USERPROFILE|SHELL|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_[A-Z_]+|TERM)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
  if (process.platform !== 'win32') {
    env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
      .filter(Boolean)
      .join(delimiter);
  }
  return { ...env, CI: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
}

function stopTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => child.kill(signal));
      killer.unref();
    } else process.kill(-child.pid, signal);
  } catch {
    // The process group may have already exited.
  }
}

function collect(
  command: string,
  args: string[],
  options: {
    cwd: string;
    timeoutMs: number;
    input?: string;
    signal?: AbortSignal;
    maxBytes?: number;
    gitCeiling?: string;
  },
) {
  options.signal?.throwIfAborted();
  const max = options.maxBytes ?? maxOutput;
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: {
      ...selectedEnv(),
      ...(options.gitCeiling ? { GIT_CEILING_DIRECTORIES: options.gitCeiling } : {}),
    },
    stdio: 'pipe',
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let unavailable = false;
  let timedOut = false;
  let truncated = false;
  let escalation: NodeJS.Timeout | undefined;
  const stop = () => {
    stopTree(child, 'SIGTERM');
    escalation ??= setTimeout(() => stopTree(child, 'SIGKILL'), 750).unref();
  };
  const append = (prior: Buffer, chunk: Buffer) => {
    const bytes = prior.length + chunk.length;
    if (bytes > max) truncated = true;
    return Buffer.concat([prior, chunk]).subarray(Math.max(0, bytes - max));
  };
  child.stdout.on('data', (chunk: Buffer) => {
    stdout = append(stdout, chunk);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = append(stderr, chunk);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(options.input);
  child.on('error', (error) => {
    unavailable = (error as NodeJS.ErrnoException).code === 'ENOENT';
    stderr = Buffer.from(unavailable ? `Command not found: ${command}` : error.message);
  });
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutMs).unref();
  options.signal?.addEventListener('abort', stop, { once: true });
  const read = (exitCode: number | null, signal: NodeJS.Signals | null): CommandResult => ({
    exitCode,
    signal,
    timedOut,
    stdout: stdout.toString('utf8'),
    stderr: stderr.toString('utf8'),
    truncated,
    ...(unavailable ? { unavailable: true } : {}),
  });
  const done = new Promise<CommandResult>((resolve) => {
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (escalation) clearTimeout(escalation);
      options.signal?.removeEventListener('abort', stop);
      resolve(read(code, signal));
    });
  });
  return { done, stop, running: () => read(null, null) };
}

export async function runCommand(
  command: string,
  args: string[],
  options: Parameters<typeof collect>[2],
) {
  const running = collect(command, args, options);
  const output = await running.done;
  options.signal?.throwIfAborted();
  return output;
}

type Job = ReturnType<typeof collect> & {
  scope: string;
  result?: CommandResult;
  finishedAt?: number;
};

async function waitFor(job: Job, ms: number, signal?: AbortSignal) {
  if (!ms || job.result) return;
  const wake = AbortSignal.timeout(ms);
  const waiting = signal ? AbortSignal.any([wake, signal]) : wake;
  await new Promise<void>((resolve) => {
    const finish = () => {
      waiting.removeEventListener('abort', finish);
      resolve();
    };
    if (waiting.aborted) finish();
    else waiting.addEventListener('abort', finish, { once: true });
    void job.done.then(finish);
  });
  signal?.throwIfAborted();
}

function shellInvocation(command: string): [string, string[]] {
  return process.platform === 'win32'
    ? ['cmd.exe', ['/d', '/s', '/c', command]]
    : ['/bin/sh', ['-c', command]];
}

export class CodingProcesses {
  private readonly jobs = new Map<string, Job>();

  async close() {
    const running = [...this.jobs.values()].filter((job) => !job.result);
    for (const job of running) job.stop();
    await Promise.all(running.map((job) => waitFor(job, 3_000)));
  }

  forConversation(
    scope: string,
    directory: (path?: string) => Promise<string>,
  ): NonNullable<CodingWorkspace['processes']> {
    const visible = (id: string) => {
      const job = this.jobs.get(id);
      return job?.scope === scope ? job : undefined;
    };
    const report = (job: Job, tailBytes = 12_000) => {
      const result = job.result ?? job.running();
      const tail = (text: string) => Buffer.from(text).subarray(-tailBytes).toString('utf8');
      return {
        ...result,
        status: job.result ? 'finished' : 'running',
        stdout: tail(result.stdout),
        stderr: tail(result.stderr),
        truncated:
          result.truncated ||
          Buffer.byteLength(result.stdout) > tailBytes ||
          Buffer.byteLength(result.stderr) > tailBytes,
      };
    };
    return {
      shell: async ({ command, cwd, timeoutMs = 30_000, background }, signal) => {
        const [program, args] = shellInvocation(command);
        const workdir = await directory(cwd);
        if (!background) return runCommand(program, args, { cwd: workdir, timeoutMs, signal });
        signal?.throwIfAborted();
        for (const [id, job] of this.jobs) {
          if (job.finishedAt && Date.now() - job.finishedAt >= retentionMs) this.jobs.delete(id);
        }
        const running = [...this.jobs.values()].filter((job) => !job.result);
        if (running.length >= maxRunning)
          return { error: 'The coding workspace has too many jobs running.' };
        if (this.jobs.size >= maxJobs) {
          const finished = [...this.jobs].find(([, job]) => job.result);
          if (finished) this.jobs.delete(finished[0]);
        }
        const id = randomUUID();
        const job: Job = { ...collect(program, args, { cwd: workdir, timeoutMs }), scope };
        this.jobs.set(id, job);
        void job.done.then((result) => {
          job.result = result;
          job.finishedAt = Date.now();
        });
        return { job: id, status: 'running' };
      },
      run_script: async ({ language, script, cwd, timeoutMs = 30_000 }, signal) => {
        const [program, args] =
          language === 'sh'
            ? shellInvocation(script)
            : language === 'node'
              ? (['node', ['-e', script]] as const)
              : ([process.platform === 'win32' ? 'python' : 'python3', ['-c', script]] as const);
        return runCommand(program, [...args], { cwd: await directory(cwd), timeoutMs, signal });
      },
      process_output: async ({ job: id, waitMs = 0, tailBytes }, signal) => {
        const job = visible(id);
        if (!job) return { error: 'That background job is unavailable in this conversation.' };
        await waitFor(job, waitMs, signal);
        return { job: id, ...report(job, tailBytes) };
      },
      stop_process: async ({ job: id }, signal) => {
        const job = visible(id);
        if (!job) return { error: 'That background job is unavailable in this conversation.' };
        if (!job.result) {
          job.stop();
          await waitFor(job, 3_000, signal);
        }
        return { job: id, ...report(job) };
      },
    };
  }
}
