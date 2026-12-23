import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ThoughtLine } from './thought-line';

let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

const steps = [
  { key: 'a', text: 'Reading a file', status: 'done' as const },
  { key: 'b', text: 'Running a command', status: 'running' as const },
];

it('starts folded, settles into the time the work took, and can be opened by hand', () => {
  act(() =>
    root.render(
      <ThoughtLine
        working
        steps={steps}
        startedAt={Date.now() - 4_000}
        label="Running a command"
      />,
    ),
  );
  const line = element.querySelector('.thought-line');
  expect(line?.hasAttribute('data-open')).toBe(false);
  expect(element.querySelector('.thought-head')?.getAttribute('aria-expanded')).toBe('false');

  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  expect(line?.hasAttribute('data-open')).toBe(true);

  // An old turn read again: the duration is the run's, not the time since this drew.
  act(() =>
    root.render(
      <ThoughtLine
        working={false}
        steps={steps}
        startedAt="2026-09-22T00:00:00Z"
        finishedAt="2026-09-22T00:01:12Z"
      />,
    ),
  );
  expect(element.querySelector('.thought-label')?.textContent).toBe('Worked for 1m 12s');
  expect(element.querySelector('[role="status"]')?.textContent).toBe(
    '2 tool calls · 1 minutes 12 seconds',
  );
  expect(line?.hasAttribute('data-open')).toBe(true);
});

it('keeps the tool result folded inside the activity', () => {
  act(() =>
    root.render(
      <ThoughtLine
        working
        steps={[
          {
            key: 'cmd',
            text: 'Running a command',
            status: 'done',
            output: { text: '/workspace' },
          },
        ]}
      />,
    ),
  );

  expect(element.querySelector('.thought-head')?.getAttribute('aria-expanded')).toBe('false');
  const call = element.querySelector<HTMLDivElement>('.thought-tool');
  expect(call).toBeNull();
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  const open = element.querySelector<HTMLDivElement>('.thought-tool');
  expect(open?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
  toggle(open, true);
  expect(open?.textContent).toContain('/workspace');
});

function toggle(details: HTMLDivElement | null | undefined, open: boolean) {
  const button = details?.querySelector('button[aria-expanded]');
  if (!button) throw new Error('No tool disclosure');
  if (button.getAttribute('aria-expanded') !== String(open)) {
    act(() => (button as HTMLButtonElement).click());
  }
}

it('builds the trace only while it is open', () => {
  act(() => root.render(<ThoughtLine working={false} steps={steps} />));
  const head = () => element.querySelector<HTMLButtonElement>('.thought-head');
  expect(element.querySelector('.thought-trace')).toBeNull();
  act(() => head()?.click());
  const trace = element.querySelector('.thought-trace');
  expect(trace).not.toBeNull();
  expect(head()?.getAttribute('aria-controls')).toBe(trace?.closest('[id]')?.id);
  act(() => head()?.click());
  expect(head()?.getAttribute('aria-expanded')).toBe('false');
});

it('builds a tool’s details only while it is open', () => {
  act(() =>
    root.render(
      <ThoughtLine
        working={false}
        steps={[
          {
            key: 'cmd',
            text: 'Running a command',
            status: 'done',
            output: { text: '/workspace' },
          },
        ]}
      />,
    ),
  );
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  const call = element.querySelector<HTMLDivElement>('.thought-tool');
  expect(element.querySelector('.activity-result')).toBeNull();
  toggle(call, true);
  expect(element.querySelector('.activity-result')).not.toBeNull();
  toggle(call, false);
  expect(call?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
});

it('keeps a failed step in the trace with what went wrong', () => {
  act(() =>
    root.render(
      <ThoughtLine
        working={false}
        steps={[{ key: 'x', text: 'Reading a page', status: 'failed', note: 'Failed: 404' }]}
      />,
    ),
  );
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  const step = element.querySelector('.thought-trace li');
  expect(step?.getAttribute('data-status')).toBe('failed');
  expect(step?.textContent).toContain('Failed: 404');
  expect(step?.querySelector('button')).toBeNull();
});

it('opens full highlighted error details on click instead of exposing a hover tooltip', async () => {
  const message = `The tool could not read the attachment. ${'Diagnostic detail. '.repeat(100)}Final detail.`;
  await act(async () =>
    root.render(
      <ThoughtLine
        working
        steps={[
          {
            key: 'failed',
            text: 'Looking at an attachment',
            status: 'failed',
            note: 'Failed',
            detail: JSON.stringify({ name: 'Error', message }),
          },
        ]}
      />,
    ),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  toggle(element.querySelector<HTMLDivElement>('.thought-tool'), true);
  const trigger = element.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  expect(trigger?.textContent).toContain('The tool could not read the attachment.');
  expect(trigger?.textContent).not.toContain('Final detail.');
  expect(element.textContent).not.toContain('No result content');
  await act(async () => trigger?.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.querySelector('header')?.textContent).toBe('Tool error: Looking at an attachment');
  expect(dialog?.querySelector('code')?.textContent).toContain(message);
  expect(dialog?.textContent?.split(message)).toHaveLength(2);
  expect(dialog?.querySelector('.hljs-string')).not.toBeNull();
  expect(dialog?.querySelector('.code-block-language')?.textContent).toContain('json');
  expect(dialog?.querySelector('[role="switch"]')).toBeNull();
  await act(async () =>
    [...(dialog?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent === 'OK')
      ?.click(),
  );
});

it('groups consecutive calls to the same tool and discloses them together', () => {
  act(() =>
    root.render(
      <ThoughtLine
        working={false}
        steps={[
          { key: 'a', name: 'web_search', text: 'Searching', status: 'done' },
          { key: 'b', name: 'web_search', text: 'Searching', status: 'done' },
        ]}
      />,
    ),
  );
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  const group = element.querySelector<HTMLButtonElement>('.thought-trace button');
  expect(group?.textContent).toBe('Searched the web · 2');
  expect(element.querySelectorAll('.thought-trace li[data-status]')).toHaveLength(0);
  act(() => group?.click());
  expect(element.querySelectorAll('.thought-trace li[data-status]')).toHaveLength(2);
});

it('renders search sources as links in the result instead of the raw payload', () => {
  act(() =>
    root.render(
      <ThoughtLine
        working={false}
        steps={[
          {
            key: 'search',
            name: 'web_search',
            text: 'Searching the web',
            status: 'done',
            output: {
              text: '{"results":[{"url":"https://example.test/notes","title":"Release notes"}]}',
            },
          },
        ]}
      />,
    ),
  );
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  toggle(element.querySelector<HTMLDivElement>('.thought-tool'), true);
  const link = element.querySelector('[aria-label="Sources"] a');
  expect(link?.getAttribute('href')).toBe('https://example.test/notes');
  expect(link?.textContent).toBe('Release notes');
  expect(element.querySelector('.activity-result')).toBeNull();
});

it('flags mixed groups and keeps partial output alongside the error', () => {
  const detail = 'Edit 3 changes nothing\nDiagnostic trace';
  act(() =>
    root.render(
      <ThoughtLine
        working={false}
        steps={[
          {
            key: '1',
            name: 'edit_file',
            text: 'Editing files',
            status: 'failed',
            note: 'Failed',
            detail,
            output: { text: 'Checked 3 edits' },
          },
          { key: '2', name: 'edit_file', text: 'Edited files', status: 'done' },
          { key: '3', name: 'edit_file', text: 'Edited files', status: 'done' },
        ]}
      />,
    ),
  );
  act(() => element.querySelector<HTMLButtonElement>('.thought-head')?.click());
  const group = element.querySelector<HTMLButtonElement>('.thought-trace button');
  expect(group?.textContent).toContain('1 failed');
  act(() => group?.click());
  toggle(element.querySelector<HTMLDivElement>('.thought-tool'), true);
  expect(element.querySelector('[aria-haspopup="dialog"]')?.textContent).toBe(
    'Edit 3 changes nothing',
  );
  expect(element.querySelector('.activity-result')?.textContent).toBe('Checked 3 edits');
});
