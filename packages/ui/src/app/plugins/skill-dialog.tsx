'use client';

import { skillFrom } from '../../components/skills/skill-fields';
import { Action, Overlay, OverlayActions, OverlayHeading } from '../../kit';
import type { Skill } from '../../lib/api';
import { SkillIdentityFields, SkillInstructionsField } from './skill-form-fields';

type FormProps = {
  busy: boolean;
  onSave: (skill: Skill) => void;
};

/**
 * Writes a new skill with its name, description and instructions. An existing skill is edited
 * on its own page. `round` changes
 * on every opening, so each starts empty and nothing typed outlives a cancel.
 */
export function SkillDialog({
  open,
  onOpenChange,
  round,
  ...form
}: { open: boolean; onOpenChange: (open: boolean) => void; round: number } & FormProps) {
  return (
    <Overlay open={open} onOpenChange={onOpenChange} title="Create a skill" size="form">
      <SkillForm key={round} {...form} onCancel={() => onOpenChange(false)} />
    </Overlay>
  );
}

function SkillForm({ busy, onSave, onCancel }: FormProps & { onCancel: () => void }) {
  return (
    <form
      className="grid w-full gap-5 overlay-body"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(skillFrom(new FormData(event.currentTarget)));
      }}
    >
      <OverlayHeading>
        <div className="grid gap-1.5">
          <h2 className="text-lg font-semibold tracking-tight">Create a skill</h2>
        </div>
      </OverlayHeading>
      <p className="text-sm text-muted">Instructions this agent loads when it needs them.</p>
      <SkillIdentityFields />
      <SkillInstructionsField rows={9} />
      <OverlayActions>
        <Action tone="quiet" onClick={onCancel}>
          Cancel
        </Action>
        <Action tone="primary" type="submit" busy={busy}>
          Create
        </Action>
      </OverlayActions>
    </form>
  );
}
