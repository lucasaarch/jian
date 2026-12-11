import { gatewayBaseUrl } from '../../api/client';
import type { ConversationAudio } from '../../lib/chat/turnRows';

export function GeneratedAudio({ row, gatewayId }: { row: ConversationAudio; gatewayId: string }) {
  return (
    <figure className="grid w-full max-w-md gap-2 rounded-panel border border-glass-edge bg-floating p-3">
      <figcaption className="text-xs text-muted">AI-generated voice reply</figcaption>
      {/* biome-ignore lint/a11y/useMediaCaption: The spoken script is available as text below the audio. */}
      <audio
        controls
        preload="none"
        aria-label="Play voice reply"
        className="w-full"
        src={`${gatewayBaseUrl(gatewayId)}/v1/media/audio/${row.audioId}`}
      />
      {row.speechText ? (
        <details className="text-xs text-muted">
          <summary className="w-fit cursor-pointer">Transcript</summary>
          <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{row.speechText}</p>
        </details>
      ) : null}
    </figure>
  );
}
