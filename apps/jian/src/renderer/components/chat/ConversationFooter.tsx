import type { GetAgentResponse } from '@jian/protocol';
import type { ReactNode } from 'react';
import type { useAgentConversation } from '../../hooks/chat/useAgentConversation';
import { useShell } from '../shell/shellContext';
import { Composer } from './Composer';
import { ComposerControls } from './ComposerControls';
import { ConversationStatus } from './ConversationStatus';

type ComposerState = Pick<
  ReturnType<typeof useAgentConversation>,
  | 'status'
  | 'error'
  | 'working'
  | 'draft'
  | 'sources'
  | 'canSend'
  | 'canStop'
  | 'setDraft'
  | 'cancel'
  | 'controls'
  | 'retryModels'
  | 'files'
  | 'notice'
  | 'attach'
  | 'removeFile'
  | 'canSubmitControl'
  | 'control'
  | 'archived'
>;

export function ConversationFooter({
  gatewayId,
  agent,
  microphone,
  draftSources,
  audioError,
  audioBusy,
  liveInput,
  conversation,
  conversationId,
  composerFocus,
  onSend,
}: {
  gatewayId: string;
  agent: Pick<GetAgentResponse, 'id' | 'name'>;
  microphone: ReactNode;
  draftSources?: ReactNode;
  audioError: string;
  audioBusy: boolean;
  liveInput?: { canSend: boolean; notice?: string };
  conversation: ComposerState;
  conversationId: string | null;
  composerFocus: number;
  onSend: (text: string, command?: 'compact') => void;
}) {
  const { arriving } = useShell();
  const { error, retryModels, status } = conversation;
  const errorMessage = error ? (
    <p role="alert" className="min-w-0 truncate text-[13px] text-bad" title={error.message}>
      {error.message}
      {retryModels ? (
        <button type="button" className="ml-2 underline" onClick={retryModels}>
          Try again
        </button>
      ) : null}
    </p>
  ) : null;

  return (
    <section
      aria-label="Conversation composer"
      className={`relative shrink-0 ${arriving ? 'motion-safe:animate-[preview-in_140ms_ease-out_both]' : ''}`}
    >
      <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
        {audioError ? (
          <p role="alert" className="pb-2 pl-3 text-[13px] text-bad">
            {audioError}
          </p>
        ) : null}
        {errorMessage ? <div className="pb-2 pl-3">{errorMessage}</div> : null}
        {status && !errorMessage ? (
          <ConversationStatus status={status} className="h-7 mx-3" />
        ) : null}
        <Composer
          gatewayId={gatewayId}
          agentId={agent.id}
          commandControls={conversation.controls}
          canCompact={Boolean(conversationId) && !liveInput}
          workspaceFolders={
            conversation.sources?.kind === 'folders' ? conversation.sources.folders : undefined
          }
          agentName={agent.name}
          focusRequest={composerFocus}
          value={conversation.draft}
          canSend={
            liveInput?.canSend ??
            (conversation.working
              ? !audioBusy && conversation.canSubmitControl
              : conversation.canSend)
          }
          working={audioBusy || (!liveInput && conversation.working)}
          canStop={!liveInput && conversation.canStop}
          submitWhileWorking={!liveInput && !audioBusy && conversation.canSubmitControl}
          steering={!liveInput && conversation.working}
          onChange={conversation.setDraft}
          onSend={onSend}
          onStop={conversation.cancel}
          files={conversation.files}
          sources={draftSources}
          notice={liveInput ? liveInput.notice : conversation.notice}
          microphone={microphone}
          onAttach={conversation.attach}
          onRemoveFile={conversation.removeFile}
        >
          <ComposerControls
            {...conversation.controls}
            protection={conversation.control.protection}
            protectionDisabled={
              !conversation.control.canUpdate ||
              conversation.control.pending ||
              conversation.archived ||
              Boolean(liveInput)
            }
            onProtection={(mode) =>
              void conversation.control.update({ action: 'protection', mode })
            }
          />
        </Composer>
      </div>
    </section>
  );
}
