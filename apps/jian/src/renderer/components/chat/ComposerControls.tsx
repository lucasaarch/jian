import { Menu } from '@base-ui/react/menu';
import { Check, ChevronDown, Zap } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { MessageModelControls } from '../../hooks/chat/useAgentConversation';
import { effortLabels } from '../../lib/chat/effort';
import { ProviderMark } from '../providers/ProviderMark';
import { popupOption, popupSurface, popupTrigger } from '../ui/popup';
import { Select } from '../ui/Select';
import { ContextRing } from './ContextRing';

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
}: MessageModelControls) {
  const still = useReducedMotion();
  const fade = { duration: still ? 0 : 0.14, ease: 'easeOut' as const };
  return (
    <>
      <ContextRing used={contextTokens} limit={model?.contextWindow} />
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
                side="top"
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
                disabled={models.length === 0}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {reasoningEffort ? (
        <Menu.Root>
          <Menu.Trigger
            aria-label={`Effort: ${effortLabels[reasoningEffort]}`}
            className={`${popupTrigger} shrink-0`}
          >
            {effortLabels[reasoningEffort]}
            <ChevronDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="top" align="end" sideOffset={8} className="z-50">
              <Menu.Popup aria-label="Effort" className={`${popupSurface} w-36 p-1.5`}>
                <Menu.RadioGroup value={reasoningEffort} onValueChange={selectEffort}>
                  {efforts.map((value) => (
                    <Menu.RadioItem key={value} value={value} closeOnClick className={popupOption}>
                      <span className="min-w-0 flex-1">{effortLabels[value]}</span>
                      <Menu.RadioItemIndicator>
                        <Check size={14} aria-hidden="true" />
                      </Menu.RadioItemIndicator>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      ) : null}
      {model?.fast ? (
        <button
          type="button"
          aria-label="Fast"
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
