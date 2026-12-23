'use client';

import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { watchSize } from '../../lib/watch-size';

/**
 * The composer, or a channel's agent toolbar, floating over the end of the conversation.
 *
 * Only the input reserves space after the last message. Measure notices separately so they
 * stack above one another without changing the scroll position, even near the bottom.
 */
export function ConversationDock({ children }: { children: ReactNode }) {
  const dock = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = dock.current;
    const chat = element?.parentElement;
    if (!element || !chat) return;
    const tray = chat.querySelector<HTMLElement>('.history-tray');
    const above = element.querySelector<HTMLElement>('.composer-overlays, .agent-toolbar-context');
    const view = chat.querySelector<HTMLElement>('.message-history');
    const measure = () => {
      const atEnd = view ? view.scrollHeight - view.scrollTop - view.clientHeight < 80 : false;

      chat.style.setProperty('--dock-height', `${element.offsetHeight}px`);
      if (view && atEnd) view.scrollTop = view.scrollHeight;
    };
    const position = () => {
      chat.style.setProperty('--above-height', `${above?.offsetHeight ?? 0}px`);
      chat.style.setProperty('--tray-height', `${tray?.offsetHeight ?? 0}px`);
    };
    const unwatch = watchSize(measure, element);
    const unwatchNotices = watchSize(position, ...[above, tray].filter((node) => node !== null));
    position();

    measure();

    return () => {
      unwatch();
      unwatchNotices();
      chat.style.removeProperty('--above-height');
      chat.style.removeProperty('--dock-height');
      chat.style.removeProperty('--tray-height');
    };
  }, []);

  return (
    <div ref={dock} className="conversation-dock">
      {children}
    </div>
  );
}
