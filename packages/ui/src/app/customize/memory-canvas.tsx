'use client';
import type { MemoryMap } from '@jian/contracts';
import { Minus, Plus, Scan } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { iconButton } from '../../kit';
import type { explore, MemoryHover } from './memory-camera';
import { MemoryPreview } from './memory-preview';
import type { Cloud } from './memory-topics';

export function MemoryCanvas({
  graph,
  at,
  focus,
  select,
}: {
  graph: MemoryMap;
  at?: string | undefined;
  focus: string;
  select: (key: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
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
    preview(null);
    if (!el || !graph.nodes.length) return;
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
      if (disposed || !el) return;
      scene.current = explore(el, preview, cloud, graph, (key) => current.current.select(key));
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
  }, [graph]);
  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        aria-label="3D memory map"
        className="absolute inset-0 size-full cursor-grab touch-none active:cursor-grabbing"
      />
      {hover && <MemoryPreview hover={hover} at={at} />}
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
              className="rounded-lg bg-glass-hover p-2 text-left text-sm hover:bg-glass-press"
              onClick={() => select(n.key)}
            >
              {n.title || n.key}
            </button>
          ))}
        </div>
      )}
      {ready && (
        <div className="glass absolute bottom-5 right-5 flex rounded-full p-1 @max-2xl:bottom-20 @max-2xl:flex-col">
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
    </>
  );
}
