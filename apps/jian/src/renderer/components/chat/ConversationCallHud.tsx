import type { useLiveVoiceSession } from '../../hooks/chat/useLiveVoice';
import { LiveCallHud } from './LiveCallHud';

export function ConversationCallHud({ live }: { live: ReturnType<typeof useLiveVoiceSession> }) {
  if (!live.call) return null;
  return (
    <LiveCallHud
      status={live.call.status}
      startedAt={live.call.startedAt}
      muted={live.call.muted}
      getLevel={live.getLevel}
      endButtonRef={live.endButtonRef}
      onEnd={live.stop}
      onToggleMute={live.toggleMute}
    />
  );
}
