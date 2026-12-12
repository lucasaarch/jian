import { VoicePill } from '@jian/ui/voice-pill';
import { Trash2 } from 'lucide-react';
import type { useVoiceNote } from '../../hooks/chat/useVoiceNote';
import { ComposerTool } from './ComposerTool';

export function VoiceNoteControl({
  note,
  disabled,
}: {
  note: ReturnType<typeof useVoiceNote>;
  disabled: boolean;
}) {
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1 overflow-clip [overflow-clip-margin:4px]">
      {note.busy ? (
        <ComposerTool icon={Trash2} label="Discard voice note" onClick={note.cancel} />
      ) : null}
      <VoicePill
        contained
        listening={note.recording}
        stream={note.stream}
        disabled={disabled || note.phase === 'finishing'}
        onStart={() => void note.start()}
        onStop={(reason) => {
          if (reason === 'cancel' || reason === 'escape') note.cancel();
          else void note.finish();
        }}
      />
    </div>
  );
}
