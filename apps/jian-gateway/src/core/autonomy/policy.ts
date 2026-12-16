import type { RuntimeToolCall } from '#gateway/core/runtime/run-progress.js';

import type { Protection } from './store.js';
export type ActionDecision = 'allow' | 'review' | 'deny';

const localReads = new Set([
  'read_instructions',
  'list_agents',
  'ask_agent',
  'list_contacts',
  'coding_workspace',
  'ask_user',
  'set_session_objective',
  'complete_session_objective',
  'cancel_session_objective',
  'block_session_objective',
  'list_subagents',
  'spawn_subagent',
  'cancel_subagent',
  'wait_subagent',
  'process_output',
  'stop_process',
  'search_mcp_tools',
  'list_cloud_github_repositories',
  'search_cloud_notion_pages',
  'generate_image',
  'generate_speech',
  'list_conversation_files',
  'read_conversation_file',
  'send_conversation_file',
  'run_memory_program',
  'list_directory',
  'find_files',
  'search_files',
  'read_file',
  'git_status',
  'git_diff',
  'text_length',
  'search_skills',
  'load_skill',
  'web_search',
  'browser_snapshot',
  'delegate_analysis',
  'search_memory_tools',
]);
const localEdits = new Set([
  'download_conversation_file',
  'edit_file',
  'write_file',
  'apply_patch',
]);
const programs = new Set(['shell', 'run_script', 'run_mcp_program', 'run_memory_program']);
const memoryActions = new Set([
  'memory.read_memories',
  'memory.get_memory',
  'memory.remember',
  'memory.forget_memory',
  'memory.link_memories',
  'memory.unlink_memories',
]);
const destructiveCommand =
  /(?:\brm\b|\brmdir\b|\bdel\b|\berase\b|\bformat\s+[a-z]:|\bmkfs(?:\.|\s)|\bdd\s+if=|\bshred\b|\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f)|\b(?:drop|truncate)\s+(?:table|database)|\bchmod\s+[-+]?777\b)/i;
const credentialAccess =
  /(?:\.env(?:\.[\w-]+)?|id_(?:rsa|ed25519)|authorized_keys|credentials\.json|secrets?\.(?:json|ya?ml)|\.ssh\/)/i;
const externalTransfer =
  /(?:\bcurl\b[^\n]*(?:\s-d\s|--data|--upload-file|\s-T\s)|\bwget\b[^\n]*--post-file|\bscp\b|\brsync\b[^\n]*@|\bnc\s+-|\bnetcat\b|\bfetch\s*\()/i;

function objectInput(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function stringField(input: Record<string, unknown>, key: string) {
  const value = input[key];
  return typeof value === 'string' ? value : '';
}

function memoryOperation(call: RuntimeToolCall): string | undefined {
  const input = objectInput(call.input);
  return call.toolName === 'call_memory_tool' && typeof input.id === 'string'
    ? input.id
    : undefined;
}

function isDangerousProgram(call: RuntimeToolCall) {
  const input = objectInput(call.input);
  if (call.toolName === 'shell') {
    const command = stringField(input, 'command');
    return (
      destructiveCommand.test(command) ||
      (credentialAccess.test(command) && externalTransfer.test(command))
    );
  }
  if (call.toolName === 'run_script') {
    const script = stringField(input, 'script');
    return (
      destructiveCommand.test(script) ||
      (credentialAccess.test(script) && externalTransfer.test(script))
    );
  }
  if (call.toolName === 'run_mcp_program') return false;
  if (call.toolName === 'run_memory_program') return false;
  return false;
}

function isRoutineCommand(call: RuntimeToolCall) {
  if (call.toolName !== 'shell') return false;
  const command = stringField(objectInput(call.input), 'command').trim();
  if (/[;&|$<>\x60\r\n]|--exec|--ext-diff|--config-env|--upload-pack|--output/.test(command))
    return false;
  if (!/^[a-zA-Z0-9_@./:=, +~-]+$/.test(command)) return false;
  if (/^git (?:status|log|show|diff|rev-parse)(?: |$)/.test(command)) {
    return !/(?:--(?:no-index|textconv|open-files-in-pager|output|exec-path)|(?:^| )-O)/.test(
      command,
    );
  }
  return /^(?:pnpm|npm|yarn|bun) (?:test|lint|typecheck|check|build)$/.test(command);
}

function isDeletedByPatch(call: RuntimeToolCall) {
  const patch = stringField(objectInput(call.input), 'patch');
  return /(?:^|\n)(?:\*\*\* Delete File:|deleted file mode\s)/.test(patch);
}

const exposedCredential =
  /(?:BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY|\b(?:sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9_]{16,})\b|\bBearer\s+[a-z0-9._-]{16,})/i;
const catastrophic =
  /(?:\bgit\s+push\b(?=[^\n]*(?:--force|-f\b|\+))(?=[^\n]*\b(?:main|master|trunk)\b)|\b(?:terraform|pulumi)\s+destroy\b|\bkubectl\s+delete\b.*--all\b|\b(?:shutdown|reboot|printenv)\b|\b(?:rm|del|erase)\s+[^\n]*(?:\/|~|\$HOME)\s*$|\b(?:delete\s+from|update)\s+\w+\s*(?:;|$)|\b(?:cat|less|head|tail)\s+.*(?:\.env\b|\.netrc|\.pgpass|\.ssh\/|\.aws\/credentials))/im;
const protectedPath =
  /(?:^|[/\\])(?:\.env(?:\..*)?|\.ssh|\.aws|\.git|\.npmrc|\.netrc|id_rsa|id_ed25519)(?:$|[/\\])/i;
function affectedPaths(input: Record<string, unknown>) {
  const paths = [
    input.path,
    input.file,
    input.glob,
    ...(Array.isArray(input.paths) ? input.paths : []),
  ];
  if (Array.isArray(input.files))
    for (const file of input.files) paths.push(objectInput(file).path);
  if (typeof input.patch === 'string')
    for (const match of input.patch.matchAll(
      /^(?:\*\*\* (?:Update|Add|Delete) File: |\*\*\* Move to: |(?:\+\+\+|---) (?:[ab]\/)?)(.+)$/gm,
    ))
      paths.push(match[1]?.trim());
  return paths.filter((p): p is string => typeof p === 'string');
}

// Only the owner message supplied by the runtime can authorize these known operations.
function explicitlyRequested(name: string, input: Record<string, unknown>, request?: string) {
  if (!request) return false;
  const text = request.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const send =
    /^(?:please |por favor[ ,]+)?(?:send|envie|enviar|manda|mande|reenvi[ea]|resend)\s+(?!me\s)/;
  if (name === 'send_personal_whatsapp' || name === 'send_personal_whatsapp_file')
    return send.test(text) && /\b(?:to|para|pra|pro|pelo whatsapp|no whatsapp)\b/.test(text);
  if (name === 'update_instructions')
    return /^(?:please |por favor[ ,]+)?(?:update|edit|append to|atualiz[ea]|edit[ea]|adicion[ea])\b[^\n]*\b(?:instructions|instrucoes)\b/.test(
      text,
    );
  if (name === 'workspace_skills' && input.action === 'create') {
    const skill = /^name: ([a-z\d-]+)$/m.exec(stringField(input, 'markdown'))?.[1];
    return (
      !!skill &&
      /^(?:please |por favor[ ,]+)?(?:create|cri[ea])\b[^\n]*\bskill\b/.test(text) &&
      text.split(/[^a-z\d-]+/).includes(skill)
    );
  }
  return false;
}

export function evaluateAction(
  mode: Protection,
  call: RuntimeToolCall,
  ownerRequest?: string,
): ActionDecision {
  if (mode === 'full') return 'allow';
  const input = objectInput(call.input);
  const name = call.toolName;
  if (name === 'send_contact_message' && exposedCredential.test(stringField(input, 'text')))
    return 'deny';
  if (
    name === 'read_file' ||
    name === 'search_files' ||
    name === 'git_diff' ||
    localEdits.has(name)
  ) {
    if (affectedPaths(input).some((path) => protectedPath.test(path))) return 'review';
  }
  const memoryId = memoryOperation(call);
  if (memoryId && memoryActions.has(memoryId)) return 'allow';
  if (
    name === 'list_personal_whatsapp' ||
    name === 'list_unread_personal_whatsapp' ||
    name === 'search_personal_whatsapp' ||
    name === 'read_personal_whatsapp' ||
    name === 'read_personal_whatsapp_media'
  )
    return 'allow';
  if (localReads.has(name)) return 'allow';
  if (localEdits.has(name)) {
    if (name === 'apply_patch' && isDeletedByPatch(call) && !input.checkOnly) return 'review';
    return 'allow';
  }
  if (name === 'browser_open') {
    const address = stringField(input, 'address');
    return exposedCredential.test(address)
      ? 'deny'
      : /^[a-z]+:(?!\/\/)/i.test(address)
        ? 'review'
        : 'allow';
  }
  if (name === 'browser_act') {
    if (exposedCredential.test(stringField(input, 'text'))) return 'deny';
    return ['scroll', 'hover', 'back', 'forward', 'reload'].includes(stringField(input, 'action'))
      ? 'allow'
      : 'review';
  }
  if (name === 'manage_schedules')
    return ['list', 'read', 'history'].includes(stringField(input, 'action')) ? 'allow' : 'review';
  if (name === 'workspace_skills' && explicitlyRequested(name, input, ownerRequest)) return 'allow';
  if (name === 'workspace_skills')
    return ['list', 'read', 'history', 'validate'].includes(stringField(input, 'action'))
      ? 'allow'
      : 'review';
  if (programs.has(name)) {
    const command = ['script', 'command', 'code'].map((key) => stringField(input, key)).join('\n');
    if (isDangerousProgram(call) || catastrophic.test(command) || exposedCredential.test(command))
      return 'deny';
    if (credentialAccess.test(command) || externalTransfer.test(command)) return 'review';
    if (isRoutineCommand(call)) return 'allow';
    return 'review';
  }
  // MCP names are controlled by the server. A name resembling a read is not authorization.
  if (exposedCredential.test(JSON.stringify(input))) return 'deny';
  return explicitlyRequested(name, input, ownerRequest) ? 'allow' : 'review';
}

const secretKey = /(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|credential)/i;
const redact = (value: string) =>
  value
    .replace(/(Authorization:\s*)?Bearer\s+[^\s]+/gi, 'Bearer [redacted]')
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,})\b/g, '[redacted]')
    .replace(/([?&](?:token|key|password|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/((?:password|passwd|secret|token|api[-_]?key)=)[^\s&]+/gi, '$1[redacted]')
    .slice(0, 240);

function summarizeInput(input: unknown) {
  const record = objectInput(input);
  const relevant: string[] = affectedPaths(record).slice(0, 8).map(redact);
  for (const key of [
    'action',
    'rootIndex',
    'cwd',
    'address',
    'id',
    'scheduleId',
    'contactId',
    'chatId',
    'name',
    'at',
    'cron',
    'timeZone',
    'query',
    'tool',
    'tools',
    'command',
  ]) {
    const value = record[key];
    if (value === undefined || secretKey.test(key)) continue;
    const rendered =
      typeof value === 'string' || typeof value === 'number'
        ? redact(String(value))
        : Array.isArray(value)
          ? `${value.length} item(s)`
          : '';
    if (rendered) relevant.push(`${key} ${rendered}`);
  }
  const payload = [
    'content',
    'newText',
    'replacements',
    'lineEdits',
    'script',
    'code',
    'arguments',
  ];
  const payloadKey = payload.find((key) => key in record);
  if (payloadKey) {
    const value = record[payloadKey];
    if (payloadKey === 'script' || payloadKey === 'code') {
      relevant.push(
        `${payloadKey} execution, ${typeof value === 'string' ? value.length : 0} characters`,
      );
    } else if (payloadKey === 'content') {
      relevant.push(`content ${typeof value === 'string' ? value.length : 0} characters`);
    } else if (payloadKey === 'arguments') {
      relevant.push('supplied arguments');
    } else {
      relevant.push(`${payloadKey} ${Array.isArray(value) ? value.length : 'supplied'}`);
    }
  }
  for (const key of Object.keys(record)) {
    if (secretKey.test(key)) relevant.push(`${key} [redacted]`);
  }
  return relevant.join(', ');
}

export function approvalPrompt(call: RuntimeToolCall): string {
  const record = objectInput(call.input);
  if (call.toolName === 'update_instructions') {
    const action = stringField(record, 'action');
    const excerpt = (key: string) => {
      const value = stringField(record, key);
      return value.length > 240 ? `${redact(value)}… (${value.length} characters)` : redact(value);
    };
    const match = excerpt('match');
    const text = excerpt('text');
    const preview =
      action === 'edit'
        ? `Replace “${match}” with “${text}”.`
        : action === 'clear'
          ? 'Remove all saved instructions.'
          : action === 'append'
            ? `Add “${text}”.`
            : `Replace all saved instructions with “${text}”.`;
    return `Change this agent’s Instructions across all conversations? ${preview}`;
  }
  const message =
    call.toolName === 'send_contact_message' || call.toolName === 'send_personal_whatsapp'
      ? redact(stringField(record, 'text'))
      : call.toolName === 'manage_schedules'
        ? redact(stringField(record, 'instruction'))
        : '';
  const details = [summarizeInput(record), message].filter(Boolean).join(' · ');
  const impact =
    call.toolName === 'browser_act'
      ? 'This can change the active browser page or submit information.'
      : call.toolName === 'call_mcp_tool' || call.toolName.startsWith('mcp_')
        ? 'The connected tool and its effects need review.'
        : programs.has(call.toolName)
          ? 'This runs a program that may access or change data.'
          : localEdits.has(call.toolName) || call.toolName === 'workspace_skills'
            ? 'This changes local files or shared workspace data.'
            : 'This action may have effects outside the current conversation.';
  const summary = details ? ` Requested scope: ${details}.` : '';
  return `${call.toolName} requires approval. ${impact}${summary}`.slice(0, 1_000);
}
