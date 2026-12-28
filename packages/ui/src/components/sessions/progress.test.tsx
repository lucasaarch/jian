import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Run, ToolStep } from '../../lib/api';
import { LiveThought, LiveTurn } from './progress';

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

const run = (text: string): Run =>
  ({
    id: 'run',
    status: 'running',
    createdAt: '2026-10-31T10:00:00Z',
    progress: {
      phase: text ? 'writing' : 'thinking',
      text,
      steps: 0,
      updatedAt: '2026-10-31T10:00:03Z',
    },
  }) as Run;

it('keeps one activity and never displays a draft, even as it grows', () => {
  act(() => root.render(<LiveTurn run={run('')} steps={[]} />));
  const activity = element.querySelector('.agent-activity');
  for (const draft of ['First', 'First paragraph.', 'First paragraph.\n\nSecond']) {
    act(() => root.render(<LiveTurn run={run(draft)} steps={[]} />));
    expect(element.querySelector('.agent-activity')).toBe(activity);
    expect(activity?.textContent).toContain('Writing a reply');
    expect(element.textContent).not.toContain('First');
    expect(element.querySelector('.answer-bubble')).toBeNull();
  }
});

it('shows the current search, then clears its subject while reviewing results', () => {
  const active = {
    toolCallId: 'search',
    toolName: 'web_search',
    status: 'running',
    input: '{"query":"release notes"}',
  } as ToolStep;
  const thinking = run('');
  act(() =>
    root.render(
      <LiveThought
        run={{
          ...thinking,
          progress: {
            ...thinking.progress,
            text: '',
            steps: 0,
            updatedAt: thinking.createdAt,
            phase: 'tool',
            tool: 'web_search',
          },
        }}
        steps={[active]}
      />,
    ),
  );
  expect(element.querySelector('.shiny-text')?.textContent).toBe(
    'Searching the web for “release notes”',
  );

  act(() => root.render(<LiveThought run={thinking} steps={[{ ...active, status: 'done' }]} />));
  expect(element.querySelector('.shiny-text')?.textContent).toBe('Reviewing results');
});

it('keeps the file name in a cut edit, then follows the reply before the next timeline read', () => {
  const steps: ToolStep[] = [
    {
      toolCallId: 'edit',
      toolName: 'edit_file',
      status: 'running',
      startedAt: run('').createdAt,
      input: '{"path":"src/forms/SignIn.tsx","replacement":"unfinished',
      inputTruncated: true,
    },
  ];
  act(() => root.render(<LiveTurn run={run('')} steps={steps} />));
  const activity = element.querySelector('.agent-activity');
  expect(activity?.querySelector('.shiny-text')?.textContent).toBe('Editing SignIn.tsx');
  expect(activity?.getAttribute('data-mood')).toBe('reading');
  act(() => root.render(<LiveTurn run={run('Updated the form.')} steps={steps} />));
  expect(element.querySelector('.agent-activity')).toBe(activity);
  expect(activity?.getAttribute('data-mood')).toBe('talking');
  expect(activity?.textContent).not.toContain('SignIn.tsx');
});
