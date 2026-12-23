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
 * `small` sits at the end of a settings row. `field` stands in a toolbar among fields (a search,
 * a filter, a boxed `Segmented`) and has their box to the pixel: 32px, their corners, their
 * text. `icon` is round and holds only an icon, so it needs
 * an `aria-label` to be named. With no words to show where the keyboard is, it alone draws a
 * ring under its focus; the panel has none of its own.
 */
const sizes = {
  regular: 'h-9 gap-2 rounded-full px-4 text-sm',
  small: 'h-7 gap-1.5 rounded-md px-2.5 text-xs',
  field: 'h-8 gap-1.5 rounded-lg px-2.5 text-[13px]',
  icon: 'size-9 shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ink',
} as const;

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
      className={`inline-flex items-center justify-center font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-45 ${sizes[size]} ${tones[tone]} ${className}`}
    >
      {busy && (
        <LoaderCircle
          size={size === 'small' || size === 'field' ? 13 : 15}
          className="animate-spin"
          aria-hidden="true"
        />
      )}
      {/* A round button has room for one icon: busy, the spinner takes its place. */}
      {busy && size === 'icon' ? null : children}
    </button>
  );
}
