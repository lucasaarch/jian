import type { AttachmentView } from '@jian/protocol';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { asAddress, MAX_FILE_BYTES, MAX_FILES, type PendingFile, prepared } from '../lib/files';
import { dropFile, readFile, sendFile } from '../platform/threadsApi';
import { useChatStore } from '../stores/chatStore';
import { keys, messageOf } from './threadKeys';

const NONE: PendingFile[] = [];
/** What is on its way, to be called off by its key. */
const going = new Map<string, AbortController>();

/** The files of what is being written in a thread. Each goes as soon as it is added. */
export function useFiles(gatewayUrl: string, threadId: string) {
  const files = useChatStore((store) => store.files[threadId]) ?? NONE;

  const start = async (given: File) => {
    const { putFile, takeFiles } = useChatStore.getState();
    const key = crypto.randomUUID();
    const call = new AbortController();
    going.set(key, call);
    let pending: PendingFile = {
      key,
      name: given.name,
      size: given.size,
      thumb: null,
      sent: null,
      error: null,
    };
    putFile(threadId, pending);
    try {
      const { file, thumb } = await prepared(given);
      if (call.signal.aborted) return;
      pending = { ...pending, name: file.name, size: file.size, thumb };
      putFile(threadId, pending);
      const sent = await sendFile(gatewayUrl, threadId, file, call.signal);
      if (call.signal.aborted) void dropFile(gatewayUrl, threadId, sent.id).catch(() => {});
      else putFile(threadId, { ...pending, sent });
    } catch (error) {
      if (call.signal.aborted) return;
      takeFiles(threadId, [key]);
      toast.error(`${given.name}: ${messageOf(error)}`);
    } finally {
      going.delete(key);
    }
  };

  return {
    files,
    add: (given: File[]) => {
      let room = MAX_FILES - (useChatStore.getState().files[threadId]?.length ?? 0);
      for (const file of given) {
        if (room <= 0) {
          toast.error(`A message has at most ${MAX_FILES} files.`);
          return;
        }
        if (file.size > MAX_FILE_BYTES) {
          toast.error(`${file.name} is over 25 MB.`);
          continue;
        }
        room -= 1;
        void start(file);
      }
    },
    remove: ({ key, sent }: PendingFile) => {
      going.get(key)?.abort();
      useChatStore.getState().takeFiles(threadId, [key]);
      // One that stays is swept by the gateway.
      if (sent) void dropFile(gatewayUrl, threadId, sent.id).catch(() => {});
    },
  };
}

/** An image of a message, as an address an image can have. What is in a file never changes. */
export const useFilePicture = (gatewayUrl: string, threadId: string, file: AttachmentView) =>
  useQuery({
    queryKey: keys.file(gatewayUrl, threadId, file.id),
    queryFn: async () => asAddress(await readFile(gatewayUrl, threadId, file.id)),
    enabled: file.kind === 'image',
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  }).data;
