import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type RefObject, useEffect, useLayoutEffect, useState } from 'react';
import { hidePage, type Place, pageState, picturePage, showPage } from '../platform/desktop';

/** What is drawn over the page is drawn under it: it is of the system, and not of this document. */
const OVER = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]';
/** For as long as a column takes to settle, its place is looked at on every frame. */
const SETTLING_MS = 600;

const key = (page: string) => ['page', page] as const;

/** A conversation's page, as it goes on by itself, by the agent and by the person. */
export function usePage(page: string, open: boolean) {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: key(page),
    queryFn: () => pageState(page),
    enabled: open,
    refetchInterval: 400,
    retry: false,
  });
  return { state: data ?? null, refresh: () => client.invalidateQueries({ queryKey: key(page) }) };
}

/** Whether something is open over the app, as a menu or a dialog. */
function useOver(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const look = () => setOver(document.querySelector(OVER) !== null);
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, []);
  return over;
}

/**
 * Keeps the page over `element` while `shown`. Under a menu or a dialog a picture of it takes its
 * place, which is returned.
 */
export function usePageOver(
  element: RefObject<HTMLElement | null>,
  page: string,
  shown: boolean,
): string | null {
  const over = useOver();
  const [picture, setPicture] = useState<string | null>(null);

  useLayoutEffect(() => {
    const target = element.current;
    if (!shown || over || !target) return;
    let last = '';
    let frame = 0;
    let until = 0;
    const follow = () => {
      const { left, top, width, height } = target.getBoundingClientRect();
      const at: Place = { left, top, width, height };
      const now = Object.values(at).join();
      if (now !== last && width > 0 && height > 0) {
        last = now;
        void showPage(page, at).catch(() => undefined);
      }
      frame = performance.now() < until ? requestAnimationFrame(follow) : 0;
    };
    const settle = () => {
      until = performance.now() + SETTLING_MS;
      if (!frame) follow();
    };
    settle();
    // It stays under the page for the moment the page takes to be drawn again.
    const cleared = window.setTimeout(() => setPicture(null), 120);
    const observer = new ResizeObserver(settle);
    observer.observe(target);
    window.addEventListener('resize', settle);
    return () => {
      window.clearTimeout(cleared);
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', settle);
    };
  }, [element, page, shown, over]);

  useEffect(() => {
    if (!shown) {
      void hidePage().catch(() => undefined);
      setPicture(null);
      return;
    }
    if (!over) return;
    let current = true;
    void picturePage(page)
      .catch(() => null)
      .then((drawn) => {
        if (!current) return;
        setPicture(drawn);
        // Drawn first, or the column would be empty for a moment.
        requestAnimationFrame(() => {
          if (current) void hidePage().catch(() => undefined);
        });
      });
    return () => {
      current = false;
    };
  }, [page, shown, over]);

  useEffect(
    () => () => {
      void hidePage().catch(() => undefined);
    },
    [],
  );

  return picture;
}
