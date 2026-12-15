import { type Transition, useReducedMotion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useShallow } from 'zustand/react/shallow';
import { mac } from '../../lib/window/platform';
import { RAIL, shareOut } from '../../lib/window/shell-layout';
import { useShellStore } from '../../stores/shellStore';
import { type ShellValue, useColumnSlots } from './shellContext';

const EASE = [0.23, 1, 0.32, 1] as const;
const SETTLE_S = 0.34;
export const RAIL_STAGGER_S = 0.18;
export const NAVIGATION_EXIT_S = SETTLE_S + RAIL_STAGGER_S;
const ARRIVAL_S = 0.8;
// macOS draws the traffic lights inside the web contents. The other hosts draw their own frame.
const TRAFFIC_LIGHTS = 82;
export const EDGE = 12;
export const INSPECTOR_EDGE = 8;
export const BUTTON = 28;
export const GAP = 8;
export const toolbarGapStyle = { columnGap: GAP };

export function useShellLayout(entering: boolean, closing: boolean, hasSidebarAction: boolean) {
  const still = useReducedMotion() ?? false;
  const {
    sidebarOpen,
    sidebarWidth,
    inspectorOpen,
    inspectorWidth,
    set: setLayout,
  } = useShellStore(
    useShallow(({ sidebarOpen, sidebarWidth, inspectorOpen, inspectorWidth, set }) => ({
      sidebarOpen,
      sidebarWidth,
      inspectorOpen,
      inspectorWidth,
      set,
    })),
  );
  const root = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState(() => window.innerWidth);
  const [declared, setDeclared] = useState({ sidebar: 0, inspector: 0, inspectorVeil: 0, rail: 0 });
  const [documentClose, setDocumentClose] = useState<(() => void) | undefined>();
  // The drawer belongs to the current compact layout, not the saved sidebar preference.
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
    const measure = () => setNavigationWidth(navigation.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(navigation);
    return () => observer.disconnect();
  }, [navigation]);

  const declare = useCallback(
    (column: 'sidebar' | 'inspector' | 'rail', veil = false, onClose?: () => void) => {
      const count = (by: number) =>
        setDeclared((current) => ({
          ...current,
          [column]: current[column] + by,
          ...(column === 'inspector' && veil ? { inspectorVeil: current.inspectorVeil + by } : {}),
        }));
      count(1);
      if (onClose) setDocumentClose(() => onClose);
      return () => {
        count(-1);
        if (onClose) setDocumentClose((current) => (current === onClose ? undefined : current));
      };
    },
    [],
  );

  const hasRail = declared.rail > 0;
  const railWidth = hasRail && sidebarOpen && !closing ? RAIL : 0;
  const hasSidebar = declared.sidebar > 0;
  const hasInspector = declared.inspector > 0;
  const inspectorVeil = declared.inspectorVeil > 0;
  const documentOpen = Boolean(documentClose);
  const inspectorShown = hasInspector && (inspectorOpen || documentOpen);
  const layout = shareOut(
    area - railWidth,
    { shown: hasSidebar && sidebarOpen && !closing, chosen: sidebarWidth },
    { shown: inspectorShown, chosen: inspectorWidth },
  );
  const { compact } = layout;
  const sidebarShown = hasSidebar && !closing && (compact ? drawer : sidebarOpen);
  const covered = inspectorShown && layout.full;

  const toggleSidebar = useCallback(() => {
    if (compact) setDrawer((open) => !open);
    else useShellStore.setState(({ sidebarOpen: open }) => ({ sidebarOpen: !open }));
  }, [compact]);
  const toggleInspector = useCallback(() => {
    if (documentClose) documentClose();
    else useShellStore.setState(({ inspectorOpen: open }) => ({ inspectorOpen: !open }));
  }, [documentClose]);
  const showDefaultInspector = useCallback(() => {
    useShellStore.getState().set({ inspectorOpen: true });
    documentClose?.();
  }, [documentClose]);
  const closeDrawer = useCallback(() => setDrawer(false), []);

  // Widths animate when columns open or close, and follow the pointer immediately when resized.
  const state = `${sidebarShown} ${inspectorShown} ${compact} ${railWidth}`;
  const animateEntry = entering && !still;
  const [settled, setSettled] = useState(() => (animateEntry ? '' : state));
  const settling = !still && (closing || settled !== state);
  const arriving = animateEntry && !closing && settled === '';
  const duration = arriving ? ARRIVAL_S : SETTLE_S;
  const settleDuration = duration + (hasRail && !compact ? RAIL_STAGGER_S : 0);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setSettled(state),
      still ? 0 : settleDuration * 1000 + 40,
    );
    return () => window.clearTimeout(timer);
  }, [settleDuration, state, still]);
  const transition: Transition = settling ? { duration, ease: EASE } : { duration: 0 };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (closing || event.defaultPrevented) return;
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
      closeDrawer();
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
        documentOpen,
        toggle: toggleInspector,
        showDefault: showDefaultInspector,
      },
      compact,
      arriving,
      closing,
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
      documentOpen,
      toggleInspector,
      showDefaultInspector,
      compact,
      arriving,
      closing,
    ],
  );

  // The controls move together between the sidebar's edge and the history buttons.
  const lights = mac && window.jian ? TRAFFIC_LIGHTS : EDGE;
  const afterNavigation = lights + (navigationWidth ? navigationWidth + GAP : 0);
  const sidebarActionRoom = hasSidebarAction ? BUTTON + GAP : 0;
  const startRoom = afterNavigation + (hasSidebar ? BUTTON + GAP + sidebarActionRoom : 0);
  const sidebarControls = sidebarShown
    ? railWidth + layout.sidebar - EDGE - BUTTON - sidebarActionRoom
    : afterNavigation;
  const contentStart = sidebarShown && !compact ? EDGE : Math.max(EDGE, startRoom - railWidth);

  return {
    root,
    layout,
    hasRail,
    railWidth,
    sidebarSlots,
    inspectorSlots,
    contentSlots,
    setRail,
    setNavigation,
    value,
    drawer: drawer && !closing,
    closeDrawer,
    covered,
    settling,
    transition,
    animateEntry,
    setLayout,
    lights,
    afterNavigation,
    sidebarControls,
    sidebarActionRoom,
    contentEnd: EDGE,
    contentStart,
  };
}
