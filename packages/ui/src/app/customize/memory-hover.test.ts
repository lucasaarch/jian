import { afterEach, expect, it, vi } from 'vitest';
import { memoryHover } from './memory-hover';

afterEach(() => {
  vi.useRealTimers();
});

function pointer() {
  vi.useFakeTimers();
  const lights: number[][] = [];
  const previews: number[] = [];
  const intent = memoryHover(
    (node, edge) => lights.push([node, edge]),
    (node) => {
      if (node >= 0) previews.push(node);
    },
  );
  return { ...intent, lights, previews };
}

it('ignores a sweep across a dense graph and lights only the resting target', () => {
  const p = pointer();
  for (let i = 0; i < 100; i++) {
    if (i % 2) p.move(i, -1);
    else p.move(-1, i);
    vi.advanceTimersByTime(40);
  }
  expect(p.lights).toEqual([]);
  p.move(-1, 123);
  vi.advanceTimersByTime(300);
  expect(p.lights).toEqual([[-1, 123]]);
  expect(p.previews).toEqual([]);
});

it('keeps the light stable across tiny gaps and releases it during continued movement', () => {
  const p = pointer();
  p.move(1, -1);
  vi.advanceTimersByTime(300);
  p.move(-1, -1);
  vi.advanceTimersByTime(60);
  p.move(1, -1);
  vi.advanceTimersByTime(400);
  expect(p.lights).toEqual([[1, -1]]);
  for (let i = 0; i < 10; i++) {
    p.move(-1, i);
    vi.advanceTimersByTime(50);
  }
  expect(p.lights).toEqual([
    [1, -1],
    [-1, -1],
  ]);
});

it('keeps the original preview delay and cancels pending lights on navigation or disposal', () => {
  const p = pointer();
  p.move(3, -1);
  vi.advanceTimersByTime(1400);
  p.move(3, -1);
  expect(p.previews).toEqual([]);
  vi.advanceTimersByTime(100);
  expect(p.previews).toEqual([3]);
  p.move(4, -1);
  p.leave();
  vi.advanceTimersByTime(2000);
  p.move(5, -1);
  p.dispose();
  vi.advanceTimersByTime(2000);
  expect(p.lights).toEqual([
    [3, -1],
    [-1, -1],
  ]);
  expect(p.previews).toEqual([3]);
});
