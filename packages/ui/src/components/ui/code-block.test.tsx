import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { Markdown } from './markdown';

it('keeps code intact when toggling line wrapping', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement('div');
  const root = createRoot(element);
  act(() =>
    root.render(
      <Markdown text={'Here:\n\n```python\nif b == 0:\n    raise ValueError()\n```\n'} />,
    ),
  );

  const wrap = element.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(wrap?.getAttribute('aria-checked')).toBe('false');
  act(() => wrap?.click());
  expect(wrap?.getAttribute('aria-checked')).toBe('true');
  expect(element.querySelector('.code-block-lines')?.textContent).toBe(
    'if b == 0:\n    raise ValueError()\n',
  );
  act(() => wrap?.click());
  expect(wrap?.getAttribute('aria-checked')).toBe('false');
  act(() => root.unmount());
});
