import { useEffect } from 'react';

const navigationKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** Focus restoration after a pointer gesture keeps its input mode until keyboard navigation. */
export function useKeyboardFocus() {
  useEffect(() => {
    const root = document.documentElement;
    const attribute = 'data-pointer-focus';
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };

    document.addEventListener('pointerdown', () => root.setAttribute(attribute, ''), options);
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        if (event.key === 'Tab') {
          root.removeAttribute(attribute);
          return;
        }
        if (!navigationKeys.has(event.key)) return;

        const target = event.target;
        if (
          target instanceof HTMLElement &&
          (target.isContentEditable || target.matches('input, textarea'))
        ) {
          return;
        }
        root.removeAttribute(attribute);
      },
      options,
    );

    return () => {
      listeners.abort();
      root.removeAttribute(attribute);
    };
  }, []);
}
