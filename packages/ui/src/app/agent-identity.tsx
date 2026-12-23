'use client';

import { TextArea, TextField } from '../kit';

type IdentityDraft = { name: string; instructions: string };

export function AgentIdentity({
  draft,
  change,
}: {
  draft: IdentityDraft;
  change: (draft: IdentityDraft) => void;
}) {
  return (
    <div className="grid min-w-0 gap-4">
      <TextField
        label="Name"
        value={draft.name}
        onChange={(event) => change({ ...draft, name: event.target.value })}
        required
        maxLength={100}
        autoComplete="off"
      />
      <TextArea
        label="Instructions"
        hint="The agent reads these at the start of every turn."
        value={draft.instructions}
        onChange={(event) => change({ ...draft, instructions: event.target.value })}
        required
        maxLength={8000}
        rows={6}
      />
    </div>
  );
}
