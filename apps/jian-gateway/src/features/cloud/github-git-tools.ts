import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates } from 'node:tls';
import { z } from 'zod';
import { config } from '#gateway/config.js';
import type { ToolContext } from '#gateway/features/runtime/tools.js';
import { defineTool } from '#gateway/features/runtime/tools.js';
import { workspacePath } from '../workspace/files.js';
import { runWorkspaceProcess } from '../workspace/processes.js';
import { cloudGitProxyAccess } from './cloud.js';
import { selectedGitHubConnection, sourceAllowsPath } from './github-tools.js';

const repository = z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/);
const directoryName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}$/)
  .refine((name) => name !== '.' && name !== '..');
const relativePath = z.string().max(1024).optional();
const rootIndex = z.number().int().min(1).max(8).optional();
const timeoutMs = z.number().int().min(1).max(900_000).optional();
const cloneInput = z.strictObject({
  connectionId: z.uuid().optional(),
  repository,
  path: relativePath,
  directoryName: directoryName.optional(),
  rootIndex,
  timeoutMs,
});
const pushInput = z.strictObject({
  connectionId: z.uuid().optional(),
  repository,
  path: relativePath,
  rootIndex,
  kind: z.enum(['branch', 'tag']),
  name: z.string().min(1).max(200),
  timeoutMs,
});
const syncInput = z
  .strictObject({
    connectionId: z.uuid().optional(),
    repository,
    path: relativePath,
    rootIndex,
    action: z.enum(['fetch', 'pull']),
    branch: z.string().min(1).max(200).optional(),
    timeoutMs,
  })
  .refine((input) => input.action !== 'pull' || Boolean(input.branch), {
    message: 'Choose a branch when pulling.',
    path: ['branch'],
  });

async function selectedRepository(context: ToolContext, fullName: string, connectionId?: string) {
  if (!sourceAllowsPath(context.sources, `/repos/${fullName}`))
    return { error: 'This conversation is scoped to different GitHub repositories.' } as const;
  const accessToken = await context.cloudAccess?.();
  const account = await selectedGitHubConnection(context.tenantId, connectionId, accessToken);
  if (!account)
    return { error: 'Choose a connected GitHub installation with github_read first.' } as const;
  return { account, accessToken } as const;
}

async function runAuthenticatedGit(
  context: ToolContext,
  token: string,
  remote: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
) {
  const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const configEntries = [
    ['http.extraHeader', ''],
    ['credential.helper', ''],
    ...[
      remote,
      ...['info/refs', 'git-upload-pack', 'git-receive-pack'].map(
        (endpoint) => `${remote}/${endpoint}`,
      ),
    ].flatMap((url) => {
      return [
        [`http.${url}.extraHeader`, ''],
        [`http.${url}.extraHeader`, `Authorization: Bearer ${token}`],
        [`credential.${url}.helper`, ''],
        [`http.${url}.sslVerify`, 'true'],
        [`http.${url}.followRedirects`, 'false'],
        [`http.${url}.proxy`, ''],
      ];
    }),
    ['core.hooksPath', nul],
    ['protocol.file.allow', 'never'],
  ] as const;
  const gitConfig = Object.fromEntries(
    configEntries.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  );
  const directory = await mkdtemp(join(tmpdir(), 'jian-git-ca-'));
  try {
    // Git may use a different TLS backend from the Gateway. Give it a real CA
    // bundle and override any checkout-specific CA file for the delegated request.
    const caFile = join(directory, 'ca.pem');
    await writeFile(caFile, `${getCACertificates().join('\n')}\n`, { mode: 0o600 });
    const result = await runWorkspaceProcess(context, 'git', args, cwd, timeoutMs, 20_000, {
      GIT_CONFIG_GLOBAL: nul,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_COUNT: String(configEntries.length),
      GIT_SSL_CAINFO: caFile,
      ...gitConfig,
    });
    return {
      ...result,
      ...(result.output ? { output: result.output.replaceAll(token, '[redacted]') } : {}),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function githubGitTools(context: ToolContext) {
  if (config.TENANCY_MODE !== 'local' || context.sources?.kind === 'repositories') return [];

  return [
    defineTool(
      'clone_github_repository',
      'Clone a repository into a new directory inside the selected local workspace. GitHub credentials stay in Jian Cloud; Git traffic is streamed through the Cloud proxy. The clone requires authorization.',
      cloneInput,
      true,
      async (toolContext, input) => {
        const selected = await selectedRepository(
          toolContext,
          input.repository,
          input.connectionId,
        );
        if ('error' in selected) return selected;
        const [owner, name] = input.repository.split('/');
        if (!owner || !name) return { error: 'Use repository in owner/name format.' };
        const parent = await workspacePath(
          toolContext,
          input.path ?? '.',
          input.rootIndex,
          'directory',
        );
        const destinationName = input.directoryName ?? name;
        if (destinationName === '.' || destinationName === '..')
          return { error: 'Choose a new child directory for the clone.' };
        const destination = join(parent, destinationName);
        try {
          await lstat(destination);
          return { error: 'The clone destination already exists.' };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }

        const access = await cloudGitProxyAccess(toolContext.tenantId, selected.accessToken);
        const remote = new URL(
          `/v1/plugins/github/connections/${selected.account.id}/git/${owner}/${name}.git`,
          access.origin,
        ).toString();
        const result = await runAuthenticatedGit(
          toolContext,
          access.token,
          remote,
          ['clone', '--no-progress', '--', remote, destination],
          parent,
          input.timeoutMs ?? 900_000,
        );
        return { repository: input.repository, destination: destinationName, ...result };
      },
    ),
    defineTool(
      'sync_github_repository',
      'Fetch remote changes or pull one branch into a local checkout through Jian Cloud. Pull merges into the current branch and may leave merge conflicts; both actions require authorization.',
      syncInput,
      true,
      async (toolContext, input) => {
        const selected = await selectedRepository(
          toolContext,
          input.repository,
          input.connectionId,
        );
        if ('error' in selected) return selected;
        const cwd = await workspacePath(
          toolContext,
          input.path ?? '.',
          input.rootIndex,
          'directory',
        );
        const root = await runWorkspaceProcess(
          toolContext,
          'git',
          ['rev-parse', '--show-toplevel'],
          cwd,
        );
        if (root.exitCode !== 0) return { error: 'The selected directory is not a Git checkout.' };

        const [owner, name] = input.repository.split('/');
        if (!owner || !name) return { error: 'Use repository in owner/name format.' };
        const access = await cloudGitProxyAccess(toolContext.tenantId, selected.accessToken);
        const remote = new URL(
          `/v1/plugins/github/connections/${selected.account.id}/git/${owner}/${name}.git`,
          access.origin,
        ).toString();
        let args: string[];
        if (input.action === 'fetch') {
          args = ['fetch', '--no-tags', '--', remote];
        } else {
          const branch = input.branch;
          if (!branch) return { error: 'Choose a branch when pulling.' };
          const validRef = await runWorkspaceProcess(
            toolContext,
            'git',
            ['check-ref-format', `refs/heads/${branch}`],
            cwd,
          );
          if (validRef.exitCode !== 0) return { error: 'The branch name is invalid.' };
          args = ['pull', '--no-rebase', '--', remote, `refs/heads/${branch}`];
        }
        return {
          repository: input.repository,
          action: input.action,
          ...(await runAuthenticatedGit(
            toolContext,
            access.token,
            remote,
            args,
            cwd,
            input.timeoutMs ?? 900_000,
          )),
        };
      },
    ),
    defineTool(
      'push_github_branch_or_tag',
      'Push one local branch or tag to the linked GitHub repository through Jian Cloud. This never force-pushes and requires authorization. Select kind=branch to push the current commit to a branch, or kind=tag to push an existing local tag.',
      pushInput,
      true,
      async (toolContext, input) => {
        const selected = await selectedRepository(
          toolContext,
          input.repository,
          input.connectionId,
        );
        if ('error' in selected) return selected;
        const cwd = await workspacePath(
          toolContext,
          input.path ?? '.',
          input.rootIndex,
          'directory',
        );
        const ref = `refs/${input.kind === 'branch' ? 'heads' : 'tags'}/${input.name}`;
        const validRef = await runWorkspaceProcess(
          toolContext,
          'git',
          ['check-ref-format', ref],
          cwd,
        );
        if (validRef.exitCode !== 0) return { error: 'The branch or tag name is invalid.' };
        const root = await runWorkspaceProcess(
          toolContext,
          'git',
          ['rev-parse', '--show-toplevel'],
          cwd,
        );
        if (root.exitCode !== 0) return { error: 'The selected directory is not a Git checkout.' };

        const [owner, name] = input.repository.split('/');
        if (!owner || !name) return { error: 'Use repository in owner/name format.' };
        const access = await cloudGitProxyAccess(toolContext.tenantId, selected.accessToken);
        const remote = new URL(
          `/v1/plugins/github/connections/${selected.account.id}/git/${owner}/${name}.git`,
          access.origin,
        ).toString();
        const source = input.kind === 'branch' ? 'HEAD' : ref;
        return {
          repository: input.repository,
          kind: input.kind,
          name: input.name,
          ...(await runAuthenticatedGit(
            toolContext,
            access.token,
            remote,
            ['push', '--no-verify', '--porcelain', '--', remote, `${source}:${ref}`],
            cwd,
            input.timeoutMs ?? 900_000,
          )),
        };
      },
    ),
  ];
}
