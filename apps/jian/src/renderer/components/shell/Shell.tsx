import { PanelLeft } from 'lucide-react';
import { motion } from 'motion/react';
import { type ReactNode, useEffect, useState } from 'react';
import { mac } from '../../lib/window/platform';
import { INSPECTOR, RAIL, SIDEBAR } from '../../lib/window/shell-layout';
import { ToolbarButton } from '../ui/ToolbarButton';
import { ResizeHandle } from './ResizeHandle';
import { ShellColumn } from './ShellColumn';
import { ShellPanel } from './ShellPanel';
import { ShellContext } from './shellContext';
import {
  BUTTON,
  EDGE,
  GAP,
  INSPECTOR_EDGE,
  RAIL_STAGGER_S,
  toolbarGapStyle,
  useShellLayout,
} from './useShellLayout';

export { RAIL } from '../../lib/window/shell-layout';

/**
 * The app's frame holds a rail, a sidebar, the page and an inspector. Views supply the content
 * and toolbar controls through the shell's slots.
 */
export function Shell({
  entering = false,
  closing = false,
  contentVeil = true,
  contentGlass = false,
  sidebarAction,
  children,
}: {
  /** Animate the sidebar when the app opens around a newly created agent. */
  entering?: boolean;
  closing?: boolean;
  /** Some pages draw their own veil behind pinned content. */
  contentVeil?: boolean;
  /** Pages with controls soften the artwork under their content. */
  contentGlass?: boolean;
  /** An optional toolbar-sized action next to the sidebar toggle. */
  sidebarAction?: ReactNode;
  children: ReactNode;
}) {
  const {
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
    drawer,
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
    contentEnd,
    contentStart,
  } = useShellLayout(entering, closing, Boolean(sidebarAction));
  const [railReady, setRailReady] = useState(false);
  useEffect(() => {
    if (!animateEntry || !hasRail) return;
    // Commit a collapsed frame before Motion receives the opening width on a newly mounted shell.
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => setRailReady(true));
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [animateEntry, hasRail]);
  const visibleRailWidth = !animateEntry || railReady ? railWidth : 0;
  const { sidebar, inspector, compact } = value;
  const { declared: hasSidebar, shown: sidebarShown, toggle: toggleSidebar } = sidebar;
  const { shown: inspectorShown, veil: inspectorVeil } = inspector;
  const railTransition =
    railWidth === 0 && settling && !compact ? { ...transition, delay: RAIL_STAGGER_S } : transition;
  const sidebarTransition =
    railWidth > 0 && sidebarShown && settling && !compact
      ? { ...transition, delay: RAIL_STAGGER_S }
      : transition;

  return (
    <ShellContext.Provider value={value}>
      <div
        ref={root}
        className="relative flex h-full overflow-hidden bg-canvas in-[[data-workspace-wallpaper]]:bg-transparent"
      >
        {hasRail ? (
          <motion.nav
            aria-label="Places"
            aria-hidden={visibleRailWidth === 0}
            inert={visibleRailWidth === 0}
            className="wallpaper-glass flex h-full shrink-0 flex-col overflow-hidden bg-canvas"
            initial={false}
            animate={{ width: visibleRailWidth }}
            transition={railTransition}
          >
            {/* Under the traffic lights, and still where the window is dragged by. */}
            <div className="h-11 shrink-0 shell-drag-region" />
            {/* The divider starts under the title bar band, so the band reads as one strip. */}
            <div
              ref={setRail}
              className="flex flex-1 flex-col items-center gap-1 self-end border-r border-glass-edge px-2 pb-3"
              style={{ width: RAIL }}
            />
          </motion.nav>
        ) : null}

        <ShellPanel
          name="Sidebar"
          shown={sidebarShown}
          width={layout.sidebar}
          settling={settling}
          transition={sidebarTransition}
          animateEntry={animateEntry}
          drawerOffset={compact ? railWidth : undefined}
          handle={
            compact ? null : (
              <ResizeHandle
                label="Resize sidebar"
                edge="right"
                value={layout.sidebar}
                min={SIDEBAR.min}
                max={layout.sidebarMax}
                onResize={(sidebarWidth) => setLayout({ sidebarWidth })}
                onReset={() => setLayout({ sidebarWidth: null })}
              />
            )
          }
        >
          <ShellColumn
            name="sidebar"
            slots={sidebarSlots}
            insetStart={Math.max(EDGE, afterNavigation - railWidth)}
            insetEnd={EDGE + BUTTON + GAP + sidebarActionRoom}
            transition={sidebarTransition}
            veil={false}
          />
        </ShellPanel>

        {compact && drawer ? (
          <button
            type="button"
            aria-label="Close sidebar"
            className="absolute inset-y-0 right-0 z-10 bg-black/30 backdrop-blur-[2px]"
            style={{ left: railWidth }}
            onClick={closeDrawer}
          />
        ) : null}

        <section
          aria-label="Content"
          inert={covered || (compact && drawer)}
          className={`relative flex h-full min-w-0 flex-1 flex-col overflow-hidden transition-opacity duration-200 motion-reduce:transition-none ${contentGlass ? 'wallpaper-glass' : ''} ${closing ? 'opacity-0' : ''}`}
        >
          <ShellColumn
            name="content"
            slots={contentSlots}
            insetStart={contentStart}
            insetEnd={contentEnd}
            transition={railTransition}
            veil={contentVeil}
          >
            {children}
          </ShellColumn>
        </section>

        <ShellPanel
          name="Inspector"
          shown={inspectorShown}
          width={layout.inspector}
          settling={settling}
          transition={transition}
          blocked={compact && drawer}
          full={layout.full}
          handle={
            layout.full ? null : (
              <ResizeHandle
                label="Resize inspector"
                edge="left"
                value={layout.inspector}
                min={INSPECTOR.min}
                max={layout.inspectorMax}
                onResize={(inspectorWidth) => setLayout({ inspectorWidth })}
                onReset={() => setLayout({ inspectorWidth: null })}
              />
            )
          }
        >
          <ShellColumn
            name="inspector"
            slots={inspectorSlots}
            insetStart={layout.full ? contentStart : INSPECTOR_EDGE}
            insetEnd={INSPECTOR_EDGE}
            transition={transition}
            veil={inspectorVeil}
          />
        </ShellPanel>

        <div
          ref={setNavigation}
          className="absolute top-2 z-30 flex [app-region:no-drag]"
          style={{ ...toolbarGapStyle, left: lights }}
        />
        {hasSidebar ? (
          <motion.div
            className="absolute top-2 left-0 z-30 flex"
            style={toolbarGapStyle}
            initial={animateEntry ? { x: afterNavigation } : false}
            animate={{ x: sidebarControls }}
            transition={sidebarTransition}
          >
            {sidebarAction}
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
