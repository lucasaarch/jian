import { SidebarBar, useStageShowing, WindowControls } from '@jian/ui';
import { useEffect, useSyncExternalStore } from 'react';
import type { GatewaySummary } from '../../shared/bridge';
import { desktop } from '../desktop';
import { navigationFor } from '../gateways/navigation';

const drag = '[-webkit-app-region:drag]';

const idle = () => () => {};

/**
 * The app's own title bar, drawn over the window rather than above it. The Rail occupies the
 * left edge; the sidebar's own controls start after it. macOS traffic lights stay over the Rail
 * in a window and disappear in full screen. Windows and Linux draw their own buttons at right.
 */
export function TitleBar({
  gateway,
  fullScreen,
}: {
  gateway?: GatewaySummary;
  fullScreen: boolean;
}) {
  const mac = desktop().platform === 'darwin';
  const staged = useStageShowing();
  const memory = gateway ? navigationFor(gateway.id) : undefined;
  const canBack = useSyncExternalStore(
    memory?.subscribe ?? idle,
    () => memory?.canGoBack() ?? false,
  );
  const canForward = useSyncExternalStore(
    memory?.subscribe ?? idle,
    () => memory?.canGoForward() ?? false,
  );

  useEffect(() => {
    if (!memory) return;
    // The shortcuts each system's browsers use for the same.
    const keys = (event: KeyboardEvent) => {
      const back = mac
        ? event.metaKey && event.key === '['
        : event.altKey && event.key === 'ArrowLeft';
      const forward = mac
        ? event.metaKey && event.key === ']'
        : event.altKey && event.key === 'ArrowRight';
      if (!back && !forward) return;
      event.preventDefault();
      if (back) memory.back();
      else memory.forward();
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [memory, mac]);

  const shortcuts = mac
    ? { sidebar: '⌘B', search: '⌘K', back: '⌘[', forward: '⌘]' }
    : { sidebar: 'Ctrl+B', search: 'Ctrl+K', back: 'Alt+←', forward: 'Alt+→' };

  return (
    <>
      {/* Behind everything, so it is only a place to hold the window by: what is drawn over it
          and can be pressed is left out of the drag by the app's styles. */}
      <div aria-hidden="true" className={`${drag} absolute inset-x-0 top-0 h-(--title-bar)`} />
      {/* Nothing to put away, search or go back to while the onboarding is up: only the window's own. */}
      {!staged && (
        <header className="absolute top-0 left-0 z-30 flex h-(--title-bar) items-center select-none over-sidebar:left-(--rail-width)">
          <SidebarBar
            // With the Rail hidden, keep the sidebar toggle clear of macOS traffic lights.
            leading={
              mac ? (
                !fullScreen && <div className="w-20 shrink-0 over-sidebar:w-4" />
              ) : (
                <div className="w-3 shrink-0 over-sidebar:hidden" />
              )
            }
            desktopLayout
            shortcuts={shortcuts}
            {...(memory
              ? {
                  history: {
                    back: () => memory.back(),
                    forward: () => memory.forward(),
                    canBack,
                    canForward,
                  },
                }
              : {})}
          />
        </header>
      )}
      {!mac && (
        <WindowControls
          actions={desktop().windowControls}
          className="absolute top-0 right-0 z-30"
        />
      )}
    </>
  );
}
