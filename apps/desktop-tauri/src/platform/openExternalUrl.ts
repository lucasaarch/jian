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
