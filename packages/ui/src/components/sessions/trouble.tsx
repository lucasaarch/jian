'use client';

import { CircleAlert, CircleStop, Reply, X } from 'lucide-react';
import { Action, iconButton } from '../../kit';

/**
 * A notice above the composer. Reply previews share the same layout and dismissal control.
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
  kind?: 'error' | 'cancelled' | 'reply';
  onAction?: () => void;
  onClose?: () => void;
}) {
  const Icon = { error: CircleAlert, cancelled: CircleStop, reply: Reply }[kind];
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
        <button
          type="button"
          className={iconButton}
          aria-label={kind === 'reply' ? 'Cancel reply' : 'Dismiss'}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
