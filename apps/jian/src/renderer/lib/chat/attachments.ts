import type { StreamConversationData } from '@jian/protocol';

type UserContent = Extract<
  StreamConversationData['body']['messages'][number],
  { role: 'user' }
>['content'];
type AttachmentPart = Extract<Exclude<UserContent, string>[number], { type: 'image' | 'file' }>;

export interface DraftAttachment {
  id: string;
  file: File;
}

const MAX_FILES = 10;
// JSON carries base64, so keep the raw total below the gateway's 20 MB message limit.
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function mediaTypeOf(file: File) {
  if (/\.(txt|md|csv|json|log)$/i.test(file.name)) return 'text/plain';
  return file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : '');
}

export function unsupportedAttachments(files: DraftAttachment[], inputModalities?: string[]) {
  if (!inputModalities?.length) return false;
  return files.some(({ file }) => {
    const mediaType = mediaTypeOf(file);
    if (mediaType === 'text/plain') return false;
    if (mediaType.startsWith('image/')) return !inputModalities.includes('image');
    return !inputModalities.includes('pdf') && !inputModalities.includes('file');
  });
}

export function addAttachments(current: DraftAttachment[], files: File[]) {
  const attachments = [...current];
  let bytes = current.reduce((total, { file }) => total + file.size, 0);
  let notice: string | undefined;
  for (const file of files) {
    const mediaType = mediaTypeOf(file);
    if (!imageTypes.includes(mediaType) && !['application/pdf', 'text/plain'].includes(mediaType)) {
      notice = 'Attach PNG, JPEG, GIF, WebP, PDF, or plain text files.';
      continue;
    }
    if (!file.size || file.name.length > 255) {
      notice = 'Attachments must be nonempty and have a name of up to 255 characters.';
      continue;
    }
    if (mediaType === 'text/plain' && file.size > 256 * 1024) {
      notice = 'Text attachments can be up to 256 KB each.';
      continue;
    }
    if (attachments.length >= MAX_FILES || bytes + file.size > MAX_TOTAL_BYTES) {
      notice = 'Attach up to 10 files, with a combined size of up to 10 MB.';
      continue;
    }
    attachments.push({ id: crypto.randomUUID(), file });
    bytes += file.size;
  }
  return { attachments, notice };
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.onload = () => {
      if (typeof reader.result !== 'string' || !reader.result.includes(',')) {
        reject(new Error(`Could not read ${file.name}.`));
      } else {
        resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      }
    };
    reader.readAsDataURL(file);
  });
}

export async function attachmentContent(
  text: string,
  files: DraftAttachment[],
): Promise<UserContent> {
  if (!files.length) return text;
  const parts = await Promise.all(
    files.map(async ({ file }): Promise<AttachmentPart> => {
      const mediaType = mediaTypeOf(file);
      return {
        type: mediaType.startsWith('image/') ? 'image' : 'file',
        data: await readBase64(file),
        mediaType,
        filename: file.name,
      };
    }),
  );
  return text ? [{ type: 'text', text }, ...parts] : parts;
}

export function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
