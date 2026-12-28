'use client';
import type { MemoryMap } from '@jian/contracts';
import { ListChecks, Minus, Plus, Scan } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { iconButton, StatusPill } from '../../kit';
import type { explore, MemoryHover } from './memory-camera';
import type { MemoryTheme } from './memory-colors';
import { MemoryPreview } from './memory-preview';
import type { Cloud } from './memory-topics';

export function MemoryCanvas({
  graph,
  at,
  focus,
  select,
  review,
  theme,
}: {
  review?: (() => void) | undefined;
  graph: MemoryMap;
  at?: string | undefined;
  focus: string;
  select: (key: string) => void;
  theme: MemoryTheme;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const [hover, preview] = useState<MemoryHover | null>(null);
  const scene = useRef<ReturnType<typeof explore> | undefined>(undefined);
  const current = useRef({ focus, select });
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    current.current = { focus, select };
  }, [focus, select]);
  useEffect(() => {
    scene.current?.focus(focus);
  }, [focus]);
  useEffect(() => {
    const el = canvas.current;
    const layer = overlay.current;
    const frame = viewport.current;
    preview(null);
    if (!el || !frame || !layer || !graph.nodes.length) return;
    setFailed(false);
    setReady(false);
    if (typeof Worker === 'undefined') {
      setFailed(true);
      return;
    }
    let disposed = false;
    let worker: Worker | undefined;
    async function start() {
      const module = import('./memory-camera');
      const layout = new Promise<Cloud>((resolve, reject) => {
        worker = new Worker(new URL('./memory-layout.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (event: MessageEvent<Cloud>) => resolve(event.data);
        worker.onerror = reject;
        worker.postMessage(graph);
      });
      const [{ explore }, cloud] = await Promise.all([module, layout]);
      if (disposed || !el || !frame || !layer) return;
      scene.current = explore(
        el,
        layer,
        frame,
        preview,
        cloud,
        graph,
        (key) => current.current.select(key),
        theme,
      );
      scene.current.focus(current.current.focus);
      setReady(true);
    }
    start()
      .catch(() => {
        if (!disposed) setFailed(true);
      })
      .finally(() => worker?.terminate());
    return () => {
      disposed = true;
      worker?.terminate();
      scene.current?.dispose();
      scene.current = undefined;
    };
  }, [graph, theme]);
  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        aria-label="3D memory map"
        className="absolute inset-0 size-full cursor-grab touch-none active:cursor-grabbing"
      />
      <canvas ref={overlay} inert className="pointer-events-none absolute inset-0 size-full" />
      <div
        ref={viewport}
        className="pointer-events-none absolute inset-0 right-(--map-right) bottom-(--map-bottom)"
      >
        {hover && <MemoryPreview hover={hover} at={at} theme={theme} />}
      </div>
      {!ready && !failed && (
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 text-sm text-muted">
          Mapping memories…
        </span>
      )}
      {failed && (
        <div className="absolute inset-x-4 top-1/4 mx-auto grid max-h-[50%] max-w-sm gap-2 overflow-auto">
          <p role="alert" className="text-sm text-muted">
            3D view unavailable. Select a memory to open it.
          </p>
          {graph.nodes.map((n) => (
            <button
              type="button"
              key={n.key}
              aria-label={`Open ${n.key}`}
              className="rounded-inset bg-glass-hover p-2 text-left text-sm hover:bg-glass-press"
              onClick={() => select(n.key)}
            >
              {n.title || n.key}
            </button>
          ))}
        </div>
      )}
      <MapControls pending={graph.pending} review={review}>
        {ready && (
          <div className="glass-pill flex gap-1 p-1.5 @max-2xl:flex-col">
            {[
              { label: 'Zoom out', icon: Minus, press: () => scene.current?.zoom(1.35) },
              { label: 'Zoom in', icon: Plus, press: () => scene.current?.zoom(1 / 1.35) },
              { label: 'Fit graph', icon: Scan, press: () => scene.current?.fit() },
            ].map(({ label, icon: Icon, press }) => (
              <button
                key={label}
                type="button"
                aria-label={label}
                title={label}
                className={iconButton}
                onClick={press}
              >
                <Icon size={15} />
              </button>
            ))}
          </div>
        )}
      </MapControls>
    </>
  );
}

export function MapControls({
  pending,
  review,
  children,
}: {
  pending: number;
  review?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 right-(--map-right) bottom-(--map-bottom) @container transition-[right,bottom] duration-400 ease-out motion-reduce:transition-none">
      <div className="absolute bottom-5 right-5 flex items-end gap-2 @max-2xl:bottom-20 [&>*]:pointer-events-auto">
        {pending > 0 && review && (
          <button
            type="button"
            onClick={review}
            aria-label={`Review pending memories (${pending})`}
            title="Review pending memories"
            className="glass-pill flex h-[2.875rem] items-center gap-2 px-3 text-[13px] font-medium text-ink transition-colors hover:bg-glass-hover"
          >
            <ListChecks size={15} aria-hidden />
            <span className="@max-sm:sr-only">Review</span>
            <StatusPill tone="warn">{pending}</StatusPill>
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
