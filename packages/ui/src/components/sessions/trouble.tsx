'use client';

import { CircleAlert, CircleStop, X } from 'lucide-react';
import { Action, iconButton } from '../../kit';

/**
 * An error or cancellation notice above the composer.
 */
export function ComposerNotice({
  title,
  detail,
  action,
  busy = false,
  kind = 'error',
  onAction,
  onClose,
}: {
  title: string;
  detail: string;
  /** The button's word, when there is something to try. */
  action?: string;
  busy?: boolean;
  kind?: 'error' | 'cancelled';
  onAction?: () => void;
  onClose?: () => void;
}) {
  const Icon = { error: CircleAlert, cancelled: CircleStop }[kind];
  return (
    <section
      className="trouble-card"
      data-kind={kind}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-label={title}
    >
      <Icon
        size={16}
        aria-hidden="true"
        className={kind === 'error' ? 'text-warn' : 'text-muted'}
      />
      <div className="trouble-text">
        <strong>{title}</strong>
        {detail && <p>{detail}</p>}
      </div>
      {action && onAction && (
        <Action tone="outline" size="small" busy={busy} onClick={onAction}>
          {action}
        </Action>
      )}
      {onClose && (
        <button type="button" className={iconButton} aria-label="Dismiss" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
