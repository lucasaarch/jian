'use client';

import { LoaderCircle } from 'lucide-react';
import { type ComponentPropsWithRef, createContext, useContext } from 'react';

export type ActionTone = 'primary' | 'glass' | 'quiet' | 'danger' | 'outline';

const tones: Record<ActionTone, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover shadow-sm',
  glass: 'glass hover:bg-glass-hover text-ink',
  quiet: 'text-muted hover:bg-glass-hover hover:text-ink',
  danger: 'text-bad hover:bg-bad-soft',
  /** Flat inside a card, where a lifted glass button would stand out of it. */
  outline: 'border border-glass-edge bg-glass-hover text-ink hover:bg-glass-press',
};

/** The form whose submit button lives in a dialog footer. */
export const OverlayForm = createContext<{ form?: string } | null>(null);

/**
 * Regular actions share the system's 32px height. `small` uses tighter text and padding in a
 * settings row; `field` shares the proportions of a search, filter and boxed `Segmented`. `icon`
 * holds only an icon, so it needs an `aria-label` to be named. `compact-icon` is for stacked
 * controls inside dense content, where two actions share one 32px row. Icon actions draw a ring
 * under their focus; the panel has none of its own.
 */
const sizes = {
  regular: 'h-8 gap-2 px-3.5 text-sm',
  small: 'h-8 gap-1.5 px-2.5 text-xs',
  field: 'h-8 gap-1.5 px-2.5 text-[13px]',
  icon: 'size-8 shrink-0 focus-visible:ring-2 focus-visible:ring-ink',
  'compact-icon': 'h-4 w-8 shrink-0 focus-visible:ring-2 focus-visible:ring-ink',
} as const;

// Action links share the button's appearance and retain native navigation.
export function actionClass(tone: ActionTone, size: keyof typeof sizes = 'regular') {
  return `inline-flex items-center justify-center rounded-full font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-45 ${sizes[size]} ${tones[tone]}`;
}

/** A button of the kit. Busy disables it and says why, so a slow action cannot fire twice. */
export function Action({
  tone = 'glass',
  size = 'regular',
  busy,
  className = '',
  children,
  ...props
}: ComponentPropsWithRef<'button'> & {
  tone?: ActionTone;
  size?: keyof typeof sizes;
  busy?: boolean;
}) {
  const owner = useContext(OverlayForm);
  return (
    <button
      type="button"
      {...(owner?.form && props.type === 'submit' ? { form: owner.form } : {})}
      {...props}
      disabled={props.disabled || busy}
      className={`${actionClass(tone, size)} ${className}`}
    >
      {busy && (
        <LoaderCircle
          size={size === 'small' || size === 'field' ? 13 : 15}
          className="animate-spin"
          aria-hidden="true"
        />
      )}
      {/* An icon button has room for one icon: busy, the spinner takes its place. */}
      {busy && size === 'icon' ? null : children}
    </button>
  );
}
