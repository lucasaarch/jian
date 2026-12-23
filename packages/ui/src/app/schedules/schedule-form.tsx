'use client';

import { MessageSquarePlus } from 'lucide-react';
import { Suspense, useState } from 'react';
import { marks, NEW_CHAT } from '../../components/schedules/conversation-marks';
import type { Choice } from '../../components/schedules/conversations';
import { useScheduleDraft } from '../../components/schedules/draft';
import { ranOnce } from '../../components/schedules/list';
import { SessionModel } from '../../components/sessions/model-picker';
import { Action, SelectField, SettingsGroup, Skeleton, TextArea, TextField } from '../../kit';
import type { GatewayApi, Schedule, ScheduleInput } from '../../lib/api';
import { inZone } from '../../lib/time';
import { ScheduleRuns } from './schedule-runs';
import { SchedulePills, ScheduleSwitch } from './schedule-standing';
import { ScheduleWhen } from './schedule-when';

/** The conversation picker's value for a new chat each time: session ids are UUIDs. */
const NEW = 'new';

/** What is known of a saved schedule beyond its fields, a fact to a part of one line. */
function factsOf(item: Schedule, zone: string) {
  return [
    ranOnce(item)
      ? `Ran ${inZone(item.lastRunAt ?? '', item.timeZone)}`
      : item.enabled && item.nextRunAt
        ? `Next ${inZone(item.nextRunAt, item.timeZone)}`
        : '',
    item.cron && item.lastRunAt ? `Last ${inZone(item.lastRunAt, item.timeZone)}` : '',
    item.createdBy === 'agent' ? 'Created by the agent' : '',
    item.timeZone !== zone ? item.timeZone.replaceAll('_', ' ') : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * One schedule, all of it: what it asks, where it answers and when, what it did lately, running it
 * now and removing it. Keyed by the schedule, so each starts from what is saved.
 */
export function ScheduleForm({
  api,
  profileId,
  schedule,
  choices,
  zone,
  busy,
  onSave,
  onRun,
  onSwitch,
  onRemove,
  onOpenConversation,
  onCancel,
}: {
  api: GatewayApi;
  profileId: string;
  /** The schedule to configure; a new one without it. */
  schedule?: Schedule | undefined;
  /** The conversations it can run in, in the order they are offered. */
  choices: Choice[];
  /** The gateway's zone, which a new schedule is written in. */
  zone: string;
  busy: boolean;
  onSave: (input: ScheduleInput) => void;
  onRun: () => void;
  onSwitch: (enabled: boolean) => Promise<boolean>;
  onRemove: () => void;
  onOpenConversation: (sessionId: string) => void;
  /** Back to the schedules there are, while writing a new one among them. */
  onCancel?: (() => void) | undefined;
}) {
  const draft = useScheduleDraft(schedule, zone);
  const chosen = draft.sessionId ?? NEW;
  const options = [
    {
      value: NEW,
      label: NEW_CHAT.name,
      detail: NEW_CHAT.where,
      icon: <MessageSquarePlus size={14} aria-hidden="true" />,
    },
    ...choices.map((choice) => ({
      value: choice.session.id,
      label: choice.name,
      detail: choice.where,
      icon: marks[choice.provider],
    })),
    // Kept selectable as it is, so saving other changes does not move the schedule.
    ...(draft.sessionId && !choices.some((choice) => choice.session.id === draft.sessionId)
      ? [{ value: draft.sessionId, label: 'A deleted conversation' }]
      : []),
  ];

  // The switch, status and next run must agree while the gateway confirms a change.
  const [pressed, setPressed] = useState<boolean>();
  const standing = schedule && pressed !== undefined ? { ...schedule, enabled: pressed } : schedule;
  const facts = standing && factsOf(standing, zone);
  const flip = async (enabled: boolean) => {
    setPressed(enabled);
    try {
      await onSwitch(enabled);
    } finally {
      setPressed(undefined);
    }
  };
  return (
    <form
      className="grid w-full gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.ready) onSave(draft.input());
      }}
    >
      {standing ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SchedulePills item={standing} />
          </div>
          {facts && <p className="text-sm text-muted">{facts}</p>}
        </div>
      ) : (
        <p className="text-sm text-muted">
          Choose what the agent should do, when it should run and where it should reply.
        </p>
      )}
      {schedule?.lastError && (
        <p className="rounded-lg bg-bad/10 px-3 py-2.5 text-xs leading-relaxed text-bad">
          {schedule.lastError}
        </p>
      )}
      {schedule && standing && !ranOnce(schedule) && (
        <SettingsGroup>
          <ScheduleSwitch item={standing} onSwitch={(enabled) => void flip(enabled)} />
        </SettingsGroup>
      )}
      <TextField
        label="Name"
        hint="Short, for the list."
        required
        maxLength={80}
        placeholder="Morning summary"
        autoComplete="off"
        value={draft.name}
        onChange={(event) => draft.setName(event.target.value)}
      />
      <TextArea
        label="Instruction"
        hint="What the agent is asked at the time, with everything it needs."
        required
        maxLength={4000}
        rows={4}
        placeholder="Send me a summary of yesterday's conversations and what is due today."
        value={draft.instruction}
        onChange={(event) => draft.setInstruction(event.target.value)}
      />
      <SelectField
        label="Answers in"
        value={chosen}
        options={options}
        searchable
        onValueChange={(value) => draft.setSessionId(value === NEW ? null : value)}
      />
      {draft.sessionId ? (
        <p className="-mt-3 text-xs text-muted">
          Runs with this conversation's model, effort and protection.
        </p>
      ) : (
        <div className="grid gap-1.5">
          <span className="text-[13px] font-medium text-ink">Model</span>
          <Suspense fallback={<Skeleton className="h-8 w-48 rounded-lg" />}>
            <SessionModel
              api={api}
              profileId={profileId}
              channel={false}
              draftModel={draft.model}
              onDraftChange={draft.setModel}
              saved={() => {}}
              menuAlign="start"
            />
          </Suspense>
          <p className="text-xs text-muted">
            Each run opens a new chat on Auto: nobody is there to approve at that hour.
          </p>
        </div>
      )}
      <ScheduleWhen draft={draft} />
      {schedule && (
        <ScheduleRuns
          api={api}
          profileId={profileId}
          schedule={schedule}
          onOpen={onOpenConversation}
        />
      )}
      <div className="flex items-center gap-2">
        {schedule && (
          <>
            <Action tone="danger" className="bg-bad/10" disabled={busy} onClick={onRemove}>
              Remove
            </Action>
            <Action tone="outline" disabled={busy} onClick={onRun}>
              Run now
            </Action>
          </>
        )}
        <span className="flex-1" />
        {onCancel && (
          <Action tone="quiet" onClick={onCancel}>
            Cancel
          </Action>
        )}
        <Action tone="primary" type="submit" busy={busy} disabled={!draft.ready}>
          {schedule ? 'Save' : 'Create'}
        </Action>
      </div>
    </form>
  );
}
