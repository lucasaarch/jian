import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { RenameDialog, type Renaming } from '../kit';
import { enterConfirmation } from '../test/confirmation';
import { ChatRow } from './chat-row';

const chat = (rename: Renaming['rename']): Renaming => ({ what: 'chat', maxLength: 160, rename });

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
  document.body.innerHTML = '';
});

async function render(
  rename?: (title: string) => Promise<boolean>,
  pinned?: boolean,
  pin?: () => void,
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const remove = vi.fn(async () => true);
  const host = document.createElement('ul');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <ChatRow
        name="Old title"
        at="2026-10-30T10:00:00Z"
        selected={false}
        unread={false}
        working={false}
        open={() => {}}
        {...(rename ? { renaming: chat(rename) } : {})}
        pinned={pinned}
        pin={pin}
        remove={remove}
      />,
    ),
  );
  const menu = async () => {
    await act(async () =>
      host
        .querySelector('li')
        ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 20 })),
    );
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  };
  return { host, remove, menu };
}

async function dialog(rename: (title: string) => Promise<boolean>, renaming = chat(rename)) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const close = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(<RenameDialog open onOpenChange={close} name="Old title" renaming={renaming} />),
  );
  return close;
}

const field = () => document.querySelector<HTMLInputElement>('[role="dialog"] input');

const type = (value: string) =>
  act(async () => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });

const save = () =>
  act(async () => {
    document
      .querySelector('[role="dialog"] form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

it('renames a chat from its menu, in a dialog that opens on its name', async () => {
  const rename = vi.fn(async () => true);
  const view = await render(rename);

  const items = await view.menu();
  await act(async () => items.find((item) => item.textContent === 'Rename')?.click());
  expect(field()?.value).toBe('Old title');

  await type('  Release checks  ');
  await save();
  expect(rename).toHaveBeenCalledExactlyOnceWith('Release checks');
});

it('stays open when the name could not be saved', async () => {
  const close = await dialog(async () => false);
  await type('Release checks');
  await save();
  expect(close).not.toHaveBeenCalled();
});

it('renames a person by the name the gateway keeps for a contact', async () => {
  const rename = vi.fn(async () => true);
  await dialog(rename, { what: 'contact', maxLength: 100, rename });

  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Rename contact');
  expect(field()?.maxLength).toBe(100);
  await type('Ada Lovelace');
  await save();
  expect(rename).toHaveBeenCalledExactlyOnceWith('Ada Lovelace');
});

it('asks nothing of the gateway when the name did not change', async () => {
  const rename = vi.fn(async () => true);
  const close = await dialog(rename);
  await save();
  expect(rename).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
});

it('asks before deleting, and offers no rename where the name is not the chat’s own', async () => {
  const view = await render();

  const items = await view.menu();
  expect(items.map((item) => item.textContent)).toEqual(['Delete']);
  await act(async () => items[0]?.click());

  // The chat name must be entered before deletion.
  expect(view.remove).not.toHaveBeenCalled();
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (item) => item.textContent === name,
    );
  expect(document.querySelector('[role="dialog"] input')).not.toBeNull();
  expect(button('Delete chat')?.disabled).toBe(true);
  await act(async () => button('Cancel')?.click());
  expect(view.remove).not.toHaveBeenCalled();

  await act(async () => (await view.menu())[0]?.click());
  await enterConfirmation();
  await act(async () => button('Delete chat')?.click());
  expect(view.remove).toHaveBeenCalledOnce();
});

it('tells how it stands before its name, the time staying at the end', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('ul');
  document.body.append(host);
  const root = createRoot(host);
  const row = (working: boolean, unread: boolean, selected = false, waiting = false) => (
    <ChatRow
      name="Release notes"
      icon={<i data-icon />}
      at="2026-10-31T08:00:00Z"
      selected={selected}
      working={working}
      unread={unread}
      waiting={waiting}
      open={() => {}}
      remove={async () => true}
    />
  );
  try {
    act(() => root.render(row(true, false)));
    expect(host.querySelector('[role="img"][aria-label="Running"]')).not.toBeNull();
    // It takes the place of the row's own mark, and never the time's.
    expect(host.querySelector('[data-icon]')).toBeNull();
    expect(host.querySelector('time')).not.toBeNull();
    act(() => root.render(row(true, true)));
    expect(host.querySelector('[aria-label="Running"]')).toBeNull();
    expect(host.querySelector('[aria-label="Done"]')).not.toBeNull();
    act(() => root.render(row(false, true)));
    expect(host.querySelector('[aria-label="Running"]')).toBeNull();
    expect(host.querySelector('[aria-label="Done"]')).not.toBeNull();
    expect(host.querySelector('time')).not.toBeNull();
    // Seen: nothing is left to tell, and the row's own mark is back.
    act(() => root.render(row(false, true, true)));
    expect(host.querySelector('[aria-label="Done"]')).toBeNull();
    expect(host.querySelector('[data-icon]')).not.toBeNull();
    // Waiting on the owner outlasts being seen, and comes before work going on beside it.
    act(() => root.render(row(true, false, true, true)));
    expect(host.querySelector('[aria-label="Waiting for input"]')?.className).toContain('bg-warn');
    expect(host.querySelector('[aria-label="Running"]')).toBeNull();
    act(() => root.render(row(false, false, true)));
    expect(host.querySelector('[aria-label="Waiting for input"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each([false, true])('offers the pin action for pinned=%s', async (pinned) => {
  const pin = vi.fn();
  const view = await render(undefined, pinned, pin);
  expect(Boolean(view.host.querySelector('time'))).toBe(!pinned);
  expect(Boolean(view.host.querySelector('[aria-label="Pinned"]'))).toBe(pinned);
  const items = await view.menu();
  const item = items.find((entry) => entry.textContent === (pinned ? 'Unpin' : 'Pin'));
  expect(item).toBeDefined();
  await act(async () => item?.click());
  expect(pin).toHaveBeenCalledOnce();
});
