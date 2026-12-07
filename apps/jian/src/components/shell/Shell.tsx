import { PanelLeft } from 'lucide-react';
import { motion, type Transition, useReducedMotion } from 'motion/react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTauri } from '../../hooks/useTauri';
import { mac } from '../../lib/platform';
import { useShellStore } from '../../stores/shellStore';
import { WINDOW_CONTROLS_WIDTH } from '../TauriWindowControls';
import { ToolbarButton } from '../ToolbarButton';
import { ResizeHandle } from './ResizeHandle';
import { ShellColumn } from './ShellColumn';
import { ShellContext, type ShellValue, useColumnSlots } from './shellContext';
import { INSPECTOR, SIDEBAR, shareOut } from './shellLayout';

const settle = [0.23, 1, 0.32, 1] as const;
const SETTLE_S = 0.34;
/** Where a toolbar may begin beside the traffic lights macOS draws, with air between them. */
const TRAFFIC_LIGHTS = 82;
const EDGE = 12;
/** The inspector's toolbar stands over a bar of its content, and begins and ends where that does. */
const INSPECTOR_EDGE = 8;
/** The rail of global places at the window's left edge. */
export const RAIL = 52;
const BUTTON = 28;
const GAP = 8;

/**
 * The app's frame: a sidebar, the content and an inspector, each with its own toolbar. It holds
 * only their places. What goes in them is declared by the views inside, with `Sidebar`,
 * `Inspector` and `ToolbarItem`, from wherever they are.
 */
export function Shell({
  entering = false,
  children,
}: {
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
  children: ReactNode;
}) {
  const { tauri, platform } = useTauri();
  const still = useReducedMotion() ?? false;
  const store = useShellStore();
  const root = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState(() => window.innerWidth);
  const [declared, setDeclared] = useState({ sidebar: 0, inspector: 0, inspectorVeil: 0, rail: 0 });
  // Over the content, the sidebar is opened for a moment: that is not the person's layout.
  const [drawer, setDrawer] = useState(false);
  const sidebarSlots = useColumnSlots();
  const contentSlots = useColumnSlots();
  const inspectorSlots = useColumnSlots();
  const [rail, setRail] = useState<HTMLElement | null>(null);
  const [navigation, setNavigation] = useState<HTMLElement | null>(null);
  const [navigationWidth, setNavigationWidth] = useState(0);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setArea(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!navigation) return;
    const observer = new ResizeObserver(() => setNavigationWidth(navigation.offsetWidth));
    observer.observe(navigation);
    return () => observer.disconnect();
  }, [navigation]);

  const declare = useCallback((column: 'sidebar' | 'inspector' | 'rail', veil = false) => {
    const count = (by: number) =>
      setDeclared((current) => ({
        ...current,
        [column]: current[column] + by,
        ...(column === 'inspector' && veil ? { inspectorVeil: current.inspectorVeil + by } : {}),
      }));
    count(1);
    return () => count(-1);
  }, []);

  const railWidth = declared.rail > 0 ? RAIL : 0;
  const hasSidebar = declared.sidebar > 0;
  const hasInspector = declared.inspector > 0;
  const inspectorVeil = declared.inspectorVeil > 0;
  const inspectorShown = hasInspector && store.inspectorOpen;
  const layout = shareOut(
    area - railWidth,
    { shown: hasSidebar && store.sidebarOpen, chosen: store.sidebarWidth },
    { shown: inspectorShown, chosen: store.inspectorWidth },
  );
  const { compact } = layout;
  const sidebarShown = hasSidebar && (compact ? drawer : store.sidebarOpen);
  const sidebarTakes = sidebarShown && !compact ? layout.sidebar : 0;
  const covered = inspectorShown && layout.full;

  const toggleSidebar = useCallback(() => {
    if (compact) setDrawer((open) => !open);
    else useShellStore.getState().set({ sidebarOpen: !useShellStore.getState().sidebarOpen });
  }, [compact]);
  const toggleInspector = useCallback(
    () => useShellStore.getState().set({ inspectorOpen: !useShellStore.getState().inspectorOpen }),
    [],
  );

  // Widths move only as something opens or closes. Following a drag or the window they would lag.
  const state = `${sidebarShown} ${inspectorShown} ${compact}`;
  const [settled, setSettled] = useState(() => (entering ? '' : state));
  const settling = settled !== state;
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(state), SETTLE_S * 1000 + 40);
    return () => window.clearTimeout(timer);
  }, [state]);
  const arriving = entering && settled === '';
  const transition: Transition =
    settling && !still ? { duration: arriving ? 0.8 : SETTLE_S, ease: settle } : { duration: 0 };

  // Following a drag, a column is as wide as what is in it in the same frame: by itself `motion` is
  // there a frame later, and the page of the browser would be put aside and back at each step.
  const atOnce = (shown: boolean, width: number) =>
    shown && !settling ? { minWidth: width, maxWidth: width } : undefined;

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key.toLowerCase() === 'b' && (mac ? event.metaKey : event.ctrlKey) && !event.altKey) {
      const inspector = event.shiftKey;
      if (inspector ? !hasInspector : !hasSidebar) return;
      event.preventDefault();
      (inspector ? toggleInspector : toggleSidebar)();
    } else if (
      event.key === 'Escape' &&
      compact &&
      drawer &&
      !document.querySelector('[role=dialog], [role=menu]')
    ) {
      setDrawer(false);
    }
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  const value = useMemo<ShellValue>(
    () => ({
      navigation,
      rail,
      columns: { sidebar: sidebarSlots, content: contentSlots, inspector: inspectorSlots },
      declare,
      sidebar: { declared: hasSidebar, shown: sidebarShown, toggle: toggleSidebar },
      inspector: {
        declared: hasInspector,
        shown: inspectorShown,
        veil: inspectorVeil,
        toggle: toggleInspector,
      },
      compact,
    }),
    [
      navigation,
      rail,
      sidebarSlots,
      contentSlots,
      inspectorSlots,
      declare,
      hasSidebar,
      sidebarShown,
      toggleSidebar,
      hasInspector,
      inspectorVeil,
      inspectorShown,
      toggleInspector,
      compact,
    ],
  );

  // The sidebar's button rides on its right edge, and waits after the navigation while it is away.
  // The navigation stays put. Toolbars keep clear of both.
  const desktop = tauri !== null;
  const lights =
    desktop && (platform === 'macos' || platform === 'unknown') ? TRAFFIC_LIGHTS : EDGE;
  const controls =
    desktop && platform !== 'macos' && platform !== 'unknown' ? WINDOW_CONTROLS_WIDTH : EDGE;
  // Measured from the window's left, where the traffic lights and the navigation are; the columns
  // begin at the rail's right edge, so their insets give the rail's width back.
  const afterNavigation = lights + navigationWidth;
  const startRoom = afterNavigation + (hasSidebar ? BUTTON + GAP : 0);
  const sidebarButton = sidebarShown ? railWidth + layout.sidebar - EDGE - BUTTON : afterNavigation;
  const contentEnd = inspectorShown ? EDGE : controls;
  const contentStart = sidebarTakes > 0 ? EDGE : Math.max(EDGE, startRoom - railWidth);

  return (
    <ShellContext.Provider value={value}>
      <div ref={root} className="relative flex h-full overflow-hidden">
        {railWidth > 0 ? (
          <nav
            aria-label="Places"
            className="flex h-full shrink-0 flex-col bg-surface"
            style={{ width: RAIL }}
          >
            {/* Under the traffic lights, and still where the window is dragged by. */}
            <div data-tauri-drag-region="" className="h-11 shrink-0" />
            {/* The divider starts under the title bar band, so the band reads as one strip. */}
            <div
              ref={setRail}
              className="flex flex-1 flex-col items-center gap-1 border-r border-glass-edge px-2 pb-3"
            />
          </nav>
        ) : null}

        <motion.aside
          aria-label="Sidebar"
          inert={!sidebarShown}
          initial={entering && !still ? { width: 0 } : false}
          animate={{ width: sidebarShown ? layout.sidebar : 0 }}
          transition={transition}
          style={{
            display: sidebarShown || settling ? undefined : 'none',
            left: compact ? railWidth : undefined,
            ...atOnce(sidebarShown, layout.sidebar),
          }}
          className={`h-full shrink-0 overflow-hidden ${compact ? 'absolute inset-y-0 z-20 shadow-glass' : 'relative'}`}
        >
          {/* As wide as it will be all along: it is uncovered, and does not squeeze. */}
          <div
            className="absolute inset-y-0 right-0 flex flex-col border-r border-glass-edge bg-surface"
            style={{ width: layout.sidebar }}
          >
            <ShellColumn
              name="sidebar"
              slots={sidebarSlots}
              insetStart={Math.max(EDGE, afterNavigation - railWidth)}
              insetEnd={EDGE + BUTTON + GAP}
              transition={transition}
              veil={false}
            />
          </div>
          {compact ? null : (
            <ResizeHandle
              label="Resize sidebar"
              edge="right"
              value={layout.sidebar}
              min={SIDEBAR.min}
              max={layout.sidebarMax}
              onResize={(sidebarWidth) => store.set({ sidebarWidth })}
              onReset={() => store.set({ sidebarWidth: null })}
            />
          )}
        </motion.aside>

        {compact && drawer ? (
          <button
            type="button"
            aria-label="Close sidebar"
            className="absolute inset-y-0 right-0 z-10 bg-black/30 backdrop-blur-[2px]"
            style={{ left: railWidth }}
            onClick={() => setDrawer(false)}
          />
        ) : null}

        <section
          aria-label="Content"
          inert={covered || (compact && drawer)}
          className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
        >
          <ShellColumn
            name="content"
            slots={contentSlots}
            insetStart={contentStart}
            insetEnd={contentEnd}
            transition={transition}
          >
            {children}
          </ShellColumn>
        </section>

        <motion.aside
          aria-label="Inspector"
          inert={!inspectorShown || (compact && drawer)}
          initial={false}
          animate={{ width: inspectorShown ? layout.inspector : 0 }}
          transition={transition}
          style={{
            display: inspectorShown || settling ? undefined : 'none',
            ...atOnce(inspectorShown, layout.inspector),
          }}
          className="relative h-full shrink-0 overflow-hidden"
        >
          <div
            className={`absolute inset-y-0 left-0 flex flex-col bg-surface ${layout.full ? '' : 'border-l border-glass-edge'}`}
            style={{ width: layout.inspector }}
          >
            <ShellColumn
              name="inspector"
              slots={inspectorSlots}
              insetStart={layout.full ? contentStart : INSPECTOR_EDGE}
              insetEnd={controls === EDGE ? INSPECTOR_EDGE : controls}
              transition={transition}
              veil={inspectorVeil}
            />
          </div>
          {layout.full ? null : (
            <ResizeHandle
              label="Resize inspector"
              edge="left"
              value={layout.inspector}
              min={INSPECTOR.min}
              max={layout.inspectorMax}
              onResize={(inspectorWidth) => store.set({ inspectorWidth })}
              onReset={() => store.set({ inspectorWidth: null })}
            />
          )}
        </motion.aside>

        <div ref={setNavigation} className="absolute top-2 z-30 flex" style={{ left: lights }} />
        {hasSidebar ? (
          <motion.div
            className="absolute top-2 left-0 z-30"
            initial={entering && !still ? { x: afterNavigation } : false}
            animate={{ x: sidebarButton }}
            transition={transition}
          >
            <ToolbarButton
              icon={PanelLeft}
              label={sidebarShown ? 'Hide sidebar' : 'Show sidebar'}
              shortcut={mac ? '⌘B' : 'Ctrl+B'}
              expanded={sidebarShown}
              onClick={toggleSidebar}
            />
          </motion.div>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
