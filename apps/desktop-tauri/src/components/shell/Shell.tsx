import { PanelLeft, PanelRight } from 'lucide-react';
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
import { useShellStore } from '../../stores/shellStore';
import { WINDOW_CONTROLS_WIDTH } from '../TauriWindowControls';
import { ToolbarButton } from '../ToolbarButton';
import { ResizeHandle } from './ResizeHandle';
import { ShellColumn } from './ShellColumn';
import { ShellContext, type ShellValue, useColumnSlots } from './shellContext';
import { INSPECTOR, SIDEBAR, shareOut } from './shellLayout';

const settle = [0.23, 1, 0.32, 1] as const;
const SETTLE_S = 0.34;
/** Room for the traffic lights, which macOS draws over the window's top left. */
const TRAFFIC_LIGHTS = 76;
const EDGE = 12;
const BUTTON = 28;
const GAP = 8;

const mac = /Mac|iPhone|iPad/.test(navigator.platform);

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
  const [declared, setDeclared] = useState({ sidebar: 0, inspector: 0 });
  // Over the content, the sidebar is opened for a moment: that is not the person's layout.
  const [drawer, setDrawer] = useState(false);
  const sidebarSlots = useColumnSlots();
  const contentSlots = useColumnSlots();
  const inspectorSlots = useColumnSlots();

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setArea(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const declare = useCallback((column: 'sidebar' | 'inspector') => {
    const count = (by: number) =>
      setDeclared((current) => ({ ...current, [column]: current[column] + by }));
    count(1);
    return () => count(-1);
  }, []);

  const hasSidebar = declared.sidebar > 0;
  const hasInspector = declared.inspector > 0;
  const inspectorShown = hasInspector && store.inspectorOpen;
  const layout = shareOut(
    area,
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

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key.toLowerCase() === 'b' && (mac ? event.metaKey : event.ctrlKey) && !event.altKey) {
      const inspector = event.shiftKey;
      if (inspector ? !hasInspector : !hasSidebar) return;
      event.preventDefault();
      (inspector ? toggleInspector : toggleSidebar)();
    } else if (event.key === 'Escape' && !document.querySelector('[role=dialog], [role=menu]')) {
      if (compact && drawer) setDrawer(false);
      else if (inspectorShown) toggleInspector();
    }
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => onKey(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  const value = useMemo<ShellValue>(
    () => ({
      columns: { sidebar: sidebarSlots, content: contentSlots, inspector: inspectorSlots },
      declare,
      sidebar: { declared: hasSidebar, shown: sidebarShown, toggle: toggleSidebar },
      inspector: { declared: hasInspector, shown: inspectorShown, toggle: toggleInspector },
      compact,
    }),
    [
      sidebarSlots,
      contentSlots,
      inspectorSlots,
      declare,
      hasSidebar,
      sidebarShown,
      toggleSidebar,
      hasInspector,
      inspectorShown,
      toggleInspector,
      compact,
    ],
  );

  // The two buttons stay put as columns come and go under them; toolbars keep clear of them.
  const desktop = tauri !== null;
  const lights =
    desktop && (platform === 'macos' || platform === 'unknown') ? TRAFFIC_LIGHTS : EDGE;
  const controls =
    desktop && platform !== 'macos' && platform !== 'unknown' ? WINDOW_CONTROLS_WIDTH : EDGE;
  const startRoom = lights + (hasSidebar ? BUTTON + GAP : 0);
  const endRoom = controls + (hasInspector ? BUTTON + GAP : 0);
  const contentEnd = inspectorShown ? EDGE : endRoom;
  const contentStart = Math.max(EDGE, startRoom - sidebarTakes);

  return (
    <ShellContext.Provider value={value}>
      <div ref={root} className="relative flex h-full overflow-hidden">
        <motion.aside
          aria-label="Sidebar"
          inert={!sidebarShown}
          initial={entering && !still ? { width: 0 } : false}
          animate={{ width: sidebarShown ? layout.sidebar : 0 }}
          transition={transition}
          style={{ display: sidebarShown || settling ? undefined : 'none' }}
          className={`h-full shrink-0 overflow-hidden ${compact ? 'absolute inset-y-0 left-0 z-20 shadow-glass' : 'relative'}`}
        >
          {/* As wide as it will be all along: it is uncovered, and does not squeeze. */}
          <div
            className="absolute inset-y-0 right-0 flex flex-col border-r border-glass-edge bg-surface"
            style={{ width: layout.sidebar }}
          >
            <ShellColumn
              name="sidebar"
              slots={sidebarSlots}
              insetStart={startRoom}
              insetEnd={EDGE}
              transition={transition}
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
            className="absolute inset-0 z-10 bg-black/30 backdrop-blur-[2px]"
            onClick={() => setDrawer(false)}
          />
        ) : null}

        <section
          aria-label="Content"
          inert={covered || (compact && drawer)}
          className="flex h-full min-w-0 flex-1 flex-col overflow-hidden"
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
          style={{ display: inspectorShown || settling ? undefined : 'none' }}
          className="relative h-full shrink-0 overflow-hidden"
        >
          <div
            className={`absolute inset-y-0 left-0 flex flex-col bg-surface ${layout.full ? '' : 'border-l border-glass-edge'}`}
            style={{ width: layout.inspector }}
          >
            <ShellColumn
              name="inspector"
              slots={inspectorSlots}
              insetStart={layout.full ? contentStart : EDGE}
              insetEnd={endRoom}
              transition={transition}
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

        {hasSidebar ? (
          <div className="absolute top-2 z-30" style={{ left: lights }}>
            <ToolbarButton
              icon={PanelLeft}
              label={sidebarShown ? 'Hide sidebar' : 'Show sidebar'}
              shortcut={mac ? '⌘B' : 'Ctrl+B'}
              expanded={sidebarShown}
              onClick={toggleSidebar}
            />
          </div>
        ) : null}
        {hasInspector ? (
          <div className="absolute top-2 z-30" style={{ right: controls }}>
            <ToolbarButton
              icon={PanelRight}
              label={inspectorShown ? 'Hide inspector' : 'Show inspector'}
              shortcut={mac ? '⇧⌘B' : 'Ctrl+Shift+B'}
              expanded={inspectorShown}
              onClick={toggleInspector}
            />
          </div>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
