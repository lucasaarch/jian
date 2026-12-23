import { afterEach, expect, it, vi } from 'vitest';
import { explore } from './memory-camera';

const view = vi.hoisted(() => ({ points: [] as number[] }));
vi.mock('./memory-cloud', () => ({
  cloudRenderer: () => ({
    draw: (_camera: unknown, _distance: number, points: Float32Array) => {
      view.points = Array.from(points);
    },
    resize: () => {},
    dispose: () => {},
  }),
}));
vi.mock('./memory-light', () => ({
  lighting: () => ({ resize: () => {}, draw: () => false, dispose: () => {} }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function setup() {
  let paint: FrameRequestCallback = () => {};
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    paint = callback;
    return 1;
  });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  Object.defineProperties(canvas, {
    clientWidth: { value: 1100 },
    clientHeight: { value: 700 },
    getBoundingClientRect: { value: () => new DOMRect(240, 40, 1100, 700) },
    setPointerCapture: { value: () => {} },
    releasePointerCapture: { value: () => {} },
  });
  const viewport = document.createElement('div');
  let width = 1100;
  Object.defineProperties(viewport, {
    clientWidth: { get: () => width },
    clientHeight: { value: 700 },
  });
  const positions = new Float32Array([-0.45, -0.3, -0.4, 0.45, 0.3, 0.4]);
  const scene = explore(
    canvas,
    document.createElement('canvas'),
    viewport,
    () => {},
    {
      positions,
      centers: positions,
      degree: new Uint32Array([1, 1]),
      groups: new Uint32Array([0, 1]),
      links: new Uint32Array([0, 1]),
    },
    {
      nodes: ['first', 'second'].map((key) => ({
        key,
        title: key,
        kind: 'fact',
        importance: 0.5,
        disputed: false,
      })),
      edges: [],
      pending: 0,
    },
    (key) => {
      width = 700;
      scene.focus(key);
    },
  );
  const wheel = (deltaY: number) => {
    const [otherX, , , x, y] = view.points;
    canvas.dispatchEvent(
      // Happy DOM's WheelEvent extends UIEvent and drops mouse coordinates.
      Object.assign(new WheelEvent('wheel', { deltaY, cancelable: true }), {
        clientX: x + 240,
        clientY: y + 40,
      }),
    );
    paint(performance.now());
    expect(view.points[3]).toBeCloseTo(x, 2);
    expect(view.points[4]).toBeCloseTo(y, 2);
    const change = Math.abs(view.points[0] - x) - Math.abs(otherX - x);
    expect(change * Math.sign(deltaY)).toBeLessThan(0);
  };
  const drag = (button: number) => {
    for (const [type, x] of [
      ['pointerdown', 400],
      ['pointermove', 445],
      ['pointerup', 445],
    ] as const) {
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerType: 'mouse',
          pointerId: 1,
          button,
          buttons: type === 'pointerup' ? 0 : button === 1 ? 4 : 1,
          clientX: x,
          clientY: 200,
        }),
      );
    }
    paint(performance.now());
  };
  const click = (x: number, y: number, detail: number) => {
    const coords = { clientX: x + 240, clientY: y + 40 };
    for (const type of ['pointerdown', 'pointerup']) {
      canvas.dispatchEvent(
        new PointerEvent(type, {
          ...coords,
          bubbles: true,
          isPrimary: true,
          pointerId: 1,
          button: 0,
          pointerType: 'mouse',
        }),
      );
    }
    const event = new MouseEvent('click', { ...coords, detail });
    Object.defineProperties(event, { offsetX: { value: x }, offsetY: { value: y } });
    canvas.dispatchEvent(event);
    paint(performance.now());
  };
  paint(performance.now());
  return {
    scene,
    wheel,
    drag,
    click,
    open: () => {
      width = 700;
      scene.focus('first');
      paint(performance.now());
    },
  };
}

it('anchors wheel zoom to an off-center memory after panning and opening the panel', () => {
  const { scene, wheel, drag, open } = setup();
  try {
    wheel(-160);
    const before = view.points[3];
    drag(1);
    expect(view.points[3] - before).toBeCloseTo(45, 2);
    wheel(120);
    open();
    expect(view.points[0]).toBeCloseTo(350, 2);
    wheel(-100);
    wheel(100);
  } finally {
    scene.dispose();
  }
});

it('zooms into the first hit even after the panel moves the node between clicks', () => {
  const { scene, click } = setup();
  try {
    const [x, y] = view.points;
    click(x, y, 1);
    const depth = view.points[2];
    click(x, y, 2);
    expect(view.points[0]).toBeCloseTo(350, 2);
    expect(view.points[1]).toBeCloseTo(350, 2);
    expect(view.points[2]).toBeLessThan(depth);
  } finally {
    scene.dispose();
  }
});

it.each([false, true])(
  'orbits the cluster or selection after off-axis zoom (selected=%s)',
  (selected) => {
    const { scene, wheel, drag, open } = setup();
    try {
      if (selected) open();
      wheel(-280);
      drag(1);
      // Opposite corners project to a depth-weighted midpoint in perspective.
      const anchor = () =>
        [0, 1].map((i) => {
          const p = view.points;
          return selected ? p[i] : (p[i] * p[2] + p[i + 3] * p[5]) / (p[2] + p[5]);
        });
      const [x, y] = anchor();
      const other = view.points[3];
      drag(0);
      expect(anchor()[0]).toBeCloseTo(x, 2);
      expect(anchor()[1]).toBeCloseTo(y, 2);
      expect(view.points[3]).not.toBeCloseTo(other, 2);
    } finally {
      scene.dispose();
    }
  },
);
