import { type ManageWorkspaceSkillData, manageWorkspaceSkill } from '@jian/protocol';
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
  async list(gateway: string, offset: number, signal?: AbortSignal) {
    const result = await manage(gateway, { action: 'list', offset, limit: 30 }, signal);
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
