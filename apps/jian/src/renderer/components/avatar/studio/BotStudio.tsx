import { Bot as BotIcon, ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { agentPhoto, encodePhoto, type PhotoCrop } from '../../../lib/agents/photo';
import { type Bot, encodeBot } from '../../../lib/bot/descriptor';
import { Button } from '../../ui/Button';
import { Overlay } from '../../ui/Overlay';
import { Segmented } from '../../ui/Segmented';
import { BotAvatar } from '../BotAvatar';
import { PhotoEditor, PhotoPreview } from './PhotoEditor';
import { StudioEyeColors } from './StudioEyeColors';
import { StudioIsland } from './StudioIsland';
import { StudioOptions } from './StudioOptions';
import { useStudioTabs } from './useStudioTabs';

interface BotStudioProps {
  open: boolean;
  bot: Bot;
  avatar?: string | null;
  onOpenChange: (open: boolean) => void;
  onDone: (avatar: string) => void;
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
      title="Customize avatar"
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
  avatar,
  onDone,
  onCancel,
  busy,
  error,
}: Pick<BotStudioProps, 'bot' | 'avatar' | 'onDone' | 'busy' | 'error'> & {
  onCancel: () => void;
}) {
  const [bot, setBot] = useState(initial);
  const saved = agentPhoto(avatar ?? null);
  const [mode, setMode] = useState<'bot' | 'photo'>(saved ? 'photo' : 'bot');
  const [crop, setCrop] = useState<PhotoCrop | null>(null);
  const [loading, setLoading] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const disabled = Boolean(busy || loading);
  const message = (mode === 'photo' && photoError) || error;
  function save() {
    if (mode === 'bot') return onDone(encodeBot(bot));
    try {
      const photo = crop ? encodePhoto(crop) : saved;
      if (photo) onDone(photo);
    } catch (failure) {
      setPhotoError(failure instanceof Error ? failure.message : 'Could not save this photo.');
    }
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 max-sm:flex-col">
      <div className="relative grid shrink-0 place-items-center overflow-hidden border-glass-edge bg-[radial-gradient(circle_at_50%_50%,var(--glass-press),transparent_70%)] p-6 max-sm:h-[min(13rem,30dvh)] max-sm:border-b max-sm:pt-2 max-sm:pb-12 sm:w-[40%] sm:border-r">
        <div className="aspect-square w-[min(62%,15rem)] max-sm:w-[min(8rem,20dvh)]">
          {mode === 'bot' ? (
            <BotAvatar bot={bot} live pettable />
          ) : (
            <PhotoPreview saved={saved} crop={crop} />
          )}
        </div>
        {mode === 'bot' ? <StudioEyeColors bot={bot} onChange={setBot} /> : null}
        <div className="absolute bottom-6 max-sm:bottom-3">
          <Segmented
            label="Avatar type"
            value={mode}
            onChange={(next) => {
              if (!disabled) setMode(next);
            }}
            options={[
              { value: 'bot', label: 'Bot', icon: <BotIcon size={15} aria-hidden="true" /> },
              { value: 'photo', label: 'Photo', icon: <ImageIcon size={15} aria-hidden="true" /> },
            ]}
          />
        </div>
      </div>
      {mode === 'photo' ? (
        <PhotoEditor
          saved={saved}
          crop={crop}
          onChange={setCrop}
          disabled={disabled}
          onLoading={setLoading}
          onError={setPhotoError}
        />
      ) : (
        <BotEditor bot={bot} setBot={setBot} />
      )}
      {message ? (
        <p
          role="alert"
          className="absolute right-5 bottom-17 left-5 rounded-panel bg-surface p-2 text-sm text-bad"
        >
          {message}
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
          disabled={disabled || (mode === 'photo' && !crop && !saved)}
          onClick={save}
        >
          Done
        </Button>
      </div>
    </div>
  );
}

function BotEditor({ bot, setBot }: { bot: Bot; setBot: (bot: Bot) => void }) {
  const { view, scrolled, setScrolled, entering, leaving, turnTo } = useStudioTabs();

  return (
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
    </div>
  );
}
