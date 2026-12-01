import type { SkillView } from '@jian/protocol';
import { useState } from 'react';
import { keyOf } from '../../lib/keys';
import { markdownOf } from '../../lib/skills';
import { Button } from '../Button';
import { Markdown } from '../chat/Markdown';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';
import { TextareaField } from '../TextareaField';

interface Props {
  open: boolean;
  /** The one that is shown; null makes one, and it is undefined until it was read. */
  skill: SkillView | null | undefined;
  /** Why it could not be read. */
  trouble?: string;
  busy: boolean;
  onCreate: (markdown: string) => void;
  onUpdate: (change: { name: string; markdown: string; expectedVersion: number }) => void;
  onOpenChange: (open: boolean) => void;
}

/** A skill: what it is for, and what an agent reads when it is called for. */
export function SkillDialog(props: Props) {
  const { open, skill, trouble, onOpenChange } = props;
  const title = skill ? skill.name : skill === null ? 'New skill' : 'Skill';
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} size="page" closeButton={false}>
      {skill && !skill.canManage ? (
        <div className="grid grid-cols-1 gap-4 p-7">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          <p className="text-sm leading-relaxed text-muted">{skill.description}</p>
          <div className="min-w-0 text-sm">
            <Markdown text={skill.instructions} />
          </div>
          <OverlayActions>
            <Button type="button" variant="primary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </OverlayActions>
        </div>
      ) : skill === undefined ? (
        <div className="p-7">
          <p role="status" className={`text-sm ${trouble ? 'text-bad' : 'text-muted'}`}>
            {trouble ?? 'Reading it…'}
          </p>
          <OverlayActions>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </OverlayActions>
        </div>
      ) : (
        <Form key={skill?.version ?? 'new'} {...props} skill={skill} title={title} />
      )}
    </Dialog>
  );
}

/** Made anew for each version, so it starts from the skill as it is. */
function Form({
  skill,
  busy,
  title,
  onCreate,
  onUpdate,
  onOpenChange,
}: Omit<Props, 'skill'> & { skill: SkillView | null; title: string }) {
  const [typed, setTyped] = useState('');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [instructions, setInstructions] = useState(skill?.instructions ?? '');
  const name = skill?.name ?? typed;
  const said = name !== '' && description.trim() !== '' && instructions.trim() !== '';
  const changed = description !== skill?.description || instructions !== skill.instructions;

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (!said || !changed || busy) return;
        const markdown = markdownOf({ ...skill, name, description, instructions });
        if (skill) onUpdate({ name, markdown, expectedVersion: skill.version });
        else onCreate(markdown);
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {skill ? null : (
        <InputField
          label="Name"
          autoFocus
          autoComplete="off"
          maxLength={64}
          placeholder="weekly-report"
          hint="Lowercase letters, numbers, hyphens and underscores. It stays as it is made."
          value={typed}
          onChange={(event) => setTyped(keyOf(event.target.value))}
        />
      )}
      <InputField
        label="When to use it"
        autoComplete="off"
        maxLength={1024}
        placeholder="Use when asked for the weekly report."
        hint="All an agent sees of it until a task calls for it."
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <TextareaField
        label="Instructions"
        maxLength={12_000}
        placeholder="How it is done, step by step."
        value={instructions}
        onChange={(event) => setInstructions(event.target.value)}
      />
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!said || !changed || busy}>
          {skill ? 'Save' : 'Create'}
        </Button>
      </OverlayActions>
    </form>
  );
}
