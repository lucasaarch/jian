import { invoke, isTauri } from '@tauri-apps/api/core';

/** The title of something as the name of a file: what no system takes in one is left out. */
export const fileName = (title: string, ending: string) =>
  `${
    title
      .replace(/[^\p{L}\p{N} _()-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'artifact'
  }.${ending}`;

/** Keeps a file in the person's downloads. The name it has there, which may not be the one given. */
export async function saveFile(name: string, file: Blob): Promise<string> {
  if (isTauri())
    return invoke<string>('save_download', new Uint8Array(await file.arrayBuffer()), {
      headers: { name: encodeURIComponent(name) },
    });
  const address = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  // The browser reads it after the click, and not during it.
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
  return name;
}
