import { Dices } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { type Ref, useLayoutEffect, useRef, useState } from 'react';
import { type Bot, hasIris, optionsOf, randomBot } from '../../lib/botAvatar';
import { Button } from '../Button';
import { Overlay } from '../Overlay';
import { prefersReducedMotion, swapPanes } from '../stepper/paneTransition';
import { BotAvatar } from './BotAvatar';
import { irises } from './colors';
import { StudioIsland, type StudioTab, studioTabs } from './StudioIsland';

interface BotStudioProps {
  open: boolean;
  bot: Bot;
  onOpenChange: (open: boolean) => void;
  onDone: (bot: Bot) => void;
}

export function BotStudio({ open, onOpenChange, ...workbench }: BotStudioProps) {
  return (
    <Overlay
      open={open}
      onOpenChange={onOpenChange}
      title="Customize your bot"
      // Cancel floats over the page already, and Escape closes it too.
      closeButton={false}
      animation="stepper"
    >
      <Workbench {...workbench} onCancel={() => onOpenChange(false)} />
    </Overlay>
  );
}

/** Over the bot itself, for the eyes that have a colour of their own. */
function EyeColors({ bot, onChange }: { bot: Bot; onChange: (bot: Bot) => void }) {
  const still = useReducedMotion() ?? false;

  return (
    <AnimatePresence initial={false}>
      {hasIris(bot.eyes) ? (
        <motion.fieldset
          initial={{ opacity: 0, scale: still ? 1 : 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: still ? 1 : 0.9 }}
          transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
          // Beside the bot where there is no room above it.
          className="absolute top-4 grid grid-cols-5 gap-2 rounded-2xl border border-glass-edge bg-surface/85 p-2.5 shadow-glass backdrop-blur-xl max-sm:top-auto max-sm:left-3 max-sm:grid-cols-2"
        >
          <legend className="sr-only">Eye color</legend>
          {optionsOf('iris').map(([iris, name]) => (
            <button
              key={iris}
              type="button"
              aria-label={`${name} eyes`}
              aria-pressed={bot.iris === iris}
              title={name}
              onClick={() => onChange({ ...bot, iris })}
              style={{ backgroundColor: irises[iris] }}
              className="size-5 rounded-full border border-muted/40 outline-offset-2 transition-transform hover:scale-115 focus-visible:outline-2 focus-visible:outline-accent aria-pressed:outline-2 aria-pressed:outline-ink"
            />
          ))}
        </motion.fieldset>
      ) : null}
    </AnimatePresence>
  );
}

interface View {
  tab: StudioTab;
  /** The tab on its way out, until it is gone. */
  previous: StudioTab | null;
  direction: number;
  id: number;
}

/** One tab's options. Each scrolls by itself, so the one leaving goes as it was. */
function Pane({
  ref,
  tab,
  bot,
  leaving = false,
  onChange,
  onScrolled,
}: {
  ref: Ref<HTMLFieldSetElement>;
  tab: StudioTab;
  bot: Bot;
  leaving?: boolean;
  onChange: (bot: Bot) => void;
  onScrolled?: (scrolled: boolean) => void;
}) {
  return (
    <fieldset
      ref={ref}
      data-pane
      inert={leaving}
      aria-hidden={leaving || undefined}
      onScroll={(event) => onScrolled?.(event.currentTarget.scrollTop > 12)}
      className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain border-0 px-5 pt-18 pb-24 scroll-pt-20 scroll-pb-24"
    >
      <legend className="sr-only">{studioTabs.find(({ value }) => value === tab)?.label}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
        {optionsOf(tab).map(([id, name]) => {
          const option = { ...bot, [tab]: id } as Bot;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={bot[tab] === id}
              onClick={() => onChange(option)}
              className="grid justify-items-center gap-2 rounded-2xl border border-transparent px-2 pt-8 pb-3 text-xs text-muted transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-pressed:border-glass-edge aria-pressed:bg-glass-press aria-pressed:text-ink"
            >
              <span className="size-18">
                <BotAvatar bot={option} />
              </span>
              {name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Mounted with the overlay, so each opening starts from the bot as it is. */
function Workbench({
  bot: initial,
  onDone,
  onCancel,
}: Pick<BotStudioProps, 'bot' | 'onDone'> & { onCancel: () => void }) {
  const [bot, setBot] = useState(initial);
  const [view, setView] = useState<View>({ tab: 'shape', previous: null, direction: 1, id: 0 });
  const [scrolled, setScrolled] = useState(false);
  const entering = useRef<HTMLFieldSetElement>(null);
  const leaving = useRef<HTMLFieldSetElement>(null);

  // The same change of panes as between the welcome's steps.
  useLayoutEffect(() => {
    if (view.id === 0) return;
    for (const pane of [entering.current, leaving.current]) {
      pane?.getAnimations().forEach((animation) => {
        animation.cancel();
      });
    }
    return swapPanes({
      entering: entering.current,
      leaving: leaving.current,
      direction: view.direction,
      slide: !prefersReducedMotion(),
      finish: () =>
        setView((state) => (state.id === view.id ? { ...state, previous: null } : state)),
    });
  }, [view.id, view.direction]);

  const turnTo = (tab: StudioTab) => {
    if (tab === view.tab) return;
    const at = (value: StudioTab) => studioTabs.findIndex((item) => item.value === value);
    setView({
      tab,
      previous: view.tab,
      direction: at(tab) > at(view.tab) ? 1 : -1,
      id: view.id + 1,
    });
    setScrolled(false);
  };

  return (
    <div className="flex min-w-0 flex-1 max-sm:flex-col">
      <div className="relative grid shrink-0 place-items-center overflow-hidden border-glass-edge bg-[radial-gradient(circle_at_50%_55%,var(--glass-press),transparent_70%)] p-6 max-sm:h-56 max-sm:border-b sm:w-[40%] sm:border-r sm:pt-18">
        <div className="aspect-square w-[min(62%,15rem)] max-sm:w-32">
          <BotAvatar bot={bot} live pettable />
        </div>
        <EyeColors bot={bot} onChange={setBot} />
        <Button
          type="button"
          size="sm"
          className="absolute bottom-6 max-sm:bottom-3"
          onClick={() => setBot(randomBot())}
        >
          <Dices size={15} aria-hidden="true" /> Surprise me
        </Button>
      </div>

      <div className="relative min-h-0 min-w-0 flex-1">
        {/* The panes run the whole height under what floats, and melt away at both ends. */}
        <div className="absolute inset-0 overflow-hidden [mask-image:linear-gradient(to_bottom,transparent_0.5rem,black_5rem,black_calc(100%-6rem),transparent_calc(100%-0.5rem))]">
          {view.previous !== null ? (
            <Pane
              key={view.id - 1}
              ref={leaving}
              tab={view.previous}
              bot={bot}
              onChange={setBot}
              leaving
            />
          ) : null}
          <Pane
            key={view.id}
            ref={entering}
            tab={view.tab}
            bot={bot}
            onChange={setBot}
            onScrolled={setScrolled}
          />
        </div>

        <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
          <StudioIsland bot={bot} value={view.tab} scrolled={scrolled} onChange={turnTo} />
        </div>
        <div className="pointer-events-none absolute right-5 bottom-5 flex gap-2 *:pointer-events-auto">
          <Button
            type="button"
            className="bg-surface/85 shadow-glass backdrop-blur-xl"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            className="shadow-glass"
            onClick={() => onDone(bot)}
          >
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
