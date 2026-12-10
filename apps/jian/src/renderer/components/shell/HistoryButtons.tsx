import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useEffectEvent } from 'react';
import { mac } from '../../lib/window/platform';
import { ToolbarButton } from '../ui/ToolbarButton';

export interface HistoryActions {
  back: () => void;
  forward: () => void;
  canBack: boolean;
  canForward: boolean;
}

/** Back and forward, with the keys each system's browsers use for them. */
export function HistoryButtons({
  navigation: { back, forward, canBack, canForward },
}: {
  navigation: HistoryActions;
}) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || (mac ? !event.metaKey : !event.altKey)) return;
    if (event.key === (mac ? '[' : 'ArrowLeft')) back();
    else if (event.key === (mac ? ']' : 'ArrowRight')) forward();
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  return (
    <>
      <ToolbarButton
        icon={ChevronLeft}
        label="Back"
        shortcut={mac ? '⌘[' : 'Alt+←'}
        disabled={!canBack}
        onClick={back}
      />
      <ToolbarButton
        icon={ChevronRight}
        label="Forward"
        shortcut={mac ? '⌘]' : 'Alt+→'}
        disabled={!canForward}
        onClick={forward}
      />
    </>
  );
}
