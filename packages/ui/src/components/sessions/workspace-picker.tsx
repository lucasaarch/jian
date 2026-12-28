'use client';

import { Popover } from '@base-ui/react/popover';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Cloud, Laptop } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useGatewayMode } from '../../lib/gateway-mode';
import { queries } from '../../lib/query/profile';
import { useThisMachine } from '../../lib/this-machine';

const trigger =
  'flex h-8 max-w-56 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted transition-colors hover:bg-glass-hover hover:text-ink data-popup-open:bg-glass-hover disabled:pointer-events-none aria-disabled:pointer-events-none';
/** The kit's glass, as every list that opens over the composer draws it: see `.model-menu`. */
const panel = 'glass-popup flex flex-col overflow-hidden text-[13px] text-ink';
/** How `.model-menu` comes and goes: the first list goes by the popover's state, as it does. */
const motions =
  'origin-(--transform-origin) outline-none transition-[opacity,translate,scale] duration-150 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] data-ending-style:opacity-0';
const row =
  // No fade: passing over a list, the row left behind would still be lit beside the next.
  'flex h-8 w-full min-w-0 items-center gap-2.5 rounded-option-spaced px-2.5 text-left hover:bg-glass-press focus-visible:bg-glass-press disabled:pointer-events-none disabled:opacity-50';
const icon = 'grid size-4 shrink-0 place-items-center text-muted';

function Row({
  mark,
  children,
  chosen = false,
  disabled = false,
  onClick,
}: {
  mark: ReactNode;
  children: ReactNode;
  chosen?: boolean;
  disabled?: boolean;
  onClick: (row: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      className={row}
      disabled={disabled}
      aria-pressed={chosen}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <span className={icon} aria-hidden="true">
        {mark}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {chosen && <Check size={14} className="shrink-0 text-muted" aria-hidden="true" />}
    </button>
  );
}

export function PlacePicker({
  machineId,
  onChange,
}: {
  machineId: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const machine = useThisMachine();
  const server = useGatewayMode() === 'server';
  const [open, setOpen] = useState(false);
  const { data: machines = [] } = useQuery({ ...queries.remoteMachines(), enabled: server });
  if (!server) return null;

  const others = machines.filter((item) => item.online && item.id !== machine?.machineId);
  const here = Boolean(machineId && machineId === machine?.machineId);
  const named = !machineId
    ? 'Remote Gateway'
    : here
      ? 'This Machine'
      : (machines.find((item) => item.id === machineId)?.name ?? 'A machine');
  const mark = here ? <Laptop size={14} /> : <Cloud size={14} />;
  const put = (id?: string) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-label="Local" className={trigger}>
        <span className="shrink-0" aria-hidden="true">
          {mark}
        </span>
        <span className="truncate">{named}</span>
        <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="start"
          sideOffset={6}
          collisionAvoidance={{ side: 'none' }}
          className="z-50"
        >
          <Popover.Popup className={`${panel} w-56 p-1.5 ${motions}`}>
            <Row mark={<Cloud size={14} />} chosen={!machineId} onClick={() => put()}>
              Remote Gateway
            </Row>
            {others.map((item) => (
              <Row
                key={item.id}
                mark={<Cloud size={14} />}
                chosen={machineId === item.id}
                onClick={() => put(item.id)}
              >
                {item.name}
              </Row>
            ))}
            {machine && (
              <Row
                mark={<Laptop size={14} />}
                chosen={here}
                disabled={!machine.machineId}
                onClick={() => put(machine.machineId ?? undefined)}
              >
                {machine.machineId ? 'This Machine' : 'This Machine (connecting)'}
              </Row>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
