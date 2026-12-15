import { Palette } from 'lucide-react';
import { useState } from 'react';
import { botOf } from '../../lib/bot/descriptor';
import { Button } from '../ui/Button';
import { BotStudio } from './studio/BotStudio';

/** The way to the studio an agent's face is made in. A face is only changed in there, and kept on
 * purpose: one press beside it is never enough to lose it. */
export function FaceActions({
  agent,
  disabled = false,
  onChange,
}: {
  agent: { name: string; avatar: string | null };
  disabled?: boolean;
  onChange: (avatar: string) => void;
}) {
  const [studioOpen, setStudioOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-muted hover:text-ink"
        disabled={disabled}
        onClick={() => setStudioOpen(true)}
      >
        <Palette size={14} aria-hidden="true" /> Customize
      </Button>
      <BotStudio
        open={studioOpen}
        bot={botOf(agent)}
        avatar={agent.avatar}
        onOpenChange={setStudioOpen}
        onDone={(avatar) => {
          onChange(avatar);
          setStudioOpen(false);
        }}
      />
    </>
  );
}
