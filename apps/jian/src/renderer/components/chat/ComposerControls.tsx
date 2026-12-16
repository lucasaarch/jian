import { Popover } from '@base-ui/react/popover';
import { LockKeyholeOpen, ShieldCheck, Zap } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { ConversationProtection } from '../../api/conversation-control';
import type { MessageModelControls } from '../../hooks/chat/useAgentConversation';
import { effortLabels } from '../../lib/chat/effort';
import { ProviderMark } from '../providers/ProviderMark';
import { popupSurface, popupTrigger } from '../ui/popup';
import { Select } from '../ui/Select';
import { ComposerChoice } from './ComposerChoice';
import { ContextRing } from './ContextRing';
import './model-settings.css';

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
  contextLimit = model?.contextWindow,
  protection,
  protectionDisabled,
  onProtection,
  side = 'top',
  modelDisabled = false,
}: Omit<MessageModelControls, 'contextLimit'> & {
  contextLimit?: number;
  side?: 'top' | 'bottom';
  modelDisabled?: boolean;
  protection: ConversationProtection;
  protectionDisabled: boolean;
  onProtection: (mode: ConversationProtection) => void;
}) {
  const still = useReducedMotion();
  const fade = { duration: still ? 0 : 0.14, ease: 'easeOut' as const };
  const effortIndex = Math.max(
    0,
    reasoningEffort === undefined ? 0 : efforts.indexOf(reasoningEffort),
  );
  const effortProgress =
    efforts.length > 1 ? `${(effortIndex / (efforts.length - 1)) * 100}%` : '0%';
  const selectorDisabled = modelDisabled || models.length === 0 || findingModels;
  const modelLabel = model?.label ?? (findingModels ? 'Loading…' : 'Choose a model');
  const effortLabel = reasoningEffort ? effortLabels[reasoningEffort] : undefined;

  return (
    <>
      <ContextRing
        used={contextTokens?.used}
        limit={contextLimit}
        breakdown={contextTokens?.breakdown}
      />
      <ComposerChoice
        label="Protection"
        side={side}
        choices={protectionChoices}
        value={protection}
        disabled={protectionDisabled}
        onChange={onProtection}
      />
      <span role="status" className="sr-only">
        {findingModels ? 'Loading models' : ''}
      </span>
      <Popover.Root>
        <Popover.Trigger
          aria-busy={findingModels || undefined}
          disabled={selectorDisabled}
          className={`${popupTrigger} max-w-64`}
        >
          <span className="sr-only">Model settings:</span>
          {model ? <ProviderMark kind={model.provider} size={16} /> : null}
          <span className="min-w-0 truncate">{modelLabel}</span>
          {effortLabel ? <span className="shrink-0 text-muted">{effortLabel}</span> : null}
          {model?.fast && fast ? (
            <Zap size={14} aria-hidden="true" className="fill-current" />
          ) : null}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side={side} align="end" sideOffset={8} className="z-50">
            <Popover.Popup
              aria-label="Model, effort and speed"
              className={`${popupSurface} grid w-64 max-w-[calc(100vw-2rem)] gap-2 p-3`}
            >
              <div className="grid grid-cols-[1.75rem_minmax(0,1fr)_1.75rem] items-start gap-0.5">
                <div className="flex justify-start">
                  {model?.fast ? (
                    <button
                      type="button"
                      aria-label="Fast mode"
                      aria-pressed={fast}
                      disabled={modelDisabled}
                      title={fast ? 'Fast mode is on. This may cost more.' : 'Enable fast mode'}
                      onClick={() => setFast(!fast)}
                      className="grid size-6 place-items-center rounded-control text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent aria-pressed:text-ink"
                    >
                      <Zap
                        size={14}
                        aria-hidden="true"
                        className={fast ? 'fill-current' : 'fill-transparent'}
                      />
                    </button>
                  ) : null}
                </div>
                <div className="grid min-w-0 justify-items-center gap-1.5">
                  <p className="text-[13px] leading-4 font-medium" aria-live="polite">
                    {reasoningEffort ? effortLabels[reasoningEffort] : 'Standard'}
                  </p>
                  <AnimatePresence initial={findingModels}>
                    {findingModels ? (
                      <motion.div
                        key="model-loading"
                        aria-hidden="true"
                        className="flex h-7 w-32 max-w-full items-center gap-2"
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
                        className="min-w-0 max-w-full"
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
                          compact
                          disabled={modelDisabled || models.length === 0}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                <span aria-hidden="true" />
              </div>
              {reasoningEffort && efforts.length > 1 ? (
                <div className="grid">
                  <div className="relative flex h-8 items-center">
                    <input
                      type="range"
                      aria-label="Reasoning effort"
                      aria-valuetext={effortLabels[reasoningEffort]}
                      min={0}
                      max={efforts.length - 1}
                      step={1}
                      value={effortIndex}
                      disabled={modelDisabled}
                      onChange={(event) => {
                        const effort = efforts[Number(event.currentTarget.value)];
                        if (effort) selectEffort(effort);
                      }}
                      style={{ '--effort-progress': effortProgress } as React.CSSProperties}
                      className="model-effort-slider"
                    />
                    <span
                      className="pointer-events-none absolute inset-x-3 top-1/2 flex -translate-y-1/2 justify-between"
                      aria-hidden="true"
                    >
                      {efforts.map((effort, index) => (
                        <span
                          key={effort}
                          className={`size-1.5 rounded-full ${effortIndex === index ? 'bg-transparent' : 'bg-ink/25'}`}
                        />
                      ))}
                    </span>
                  </div>
                </div>
              ) : null}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}
