import { Check, Cloud, Laptop, type LucideIcon, Monitor, Server } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { type MachineChoice, machineDetail, workOn } from '../../lib/machines';
import { Button } from '../Button';

const iconOf = ({ kind, os }: MachineChoice): LucideIcon =>
  kind === 'cloud'
    ? Cloud
    : os === 'macos'
      ? Laptop
      : os === 'windows'
        ? Monitor
        : kind === 'computer'
          ? Monitor
          : Server;

/** Where the agent asks to work. Answered, it stays as it was, and only shows. */
export function MachineQuestion({
  machines,
  answer,
  onAnswer,
}: {
  machines: MachineChoice[];
  /** The person's message that answers it; null while it waits for them. */
  answer: string | null;
  onAnswer: (machine: MachineChoice) => void;
}) {
  const id = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const over = answer !== null;
  const chosen = machines.find((machine) =>
    over ? workOn(machine) === answer : machine.id === picked,
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!over && chosen) onAnswer(chosen);
  };

  return (
    <form
      aria-label="Where to work"
      onSubmit={submit}
      className="grid min-w-0 grid-cols-1 gap-4 rounded-3xl border border-glass-edge bg-surface p-4 shadow-glass"
    >
      <fieldset disabled={over} className="m-0 grid min-w-0 grid-cols-1 gap-1 border-0 p-0">
        <legend className="mb-2 px-1 text-[15px] leading-relaxed font-medium">
          Where should this be done?
        </legend>
        {machines.map((machine) => {
          const Icon = iconOf(machine);
          const on = machine.id === chosen?.id;
          return (
            <label
              key={machine.id}
              className="relative flex min-w-0 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors select-none hover:bg-glass-hover has-checked:bg-glass-press has-disabled:cursor-default has-disabled:not-has-checked:bg-transparent has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent"
            >
              <input
                type="radio"
                name={id}
                className="sr-only"
                checked={on}
                onChange={() => setPicked(machine.id)}
                aria-label={machine.name}
                aria-describedby={`${id}-${machine.id}`}
              />
              <span
                aria-hidden="true"
                className={`grid size-9 shrink-0 place-items-center rounded-xl transition-colors ${on ? 'bg-accent text-canvas' : 'bg-glass-press text-ink'}`}
              >
                <Icon size={17} strokeWidth={1.75} />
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
            </label>
          );
        })}
      </fieldset>
      <div className="flex justify-end">
        {over ? (
          // As tall as the button it stands for.
          <p className="flex h-9 items-center gap-1.5 px-1 text-xs text-muted">
            <Check size={13} aria-hidden="true" /> Answered
          </p>
        ) : (
          <Button type="submit" size="sm" variant="primary" disabled={!chosen}>
            Work here
          </Button>
        )}
      </div>
    </form>
  );
}
