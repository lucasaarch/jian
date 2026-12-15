import { LockKeyholeOpen, ShieldCheck, Zap } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { ConversationProtection } from '../../api/conversation-control';
import type { MessageModelControls } from '../../hooks/chat/useAgentConversation';
import { effortLabels } from '../../lib/chat/effort';
import { ProviderMark } from '../providers/ProviderMark';
import { Select } from '../ui/Select';
import { ComposerChoice } from './ComposerChoice';
import { ContextRing } from './ContextRing';

export const protectionChoices = [
  { value: 'auto', label: 'Auto', icon: <ShieldCheck size={16} aria-hidden="true" /> },
  { value: 'full', label: 'Full Access', icon: <LockKeyholeOpen size={16} aria-hidden="true" /> },
] as const;

export function ComposerControls({
  models,
  model,
  findingModels,
  selectModel,
  efforts,
  reasoningEffort,
  selectEffort,
  fast,
  setFast,
  contextTokens,
  protection,
  protectionDisabled,
  onProtection,
  side = 'top',
  modelDisabled = false,
}: MessageModelControls & {
  side?: 'top' | 'bottom';
  modelDisabled?: boolean;
  protection: ConversationProtection;
  protectionDisabled: boolean;
  onProtection: (mode: ConversationProtection) => void;
}) {
  const still = useReducedMotion();
  const fade = { duration: still ? 0 : 0.14, ease: 'easeOut' as const };
  return (
    <>
      <ContextRing used={contextTokens} limit={model?.contextWindow} />
      <ComposerChoice
        label="Protection"
        side={side}
        choices={protectionChoices}
        value={protection}
        disabled={protectionDisabled}
        onChange={onProtection}
      />
      <div className="grid min-w-0">
        <AnimatePresence initial={findingModels}>
          {findingModels ? (
            <motion.div
              key="model-loading"
              role="status"
              aria-label="Loading models"
              className="pointer-events-none col-start-1 row-start-1 flex h-8 w-32 max-w-full items-center gap-2 px-2.5"
              initial={{ opacity: still ? 1 : 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
            >
              <span className="size-3.5 shrink-0 rounded-full bg-glass-press motion-safe:animate-pulse" />
              <span className="h-2.5 min-w-0 flex-1 rounded-full bg-glass-press motion-safe:animate-pulse" />
            </motion.div>
          ) : (
            <motion.div
              key="model-select"
              className="col-start-1 row-start-1 min-w-0"
              initial={{ opacity: still ? 1 : 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
            >
              <Select
                label="Model"
                searchLabel="Search models"
                side={side}
                placeholder="Choose a model"
                emptyText="No model matches."
                options={models.map(({ key, label, accountLabel, provider }) => ({
                  value: key,
                  label,
                  detail: accountLabel,
                  keywords: provider,
                  icon: <ProviderMark kind={provider} size={16} />,
                }))}
                value={model?.key ?? null}
                onChange={selectModel}
                disabled={modelDisabled || models.length === 0}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {reasoningEffort ? (
        <ComposerChoice
          label="Effort"
          side={side}
          disabled={modelDisabled}
          choices={efforts.map((value) => ({ value, label: effortLabels[value] }))}
          value={reasoningEffort}
          onChange={selectEffort}
        />
      ) : null}
      {model?.fast ? (
        <button
          type="button"
          aria-label="Fast"
          disabled={modelDisabled}
          aria-pressed={fast}
          title={fast ? 'Fast mode is on. This may cost more.' : 'Enable fast mode'}
          onClick={() => setFast(!fast)}
          className="grid size-8 shrink-0 place-items-center rounded-control text-muted outline-none transition-[background-color,color,scale] hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent active:scale-94 aria-pressed:bg-glass-press aria-pressed:text-ink motion-reduce:transition-none"
        >
          <Zap
            size={15}
            aria-hidden="true"
            className={fast ? 'fill-current' : 'fill-transparent'}
          />
        </button>
      ) : null}
    </>
  );
}
