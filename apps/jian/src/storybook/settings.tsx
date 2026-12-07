import type { AgentSummary } from '@jian/protocol';
import type { ReactNode } from 'react';
import { expect, screen, userEvent, waitFor } from 'storybook/test';
import { GatewayError } from '../platform/gatewayApi';

export const mira: AgentSummary = {
  id: 'agent-synthetic-1',
  name: 'Mira',
  description: 'A thoughtful partner for everyday work.',
  avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
  role: 'developer',
  instructions: null,
  archived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

/** The place of a page in the app. */
export const PageRoom = ({ children }: { children: ReactNode }) => (
  <div className="flex h-dvh flex-col bg-canvas text-ink">{children}</div>
);

/** Opens the menu of a row and picks from it, as a person does: once it takes the pointer. */
export async function choose(name: string, action: string) {
  await userEvent.click(await screen.findByRole('button', { name: `More about ${name}` }));
  const item = await screen.findByRole('menuitem', { name: action });
  await waitFor(() => {
    expect(item).toBeVisible();
    for (let part: Element | null = item; part; part = part.parentElement)
      expect(getComputedStyle(part).pointerEvents).not.toBe('none');
  });
  await userEvent.click(item);
  // A dialog that opens hides it from the roles while it is still leaving.
  await waitFor(() => expect(screen.queryByRole('menu', { hidden: true })).toBeNull());
}

export const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

/**
 * What the gateway refuses. The class is spied on in the stories, and a spy makes nothing, nor does
 * it reach `Error`: without that the panel would not read the message and say something went wrong.
 */
export const refusal = (status: number, message: string): GatewayError => {
  if (!(GatewayError.prototype instanceof Error)) {
    Object.setPrototypeOf(GatewayError.prototype, Error.prototype);
  }
  return Object.assign(Object.create(GatewayError.prototype), { message, status });
};

/**
 * Ends every animation as soon as it starts, until the returned cleanup runs: a list that fades in
 * is not yet visible when a story first finds it. Returned from a `beforeEach`, it lasts the story.
 */
export function withoutAnimations() {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { animation-duration: 0s !important; }';
  document.head.append(style);
  return () => style.remove();
}
