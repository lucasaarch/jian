import type { MemoryMap } from '@jian/contracts';
import { type MemoryTheme, memoryColors } from './memory-colors';
import type { Strands } from './memory-strands';

// An edge lights just its endpoints. A node lights its immediate neighborhood,
// never unrelated neighbors of neighbors, even if they share the same color.
export function neighborhood(links: Uint32Array, node: number, edge: number) {
  const nodes = new Set<number>();
  const edges: number[] = [];
  if (node >= 0) nodes.add(node);
  if (edge >= 0 || node >= 0) {
    for (let i = 0; i < links.length; i += 2) {
      const a = links[i],
        b = links[i + 1];
      if (edge >= 0 ? i / 2 !== edge : a !== node && b !== node) continue;
      edges.push(i / 2);
      nodes.add(a);
      nodes.add(b);
    }
  }
  return { nodes, edges };
}

// Keep drawing the outgoing neighborhood at its current projection while the new
// one fades in. Their combined opacity dims the map only once, even mid-switch.
export function highlights(links: Uint32Array) {
  type Layer = ReturnType<typeof neighborhood> & {
    node: number;
    edge: number;
    start: number;
    initial: number;
    fade: number;
  };
  let layers: Layer[] = [];
  let current: Layer | undefined;
  let changed = 0;
  return (time: number, still: boolean, node: number, edge: number) => {
    const showing = node >= 0 || edge >= 0;
    if ((current?.node ?? -1) !== node || (current?.edge ?? -1) !== edge) {
      changed = time;
      layers = layers.filter((layer) => layer.fade > 0);
      for (const layer of layers) layer.initial = layer.fade;
      current = layers.find((layer) => layer.node === node && layer.edge === edge);
      if (showing && !current) {
        current = {
          ...neighborhood(links, node, edge),
          node,
          edge,
          start: time,
          initial: 0,
          fade: 0,
        };
        layers.push(current);
      }
    }
    const t = still ? 1 : Math.min(1, (time - changed) / (showing ? 140 : 170));
    let opacity = 0;
    for (const layer of layers) {
      layer.fade = layer.initial * (1 - t) + (layer === current ? t : 0);
      opacity += layer.fade;
    }
    if (t === 1 && layers.length > 0 && (layers.length > 1 || !current)) {
      layers = current ? [current] : [];
    }
    return {
      layers,
      opacity,
      animating:
        (!!current && !still && time - current.start < 850) || (t < 1 && layers.length > 0),
    };
  };
}

export function lighting(
  canvas: HTMLCanvasElement,
  overlay: HTMLCanvasElement,
  map: MemoryMap,
  links: Uint32Array,
  paths: Strands,
  sizes: Float32Array,
  theme: MemoryTheme,
) {
  const ctx = overlay.getContext('2d');
  if (!ctx) throw new Error('Highlight layer unavailable');
  const colorsByKind = memoryColors(theme);
  const hues = map.nodes.map((node) => colorsByKind[node.kind]);
  const blend = highlights(links);
  let visible = false;
  const circle = (x: number, y: number, r: number) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
  };
  const glow = (x: number, y: number, r: number, color: string) => {
    const light = ctx.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, color);
    light.addColorStop(0.3, `${color}66`);
    light.addColorStop(1, `${color}00`);
    ctx.fillStyle = light;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  return {
    resize(w: number, h: number, pixel: number) {
      overlay.width = w * pixel;
      overlay.height = h * pixel;
      ctx.setTransform(pixel, 0, 0, pixel, 0, 0);
    },
    draw(
      time: number,
      still: boolean,
      selected: number,
      hover: number,
      line: number,
      home: number,
      points: Float32Array,
      curves: Float32Array,
    ) {
      const focus = hover >= 0 ? hover : line >= 0 ? -1 : selected;
      const { layers, opacity, animating } = blend(time, still, focus, line);
      if (!visible && !layers.length) return false;
      visible = layers.length > 0;
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      canvas.style.opacity = String(1 - opacity * 0.67);
      for (const active of layers) {
        const { node, edge, fade, start } = active;
        if (!fade) continue;
        const elapsed = still ? 1000 : time - start;
        const progress = Math.min(1, elapsed / 670);
        const pulse = Math.sin(progress * Math.PI);
        const dense = active.edges.length > 160;
        for (const index of active.edges) {
          const a = links[index * 2],
            b = links[index * 2 + 1];
          const ax = points[a * 3],
            ay = points[a * 3 + 1],
            bx = points[b * 3],
            by = points[b * 3 + 1];
          if (points[a * 3 + 2] <= 0 || points[b * 3 + 2] <= 0) continue;
          const gradient = ctx.createLinearGradient(ax, ay, bx, by);
          gradient.addColorStop(0, hues[a]);
          gradient.addColorStop(1, hues[b]);
          const base = index * paths.steps * 2;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          for (let j = 0; j < paths.steps; j++) {
            const k = paths.indices[base + j * 2 + 1] * 3;
            ctx.lineTo(curves[k], curves[k + 1]);
          }
          ctx.strokeStyle = gradient;
          if (!dense) {
            ctx.globalAlpha = fade * (0.085 + 0.07 * pulse);
            ctx.lineWidth = 5;
            ctx.stroke();
          }
          ctx.globalAlpha = fade * (dense ? 0.42 : 0.85);
          ctx.lineWidth = index === edge ? 2 : 1.3;
          ctx.stroke();
          if (progress < 1 && !dense) {
            const spark = (t: number, color: string) => {
              const step = t * paths.steps;
              const j = Math.min(paths.steps - 1, Math.floor(step));
              const k = base + 2 * j;
              const u = paths.indices[k] * 3,
                v = paths.indices[k + 1] * 3;
              const x = curves[u] + (curves[v] - curves[u]) * (step - j);
              const y = curves[u + 1] + (curves[v + 1] - curves[u + 1]) * (step - j);
              ctx.globalAlpha = fade * pulse;
              glow(x, y, 13, color);
              ctx.fillStyle = '#fff';
              circle(x, y, 2);
              ctx.fill();
            };
            if (edge >= 0) {
              spark(0.5 - progress * 0.5, hues[a]);
              spark(0.5 + progress * 0.5, hues[b]);
            } else spark(node === a ? progress : 1 - progress, hues[node]);
          }
        }
        for (const i of active.nodes) {
          const x = points[i * 3],
            y = points[i * 3 + 1],
            depth = points[i * 3 + 2];
          if (depth <= 0) continue;
          const primary = i === node || i === selected;
          const wave = primary ? pulse : Math.max(0, 1 - Math.abs(elapsed - 620) / 230);
          const r =
            sizes[i] * 0.45 * Math.max(0.5, Math.min(2.8, home / depth)) +
            (primary ? 2 : 1) +
            wave * 2;
          ctx.globalAlpha = fade;
          if (!dense || primary) glow(x, y, r * 3.4, hues[i]);
          circle(x, y, r);
          ctx.fillStyle = hues[i];
          ctx.fill();
          circle(x, y, r * 0.52);
          ctx.fillStyle = '#ffffffaa';
          ctx.fill();
          if (primary || edge >= 0) {
            ctx.strokeStyle = hues[i];
            ctx.lineWidth = 1.3;
            circle(x, y, r + 4 + wave * 2);
            ctx.stroke();
            if (wave > 0) {
              ctx.globalAlpha = fade * wave * 0.5;
              circle(x, y, r + 6 + progress * 18);
              ctx.stroke();
            }
          }
        }
      }
      return animating;
    },
    dispose() {
      canvas.style.opacity = '';
      ctx.clearRect(0, 0, overlay.width, overlay.height);
    },
  };
}
