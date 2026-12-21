import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeBrowserBounds } from './layout';

test('preserves fractional renderer bounds until the host zoom is applied', () => {
  assert.deepEqual(
    nativeBrowserBounds({ x: 80.4, y: 30.6, width: 220.3, height: 180.2 }, 1.5, {
      width: 1200,
      height: 800,
    }),
    { x: 121, y: 46, width: 330, height: 270 },
  );
});

test('clips zoomed viewport bounds to the native window content area', () => {
  assert.deepEqual(
    nativeBrowserBounds({ x: 700, y: 450, width: 200, height: 100 }, 1.5, {
      width: 1200,
      height: 800,
    }),
    { x: 1050, y: 675, width: 150, height: 125 },
  );
});

test('clips negative viewport origins after zooming out', () => {
  assert.deepEqual(
    nativeBrowserBounds({ x: -20.5, y: 10.5, width: 120.5, height: 40.5 }, 0.75, {
      width: 1200,
      height: 800,
    }),
    { x: 0, y: 8, width: 75, height: 30 },
  );
});

test('rejects invalid or invisible viewport bounds', () => {
  const content = { width: 1200, height: 800 };
  assert.equal(nativeBrowserBounds({ x: 20, y: 20, width: 100, height: 100 }, 0, content), null);
  assert.equal(nativeBrowserBounds({ x: 1300, y: 20, width: 100, height: 100 }, 1, content), null);
});
