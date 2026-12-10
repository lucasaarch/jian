import { type PointerEvent, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { TrackpadScrollPhase } from '../../../shared/desktop';
import type { HistoryActions } from './HistoryButtons';

export const THRESHOLD = 140;
const BUFFER_AGE_MS = 80;

type Direction = 'back' | 'forward';
type Point = { x: number; y: number };
type Source = 'wheel' | 'touch';

function horizontal(x: number, y: number) {
  return Math.abs(x) > Math.abs(y) * 1.25;
}

function midpoint(points: Map<number, Point>): Point | null {
  const [first, second] = points.values();
  return first && second ? { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 } : null;
}

export function useHistoryGestures({ canBack, canForward, back, forward }: HistoryActions) {
  const content = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState<{ direction: Direction; distance: number }>({
    direction: 'back',
    distance: 0,
  });
  const active = useRef<{ source: Source; distance: number } | null>(null);
  // IPC and DOM events can reach the renderer out of order at the start of a scroll.
  const pendingWheel = useRef({ delta: 0, at: 0 });
  const touches = useRef(new Map<number, Point>());
  const touchCenter = useRef<Point | null>(null);

  function applyDelta(source: Source, delta: number) {
    const gesture = active.current;
    if (gesture?.source !== source || delta === 0) return;
    const next = gesture.distance + delta;
    gesture.distance = (next > 0 && !canBack) || (next < 0 && !canForward) ? 0 : next;
    setPull({
      direction: gesture.distance >= 0 ? 'back' : 'forward',
      distance: Math.abs(gesture.distance),
    });
  }

  function finish(source: Source, released: boolean) {
    const gesture = active.current;
    if (gesture?.source !== source) return;
    active.current = null;
    pendingWheel.current = { delta: 0, at: 0 };
    setPull((current) => ({ ...current, distance: 0 }));

    if (!released) return;
    if (gesture.distance >= THRESHOLD && canBack) back();
    if (gesture.distance <= -THRESHOLD && canForward) forward();
  }

  const onPhase = useEffectEvent((phase: TrackpadScrollPhase) => {
    if (phase === 'begin') {
      if (active.current) return;
      const buffered = pendingWheel.current;
      pendingWheel.current = { delta: 0, at: 0 };
      active.current = { source: 'wheel', distance: 0 };
      if (performance.now() - buffered.at <= BUFFER_AGE_MS) applyDelta('wheel', buffered.delta);
    } else {
      finish('wheel', phase === 'end');
    }
  });

  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || !horizontal(event.deltaX, event.deltaY)) return;
    const delta = -event.deltaX * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
    if (active.current?.source === 'wheel') {
      event.preventDefault();
      applyDelta('wheel', delta);
    } else if (!active.current) {
      const at = performance.now();
      const recent = at - pendingWheel.current.at <= BUFFER_AGE_MS ? pendingWheel.current.delta : 0;
      pendingWheel.current = { delta: recent + delta, at };
    }
  });

  const cancel = useEffectEvent(() => {
    const source = active.current?.source;
    if (source) finish(source, false);
    touches.current.clear();
    touchCenter.current = null;
    pendingWheel.current = { delta: 0, at: 0 };
  });

  useEffect(() => {
    const node = content.current;
    const stop = window.jian?.onTrackpadScrollPhase((phase) => onPhase(phase));
    const wheel = (event: WheelEvent) => onWheel(event);
    const blur = () => cancel();
    node?.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('blur', blur);
    return () => {
      stop?.();
      node?.removeEventListener('wheel', wheel);
      window.removeEventListener('blur', blur);
    };
  }, []);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'touch') return;
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.current.size > 2) {
      finish('touch', false);
      touchCenter.current = null;
      return;
    }
    if (touches.current.size !== 2) return;

    finish('wheel', false);
    active.current = { source: 'touch', distance: 0 };
    touchCenter.current = midpoint(touches.current);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'touch' || !touches.current.has(event.pointerId)) return;
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (active.current?.source !== 'touch' || touches.current.size !== 2) return;
    const center = midpoint(touches.current);
    const previous = touchCenter.current;
    touchCenter.current = center;
    if (!previous || !center) return;
    const x = center.x - previous.x;
    if (horizontal(x, center.y - previous.y)) applyDelta('touch', x);
  }

  function releasePointer(event: PointerEvent<HTMLDivElement>, released: boolean) {
    if (event.pointerType !== 'touch' || !touches.current.delete(event.pointerId)) return;
    finish('touch', released);
    touchCenter.current = null;
    if (!released) touches.current.clear();
  }

  return {
    content,
    pull,
    onPointerDown,
    onPointerMove,
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => releasePointer(event, true),
    onPointerCancel: (event: PointerEvent<HTMLDivElement>) => releasePointer(event, false),
  };
}
