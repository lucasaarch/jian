'use client';

import type { IngressSecret } from '../../components/channels/connect';
import { Action, Overlay, OverlayActions, OverlayHeading, StatusPill } from '../../kit';
import { CopyLine, listBox } from './channel-copy-line';
import { ChannelTitle } from './channel-title';

/**
 * A new API server's address and token, the one time the token can be had: copied, never read
 * on screen. Closing it forgets the token.
 */
export function ChannelSecretDialog({
  open,
  onOpenChange,
  secret,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Kept while the dialog fades out. */
  secret: IngressSecret | undefined;
}) {
  return (
    <Overlay open={open} onOpenChange={onOpenChange} title="API Server" size="form">
      {secret && (
        // One column as wide as the dialog: left to its content, a long address widens it and the
        // whole dialog scrolls sideways.
        <div className="grid w-full grid-cols-1 gap-5 overlay-body">
          <OverlayHeading>
            <div className="grid gap-1.5">
              <h2 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
                <ChannelTitle type="api" />
                <StatusPill tone="good">Connected</StatusPill>
              </h2>
            </div>
          </OverlayHeading>
          <p className="text-sm leading-relaxed text-muted">
            Copy the token now: it is not shown again. Your systems send it in X-Jian-Channel-Token.
          </p>
          <div className={listBox}>
            <CopyLine label="Webhook URL" value={secret.url} />
            <CopyLine label="Channel token" value={secret.token} secret />
          </div>
          <OverlayActions>
            <span className="flex-1" />
            <Action tone="primary" onClick={() => onOpenChange(false)}>
              OK
            </Action>
          </OverlayActions>
        </div>
      )}
    </Overlay>
  );
}
