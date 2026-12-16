import { type ManageWorkspaceSkillData, manageWorkspaceSkill } from '@jian/protocol';
import { agentSkillsApi } from './agent-skills';
import { gatewayRequest, readJson } from './client';

export type SkillAction = ManageWorkspaceSkillData['body'];

async function manage(gateway: string, body: SkillAction, signal?: AbortSignal) {
  const result = await readJson(manageWorkspaceSkill({ ...gatewayRequest(gateway, signal), body }));
  if ('error' in result) throw new Error(result.error);
  return result;
}

const unexpectedResponse = () => new Error('The gateway returned an unexpected skill response.');

export const workspaceSkillsApi = {
  manage,
  async listForComposer(
    gateway: string,
    agentId: string,
    workspaceFolders: string[] | undefined,
    signal: AbortSignal,
  ) {
    const [agentSkills, repository] = await Promise.all([
      listAllAgentSkills(gateway, agentId, signal),
      manage(
        gateway,
        { action: 'list', offset: 0, limit: 30, workspaceAgentId: agentId, workspaceFolders },
        signal,
      ),
    ]);
    return {
      skills: agentSkills.skills,
      builtins: agentSkills.builtins,
      repositorySkills: 'repositorySkills' in repository ? (repository.repositorySkills ?? []) : [],
      repositorySkillsTruncated:
        'repositorySkillsTruncated' in repository && Boolean(repository.repositorySkillsTruncated),
    };
  },
  async list(
    gateway: string,
    offset: number,
    signal?: AbortSignal,
    workspaceAgentId?: string,
    workspaceFolders?: string[],
  ) {
    const result = await manage(
      gateway,
      { action: 'list', offset, limit: 30, workspaceAgentId, workspaceFolders },
      signal,
    );
    if (!('skills' in result)) throw unexpectedResponse();
    return result;
  },
  async read(
    gateway: string,
    name: string,
    builtin: boolean,
    version?: number,
    signal?: AbortSignal,
  ) {
    const result = await manage(
      gateway,
      { action: 'read', name, workspaceCopy: !builtin, version },
      signal,
    );
    if (!('markdown' in result)) throw unexpectedResponse();
    return result;
  },
  async history(gateway: string, name: string, signal?: AbortSignal) {
    const result = await manage(gateway, { action: 'history', name, workspaceCopy: true }, signal);
    if (!('revisions' in result)) throw unexpectedResponse();
    return result;
  },
};

async function listAllAgentSkills(gateway: string, agentId: string, signal: AbortSignal) {
  const skills = [];
  let offset = 0;
  let nextOffset: number | null = 0;
  let builtins: Awaited<ReturnType<typeof agentSkillsApi.list>>['builtins'] = [];

  while (nextOffset !== null) {
    const page = await agentSkillsApi.list(gateway, agentId, offset, signal);
    skills.push(...page.skills);
    if (offset === 0) builtins = page.builtins;
    nextOffset = page.nextOffset;
    if (nextOffset !== null) offset = nextOffset;
  }

  return { skills, builtins };
}
