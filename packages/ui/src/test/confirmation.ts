import { act } from 'react';

/** Enter the phrase requested by the most recent destructive confirmation. */
export async function enterConfirmation() {
  const copy = [...document.querySelectorAll('[aria-label="Copy confirmation text"]')]
    .filter((element) => !element.closest('[data-ending-style]'))
    .at(-1);
  const form = copy?.closest('form');
  const input = form?.querySelector('input');
  const phrase = form?.querySelector('label strong')?.textContent;
  if (!input || !phrase) throw new Error('No typed confirmation is open');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, phrase);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
