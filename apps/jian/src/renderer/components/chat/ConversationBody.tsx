import type { GetAgentResponse } from '@jian/protocol';
import { FileIcon } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { Ref } from 'react';
import { gatewayBaseUrl } from '../../api/client';
import { OpenDiffContext, openConversationDiff } from '../../lib/chat/diff-focus';
import type { ConversationRow } from '../../lib/chat/turnRows';
import { AgentHero } from '../avatar/AgentHero';
import { Button } from '../ui/Button';
import { GeneratedAudio, ReceivedAudio } from './AudioMessage';
import { ConversationTurnActivity } from './ConversationActivity';
import { ConversationCallRecap } from './ConversationCallRecap';
import { ConversationStatus } from './ConversationStatus';
import { GeneratedImage } from './GeneratedImage';
import { Markdown } from './Markdown';
import { ReceivedFileAttachment } from './ReceivedFileAttachment';

// The scroller already clears the toolbar. Leave room for the call overlay without shifting messages.
const TOP_INSET = 'pt-14';

export function ConversationBody({
  agent,
  conversationId,
  gatewayId,
  onOpenLink,
  inConversation,
  loading,
  messages,
  activityStatus,
  historyError,
  onRetry,
  setScroller,
  setContent,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'> & { id?: string };
  conversationId?: string | null;
  gatewayId: string;
  onOpenLink?: (url: string) => Promise<void> | void;
  inConversation: boolean;
  loading: boolean;
  messages: ConversationRow[];
  activityStatus: string;
  historyError: Error | null;
  onRetry: () => void;
  setScroller: Ref<HTMLDivElement>;
  setContent: Ref<HTMLDivElement>;
}) {
  const still = useReducedMotion();
  const agentId = agent.id;
  const fileUrl = (id: string) =>
    agent.id && conversationId
      ? `${gatewayBaseUrl(gatewayId)}/v1/agents/${encodeURIComponent(agent.id)}/conversations/${encodeURIComponent(conversationId)}/files/${encodeURIComponent(id)}`
      : undefined;
  // Channel status and the transcript arrive independently. Only one place announces progress.
  const liveActivity = messages.findLast((row) => row.role === 'activity' && row.live);
  // The first call survives the handoff to history. Providers can reuse its ID in later turns.
  const activityOccurrences = new Map<string, number>();
  const historyProblem = historyError ? (
    <div role="alert" className="grid justify-items-center gap-3">
      <p className="text-sm text-bad">{historyError.message}</p>
      <Button type="button" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  ) : null;
  const body = loading ? (
    <ConversationSkeleton />
  ) : !inConversation ? (
    <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto overscroll-none px-5 py-6">
      <section
        aria-label="Agent introduction"
        className="grid w-full justify-items-center gap-4 text-center motion-safe:animate-[preview-in_220ms_ease-out_both]"
      >
        <AgentHero agent={agent} faceClassName="size-32 text-5xl font-semibold" />
        {historyProblem}
      </section>
    </div>
  ) : (
    <motion.div
      ref={setScroller}
      initial={still ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      className="under-toolbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none [overflow-anchor:none]"
    >
      <div
        ref={setContent}
        className={`mx-auto flex min-h-full w-full max-w-3xl flex-col px-5 ${TOP_INSET}`}
      >
        {messages.length === 0 && historyProblem ? (
          <div className="m-auto py-6">{historyProblem}</div>
        ) : null}
        <div role="log" aria-label="Conversation" className="grid grid-cols-1 gap-5">
          {messages.map((row, index) => {
            if (row.role === 'image')
              return <GeneratedImage key={row.id} row={row} gatewayId={gatewayId} />;
            if (row.role === 'audio')
              return <GeneratedAudio key={row.id} row={row} gatewayId={gatewayId} />;
            if (row.role === 'file') {
              const href = fileUrl(row.fileId);
              return (
                <a
                  key={row.id}
                  href={href}
                  download={row.filename}
                  className="flex max-w-full items-center gap-2 justify-self-start rounded-control border border-glass-edge px-3 py-2 text-sm hover:bg-glass-hover"
                >
                  <FileIcon size={16} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{row.filename}</span>
                </a>
              );
            }
            if (row.role === 'live-call') return <ConversationCallRecap key={row.id} {...row} />;
            if (row.role === 'activity' || row.role === 'duration') {
              const anchor = row.calls[0]?.id ?? row.id;
              const occurrence = activityOccurrences.get(anchor) ?? 0;
              activityOccurrences.set(anchor, occurrence + 1);
              return (
                <div key={`activity:${anchor}:${occurrence}`} className="min-w-0 not-last:-mb-3">
                  <OpenDiffContext.Provider
                    value={
                      agentId && conversationId
                        ? (patch) =>
                            openConversationDiff({ gatewayId, agentId, conversationId, patch })
                        : undefined
                    }
                  >
                    <ConversationTurnActivity
                      row={row}
                      fallbackStatus={row === liveActivity ? activityStatus : undefined}
                    />
                  </OpenDiffContext.Provider>
                </div>
              );
            }
            const { id, role, text, files, writing, streaming, liveDelegated } = row;
            const imageOnly =
              row.images?.length && !text && !files?.length && !row.audio?.length && !liveDelegated;
            return (
              <div
                key={id}
                className={`min-w-0 text-[15px] leading-relaxed wrap-anywhere ${role === 'user' ? 'max-w-[85%] justify-self-end whitespace-pre-wrap' : ''} ${role === 'user' && messages[index - 1]?.role === 'user' ? '-mt-3' : ''} ${role === 'user' && !imageOnly ? 'rounded-3xl bg-glass-press px-4 py-2' : ''}`}
              >
                {row.audio?.map((audio, index) => (
                  <ReceivedAudio
                    key={'id' in audio ? audio.id : index}
                    audio={audio}
                    fileUrl={fileUrl}
                  />
                ))}
                {row.images?.map(({ src, name }, index) => (
                  <img
                    // biome-ignore lint/suspicious/noArrayIndexKey: Attachments retain their original order.
                    key={index}
                    src={src}
                    alt={name}
                    loading="lazy"
                    decoding="async"
                    className={`block h-auto w-auto max-h-80 max-w-full rounded-panel not-last:mb-2 ${imageOnly ? 'ml-auto' : ''}`}
                  />
                ))}
                {files?.length ? (
                  <ul aria-label="Attachments" className="mb-1 flex flex-wrap gap-2">
                    {files.map((file, index) => (
                      <ReceivedFileAttachment
                        // biome-ignore lint/suspicious/noArrayIndexKey: Saved attachments keep their original order and can share a filename.
                        key={`${index}:${file.attachmentId ?? file.filename}`}
                        file={file}
                        href={file.attachmentId ? fileUrl(file.attachmentId) : undefined}
                      />
                    ))}
                  </ul>
                ) : null}
                {text ? (
                  role === 'assistant' ? (
                    <Markdown
                      text={text}
                      streaming={streaming}
                      writing={writing}
                      onOpenLink={onOpenLink}
                    />
                  ) : (
                    <p>{text}</p>
                  )
                ) : null}
                {liveDelegated ? (
                  <p className="mt-1 text-xs text-muted">Sent to the chat model for analysis</p>
                ) : null}
              </div>
            );
          })}
        </div>
        {!liveActivity ? (
          <ConversationStatus
            status={activityStatus}
            working
            className={activityStatus ? 'mt-4' : ''}
          />
        ) : null}
        <div aria-hidden="true" className="h-(--composer-gap) shrink-0" />
      </div>
    </motion.div>
  );
  return (
    <>
      <div
        aria-hidden="true"
        className="chat-wallpaper pointer-events-none absolute inset-x-0 -top-(--toolbar) bottom-0 hidden"
      />
      {body}
    </>
  );
}

function ConversationSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading messages"
      aria-busy="true"
      className="under-toolbar min-h-0 flex-1 overflow-hidden"
    >
      <span className="sr-only">Loading messages…</span>
      <div
        className={`mx-auto flex min-h-full w-full max-w-3xl flex-col gap-6 px-5 pb-8 motion-safe:animate-pulse ${TOP_INSET}`}
        aria-hidden="true"
      >
        <div className="ml-auto h-12 w-2/3 max-w-md rounded-2xl bg-glass-press" />
        <div className="grid gap-3">
          <div className="h-3 w-4/5 rounded bg-glass-press" />
          <div className="h-3 w-full rounded bg-glass-press" />
          <div className="h-3 w-3/5 rounded bg-glass-press" />
        </div>
        <div className="ml-auto h-10 w-1/2 max-w-sm rounded-2xl bg-glass-press" />
      </div>
    </div>
  );
}
