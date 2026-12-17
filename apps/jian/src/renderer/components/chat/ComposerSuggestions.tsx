import { BookOpen, Command } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export type ComposerSuggestionAction =
  | { type: 'compact' }
  | { type: 'choose-models' }
  | { type: 'choose-efforts' }
  | { type: 'toggle-fast' }
  | { type: 'select-model'; modelKey: string }
  | { type: 'select-effort'; effort: string }
  | { type: 'select-skill' };

export type ComposerSuggestion = {
  id: string;
  title: string;
  description: string;
  kind: 'command' | 'skill' | 'model' | 'effort';
  action: ComposerSuggestionAction;
};

export function ComposerSuggestions({
  id,
  items,
  activeIndex,
  notice,
  onHighlight,
  onSelect,
}: {
  id: string;
  items: ComposerSuggestion[];
  activeIndex: number;
  notice?: string;
  onHighlight: (index: number) => void;
  onSelect: (item: ComposerSuggestion) => void;
}) {
  const visible = items.length > 0 || Boolean(notice);
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.div
          key="composer-suggestions"
          initial={{ opacity: 0, y: 6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 4, scale: 0.99 }}
          transition={{ duration: 0.13, ease: 'easeOut' }}
          className="absolute right-0 bottom-full left-0 z-40 mb-2 max-h-72 overflow-y-auto rounded-control border border-glass-edge bg-floating p-1 shadow-composer"
        >
          {items.length ? (
            <div id={id} role="listbox" aria-label="Composer commands and skills">
              {items.map((item, index) => {
                const Icon = item.kind === 'skill' ? BookOpen : Command;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={index === activeIndex}
                    title={`${item.title} — ${item.description}`}
                    className={`flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-control px-2 py-1 text-left transition-colors ${index === activeIndex ? 'bg-glass-hover' : 'hover:bg-glass-hover/70'}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (item.kind === 'skill') onSelect(item);
                      else onHighlight(index);
                    }}
                  >
                    <Icon size={14} className="shrink-0 text-muted" aria-hidden="true" />
                    <span className="shrink-0 text-xs text-ink">{item.title}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted">
                      {item.description}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {notice ? (
            <p
              id={items.length ? undefined : id}
              role="status"
              aria-live="polite"
              className="px-2.5 py-1.5 text-xs text-muted"
            >
              {notice}
            </p>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
