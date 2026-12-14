import type { GetAgentResponse } from '@jian/protocol';
import { FileIcon } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { Ref } from 'react';
import type { ConversationRow } from '../../lib/chat/turnRows';
import { AgentHero } from '../avatar/AgentHero';
import { Button } from '../ui/Button';
import { ConversationLiveActivity, ConversationWorkSummary } from './ConversationActivity';
import { ConversationCallRecap } from './ConversationCallRecap';
import { ConversationStatus } from './ConversationStatus';
import { GeneratedAudio } from './GeneratedAudio';
import { GeneratedImage } from './GeneratedImage';
import { Markdown } from './Markdown';

// Keep clearance for the call overlay without changing the scroll height when it appears.
const TOP_INSET = 'pt-[calc(var(--toolbar)+3.5rem)]';

export function ConversationBody({
  agent,
  gatewayId,
  inConversation,
  loading,
  messages,
  activityStatus,
  historyError,
  onRetry,
  setScroller,
  setContent,
}: {
  agent: Pick<GetAgentResponse, 'name' | 'avatar'>;
  gatewayId: string;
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
        className={`mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-5 ${TOP_INSET}`}
      >
        {messages.length === 0 && historyProblem ? (
          <div className="m-auto py-6">{historyProblem}</div>
        ) : null}
        <div role="log" aria-label="Conversation" className="grid grid-cols-1 gap-5">
          {messages.map((row) => {
            if (row.role === 'image')
              return <GeneratedImage key={row.id} row={row} gatewayId={gatewayId} />;
            if (row.role === 'audio')
              return <GeneratedAudio key={row.id} row={row} gatewayId={gatewayId} />;
            if (row.role === 'live-call') return <ConversationCallRecap key={row.id} {...row} />;
            if (row.role === 'activity' || row.role === 'duration') {
              return (
                <div key={row.id} className="min-w-0 not-last:-mb-3">
                  {row.role === 'activity' ? (
                    <ConversationLiveActivity
                      calls={row.calls}
                      live={row.live}
                      status={row.status}
                    />
                  ) : (
                    <ConversationWorkSummary calls={row.calls} seconds={row.seconds} />
                  )}
                </div>
              );
            }
            const { id, role, text, files, writing, streaming, liveDelegated } = row;
            return (
              <div
                key={id}
                className={`min-w-0 text-[15px] leading-relaxed wrap-anywhere ${role === 'user' ? 'max-w-[85%] justify-self-end rounded-3xl bg-glass-press px-4 py-2 whitespace-pre-wrap' : ''}`}
              >
                {files?.length ? (
                  <ul aria-label="Attachments" className="mb-1 flex flex-wrap gap-2">
                    {files.map((file, index) => (
                      <li
                        // biome-ignore lint/suspicious/noArrayIndexKey: Saved attachments keep their original order and can share a filename.
                        key={`${index}:${file}`}
                        className="flex min-w-0 items-center gap-2 rounded-lg bg-glass px-2 py-1 text-xs"
                      >
                        <FileIcon size={13} className="shrink-0" aria-hidden="true" />
                        <span className="truncate">{file}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {text ? (
                  role === 'assistant' ? (
                    <Markdown text={text} streaming={streaming} writing={writing} />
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
        <ConversationStatus status={activityStatus} className={activityStatus ? 'mt-4' : ''} />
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
        className={`mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end gap-6 px-5 pb-8 motion-safe:animate-pulse ${TOP_INSET}`}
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
