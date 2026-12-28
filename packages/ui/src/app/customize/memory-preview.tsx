import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { useAgent } from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { useActions } from '../../lib/workspace';
import type { MemoryHover } from './memory-camera';
import { type MemoryTheme, memoryColors } from './memory-colors';

export function MemoryPreview({
  hover,
  at,
  theme,
}: {
  hover: MemoryHover;
  at: string | undefined;
  theme: MemoryTheme;
}) {
  const { id } = useAgent();
  const { api } = useActions();
  const { node, x, y } = hover;
  const card = useRef<HTMLDivElement>(null);
  const memory = useQuery({
    queryKey: [...keys.memories(id), 'preview', node.key, at],
    queryFn: async () => {
      if (!at) return api.getMemory(id, node.key);
      const graph = await api.memoryGraph(id, { focus: node.key, at });
      return graph.nodes.find((n) => n.key === node.key) ?? null;
    },
    staleTime: 30000,
    retry: false,
  });
  const colorsByKind = memoryColors(theme);
  const content =
    memory.data?.content ?? (memory.isPending ? 'Loading memory…' : 'Preview unavailable.');
  useLayoutEffect(() => {
    const el = card.current;
    const parent = el?.offsetParent;
    if (!el || !parent) return;
    const place = () => {
      const right = parent.clientWidth - el.offsetWidth - 8;
      const bottom = parent.clientHeight - el.offsetHeight - 8;
      const beside = x + 22 <= right || x - 22 - el.offsetWidth >= 8;
      const left =
        x + 22 <= right ? x + 22 : beside ? x - 22 - el.offsetWidth : x - el.offsetWidth / 2;
      const top = beside
        ? y - el.offsetHeight / 2
        : y + 22 <= bottom
          ? y + 22
          : y - 22 - el.offsetHeight;
      el.style.left = `${Math.max(8, Math.min(right, left))}px`;
      el.style.top = `${Math.max(8, Math.min(bottom, top))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [x, y]);
  return (
    <div
      ref={card}
      role="tooltip"
      style={{ '--glass-tint': colorsByKind[node.kind] } as React.CSSProperties}
      className="glass-tinted rounded-surface pointer-events-none absolute z-10 grid w-72 max-w-[calc(100%-1rem)] gap-1.5 p-3 text-ink [overflow-wrap:anywhere]"
    >
      <div className="flex items-center gap-2 text-xs capitalize text-muted">
        <span
          className="size-2 rounded-full"
          style={{ backgroundColor: colorsByKind[node.kind] }}
        />
        {node.kind}
      </div>
      <div className="line-clamp-2 text-sm font-semibold">{node.title || node.key}</div>
      <p className="line-clamp-3 whitespace-pre-line text-[13px] leading-5 text-muted">{content}</p>
    </div>
  );
}
