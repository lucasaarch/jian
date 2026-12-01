import type { CreateScheduleRequest, ScheduleView, UpdateScheduleRequest } from '@jian/protocol';
import { useState } from 'react';
import {
  askedOf,
  firstTiming,
  otherZone,
  type Repeat,
  timingOf,
  weekdays,
} from '../../lib/schedules';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { SelectField } from '../SelectField';
import { TextareaField } from '../TextareaField';

const repeats: { value: Repeat; label: string }[] = [
  { value: 'once', label: 'Once' },
  { value: 'day', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday' },
  { value: 'week', label: 'Every week' },
  { value: 'cron', label: 'As a cron expression says' },
];

interface Props {
  open: boolean;
  /** The one that is changed; null makes one. */
  schedule: ScheduleView | null;
  busy: boolean;
  onCreate: (made: Partial<CreateScheduleRequest>) => void;
  onUpdate: (change: { id: string } & Partial<UpdateScheduleRequest>) => void;
  onOpenChange: (open: boolean) => void;
}

/** What an agent is to do, and when. */
export function ScheduleDialog(props: Props) {
  const title = props.schedule ? 'Schedule' : 'New schedule';
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} title={title} closeButton={false}>
      <Form {...props} title={title} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts from the schedule as it is. */
function Form({
  schedule,
  busy,
  title,
  onCreate,
  onUpdate,
  onOpenChange,
}: Props & { title: string }) {
  const [name, setName] = useState(schedule?.name ?? '');
  const [instruction, setInstruction] = useState(schedule?.instruction ?? '');
  const [timing, setTiming] = useState(() => (schedule ? timingOf(schedule) : firstTiming()));
  const asked = askedOf(timing);
  const before = schedule ? askedOf(timingOf(schedule)) : null;
  const moved = JSON.stringify(asked) !== JSON.stringify(before);
  const zone = schedule ? otherZone(schedule) : null;
  const said = name.trim() !== '' && instruction.trim() !== '';
  const changed =
    asked !== null &&
    (moved || name.trim() !== schedule?.name || instruction.trim() !== schedule.instruction);

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (!said || !changed || busy || !asked) return;
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const what = { name: name.trim(), instruction: instruction.trim() };
        const when = moved ? { ...asked, timeZone } : {};
        if (schedule) onUpdate({ id: schedule.id, ...what, ...when });
        else onCreate({ ...what, ...when });
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <InputField
        label="Name"
        autoFocus
        autoComplete="off"
        maxLength={120}
        placeholder="Morning summary"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <TextareaField
        label="What to do"
        maxLength={20_000}
        placeholder="Look at what came in overnight and tell me what needs me."
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
      />
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <SelectField
          label="When"
          value={timing.repeat}
          options={repeats}
          onChange={(repeat) => setTiming({ ...timing, repeat: repeat as Repeat })}
        />
        {timing.repeat === 'once' ? (
          <InputField
            label="Day and time"
            type="datetime-local"
            value={timing.moment}
            onChange={(event) => setTiming({ ...timing, moment: event.target.value })}
          />
        ) : timing.repeat === 'cron' ? (
          <InputField
            label="Cron expression"
            autoComplete="off"
            hint="Minute, hour, day, month and weekday. Every 5 minutes at most."
            value={timing.cron}
            onChange={(event) => setTiming({ ...timing, cron: event.target.value })}
          />
        ) : (
          <InputField
            label="Time"
            type="time"
            value={timing.time}
            onChange={(event) => setTiming({ ...timing, time: event.target.value })}
          />
        )}
        {timing.repeat === 'week' ? (
          <SelectField
            label="Day"
            value={String(timing.day)}
            options={weekdays.map((label, day) => ({ value: String(day), label }))}
            onChange={(day) => setTiming({ ...timing, day: Number(day) })}
          />
        ) : null}
      </div>
      {zone ? (
        <p className="text-[13px] leading-relaxed text-muted">
          It is read in {zone} time. Another time is read in yours.
        </p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!said || !changed || busy}>
          {schedule ? 'Save' : 'Create'}
        </Button>
      </OverlayActions>
    </form>
  );
}
