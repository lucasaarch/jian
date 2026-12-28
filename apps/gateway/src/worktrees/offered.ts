import type { Session } from '@jian/contracts';
import { onOwnerComputer } from '../agent/workspace-home.js';

/**
 * The local desktop can choose a repository while working. A server needs a folder or machine. One rule for the run and for the buttons, so a button never sends a brief
 * that names a tool the run does not have.
 */
export const offersWorktrees = (
  conversation: Pick<Session, 'folders' | 'cloneInto' | 'remoteMachineId'>,
) =>
  onOwnerComputer() ||
  Boolean(conversation.folders?.length || conversation.cloneInto || conversation.remoteMachineId);
