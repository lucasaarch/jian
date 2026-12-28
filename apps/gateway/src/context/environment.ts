import {
  arch,
  availableParallelism,
  cpus,
  homedir,
  hostname,
  platform,
  release,
  totalmem,
} from 'node:os';
import { onOwnerComputer, workspacesRoot } from '../agent/workspace-home.js';
import type { ContextSources } from './build.js';

const hardware = [
  platform(),
  release(),
  arch(),
  cpus()[0]?.model?.trim(),
  `${availableParallelism()} logical CPUs`,
  `${(totalmem() / 2 ** 30).toFixed(1)} GiB RAM`,
  `Node ${process.versions.node}`,
]
  .filter(Boolean)
  .join(', ');

export function environment({ machine, machineId, channel, client }: ContextSources) {
  const target = machine?.target;
  const local = onOwnerComputer();
  const name = (local && process.env.JIAN_LOCAL_COMPUTER) || hostname();
  const system = local && process.env.JIAN_LOCAL_SYSTEM;
  const details = [system, hardware].filter(Boolean).join(', ');
  const host = machine
    ? [
        'Remote target',
        JSON.stringify(target?.name),
        machineId ?? target?.id,
        target?.system,
        target?.platform,
        target ? (target.online ? 'online' : 'offline') : 'status unknown',
        target?.uiState,
        target?.version && `Jian Remote ${target.version}`,
        target?.outdated && 'update required',
        target?.capabilities.join(', '),
        target &&
          !target.outdated &&
          (machine.files ? 'remote files and shell' : 'remote shell only'),
        'Do not fall back to local execution.',
      ]
        .filter(Boolean)
        .join(' · ')
    : `${local ? "Owner's computer" : 'Gateway server'}: ${JSON.stringify(name)}, ${details}. Shared HOME: ${JSON.stringify(local ? homedir() : workspacesRoot())}.`;
  return [host, channelGuide(channel ?? 'gateway', client)].join('\n');
}

function channelGuide(channel: string, client?: string | null) {
  const chat =
    'Write short, conversational messages. Separate ideas with a blank line. Prefer lists to complex Markdown.';
  switch (channel) {
    case 'gateway': {
      const app =
        client === 'desktop'
          ? 'desktop'
          : client === 'mobile'
            ? 'mobile'
            : client === 'web'
              ? 'web'
              : 'app';
      return `Jian ${app} chat. ${chat} ${client === 'mobile' ? 'Keep replies easy to scan on a phone. ' : ''}Use tables only for small comparisons with short cells.`;
    }
    case 'whatsapp':
      return `WhatsApp. ${chat} Use plain text and short lines instead of tables.`;
    case 'telegram':
      return `Telegram. ${chat} Use plain text and compact bullets instead of tables.`;
    case 'email':
      return 'Email. Only reply when needed. Match the thread’s tone. The final chat answer is not sent by email.';
    case 'api':
      return 'API. Follow the requested output format exactly.';
    case 'task':
      return 'Internal task. Return findings to the parent agent.';
    case 'learning':
      return 'Internal learning review.';
    case 'agent':
      return 'Agent conversation. Answer the requesting agent directly.';
    default:
      return `Channel: ${JSON.stringify(channel)}.`;
  }
}
