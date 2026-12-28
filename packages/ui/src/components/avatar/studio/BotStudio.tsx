import { useState } from 'react';
import { Action, Overlay, OverlayActions } from '../../../kit';
import { type Bot, encodeBot } from '../../../lib/bot/descriptor';
import { BotAvatar } from '../BotAvatar';
import { BotPicker } from './BotPicker';

interface BotStudioProps {
  open: boolean;
  bot: Bot;
  onOpenChange: (open: boolean) => void;
  onDone: (avatar: string) => void;
  busy?: boolean;
  error?: string;
}

export function BotStudio({ open, onOpenChange, ...workbench }: BotStudioProps) {
  return (
    <Overlay open={open} onOpenChange={onOpenChange} title="Customize avatar" size="form">
      <Workbench
        key={open ? 'open' : 'closed'}
        {...workbench}
        onCancel={() => onOpenChange(false)}
      />
    </Overlay>
  );
}

/** The studio offers only shape and color; every saved bot keeps pill eyes and no accessories. */
function Workbench({
  bot: initial,
  onDone,
  onCancel,
  busy,
  error,
}: Pick<BotStudioProps, 'bot' | 'onDone' | 'busy' | 'error'> & { onCancel: () => void }) {
  const [bot, setBot] = useState(initial);

  return (
    <div className="overlay-body grid justify-items-center gap-4">
      <div className="size-24">
        <BotAvatar bot={bot} live />
      </div>
      <BotPicker bot={bot} onChange={setBot} />
      {error && (
        <p role="alert" className="w-full text-sm text-bad">
          {error}
        </p>
      )}
      <OverlayActions>
        <Action type="button" tone="quiet" disabled={busy} onClick={onCancel}>
          Cancel
        </Action>
        <Action type="button" tone="primary" disabled={busy} onClick={() => onDone(encodeBot(bot))}>
          Done
        </Action>
      </OverlayActions>
    </div>
  );
}
