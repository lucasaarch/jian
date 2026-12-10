import { PanelLeft } from 'lucide-react';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { mac } from '../../lib/platform';
import { ToolbarButton } from '../ToolbarButton';
import { ResizeHandle } from './ResizeHandle';
import { ShellColumn } from './ShellColumn';
import { ShellContext } from './shellContext';
import { INSPECTOR, RAIL, SIDEBAR } from './shellLayout';
import { BUTTON, EDGE, GAP, INSPECTOR_EDGE, useShellLayout } from './useShellLayout';

export { RAIL } from './shellLayout';

/**
 * The app's frame holds a rail, a sidebar, the page and an inspector. Views supply the content
 * and toolbar controls through the shell's slots.
 */
export function Shell({
  entering = false,
  children,
}: {
  /** Animate the sidebar when the app opens around a newly created agent. */
  entering?: boolean;
  children: ReactNode;
}) {
  const {
    root,
    layout,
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
    atOnce,
    setLayout,
    lights,
    afterNavigation,
    sidebarButton,
    contentEnd,
    contentStart,
  } = useShellLayout(entering);
  const { sidebar, inspector, compact } = value;
  const { declared: hasSidebar, shown: sidebarShown, toggle: toggleSidebar } = sidebar;
  const { shown: inspectorShown, veil: inspectorVeil } = inspector;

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
            <div className="h-11 shrink-0 shell-drag-region" />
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
          initial={animateEntry ? { width: 0 } : false}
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
              onResize={(sidebarWidth) => setLayout({ sidebarWidth })}
              onReset={() => setLayout({ sidebarWidth: null })}
            />
          )}
        </motion.aside>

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
              insetEnd={INSPECTOR_EDGE}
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
              onResize={(inspectorWidth) => setLayout({ inspectorWidth })}
              onReset={() => setLayout({ inspectorWidth: null })}
            />
          )}
        </motion.aside>

        <div
          ref={setNavigation}
          className="absolute top-2 z-30 flex [app-region:no-drag]"
          style={{ left: lights }}
        />
        {hasSidebar ? (
          <motion.div
            className="absolute top-2 left-0 z-30"
            initial={animateEntry ? { x: afterNavigation } : false}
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
