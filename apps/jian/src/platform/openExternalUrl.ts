import { isTauri } from '@tauri-apps/api/core';

export async function openChatGptAuthorization(address: string): Promise<void> {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.hostname !== 'auth.openai.com') {
    throw new Error('The gateway returned an unexpected ChatGPT sign-in address.');
  }

  if (isTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url.href);
    return;
  }

  window.open(url.href, '_blank', 'noopener,noreferrer');
}

/** The address of a page or of a mailbox, or nothing: a link of any other kind is not followed. */
export function webAddress(href: string): string | null {
  const url = URL.canParse(href) ? new URL(href) : null;
  return url && ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null;
}

/** Opens in the person's own browser what {@link webAddress} let through. */
export async function openLink(address: string): Promise<void> {
  if (isTauri()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(address);
    return;
  }

  window.open(address, '_blank', 'noopener,noreferrer');
}
