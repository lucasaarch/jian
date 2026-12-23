'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import {
  MAX_SIDEBAR_WIDTH,
  MIN_CHAT_WIDTH,
  MIN_SIDEBAR_WIDTH,
  useLayout,
} from '../lib/stores/layout';

/** The shared sidebar frame, with one persisted width and one resize edge for every sidebar view. */
export function SidebarShell({
  label,
  children,
  className,
  hidden = false,
  resizable = true,
  chatSidebar = false,
}: {
  label: string;
  children: ReactNode;
  className: string;
  hidden?: boolean;
  resizable?: boolean;
  chatSidebar?: boolean;
}) {
  return (
    <nav
      aria-label={label}
      data-chat-sidebar={chatSidebar ? '' : undefined}
      hidden={hidden}
      className={`relative flex w-(--sidebar-width) shrink-0 flex-col border-r border-line bg-sidebar ${className}`}
    >
      {children}
      {!hidden && resizable && <SidebarResizer />}
    </nav>
  );
}

function SidebarResizer() {
  const chosen = useLayout((state) => state.sidebarWidth);
  const setWidth = useLayout((state) => state.setSidebarWidth);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const edge = useRef<HTMLHRElement>(null);
  useEffect(() => {
    const root = document.documentElement;
    if (chosen === null) root.style.removeProperty('--sidebar-chosen');
    else root.style.setProperty('--sidebar-chosen', `${chosen}px`);
  }, [chosen]);
  const current = () => edge.current?.parentElement?.getBoundingClientRect().width ?? 256;
  const resize = (next: number) => {
    const inspector = document.querySelector<HTMLElement>('[data-inspector-host]:not([data-full])');
    const room = window.innerWidth - (inspector?.offsetWidth ?? 0) - MIN_CHAT_WIDTH;
    const limit = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, room));
    setWidth(Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(next, limit))));
  };
  const finish = () => {
    drag.current = null;
  };
  return (
    <hr
      ref={edge}
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={MIN_SIDEBAR_WIDTH}
      aria-valuemax={MAX_SIDEBAR_WIDTH}
      aria-valuenow={Math.round(chosen ?? 256)}
      tabIndex={0}
      className="absolute inset-y-0 -right-1 z-30 m-0 h-full w-2 cursor-col-resize touch-none border-0 bg-transparent focus-visible:outline focus-visible:outline-1 focus-visible:outline-ink/20"
      onDoubleClick={() => setWidth(null)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          resize(current() + (event.key === 'ArrowRight' ? 16 : -16));
        }
      }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: current() };
      }}
      onPointerMove={(event) => {
        if (drag.current) resize(drag.current.width + event.clientX - drag.current.x);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    />
  );
}
