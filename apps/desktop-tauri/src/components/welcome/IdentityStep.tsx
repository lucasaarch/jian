import { Camera, Sparkles } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { AVATAR_TYPES, encodeAvatar } from '../../lib/avatar';
import { Button } from '../Button';
import { type AgentRoleId, agentRoles } from './agentRoles';

const settle = [0.23, 1, 0.32, 1] as const;
const HERO_LETTER_WIDTH = 0.72;
const NAME_PLACEHOLDER = 'Your Agent';

function limitAgentNameSpaces(name: string): string {
  let spaces = 0;
  return name.replace(/ /g, (space) => {
    spaces += 1;
    return spaces === 1 ? space : '';
  });
}

function nameFontSize(name: string): string {
  const displayName = (name.trim() || NAME_PLACEHOLDER).toUpperCase();
  const width = [...displayName].reduce(
    (total, character) => total + (character === ' ' ? 0.32 : HERO_LETTER_WIDTH),
    0,
  );
  return `clamp(1rem, calc(100cqi / ${Math.max(1, width).toFixed(2)}), 5rem)`;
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
    <div className="mx-auto w-full max-w-3xl [container-type:inline-size]">
      <div
        className={`relative h-[1.1em] w-full ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
        style={{ fontSize: nameFontSize(name) }}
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
            if (event.key === 'Enter' || (event.key === ' ' && name.includes(' '))) {
              event.preventDefault();
            }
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
    </div>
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

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : 'The picture could not be prepared.';
}

export function IdentityStep({ draft, change, busy }: IdentityStepProps) {
  const [reading, setReading] = useState(false);
  const uploadId = useId();
  const disabled = busy || reading;
  const still = useReducedMotion() ?? false;
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!AVATAR_TYPES.includes(file.type)) {
      toast.error('Choose a PNG, JPEG or WebP picture.');
      return;
    }
    setReading(true);
    try {
      change({ ...draft, avatar: await encodeAvatar(file) });
    } catch (failure) {
      toast.error(messageOf(failure));
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="grid gap-7">
      <motion.section
        aria-label="Agent preview"
        initial={still ? false : { opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: still ? 0 : 0.6, delay: still ? 0 : 0.08, ease: settle }}
        className="grid justify-items-center gap-5 text-center"
      >
        <label
          htmlFor={uploadId}
          aria-label={reading ? 'Preparing agent picture' : 'Choose agent picture'}
          className="group relative grid size-32 cursor-pointer place-items-center rounded-full focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-ink"
        >
          <div className="grid *:col-start-1 *:row-start-1">
            <AnimatePresence initial={false}>
              {draft.avatar ? (
                <motion.img
                  key={draft.avatar}
                  src={draft.avatar}
                  alt="Agent avatar preview"
                  initial={still ? false : { opacity: 0, filter: 'blur(6px)' }}
                  animate={{ opacity: 1, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, filter: still ? 'blur(0px)' : 'blur(6px)' }}
                  transition={{ duration: still ? 0 : 0.45, ease: settle }}
                  className="size-32 rounded-full border border-glass-edge object-cover"
                />
              ) : (
                <motion.span
                  key={draft.name.trim().charAt(0).toUpperCase() || 'empty'}
                  initial={still ? false : { opacity: 0, filter: 'blur(6px)' }}
                  animate={{ opacity: 1, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, filter: still ? 'blur(0px)' : 'blur(6px)' }}
                  transition={{ duration: still ? 0 : 0.45, ease: settle }}
                  className="grid size-32 place-items-center rounded-full border border-glass-edge bg-glass-press text-5xl font-semibold text-ink"
                >
                  {draft.name.trim().charAt(0).toUpperCase() || (
                    <Sparkles size={32} aria-hidden="true" />
                  )}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
          <span className="absolute right-0 bottom-0 grid size-8 place-items-center rounded-full border border-glass-edge bg-surface text-muted shadow-glass transition-colors group-hover:text-ink">
            <Camera size={15} aria-hidden="true" />
          </span>
          <input
            id={uploadId}
            type="file"
            accept={AVATAR_TYPES.join(',')}
            className="sr-only"
            disabled={disabled}
            onChange={(event) => {
              void upload(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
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
        <div className="mt-6 flex w-full max-w-[560px] flex-wrap justify-center gap-2">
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
