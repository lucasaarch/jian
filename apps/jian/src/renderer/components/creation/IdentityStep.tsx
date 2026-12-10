import { motion, useReducedMotion } from 'motion/react';
import { agentNameSize } from '../../lib/agentName';
import { AgentFace } from '../AgentFace';
import { Button } from '../Button';
import { FaceActions } from '../FaceActions';
import { type AgentRoleId, agentRoles } from './agentRoles';

const settle = [0.23, 1, 0.32, 1] as const;
const NAME_PLACEHOLDER = 'Your Agent';

function limitAgentNameSpaces(name: string): string {
  let spaces = 0;
  return name.replace(/\s+/gu, () => {
    spaces += 1;
    return spaces === 1 ? ' ' : '';
  });
}

function AgentNameInput({
  name,
  change,
  disabled,
}: {
  name: string;
  change: (name: string) => void;
  disabled: boolean;
}) {
  const still = useReducedMotion() ?? false;
  const hasName = Boolean(name.trim());
  const displayName = hasName ? [...name.toUpperCase()] : [...NAME_PLACEHOLDER.toUpperCase()];

  return (
    <motion.div
      layoutId="agent-name"
      layout="position"
      layoutDependency="welcome"
      className="mx-auto w-full max-w-3xl @container"
    >
      <div
        className={`relative h-[1.1em] w-full ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
        style={{ fontSize: agentNameSize(name.trim() || NAME_PLACEHOLDER) }}
      >
        <input
          aria-label="Agent name"
          aria-required="true"
          // biome-ignore lint/a11y/noAutofocus: naming the agent is what this step opens for.
          autoFocus
          autoComplete="off"
          maxLength={80}
          placeholder={NAME_PLACEHOLDER}
          value={name}
          disabled={disabled}
          spellCheck={false}
          onChange={(event) => change(limitAgentNameSpaces(event.target.value))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
            if (event.key !== ' ') return;
            const { selectionStart, selectionEnd } = event.currentTarget;
            const unselected = name.slice(0, selectionStart ?? 0) + name.slice(selectionEnd ?? 0);
            if (unselected.includes(' ')) event.preventDefault();
          }}
          className="absolute inset-0 z-10 m-0 h-full w-full cursor-text select-text border-0 bg-transparent p-0 text-center font-hero text-[1em] font-black uppercase leading-[0.9] tracking-[0.01em] text-transparent caret-ink selection:bg-ink/20 selection:text-transparent placeholder:text-transparent outline-none disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 flex items-center justify-center whitespace-nowrap font-hero text-[1em] font-black uppercase leading-[0.9] tracking-[0.01em] ${hasName ? 'text-ink' : 'text-muted/45'}`}
        >
          {hasName
            ? displayName.map((letter, index) => (
                <motion.span
                  key={displayName.slice(0, index + 1).join('')}
                  initial={still ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: still ? 0 : 0.4, ease: settle }}
                  className="whitespace-pre"
                >
                  {letter}
                </motion.span>
              ))
            : NAME_PLACEHOLDER}
        </span>
      </div>
    </motion.div>
  );
}

export interface IdentityDraft {
  name: string;
  avatar: string | null;
  roleId: AgentRoleId | null;
}

interface IdentityStepProps {
  draft: IdentityDraft;
  change: (draft: IdentityDraft) => void;
  busy: boolean;
}

export function IdentityStep({ draft, change, busy }: IdentityStepProps) {
  const disabled = busy;
  const still = useReducedMotion() ?? false;

  return (
    <div className="grid gap-7">
      <motion.section
        aria-label="Agent preview"
        initial={still ? false : { opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: still ? 0 : 0.6, delay: still ? 0 : 0.08, ease: settle }}
        // The stepper clips its pane, and a hat rises above the face.
        className="grid justify-items-center gap-5 pt-8 text-center"
      >
        <div className="grid justify-items-center gap-4">
          <motion.div
            layoutId="agent-face"
            layoutDependency="welcome"
            className="grid *:col-start-1 *:row-start-1"
          >
            <AgentFace agent={draft} pettable className="size-32 text-5xl font-semibold" />
          </motion.div>
          <FaceActions
            agent={draft}
            disabled={disabled}
            onChange={(avatar) => change({ ...draft, avatar })}
          />
        </div>
        <AgentNameInput
          name={draft.name}
          change={(name) => change({ ...draft, name })}
          disabled={disabled}
        />
      </motion.section>

      <motion.fieldset
        disabled={disabled}
        initial={still ? false : { opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: still ? 0 : 0.6, delay: still ? 0 : 0.2, ease: settle }}
        className="grid w-full justify-items-center gap-3 border-0 p-0 pb-8 text-center"
      >
        <legend className="text-base font-semibold">Choose a role</legend>
        <p className="text-sm text-muted">
          Pick a starting point. You can customize your agent later.
        </p>
        <div className="mt-6 flex w-full max-w-140 flex-wrap justify-center gap-2">
          {agentRoles.map((role) => {
            const selected = draft.roleId === role.id;

            return (
              <Button
                key={role.id}
                type="button"
                size="sm"
                variant={selected ? 'primary' : 'outline'}
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => change({ ...draft, roleId: role.id })}
                className="px-4 text-center"
              >
                {role.name}
              </Button>
            );
          })}
        </div>
      </motion.fieldset>
    </div>
  );
}
