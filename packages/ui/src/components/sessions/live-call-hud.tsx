'use client';

import { Mic, MicOff, PhoneOff } from 'lucide-react';
import { type Ref, useEffect, useRef, useState } from 'react';
import { iconButton } from '../../kit/icon-button';

const barHeights = [5, 8, 12, 16, 13, 18, 11, 7, 5];
const statusLabels = {
  connecting: 'Connecting…',
  live: 'Call connected',
  working: 'Agent working…',
  ending: 'Ending call…',
};

function MicrophoneMeter({
  getLevel,
  muted,
  connecting,
  ready,
}: {
  getLevel: () => number;
  muted: boolean;
  connecting: boolean;
  ready: boolean;
}) {
  const wave = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const graph = wave.current;
    if (!graph) return;
    graph.style.setProperty('--live-level', '0.24');
    if (!ready || muted) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let envelope = 0;
    const timer = window.setInterval(() => {
      const next = Math.min(1, getLevel() * 13);
      envelope += (next - envelope) * (next > envelope ? 0.68 : 0.33);
      graph.style.setProperty(
        '--live-level',
        String(0.24 + (reduced.matches ? next : envelope) * 0.76),
      );
    }, 80);
    return () => clearInterval(timer);
  }, [getLevel, muted, ready]);

  return (
    <span
      ref={wave}
      role="img"
      aria-label={
        connecting
          ? 'Connecting audio'
          : !ready
            ? 'Audio inactive'
            : muted
              ? 'Microphone muted'
              : 'Microphone level'
      }
      className={`flex h-5 items-center gap-0.75 [--live-level:0.24] ${ready && !muted ? 'text-good' : 'text-muted'}`}
    >
      {barHeights.map((height, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: The meter bars have fixed positions.
          key={index}
          className={`w-0.5 origin-center rounded-full bg-current ${connecting ? 'motion-safe:animate-pulse motion-safe:[animation-duration:950ms]' : ''}`}
          style={{
            height,
            transform: connecting ? 'scaleY(0.55)' : 'scaleY(var(--live-level))',
            animationDelay: connecting ? `${index * 70}ms` : undefined,
          }}
        />
      ))}
    </span>
  );
}

function CallClock({ startedAt }: { startedAt?: number }) {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (startedAt === undefined) return;
    const tick = () => setSeconds(Math.floor((performance.now() - startedAt) / 1000));
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);

  return (
    <time
      className="w-[5ch] shrink-0 text-center text-xs text-muted tabular-nums"
      aria-hidden={startedAt === undefined || undefined}
    >
      <span className="sr-only">Call duration </span>
      {startedAt === undefined
        ? '–:––'
        : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}
    </time>
  );
}

export function LiveCallHud({
  status,
  startedAt,
  muted,
  getLevel,
  endButtonRef,
  onEnd,
  onToggleMute,
}: {
  status: keyof typeof statusLabels;
  startedAt?: number;
  muted: boolean;
  getLevel: () => number;
  endButtonRef?: Ref<HTMLButtonElement>;
  onEnd: () => void;
  onToggleMute: () => void;
}) {
  const ready = status === 'live' || status === 'working';
  const muteLabel = muted ? 'Unmute microphone' : 'Mute microphone';
  const MicrophoneIcon = muted ? MicOff : Mic;
  return (
    <section
      aria-label="Live call"
      className="pointer-events-auto relative w-max max-w-full rounded-xl border border-glass-edge bg-floating px-2.5 py-1.5 text-ink shadow-glass"
    >
      <span role="status" className="sr-only">
        {statusLabels[status]}
      </span>
      <div className="flex min-w-0 items-center gap-2">
        <div className="grid h-5 w-11 shrink-0 place-items-center" title={statusLabels[status]}>
          <MicrophoneMeter
            getLevel={getLevel}
            muted={muted}
            ready={ready}
            connecting={status === 'connecting'}
          />
        </div>
        <CallClock startedAt={startedAt} />
        <button
          type="button"
          className={iconButton}
          onClick={onToggleMute}
          disabled={!ready}
          aria-label={muteLabel}
          title={muteLabel}
        >
          <MicrophoneIcon size={15} aria-hidden="true" className={muted ? 'text-bad' : undefined} />
        </button>
        <button
          ref={endButtonRef}
          type="button"
          className={iconButton}
          onClick={onEnd}
          disabled={status === 'ending'}
          aria-label="End live call"
          title="End live call"
        >
          <PhoneOff size={15} className="text-bad" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
