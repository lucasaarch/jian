'use client';

import { ScrollArea } from '@base-ui/react/scroll-area';
import { BookOpen, Brain, Check, Cpu, Minimize2, SquarePen, Zap } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { composerOption, composerPopup } from '../../kit/choice-popup';
import { EffortIcon } from '../../kit/effort-icon';
import { matchesQuery } from '../../lib/search';
import { efforts } from '../providers/catalog';
import { revealCaret } from './caret';
import { selectionFor } from './model-menu';
import type { useSessionModel } from './model-picker';

type Skill = { name: string; description: string };
export type ComposerCommands = Omit<ReturnType<typeof useSessionModel>, 'buttons'> & {
  skills: () => Promise<Skill[]>;
  newChat: () => void;
};
type Option = {
  key?: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  checked?: boolean;
  pick: () => void;
};

function highlight(text: string, library?: Skill[] | null) {
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of text.matchAll(/(?<!\S)\$[\w-]+|^\/compact(?= )/g)) {
    const [part] = match;
    if (part !== '/compact' && !library?.some((skill) => skill.name === part.slice(1))) continue;
    parts.push(
      text.slice(start, match.index),
      <span key={match.index} className="rounded-sm bg-accent/15">
        {part}
      </span>,
    );
    start = match.index + part.length;
  }
  parts.push(text.slice(start));
  return parts;
}

export function useComposerPalette(
  commands: ComposerCommands | undefined,
  editor: RefObject<HTMLTextAreaElement | null>,
  text: string,
  write: (next: string) => void,
  canCompact: boolean,
) {
  const id = useId();
  const reduce = useReducedMotion();
  const [dismissed, setDismissed] = useState(false);
  const [caret, setCaret] = useState(-1);
  const [index, setIndex] = useState(0);
  const [library, setLibrary] = useState<Skill[] | null>();
  const mirror = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const enabled = commands && !dismissed && caret >= 0;
  const token = enabled ? text.slice(0, caret).match(/(?:^|\s)\$([\w-]*)$/)?.[1] : undefined;
  const slash = enabled && caret === text.length ? text.match(/^\/([\w-]*)$/)?.[1] : undefined;
  const menu = enabled ? text.match(/^\/(model|effort) ([^\n]*)$/) : null;
  const load = token !== undefined ? commands?.skills : undefined;
  useEffect(() => {
    if (!load) return;
    let current = true;
    setLibrary(undefined);
    load().then(
      (items) => {
        if (current) setLibrary(items);
      },
      () => {
        if (current) setLibrary(null);
      },
    );
    return () => {
      current = false;
    };
  }, [load]);

  function replace(next: string, at = next.length) {
    const field = editor.current;
    if (!field || next.length > field.maxLength) return;
    write(next);
    setCaret(at);
    setIndex(0);
    requestAnimationFrame(() => {
      if (!field.isConnected || field.value !== next) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(at, at);
      revealCaret(field);
    });
  }
  const options: Option[] = [];
  let notice = '';
  const { current, value, entries, busy, select } = commands ?? {};
  if (menu && select && entries) {
    if (busy) notice = 'Saving model settings…';
    else if (menu[1] === 'model') {
      for (const entry of entries) {
        if (
          entry.gone ||
          !matchesQuery([entry.name, entry.provider, entry.modelId].join(' '), menu[2])
        )
          continue;
        options.push({
          key: JSON.stringify([entry.providerId, entry.modelId]),
          label: entry.name,
          detail: entry.provider,
          icon: entry.icon ?? <Cpu />,
          checked: entry === current,
          pick: () => {
            select(selectionFor(entry, value), 'model');
            replace('');
          },
        });
      }
    } else if (current && value) {
      for (const effort of efforts) {
        if (!current.efforts.includes(effort.value) || !matchesQuery(effort.label, menu[2]))
          continue;
        options.push({
          label: effort.label,
          detail: 'Reasoning effort',
          icon: <EffortIcon effort={effort.value} />,
          checked: value.reasoningEffort === effort.value,
          pick: () => {
            select({ ...value, reasoningEffort: effort.value }, 'effort');
            replace('');
          },
        });
      }
    }
    if (!notice && !options.length)
      notice = menu[1] === 'model' ? 'No matching models' : 'No matching effort levels';
  } else if (slash !== undefined && commands) {
    const { select, newChat } = commands;
    if (canCompact)
      options.push({
        label: '/compact',
        detail: 'Summarize earlier messages',
        icon: <Minimize2 />,
        pick: () => replace('/compact '),
      });
    if (!busy) {
      options.push({
        label: '/model',
        detail: current?.name ?? 'Choose a model',
        icon: <Cpu />,
        pick: () => replace('/model '),
      });
      if (current?.efforts.length && value)
        options.push({
          label: '/effort',
          detail: 'Change reasoning effort',
          icon: <Brain />,
          pick: () => replace('/effort '),
        });
      if (current?.fast && value)
        options.push({
          label: '/fast',
          detail: value.fast ? 'Turn off fast mode' : 'Turn on fast mode',
          icon: <Zap />,
          pick: () => {
            const { fast, ...base } = value;
            select(fast ? base : { ...base, fast: true }, 'effort');
            replace('');
          },
        });
    }
    options.push({
      label: '/new',
      detail: 'Start a new chat',
      icon: <SquarePen />,
      pick: () => {
        write('');
        setIndex(0);
        newChat();
      },
    });
  } else if (token !== undefined) {
    for (const skill of library ?? []) {
      if (!matchesQuery(`${skill.name} ${skill.description}`, token)) continue;
      options.push({
        label: `$${skill.name}`,
        detail: skill.description,
        icon: <BookOpen />,
        pick: () => {
          const prefix = `${text.slice(0, caret - token.length - 1)}$${skill.name} `;
          const suffix = text.slice(caret).replace(/^[\w-]* ?/, '');
          replace(prefix + suffix, prefix.length);
        },
      });
    }
    if (!options.length)
      notice =
        library === undefined
          ? 'Loading skills…'
          : library === null
            ? 'Could not load skills.'
            : 'No matching skills';
  }
  const rows = slash
    ? options.filter((item) => item.label.startsWith(`/${slash.toLowerCase()}`))
    : options;
  const active = Math.min(index, rows.length - 1);
  const open = !!(notice || rows.length);
  const activeId = active >= 0 ? `${id}-${active}` : undefined;
  useEffect(() => {
    if (activeId) selected.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !open ||
      event.nativeEvent.isComposing ||
      event.shiftKey ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey
    )
      return false;
    const key = event.key;
    if (key === 'Escape') {
      if (menu) replace('/');
      else setDismissed(true);
    } else if ((key === 'ArrowDown' || key === 'ArrowUp') && rows.length) {
      setIndex((active + (key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    } else if ((key === 'Tab' || key === 'Enter') && rows[active]) {
      if (key === 'Enter' && text === '/compact') return false;
      rows[active].pick();
    } else if (!(menu && key === 'Enter')) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  const position = (field: HTMLTextAreaElement) => {
    setCaret(field.selectionStart === field.selectionEnd ? field.selectionStart : -1);
  };
  return {
    keyDown,
    highlight: commands && (text.startsWith('/compact ') || text.includes('$')) && (
      <div aria-hidden="true" ref={mirror} className="composer-highlight">
        {highlight(text, library)}
      </div>
    ),
    menu: !!commands && /^\/(model|effort) /.test(text),
    position: (field: HTMLTextAreaElement) => {
      setDismissed(false);
      position(field);
      setIndex(0);
    },
    field: {
      onScroll: (event: React.UIEvent<HTMLTextAreaElement>) => {
        if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop;
      },
      'aria-autocomplete': 'list' as const,
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': activeId,
      onFocus: (event: React.FocusEvent<HTMLTextAreaElement>) => position(event.currentTarget),
      onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => position(event.currentTarget),
    },
    popup: open && (
      <motion.div
        key="palette"
        initial={reduce ? false : { opacity: 0, y: 6, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 4 }}
        transition={{ duration: reduce ? 0 : 0.13 }}
        className={`${composerPopup} relative z-10 mb-2 py-1.5`}
      >
        <ScrollArea.Root>
          <ScrollArea.Viewport
            className="max-h-[min(18rem,40dvh)] overscroll-contain"
            style={{ overflowX: 'hidden' }}
          >
            <ScrollArea.Content style={{ minWidth: 0 }}>
              <div
                id={id}
                role="listbox"
                aria-label={menu ? menu[1] : token !== undefined ? 'Skills' : 'Commands'}
                className="px-1.5"
              >
                {rows.map((row, i) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={row.key ?? row.label}
                    ref={i === active ? selected : null}
                    id={`${id}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className={
                      composerOption +
                      ' w-full min-h-10 aria-selected:bg-glass-hover [&_svg]:size-4 [&_svg]:shrink-0'
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={(event) => {
                      if (event.pointerType === 'mouse') setIndex(i);
                    }}
                    onClick={row.pick}
                  >
                    {row.icon}
                    <span className="shrink-0 max-w-[60%] truncate font-medium">{row.label}</span>
                    <span className="min-w-0 flex-1 truncate text-muted">{row.detail}</span>
                    {row.checked && <Check />}
                  </button>
                ))}
              </div>
            </ScrollArea.Content>
          </ScrollArea.Viewport>
          <ScrollArea.Scrollbar className="my-1.5 w-1.5">
            <ScrollArea.Thumb className="mx-px rounded-full bg-ink/25" />
          </ScrollArea.Scrollbar>
        </ScrollArea.Root>
        {notice && (
          <div role="status" className="px-4.5 py-2 text-muted">
            {notice}
          </div>
        )}
      </motion.div>
    ),
  };
}
