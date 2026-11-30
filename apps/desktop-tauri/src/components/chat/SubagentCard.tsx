import { Collapsible } from '@base-ui/react/collapsible';
import type { AgentSummary, SubagentView } from '@jian/protocol';
import { ArrowUpRight, ChevronRight, Square } from 'lucide-react';
import { took } from '../../lib/format';
import { useChatStore } from '../../stores/chatStore';
import { AgentFace } from '../AgentFace';
import { Button } from '../Button';
import type { Mood } from '../bot/botLife';
import { Markdown } from './Markdown';
import { unfolds } from './ToolCall';

const states: Record<SubagentView['state'], { said: string; mood: Mood }> = {
  running: { said: 'Working…', mood: 'thinking' },
  done: { said: 'Done', mood: 'idle' },
  failed: { said: 'Failed', mood: 'down' },
  stopped: { said: 'Stopped', mood: 'down' },
};

/** The agent at work on something of its own: what it was asked, how it goes and what came of it. */
export function SubagentCard({
  agent,
  subagent,
  onOpen,
  onStop,
}: {
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  subagent: SubagentView;
  onOpen: () => void;
  onStop: () => void;
}) {
  const { said: state, mood } = states[subagent.state];
  const task = useChatStore(({ tasks }) => tasks[subagent.threadId]);
  const said = subagent.state === 'running' && task ? `${task}…` : state;
  const [title = ''] = subagent.brief.trim().split('\n');

  return (
    <Collapsible.Root
      render={<section aria-label={`Subagent: ${title}`} />}
      className="grid min-w-0 grid-cols-1 rounded-3xl border border-glass-edge bg-surface"
    >
      <div className="flex min-w-0 items-center gap-3 p-3">
        <AgentFace agent={agent} mood={mood} className="size-9 text-sm font-semibold" />
        <div className="grid min-w-0 flex-1 grid-cols-1">
          <p className="truncate text-sm">{title}</p>
          <p
            role="status"
            className={`text-xs ${subagent.state === 'failed' ? 'text-bad' : 'text-muted'}`}
          >
            {said}
            {subagent.finishedAt ? (
              <span className="tabular-nums">
                {' in '}
                {took(Date.parse(subagent.finishedAt) - Date.parse(subagent.createdAt))}
              </span>
            ) : null}
          </p>
        </div>
        {subagent.state === 'running' ? (
          <Button type="button" size="sm" variant="ghost" onClick={onStop}>
            <Square size={11} fill="currentColor" aria-hidden="true" /> Stop
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" onClick={onOpen}>
          Open <ArrowUpRight size={13} aria-hidden="true" />
        </Button>
        <Collapsible.Trigger
          aria-label="Brief and report"
          className="group grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ChevronRight
            size={15}
            aria-hidden="true"
            className="transition-[rotate] duration-200 group-data-panel-open:rotate-90 motion-reduce:transition-none"
          />
        </Collapsible.Trigger>
      </div>
      <Collapsible.Panel className={unfolds}>
        <div className="grid max-h-96 grid-cols-1 gap-4 overflow-y-auto border-t border-glass-edge p-4">
          <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
            {subagent.brief.trim()}
          </p>
          {subagent.report ? <Markdown text={subagent.report} /> : null}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
