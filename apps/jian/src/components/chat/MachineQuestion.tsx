import { Check, Cloud, Server } from 'lucide-react';
import { useId, useState } from 'react';
import { type MachineChoice, machineDetail, workOn } from '../../lib/machines';
import { hasPlatformLogo, PlatformLogo } from '../PlatformLogo';

/** A cloud is told by being one; any other machine by the system it runs. */
function Sign({ machine: { kind, os } }: { machine: MachineChoice }) {
  if (kind === 'cloud') return <Cloud size={18} strokeWidth={1.75} />;
  if (hasPlatformLogo(os)) return <PlatformLogo os={os} />;
  return <Server size={18} strokeWidth={1.75} />;
}

/** Where the agent asks to work. Answered, it stays as it was, and only shows. */
export function MachineQuestion({
  machines,
  answer,
  onAnswer,
}: {
  machines: MachineChoice[];
  /** The person's message that answers it; null while it waits for them. */
  answer: string | null;
  onAnswer: (machine: MachineChoice) => Promise<void>;
}) {
  const id = useId();
  // Sent, and not yet there: picked again it would be told twice.
  const [picked, setPicked] = useState<string | null>(null);
  const over = answer !== null;
  const chosen = machines.find((machine) =>
    over ? workOn(machine) === answer : machine.id === picked,
  );
  const pick = async (machine: MachineChoice) => {
    setPicked(machine.id);
    await onAnswer(machine);
    setPicked(null);
  };

  return (
    <form
      aria-label="Where to work"
      className="grid min-w-0 grid-cols-1 rounded-3xl border border-glass-edge bg-surface p-4 shadow-glass"
    >
      <fieldset
        disabled={over || picked !== null}
        className="m-0 grid min-w-0 grid-cols-1 gap-1 border-0 p-0"
      >
        <legend className="mb-2 px-1 text-[15px] leading-relaxed font-medium">
          Where should this be done?
        </legend>
        {machines.map((machine) => {
          const on = machine.id === chosen?.id;
          return (
            <button
              key={machine.id}
              type="button"
              aria-pressed={on}
              aria-label={machine.name}
              aria-describedby={`${id}-${machine.id}`}
              onClick={() => void pick(machine)}
              className="relative flex min-w-0 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 text-left outline-none transition-colors select-none hover:bg-glass-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:not-aria-pressed:bg-transparent aria-pressed:bg-glass-press"
            >
              <span
                aria-hidden="true"
                className={`grid size-9 shrink-0 place-items-center rounded-xl transition-colors ${on ? 'bg-accent text-canvas' : 'bg-glass-press text-ink'}`}
              >
                <Sign machine={machine} />
              </span>
              <span className="grid min-w-0 flex-1 grid-cols-1 leading-snug">
                <span className="truncate text-sm">{machine.name}</span>
                <span id={`${id}-${machine.id}`} className="truncate text-[13px] text-muted">
                  {machineDetail(machine)}
                  {machine.current ? '. Where it works now' : ''}
                </span>
              </span>
              <span
                aria-hidden="true"
                className={`grid size-5 shrink-0 place-items-center rounded-full border transition-colors ${on ? 'border-transparent bg-accent text-canvas' : 'border-ink/20'}`}
              >
                {on ? <Check size={12} strokeWidth={3} /> : null}
              </span>
            </button>
          );
        })}
      </fieldset>
      {over ? <p className="sr-only">Answered</p> : null}
    </form>
  );
}
