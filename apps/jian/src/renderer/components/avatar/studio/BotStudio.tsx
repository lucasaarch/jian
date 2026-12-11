import { Dices } from 'lucide-react';
import { useState } from 'react';
import { type Bot, randomBot } from '../../../lib/bot/descriptor';
import { Button } from '../../ui/Button';
import { Overlay } from '../../ui/Overlay';
import { BotAvatar } from '../BotAvatar';
import { StudioEyeColors } from './StudioEyeColors';
import { StudioIsland } from './StudioIsland';
import { StudioOptions } from './StudioOptions';
import { useStudioTabs } from './useStudioTabs';

interface BotStudioProps {
  open: boolean;
  bot: Bot;
  onOpenChange: (open: boolean) => void;
  onDone: (bot: Bot) => void;
  onExitComplete?: () => void;
  busy?: boolean;
  error?: string;
}

export function BotStudio({ open, onOpenChange, onExitComplete, ...workbench }: BotStudioProps) {
  return (
    <Overlay
      open={open}
      onOpenChange={onOpenChange}
      onExitComplete={onExitComplete}
      title="Customize your bot"
      // Cancel floats over the page already, and Escape closes it too.
      closeButton={false}
      animation="stepper"
    >
      <Workbench {...workbench} onCancel={() => onOpenChange(false)} />
    </Overlay>
  );
}

/** Mounted with the overlay, so each opening starts from the bot as it is. */
function Workbench({
  bot: initial,
  onDone,
  onCancel,
  busy,
  error,
}: Pick<BotStudioProps, 'bot' | 'onDone' | 'busy' | 'error'> & { onCancel: () => void }) {
  const [bot, setBot] = useState(initial);
  const { view, scrolled, setScrolled, entering, leaving, turnTo } = useStudioTabs();

  return (
    <div className="flex min-w-0 flex-1 max-sm:flex-col">
      <div className="relative grid shrink-0 place-items-center overflow-hidden border-glass-edge bg-[radial-gradient(circle_at_50%_55%,var(--glass-press),transparent_70%)] p-6 max-sm:h-56 max-sm:border-b sm:w-[40%] sm:border-r sm:pt-18">
        <div className="aspect-square w-[min(62%,15rem)] max-sm:w-32">
          <BotAvatar bot={bot} live pettable />
        </div>
        <StudioEyeColors bot={bot} onChange={setBot} />
        <Button
          type="button"
          size="sm"
          className="absolute bottom-6 max-sm:bottom-3"
          onClick={() => setBot(randomBot())}
        >
          <Dices size={15} aria-hidden="true" /> Surprise me
        </Button>
      </div>

      <div className="relative min-h-0 min-w-0 flex-1">
        {/* The panes run the whole height under what floats, and melt away at both ends. */}
        <div className="absolute inset-0 overflow-hidden mask-[linear-gradient(to_bottom,transparent_0.5rem,black_5rem,black_calc(100%-6rem),transparent_calc(100%-0.5rem))]">
          {view.previous !== null ? (
            <StudioOptions
              key={view.id - 1}
              ref={leaving}
              tab={view.previous}
              bot={bot}
              onChange={setBot}
              leaving
            />
          ) : null}
          <StudioOptions
            key={view.id}
            ref={entering}
            tab={view.tab}
            bot={bot}
            onChange={setBot}
            onScrolled={setScrolled}
          />
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
          <StudioIsland bot={bot} value={view.tab} scrolled={scrolled} onChange={turnTo} />
        </div>
        {error ? (
          <p
            role="alert"
            className="absolute right-5 bottom-17 left-5 rounded-lg bg-surface p-2 text-sm text-bad"
          >
            {error}
          </p>
        ) : null}
        <div className="pointer-events-none absolute right-5 bottom-5 flex gap-2 *:pointer-events-auto">
          <Button
            type="button"
            className="bg-surface/85 shadow-glass backdrop-blur-xl"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            className="shadow-glass"
            disabled={busy}
            onClick={() => onDone(bot)}
          >
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
