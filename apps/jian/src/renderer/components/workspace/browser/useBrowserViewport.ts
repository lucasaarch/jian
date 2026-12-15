import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { BrowserBounds, InspectorBrowserBridge } from '../../../../shared/browser';

const coversSelector =
  '[data-native-page-cover], [role="menu"], [role="dialog"], [aria-modal="true"]';
const CAPTURE_TIMEOUT_MS = 180;
const PAGE_RETURN_MS = 80;

function coversPage(page: DOMRect) {
  for (const element of document.querySelectorAll(coversSelector)) {
    const box = element.getBoundingClientRect();
    if (
      box.width > 0 &&
      box.height > 0 &&
      page.left < box.right &&
      page.right > box.left &&
      page.top < box.bottom &&
      page.bottom > box.top
    ) {
      return true;
    }
  }
  return false;
}

export function useBrowserViewport(
  bridge: InspectorBrowserBridge,
  key: string,
  tabId: string | undefined,
  visible: boolean,
) {
  const viewport = useRef<HTMLDivElement>(null);
  const [snapshot, setSnapshot] = useState<{ key: string; tabId: string; image: string }>();

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !tabId || !visible) return;
    let covered = false;
    let revision = 0;
    let frame = 0;
    let handoff = 0;
    let captureDeadline: ReturnType<typeof setTimeout> | undefined;
    let revealTimer: ReturnType<typeof setTimeout> | undefined;
    let previous: BrowserBounds | null = null;

    function cancelCapture() {
      revision++;
      cancelAnimationFrame(handoff);
      clearTimeout(captureDeadline);
    }

    function cover() {
      if (covered || !tabId) return;
      covered = true;
      clearTimeout(revealTimer);
      if (!previous) return;
      const request = ++revision;
      const hide = () => {
        if (revision !== request) return;
        cancelCapture();
        bridge.layout(key, tabId, null);
        previous = null;
      };

      // Keep an overlay usable even when a stuck web page cannot deliver a frame.
      captureDeadline = setTimeout(hide, CAPTURE_TIMEOUT_MS);
      void bridge.snapshot(key, tabId).then(async (image) => {
        if (revision !== request) return;
        if (!image) return hide();
        const decoded = new Image();
        decoded.src = image;
        try {
          await decoded.decode();
        } catch {
          hide();
          return;
        }
        if (revision !== request) return;
        clearTimeout(captureDeadline);
        // Paint the decoded frame behind the live view before hiding that view.
        flushSync(() => setSnapshot({ key, tabId, image }));
        handoff = requestAnimationFrame(() => {
          handoff = requestAnimationFrame(hide);
        });
      }, hide);
    }

    function layout() {
      if (!element || !tabId) return;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height || element.closest('[inert]') || coversPage(rect)) {
        cover();
        return;
      }
      if (covered) {
        cancelCapture();
        covered = false;
        // Hold the picture underneath until the native compositor can present again.
        revealTimer = setTimeout(() => setSnapshot(undefined), PAGE_RETURN_MS);
      }
      const bounds = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
      if (
        bounds.x === previous?.x &&
        bounds.y === previous.y &&
        bounds.width === previous.width &&
        bounds.height === previous.height
      )
        return;
      previous = bounds;
      bridge.layout(key, tabId, bounds);
    }

    function measure() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(layout);
    }

    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const panel = element.closest('aside');
    if (panel) resize.observe(panel);
    const overlays = new MutationObserver(measure);
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['inert', 'hidden', 'data-open', 'data-closed'],
    });
    document.addEventListener('transitionend', measure);
    window.addEventListener('resize', measure);
    layout();

    return () => {
      cancelCapture();
      clearTimeout(revealTimer);
      cancelAnimationFrame(frame);
      resize.disconnect();
      overlays.disconnect();
      document.removeEventListener('transitionend', measure);
      window.removeEventListener('resize', measure);
      bridge.layout(key, tabId, null);
      setSnapshot(undefined);
    };
  }, [bridge, key, tabId, visible]);

  return {
    viewport,
    picture:
      visible && snapshot?.key === key && snapshot?.tabId === tabId ? snapshot?.image : undefined,
  };
}
