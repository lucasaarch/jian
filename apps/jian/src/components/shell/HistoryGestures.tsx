import { isTauri } from '@tauri-apps/api/core';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { onTrackpadScrollPhase } from '../../platform/desktop';

const THRESHOLD = 140;
const MAY_BEGIN = 1 << 5;
const BEGAN = 1 << 0;
const CHANGED = 1 << 2;
const ENDED = 1 << 3;
const CANCELLED = 1 << 4;
const STARTED = MAY_BEGIN | BEGAN | CHANGED;
const PULLED_DISTANCE = 112;
const BUFFER_AGE_MS = 80;

type Direction = 'back' | 'forward';
type Point = { x: number; y: number };

/** Trackpad and touch history gestures belong to the content column, never the sidebar or inspector. */
export function HistoryGestures({
  canBack,
  canForward,
  back,
  forward,
  children,
}: {
  canBack: boolean;
  canForward: boolean;
  back: () => void;
  forward: () => void;
  children: ReactNode;
}) {
  const [pull, setPull] = useState({ direction: 'back' as Direction, distance: 0 });
  const distance = useRef(0);
  const active = useRef(false);
  const pendingWheel = useRef({ delta: 0, at: 0 });
  const touches = useRef(new Map<number, Point>());
  const touchCenter = useRef<Point | null>(null);
  const latest = useRef({ canBack, canForward, back, forward });
  latest.current = { canBack, canForward, back, forward };
  const reduceMotion = useReducedMotion();

  const updatePull = () => {
    setPull({
      direction: distance.current >= 0 ? 'back' : 'forward',
      distance: Math.abs(distance.current),
    });
  };

  const finish = (released: boolean) => {
    if (!active.current) return;
    const traveled = Math.abs(distance.current);
    const wentBack = distance.current > 0;
    active.current = false;
    distance.current = 0;
    pendingWheel.current = { delta: 0, at: 0 };
    setPull((current) => ({ ...current, distance: 0 }));

    const current = latest.current;
    if (released && traveled >= THRESHOLD) {
      if (wentBack && current.canBack) current.back();
      if (!wentBack && current.canForward) current.forward();
    }
  };

  const begin = () => {
    if (active.current) return;
    const buffered = pendingWheel.current;
    distance.current = performance.now() - buffered.at <= BUFFER_AGE_MS ? buffered.delta : 0;
    pendingWheel.current = { delta: 0, at: 0 };
    active.current = true;
    updatePull();
  };

  const applyDelta = (delta: number) => {
    if (!active.current || delta === 0) return;
    const next = distance.current + delta;
    const current = latest.current;
    if ((next > 0 && !current.canBack) || (next < 0 && !current.canForward)) {
      if (Math.sign(next) !== Math.sign(distance.current)) distance.current = 0;
      updatePull();
      return;
    }
    distance.current = next;
    updatePull();
  };

  const onNativePhase = useRef<(phase: number) => void>(() => {});
  onNativePhase.current = (phase) => {
    if (phase & STARTED) begin();
    if (phase & CANCELLED) finish(false);
    else if (phase & ENDED) finish(true);
  };
  const finishCurrent = useRef(finish);
  finishCurrent.current = finish;

  useEffect(() => {
    const onPhaseEvent = (event: Event) => {
      onNativePhase.current((event as CustomEvent<number>).detail);
    };
    window.addEventListener('jian:trackpad-scroll-phase', onPhaseEvent);
    if (!isTauri()) {
      return () => {
        window.removeEventListener('jian:trackpad-scroll-phase', onPhaseEvent);
        finishCurrent.current(false);
      };
    }

    let stopped = false;
    let unlisten: (() => void) | undefined;
    void onTrackpadScrollPhase((phase) => onNativePhase.current(phase)).then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    });
    return () => {
      stopped = true;
      unlisten?.();
      window.removeEventListener('jian:trackpad-scroll-phase', onPhaseEvent);
      finishCurrent.current(false);
    };
  }, []);

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.25) return;
    const scale = event.deltaMode === 1 ? 16 : 1;
    const delta = -event.deltaX * scale;
    if (active.current) {
      event.preventDefault();
      applyDelta(delta);
    } else {
      pendingWheel.current = { delta, at: performance.now() };
    }
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.current.size === 2) {
      active.current = true;
      distance.current = 0;
      const points = [...touches.current.values()];
      touchCenter.current = {
        x: (points[0].x + points[1].x) / 2,
        y: (points[0].y + points[1].y) / 2,
      };
      updatePull();
    } else if (touches.current.size > 2) {
      finish(false);
      touchCenter.current = null;
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !touches.current.has(event.pointerId)) return;
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!active.current || touches.current.size !== 2) return;
    const points = [...touches.current.values()];
    const center = {
      x: (points[0].x + points[1].x) / 2,
      y: (points[0].y + points[1].y) / 2,
    };
    const previous = touchCenter.current;
    touchCenter.current = center;
    if (!previous) return;
    const deltaX = center.x - previous.x;
    const deltaY = center.y - previous.y;
    if (Math.abs(deltaX) > Math.abs(deltaY) * 1.25) applyDelta(deltaX);
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !touches.current.has(event.pointerId)) return;
    finish(true);
    touches.current.delete(event.pointerId);
    touchCenter.current = null;
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch' || !touches.current.has(event.pointerId)) return;
    finish(false);
    touches.current.clear();
    touchCenter.current = null;
  };

  const allowed = pull.direction === 'back' ? canBack : canForward;
  const progress = allowed ? Math.min(pull.distance / THRESHOLD, 1) : 0;
  const pulled = Math.min(pull.distance * 0.8, PULLED_DISTANCE);
  const Icon = pull.direction === 'back' ? ChevronLeft : ChevronRight;

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col touch-pan-y"
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {children}
      <motion.div
        aria-hidden="true"
        className={`pointer-events-none absolute top-1/2 z-40 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full border border-glass-edge bg-surface/95 text-ink shadow-glass ${pull.direction === 'back' ? 'left-0' : 'right-0'}`}
        initial={false}
        animate={{
          opacity: progress === 0 ? 0 : 0.25 + progress * 0.75,
          scale: progress === 0 ? 0.45 : 0.45 + progress * 0.55,
          x: pull.direction === 'back' ? -48 + pulled : 48 - pulled,
        }}
        transition={
          reduceMotion
            ? { duration: 0 }
            : { type: 'spring', stiffness: 420, damping: 34, mass: 0.65 }
        }
      >
        <Icon size={19} />
      </motion.div>
    </div>
  );
}
