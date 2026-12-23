'use client';

import { useEffect } from 'react';
import { create } from 'zustand';

const SAVED = 'jian-layout';

type Panels = {
  /** The chat list out of the way, leaving the conversation the whole area. */
  chatList: boolean;
  /** The sidebar's sections folded to their heading, by section id. */
  closedSections: string[];
  /** Whether each gateway or agent group in the workspace rail is expanded. */
  agentGroups: Record<string, boolean>;
  /** The owner's own sidebar width in pixels; the default until they resize it. */
  sidebarWidth: number | null;
};

/** What a conversation needs to read as one. The sidebar and the Inspector give way to it. */
export const MIN_CHAT_WIDTH = 400;
/** Its default: `--sidebar-width` in kit.css says the same, in rem. */
export const MIN_SIDEBAR_WIDTH = 256;
export const MAX_SIDEBAR_WIDTH = 420;

type Layout = Panels & {
  toggle: (panel: 'chatList') => void;
  toggleSection: (id: string) => void;
  setAgentGroupExpanded: (id: string, expanded: boolean) => void;
  setSidebarWidth: (width: number | null) => void;
  /** The sidebar came or went: nothing kept changes, but whoever measures it has to hear. */
  sidebarMoved: () => void;
  load: (saved: Panels) => void;
};

function save({ chatList, closedSections, agentGroups, sidebarWidth }: Panels) {
  try {
    window.localStorage.setItem(
      SAVED,
      JSON.stringify({ chatList, closedSections, agentGroups, sidebarWidth }),
    );
  } catch {
    // No storage: the choice holds for this visit.
  }
}

/**
 * Which panels this browser keeps collapsed, under `jian-layout`. A per-viewer convenience: it
 * renders expanded first and takes the saved choice once mounted, so the server and the first
 * client render agree, and storage that is off only means the choice lasts this visit.
 */
export const useLayout = create<Layout>()((set, get) => ({
  chatList: false,
  closedSections: [],
  agentGroups: {},
  sidebarWidth: null,
  setSidebarWidth: (sidebarWidth) => {
    set({ sidebarWidth });
    save(get());
  },
  sidebarMoved: () => set({}),
  toggle: (panel) => {
    set({ [panel]: !get()[panel] });
    save(get());
  },
  toggleSection: (id) => {
    const closed = get().closedSections;
    set({
      closedSections: closed.includes(id) ? closed.filter((item) => item !== id) : [...closed, id],
    });
    save(get());
  },
  setAgentGroupExpanded: (id, expanded) => {
    set({ agentGroups: { ...get().agentGroups, [id]: expanded } });
    save(get());
  },
  load: (saved) => set(saved),
}));

/** Takes the saved choice once mounted. */
export function useSavedLayout() {
  const load = useLayout((state) => state.load);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(SAVED) ?? '{}') as Partial<Panels>;
      load({
        chatList: saved.chatList === true,
        closedSections: Array.isArray(saved.closedSections)
          ? saved.closedSections.filter((id): id is string => typeof id === 'string')
          : [],
        agentGroups:
          saved.agentGroups && typeof saved.agentGroups === 'object'
            ? Object.fromEntries(
                Object.entries(saved.agentGroups).filter(
                  (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
                ),
              )
            : {},
        sidebarWidth: typeof saved.sidebarWidth === 'number' ? saved.sidebarWidth : null,
      });
    } catch {
      // Nothing saved, or nothing readable: stay expanded.
    }
  }, [load]);
}
