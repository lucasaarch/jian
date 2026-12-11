import { motion, useReducedMotion } from 'motion/react';
import { useRef } from 'react';
import {
  agentNameSize,
  capitalizeAgentName,
  limitAgentNameSpaces,
  MAX_AGENT_NAME_LENGTH,
} from '../../lib/agents/name';
import { SETTLE_EASE } from '../../lib/animation/easing';

const NAME_PLACEHOLDER = 'Your Agent';

export function AgentNameInput({
  name,
  change,
  disabled,
}: {
  name: string;
  change: (name: string) => void;
  disabled: boolean;
}) {
  const still = useReducedMotion() ?? false;
  const composing = useRef(false);
  const hasName = Boolean(name.trim());
  const displayName = [...name];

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
          maxLength={MAX_AGENT_NAME_LENGTH}
          placeholder={NAME_PLACEHOLDER}
          value={name}
          disabled={disabled}
          spellCheck={false}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            change(capitalizeAgentName(limitAgentNameSpaces(event.currentTarget.value)));
          }}
          onChange={(event) => {
            const value = event.currentTarget.value;
            change(composing.current ? value : capitalizeAgentName(limitAgentNameSpaces(value)));
          }}
          onKeyDown={(event) => {
            if (composing.current || event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') event.preventDefault();
            if (event.key !== ' ') return;
            const { selectionStart, selectionEnd } = event.currentTarget;
            const unselected = name.slice(0, selectionStart ?? 0) + name.slice(selectionEnd ?? 0);
            if (unselected.includes(' ')) event.preventDefault();
          }}
          className="absolute inset-0 z-10 m-0 h-full w-full cursor-text select-text border-0 bg-transparent p-0 text-center font-hero text-[1em] font-black leading-[0.9] tracking-[0.01em] text-transparent caret-ink selection:bg-ink/20 selection:text-transparent placeholder:text-transparent outline-none disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 flex items-center justify-center whitespace-nowrap font-hero text-[1em] font-black leading-[0.9] tracking-[0.01em] ${hasName ? 'text-ink' : 'text-muted/45'}`}
        >
          {hasName
            ? displayName.map((letter, index) => (
                <motion.span
                  key={displayName.slice(0, index + 1).join('')}
                  initial={still ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: still ? 0 : 0.4, ease: SETTLE_EASE }}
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
