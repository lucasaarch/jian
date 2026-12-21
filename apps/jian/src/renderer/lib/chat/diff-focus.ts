import { createContext } from 'react';
import type { BrowserScope } from '../../../shared/browser';

export const OpenDiffContext = createContext<((patch: string) => void) | undefined>(undefined);

interface DiffFocus extends BrowserScope {
  patch: string;
}

export function openConversationDiff(detail: DiffFocus) {
  window.dispatchEvent(new CustomEvent('jian:diff-focus', { detail }));
}

export function onConversationDiff(listener: (detail: DiffFocus) => void) {
  const eventListener = (event: Event) => listener((event as CustomEvent<DiffFocus>).detail);
  window.addEventListener('jian:diff-focus', eventListener);
  return () => window.removeEventListener('jian:diff-focus', eventListener);
}
