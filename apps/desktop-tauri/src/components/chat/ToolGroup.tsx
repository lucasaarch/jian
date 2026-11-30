import { Collapsible } from '@base-ui/react/collapsible';
import { ChevronRight } from 'lucide-react';
import { took } from '../../lib/format';
import type { ToolUse } from '../../lib/thread';
import { ToolCall, unfolds } from './ToolCall';

/** More than these, once they are over, are one line until they are asked for. */
const SHOWN = 3;

/** The tools used one after another. While it goes on they are all there, as they happen. */
export function ToolGroup({ uses }: { uses: ToolUse[] }) {
  const all = (
    <div className="grid min-w-0 grid-cols-1">
      {uses.map((use) => (
        <ToolCall key={use.id} use={use} />
      ))}
    </div>
  );
  if (uses.length <= SHOWN || uses.some(({ outcome }) => outcome === 'working')) return all;
  const ms = uses.reduce((sum, use) => sum + (use.ms ?? 0), 0);
  const failed = uses.filter(({ outcome }) => outcome === 'failed').length;

  return (
    <Collapsible.Root className="grid min-w-0 grid-cols-1">
      <Collapsible.Trigger className="group flex w-fit items-center gap-2 -ml-2 rounded-full px-2 py-1 text-[13px] text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
        <ChevronRight
          size={14}
          aria-hidden="true"
          className="shrink-0 transition-[rotate] duration-200 group-data-panel-open:rotate-90 motion-reduce:transition-none"
        />
        {uses.length} steps
        {ms > 0 ? <span className="text-xs tabular-nums text-muted/75">{took(ms)}</span> : null}
        {failed > 0 ? <span className="text-bad">{failed} failed</span> : null}
      </Collapsible.Trigger>
      <Collapsible.Panel className={unfolds}>
        <div className="pl-5.5">{all}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
