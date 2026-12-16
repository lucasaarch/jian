import type { StreamConversationData, TranscribeAudioData } from '@jian/protocol';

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
const imageExtensions = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
} as const;
type AudioInput = TranscribeAudioData['body'];
const audioExtensions = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/opus',
} as const satisfies Record<string, AudioInput['mediaType']>;
const nativeAudio = new Set(['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/aac']);
const audioTypes = Object.values<string>(audioExtensions);
export const attachmentAccept = [
  ...imageTypes,
  ...audioTypes,
  ...Object.keys(audioExtensions).map((extension) => `.${extension}`),
  'application/pdf',
  'text/plain',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.log',
].join(',');

function mediaTypeOf(file: File) {
  if (/\.(txt|md|csv|json|log)$/i.test(file.name)) return 'text/plain';
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension && Object.hasOwn(audioExtensions, extension)) {
    return audioExtensions[extension as keyof typeof audioExtensions];
  }
  if (extension && Object.hasOwn(imageExtensions, extension)) {
    return imageExtensions[extension as keyof typeof imageExtensions];
  }
  return file.type.split(';')[0] || (/\.pdf$/i.test(file.name) ? 'application/pdf' : '');
}

export function isLiveAttachment({ file }: DraftAttachment) {
  const type = mediaTypeOf(file);
  return imageTypes.includes(type) || type === 'application/pdf' || type === 'text/plain';
}

export function isImageAttachment({ file }: DraftAttachment) {
  return imageTypes.includes(mediaTypeOf(file));
}

export function needsTranscription({ file }: DraftAttachment, acceptsAudio: boolean) {
  const type = mediaTypeOf(file);
  return isAudioType(type) && !(acceptsAudio && nativeAudio.has(type));
}

export function isAudioType(mediaType: string): mediaType is AudioInput['mediaType'] {
  return audioTypes.includes(mediaType);
}

export function unsupportedAttachments(files: DraftAttachment[], inputModalities?: string[]) {
  if (!inputModalities?.length) return false;
  return files.some(({ file }) => {
    const mediaType = mediaTypeOf(file);
    if (mediaType === 'text/plain' || isAudioType(mediaType)) return false;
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
    if (
      !imageTypes.includes(mediaType) &&
      !isAudioType(mediaType) &&
      !['application/pdf', 'text/plain'].includes(mediaType)
    ) {
      notice = 'Attach an image, audio file, PDF, or plain text file.';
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
  audio?: { acceptsNative: boolean; transcribe: (input: AudioInput) => Promise<string> },
): Promise<UserContent> {
  if (!files.length) return text;
  const parts = await Promise.all(
    files.map(async (attachment): Promise<AttachmentPart> => {
      const { file } = attachment;
      const mediaType = mediaTypeOf(file);
      const data = await readBase64(file);
      if (audio && isAudioType(mediaType) && needsTranscription(attachment, audio.acceptsNative)) {
        const transcript = await audio.transcribe({ data, mediaType });
        return {
          type: 'file',
          data,
          mediaType,
          filename: file.name,
          transcript,
        };
      }
      return {
        type: mediaType.startsWith('image/') ? 'image' : 'file',
        data,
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
