'use client';

import { Menu } from '@base-ui/react/menu';
import {
  FileCode2,
  FolderTree,
  Globe,
  type LucideIcon,
  Maximize2,
  Minimize2,
  PanelRight,
  Plus,
  Shapes,
  SquareTerminal,
} from 'lucide-react';
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { HoverTip, iconButton, MenuEntry, menuPopup, ToolbarGroups } from '../../kit';
import { githubItemOf } from '../../lib/github-links';
import { usePhone } from '../../lib/phone';
import { type BrowserPageTab, type InspectorTab, useCrew } from '../../lib/stores/crew';
import { MIN_CHAT_WIDTH, useLayout } from '../../lib/stores/layout';
import { useInspectorAway } from '../../lib/stores/screen';
import { watchSize } from '../../lib/watch-size';
import { InspectorTabs } from './inspector-tabs';
import { TerminalSessionTabs } from './terminal/session-tabs';
import { inTerminal, openTerminalTab, terminalLabel } from './terminal/tabs';

/** The conversation's browser brought forward, or opened if it has none yet. */
export const showBrowser = () => {
  const crew = useCrew.getState();
  const tab = crew.tabs.find((candidate) => candidate.kind === 'browser');
  return tab?.kind === 'browser' ? crew.browser(tab.pageId) : crew.openBrowser?.();
};
/** Another page beside the ones open. */
export const openBrowserTab = () => useCrew.getState().openBrowser?.();
/** Whether this host has a browser to open, and whether this conversation has one open. */
export const useBrowserOffer = () => ({
  offered: useCrew((state) => Boolean(state.openBrowser)),
  open: useCrew((state) => state.tabs.some((tab) => tab.kind === 'browser')),
});
/** The chat's whole area, or back beside it. Closed, it opens already taking the area. */
export const toggleInspectorFull = () => {
  const crew = useCrew.getState();
  if (crew.opened) return crew.toggleFull();
  crew.reopen();
  if (!crew.full) crew.toggleFull();
};

/** An agent asked the panel to show something. Only the conversation it works in listens. */
export function focusInspector(
  sessionId: string,
  request:
    | { sessionId?: string; kind?: string; url?: string; runId?: string; artifactId?: string }
    | null
    | undefined,
) {
  if (!request || request.sessionId !== sessionId) return;
  const crew = useCrew.getState();
  if (request.kind === 'subagent' && request.runId) return crew.follow(request.runId);
  if (request.kind === 'browser') return showBrowser();
  if (request.kind === 'artifact') return crew.showArtifacts(request.artifactId);
  const item = request.url ? githubItemOf(request.url) : undefined;
  if (item) crew.open(item);
}

type Checkout = { projectId?: string; machineId?: string; worktrees: boolean; projects: boolean };
/** Only the gateway's own disk is browsed: a conversation on a machine has no Files yet. */
const hasFiles = (crew: Checkout) =>
  !crew.machineId && Boolean(crew.projectId || crew.worktrees || crew.projects);

const Portal = createContext<HTMLElement | null | undefined>(undefined);
const ToolbarLeading = createContext<HTMLElement | null>(null);
export const useInspectorToolbarLeading = () => useContext(ToolbarLeading);
export const openBrowserInspector = (pageId: string) => useCrew.getState().browser(pageId);
export const syncBrowserInspector = (pages: BrowserPageTab[]) =>
  useCrew.getState().syncBrowser(pages);
export const openInspector = () => useCrew.getState().reopen();
export const adoptInspector = (sessionId: string) => useCrew.getState().adopt(sessionId);
/** Whether the Inspector already holds this browser tab, from before or saved. */
export const inspectorHasBrowserPage = (pageId: string) =>
  useCrew.getState().tabs.some((tab) => tab.kind === 'browser' && tab.pageId === pageId);
/** Open or closed, as a key does it. Every host has a terminal to offer in it, if nothing else. */
export const toggleInspector = () => {
  const crew = useCrew.getState();
  if (crew.opened) crew.close();
  else crew.reopen();
};
export const conversationOfInspector = () => useCrew.getState().sessionId;
/** The browser tab the Inspector has in front, for a host to bring its page there. */
export const browserPageOfInspector = () => {
  const { tabs, following } = useCrew.getState();
  const tab = tabs.find((candidate) => candidate.key === following);
  return tab?.kind === 'browser' ? tab.pageId : undefined;
};
/** Tells when the Inspector moves to another conversation or another tab. */
export const onInspectorMoved = (listener: () => void) =>
  useCrew.subscribe((state, previous) => {
    if (state.sessionId !== previous.sessionId || state.following !== previous.following)
      listener();
  });
export const useInspectorShowing = () => useCrew((state) => state.opened);
export const useInspectorHosted = () => useContext(Portal) !== undefined;

/** Existing drawers keep their query/focus context when a desktop host provides the shared panel. */
export function InspectorContent({ children }: { children: ReactNode }) {
  const target = useContext(Portal);
  return target === undefined ? children : target ? createPortal(children, target) : null;
}

/** The web hosts this beside its conversation; a desktop host can provide it around the whole panel. */
export function InspectorLayout({ children }: { children: ReactNode }) {
  const hosted = useInspectorHosted();
  return hosted ? children : <InspectorHost>{children}</InspectorHost>;
}

const WIDTH_KEY = 'jian:inspector-size';
/** Keep the existing Inspector panels in source while rebuilding their surface in stages. */
const SHOW_LEGACY_INSPECTOR_TABS = false;
const MIN_WIDTH = 300;
const clamp = (width: number, available: number) =>
  Math.max(MIN_WIDTH, Math.min(width, Math.max(MIN_WIDTH, available)));
/** Half the room, up to a size a page reads well at; a browser needs more than a side note does. */
const defaultWidth = (available: number) => Math.min(800, Math.round(available / 2));
/** The owner's own size. Only their resize writes it: a narrow window must not forget it. */
const savedWidth = () => {
  try {
    return Number(localStorage.getItem(WIDTH_KEY)) || null;
  } catch {
    return null;
  }
};

/** What the Inspector can open by itself, for its empty page and its plus button alike. */
type InspectorAction = { label: string; description: string; icon: LucideIcon; run: () => void };

/** The Inspector with nothing in it: what it is for, and what can be opened in it. */
function InspectorEmpty({ actions }: { actions: InspectorAction[] }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-8 pb-16">
      <div className="grid w-full max-w-sm gap-6">
        <header className="grid gap-1.5 text-center">
          <h2 className="text-[17px] font-semibold tracking-tight text-ink">Inspector</h2>
          <p className="text-[13px] leading-relaxed text-muted text-balance">
            Keep something open beside this conversation. Pull requests and subagents you follow
            land here too.
          </p>
        </header>
        <ul className="grid gap-2">
          {actions.map(({ label, description, icon: Icon, run }) => (
            <li key={label}>
              <button
                type="button"
                onClick={run}
                className="glass flex w-full items-center gap-3 rounded-2xl p-3 text-left transition-colors hover:bg-glass-hover"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-glass-press text-ink">
                  <Icon size={17} aria-hidden="true" />
                </span>
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-[13px] font-medium text-ink">{label}</span>
                  <span className="truncate text-xs text-muted">{description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function InspectorHost({
  children,
  browser,
  browserLeading,
  openBrowser,
  closeBrowser,
  adoptBrowser,
  wholePanel = false,
}: {
  children: ReactNode;
  /** Wraps the sidebar too, not only the conversation, so full screen must leave it in place. */
  wholePanel?: boolean;
  browser?: ReactNode;
  /** Browser navigation belongs in the leading side of the shared Inspector toolbar. */
  browserLeading?: ReactNode;
  openBrowser?: () => void;
  adoptBrowser?: (sessionId: string) => void;
  /** Closes the page behind a browser tab. */
  closeBrowser?: (pageId: string) => void;
}) {
  // A screen in the conversation's place has none: it stays as it was, for the return.
  const away = useInspectorAway();
  const opened = useCrew((state) => state.opened) && !away;
  const following = useCrew((state) => state.following);
  const tabs = useCrew((state) => state.tabs);
  const agents = useCrew((state) => state.agents);
  const projectId = useCrew((state) => state.projectId);
  const worktrees = useCrew((state) => state.worktrees);
  const files = useCrew(hasFiles);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [toolbarLeading, setToolbarLeading] = useState<HTMLDivElement | null>(null);
  const [chosen, setChosen] = useState(savedWidth);
  const [area, setArea] = useState(0);
  const [navigation, setNavigation] = useState(0);
  const phone = usePhone();
  const fullChosen = useCrew((state) => state.full);
  const root = useRef<HTMLDivElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const id = useId();
  useEffect(() => {
    useCrew.setState({ openBrowser, adoptBrowser });
    return () => useCrew.setState({ openBrowser: undefined, adoptBrowser: undefined });
  }, [openBrowser, adoptBrowser]);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      setArea(element.getBoundingClientRect().width);
      // Full screen replaces the conversation, but leaves both navigation columns in place.
      const chatSidebar = element.querySelector('[data-chat-sidebar]');
      const workspaceRail = element.querySelector('[data-workspace-rail]');
      setNavigation(
        (chatSidebar?.getBoundingClientRect().width ?? 0) +
          (workspaceRail?.getBoundingClientRect().width ?? 0),
      );
    };
    measure();
    const unwatch = watchSize(measure, element);
    // The sidebar changes size without this element changing. Its new width is on the page only
    // after the store's change has been drawn.
    const stop = useLayout.subscribe(() => requestAnimationFrame(measure));
    return () => {
      unwatch();
      stop();
    };
  }, []);
  // What is left for the Inspector once the sidebar and the chat's minimum are taken.
  const room = area - navigation - MIN_CHAT_WIDTH;
  const width = clamp(chosen ?? defaultWidth(area - navigation), room);
  // Before the first measurement there is no known room; don't treat that as an impossibly small
  // window and flash the Inspector over the conversation while its contents load.
  const full = !phone && (fullChosen || (area > 0 && room < MIN_WIDTH));
  const resize = (next: number) => {
    const size = Math.round(clamp(next, room));
    setChosen(size);
    try {
      localStorage.setItem(WIDTH_KEY, String(size));
    } catch {}
  };
  const actions: InspectorAction[] = [
    ...(openBrowser
      ? [
          {
            label: 'Browser',
            description: 'Explore a website alongside your conversation',
            icon: Globe,
            run: openBrowser,
          },
        ]
      : []),
    ...(projectId || worktrees
      ? [
          {
            label: 'Changes',
            description: projectId
              ? 'Review uncommitted changes in this project'
              : 'Review the worktree’s work against its base, committed and uncommitted',
            icon: FileCode2,
            run: () => useCrew.getState().showChanges(),
          },
        ]
      : []),
    ...(files
      ? [
          {
            label: 'Files',
            description: 'Browse this project’s files',
            icon: FolderTree,
            run: () => useCrew.getState().showFiles(),
          },
        ]
      : []),
    {
      label: 'Artifacts',
      description: 'See what the agent made in this conversation',
      icon: Shapes,
      run: () => useCrew.getState().showArtifacts(),
    },
    {
      label: 'Terminal',
      description: 'Open a shell on the gateway’s machine',
      icon: SquareTerminal,
      run: () => void openTerminalTab(),
    },
  ];
  const shown = tabs.find((tab) => tab.key === following);
  const label = (tab: InspectorTab) =>
    tab.kind === 'browser'
      ? tab.title || tab.url || 'New tab'
      : tab.kind === 'github'
        ? `${tab.item.kind === 'pull' ? 'PR' : 'Issue'} #${tab.item.number}`
        : tab.kind === 'changes'
          ? 'Changes'
          : tab.kind === 'files'
            ? 'Files'
            : tab.kind === 'artifacts'
              ? 'Artifacts'
              : tab.kind === 'terminal'
                ? terminalLabel(tabs, tab)
                : tab.kind === 'process'
                  ? tab.title
                  : (agents.find((agent) => agent.runId === tab.runId)?.name ?? 'Subagent');
  const close = () => useCrew.getState().close();
  const closeTab = (tab: InspectorTab) => {
    if (tab.kind === 'browser') closeBrowser?.(tab.pageId);
    // A terminal's shell ends with its tab: see terminal/tabs.ts.
    useCrew.getState().remove(tab.key);
  };
  useEffect(() => {
    if (opened && !wasOpen.current) closer.current?.focus({ preventScroll: true });
    wasOpen.current = opened;
  }, [opened]);
  useEffect(() => {
    if (!opened) return;
    const keys = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        // A shell reads Escape itself: its editors and prompts are left with it.
        inTerminal(event.target) ||
        document.querySelector('[role=dialog], [aria-modal=true]')
      )
        return;
      useCrew.getState().close();
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [opened]);
  const finish = () => {
    drag.current = null;
  };
  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1">
      <Portal.Provider value={target}>
        <ToolbarLeading.Provider value={toolbarLeading}>
          <div
            data-inspector-beside={full && opened ? 'full' : undefined}
            // Keep both navigation columns visible when the Inspector takes the chat's place.
            style={full && opened && wholePanel ? { width: navigation } : undefined}
            className={`flex min-h-0 min-w-0 flex-col ${full && opened ? (wholePanel ? 'flex-none' : 'hidden') : 'flex-1'}`}
          >
            {children}
          </div>
          {opened && (
            <aside
              data-inspector-host
              data-full={full || undefined}
              aria-label="Inspector"
              // Taking the chat's place, the sidebar's own border already parts them.
              className="inspector-host relative flex min-h-0 shrink-0 flex-col border-l border-glass-edge bg-surface data-full:border-l-0"
              style={{ '--inspector-width': `${width}px` } as CSSProperties}
            >
              <hr
                aria-label="Resize inspector"
                aria-orientation="vertical"
                aria-valuenow={Math.round(width)}
                aria-valuemin={MIN_WIDTH}
                aria-valuemax={Math.max(MIN_WIDTH, room)}
                tabIndex={0}
                className="absolute inset-y-0 -left-2 z-40 m-0 h-full w-2 cursor-col-resize touch-none border-0 bg-transparent focus-visible:outline focus-visible:outline-1 focus-visible:outline-ink/20"
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    resize(width + (event.key === 'ArrowLeft' ? 32 : -32));
                  }
                }}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drag.current = { x: event.clientX, width };
                }}
                onPointerMove={(event) => {
                  if (drag.current) resize(drag.current.width + drag.current.x - event.clientX);
                }}
                onPointerUp={finish}
                onPointerCancel={finish}
                onLostPointerCapture={finish}
              />
              {SHOW_LEGACY_INSPECTOR_TABS ? (
                <>
                  {/* The close button sits at the Inspector's edge, the one its content keeps to. */}
                  <div
                    // Full screen with the sidebar put away reaches the title bar's own buttons.
                    className={`inspector-tabs relative z-40 flex h-10 shrink-0 items-center gap-1 pr-[calc(var(--window-controls,0px)+var(--inspector-inset))] ${full && wholePanel && !navigation ? 'pl-52' : 'pl-(--inspector-inset)'} [-webkit-app-region:no-drag]`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <InspectorTabs
                        tabs={tabs}
                        following={following}
                        id={id}
                        label={label}
                        onClose={closeTab}
                      />
                      {tabs.length > 0 && (
                        <Menu.Root>
                          <Menu.Trigger aria-label="Open in inspector" className={iconButton}>
                            <Plus size={15} />
                          </Menu.Trigger>
                          <Menu.Portal>
                            <Menu.Positioner
                              side="bottom"
                              align="start"
                              sideOffset={6}
                              className="z-50"
                            >
                              <Menu.Popup className={menuPopup}>
                                {actions.map(({ label: name, icon: Icon, run }) => (
                                  <MenuEntry key={name} icon={<Icon size={14} />} onClick={run}>
                                    {name}
                                  </MenuEntry>
                                ))}
                              </Menu.Popup>
                            </Menu.Positioner>
                          </Menu.Portal>
                        </Menu.Root>
                      )}
                    </div>
                    {!phone && (
                      <HoverTip
                        tip={full ? 'Exit full screen' : 'Full screen'}
                        side="bottom"
                        align="end"
                      >
                        <button
                          type="button"
                          aria-label={full ? 'Exit full screen' : 'Full screen'}
                          aria-pressed={full}
                          // Without room for the chat there is nothing to go back to.
                          disabled={room < MIN_WIDTH}
                          className={iconButton}
                          onClick={() => useCrew.getState().toggleFull()}
                        >
                          {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                        </button>
                      </HoverTip>
                    )}
                    {/* An opened tab hands this button the focus: no tip for that, only for a pointer. */}
                    <HoverTip tip="Close inspector" hoverOnly side="bottom" align="end">
                      <button
                        type="button"
                        aria-label="Close inspector"
                        ref={closer}
                        className={iconButton}
                        onClick={close}
                      >
                        <PanelRight size={15} />
                      </button>
                    </HoverTip>
                  </div>
                  <div
                    role="tabpanel"
                    id={`${id}-panel`}
                    aria-labelledby={`${id}-${tabs.findIndex((tab) => tab.key === following)}`}
                    className="flex min-h-0 flex-1 flex-col"
                  >
                    {shown?.kind === 'browser' ? (
                      browser
                    ) : shown ? (
                      <div ref={setTarget} className="flex min-h-0 flex-1 flex-col" />
                    ) : (
                      <InspectorEmpty actions={actions} />
                    )}
                  </div>
                </>
              ) : (
                <>
                  <ToolbarGroups
                    ariaLabel="Inspector toolbar"
                    leading={
                      <div ref={setToolbarLeading} className="flex items-center gap-1">
                        {shown?.kind === 'browser' ? (
                          browserLeading
                        ) : shown?.kind === 'terminal' ? (
                          <HoverTip tip="New terminal" side="bottom" align="center">
                            <button
                              type="button"
                              aria-label="New terminal"
                              className={iconButton}
                              onClick={() => void openTerminalTab()}
                            >
                              <Plus size={15} aria-hidden="true" />
                            </button>
                          </HoverTip>
                        ) : null}
                      </div>
                    }
                    trailing={
                      <>
                        {!phone && (
                          <HoverTip
                            tip={full ? 'Exit full screen' : 'Full screen'}
                            side="bottom"
                            align="end"
                          >
                            <button
                              type="button"
                              aria-label={full ? 'Exit full screen' : 'Full screen'}
                              aria-pressed={full}
                              disabled={room < MIN_WIDTH}
                              className={iconButton}
                              onClick={() => useCrew.getState().toggleFull()}
                            >
                              {full ? (
                                <Minimize2 size={14} aria-hidden="true" />
                              ) : (
                                <Maximize2 size={14} aria-hidden="true" />
                              )}
                            </button>
                          </HoverTip>
                        )}
                        <HoverTip tip="Close inspector" hoverOnly side="bottom" align="end">
                          <button
                            type="button"
                            aria-label="Close inspector"
                            ref={closer}
                            className={iconButton}
                            onClick={close}
                          >
                            <PanelRight size={15} aria-hidden="true" />
                          </button>
                        </HoverTip>
                      </>
                    }
                    className={`relative z-40 h-(--chrome-top) shrink-0 pr-[calc(var(--window-controls,0px)+var(--inspector-inset))] ${full && wholePanel && !navigation ? 'pl-52' : 'pl-(--inspector-inset)'} [-webkit-app-region:no-drag]`}
                  />
                  {shown?.kind === 'terminal' && (
                    <TerminalSessionTabs tabs={tabs} following={following} />
                  )}
                  <section
                    data-inspector-content
                    aria-label="Inspector content"
                    className="flex min-h-0 min-w-0 flex-1 flex-col"
                  >
                    {shown?.kind === 'browser' ? (
                      browser
                    ) : shown ? (
                      <div ref={setTarget} className="flex min-h-0 flex-1 flex-col" />
                    ) : null}
                  </section>
                </>
              )}
            </aside>
          )}
        </ToolbarLeading.Provider>
      </Portal.Provider>
    </div>
  );
}
