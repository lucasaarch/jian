import type { LlmStreamEvent } from '@jian/protocol';
import type { ConversationMessage } from '../../lib/chat/messages';

export interface LiveTurn {
  messages: ConversationMessage[];
  answer: string;
  tools: ReadonlyMap<string, string>;
  reconnecting?: boolean;
  responding?: boolean;
  replay?: string;
}

function toolLabel(name: string, input: unknown) {
  if (name === 'delegate_analysis') return 'Waiting for parallel analyses…';
  if (name === 'search_mcp_tools') return 'Finding tools…';
  if (name === 'run_mcp_program') return 'Working with tools…';
  if (name === 'load_skill') return 'Loading a skill…';
  if (name === 'search_skills') return 'Finding skills…';
  const id =
    name === 'call_mcp_tool' && input && typeof input === 'object' && 'id' in input
      ? input.id
      : undefined;
  const tool =
    name === 'call_mcp_tool'
      ? typeof id === 'string'
        ? id.split(':').at(-1)
        : undefined
      : name.split('__').at(-1);
  return tool && /^[\w-]{1,80}$/.test(tool)
    ? `Using ${tool.replace(/[_-]+/g, ' ')}…`
    : 'Using a tool…';
}

export function updateLiveTurn(current: LiveTurn, event: LlmStreamEvent): LiveTurn {
  if (event.type === 'conversation') {
    if (!current.reconnecting) return current;
    return { ...current, reconnecting: false, responding: false, replay: '', tools: new Map() };
  }
  if (event.type === 'text-delta') {
    if (current.replay === undefined)
      return { ...current, responding: true, answer: current.answer + event.text };
    const replay = current.replay + event.text;
    // Keep already visible text while the gateway replays the same prefix.
    return current.answer.startsWith(replay) && current.answer !== replay
      ? { ...current, replay }
      : { ...current, responding: true, answer: replay, replay: undefined };
  }
  if (event.type === 'tool-call' || event.type === 'tool-result') {
    const tools = new Map(current.tools);
    if (event.type === 'tool-call')
      tools.set(event.toolCallId, toolLabel(event.toolName, event.input));
    else tools.delete(event.toolCallId);
    return { ...current, tools, responding: false };
  }
  if (event.type === 'finish' && current.replay !== undefined)
    return { ...current, answer: current.replay, replay: undefined };
  return current;
}
