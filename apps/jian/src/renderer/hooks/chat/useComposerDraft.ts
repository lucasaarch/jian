import { useEffect, useRef, useState } from 'react';
import type { DraftAttachment } from '../../lib/chat/attachments';
import {
  readDraftFiles,
  readDraftText,
  saveDraftFiles,
  saveDraftText,
} from '../../lib/chat/composerDrafts';

interface DraftState {
  key: string;
  text: string;
  files: DraftAttachment[];
  ready: boolean;
}

export function useComposerDraft(
  gatewayId: string,
  agentId: string,
  conversationId: string | null,
  initialDraft: string,
) {
  const key = JSON.stringify([gatewayId, agentId, conversationId]);
  const pendingFileUpdates = useRef(
    new Map<string, Array<(files: DraftAttachment[]) => DraftAttachment[]>>(),
  );
  const [stored, setStored] = useState<DraftState>(() => ({
    key,
    text: readDraftText(key) ?? initialDraft,
    files: [],
    ready: false,
  }));
  const storedRef = useRef(stored);
  storedRef.current = stored;
  const current =
    stored.key === key
      ? stored
      : { key, text: readDraftText(key) ?? initialDraft, files: [], ready: false };

  useEffect(() => {
    let active = true;
    void readDraftFiles(key)
      .then((files) => {
        if (!active) return;
        const updates = pendingFileUpdates.current.get(key) ?? [];
        const restoredFiles = updates.reduce((currentFiles, update) => update(currentFiles), files);
        pendingFileUpdates.current.delete(key);
        const previous = storedRef.current;
        const sameDraft = previous.key === key;
        const hydrated = {
          key,
          text: sameDraft ? previous.text : (readDraftText(key) ?? initialDraft),
          files: updates.length ? restoredFiles : sameDraft ? previous.files : files,
          ready: true,
        };
        storedRef.current = hydrated;
        setStored(hydrated);
      })
      .catch(() => {
        if (active) {
          pendingFileUpdates.current.delete(key);
          const previous = storedRef.current;
          const hydrated = {
            key,
            text: previous.key === key ? previous.text : (readDraftText(key) ?? initialDraft),
            files: previous.key === key ? previous.files : [],
            ready: true,
          };
          storedRef.current = hydrated;
          setStored(hydrated);
        }
      });

    return () => {
      active = false;
    };
  }, [key, initialDraft]);

  useEffect(() => {
    if (stored.key !== key || !stored.ready) return;
    saveDraftText(key, stored.text);
  }, [key, stored.key, stored.ready, stored.text]);

  useEffect(() => {
    if (stored.key !== key || !stored.ready) return;
    void saveDraftFiles(key, stored.files).catch(() => {});
  }, [key, stored.files, stored.key, stored.ready]);

  function setText(next: string | ((text: string) => string)) {
    const previous = storedRef.current;
    const previousText =
      previous.key === key ? previous.text : (readDraftText(key) ?? initialDraft);
    const text = typeof next === 'function' ? next(previousText) : next;
    const updated = {
      key,
      text,
      files: previous.key === key ? previous.files : [],
      ready: previous.key === key && previous.ready,
    };
    storedRef.current = updated;
    saveDraftText(key, text);
    setStored(updated);
  }

  function setFiles(update: (files: DraftAttachment[]) => DraftAttachment[]) {
    const previous = storedRef.current;
    const sameDraft = previous.key === key;
    const previousFiles = sameDraft ? previous.files : [];
    if (!sameDraft || !previous.ready) {
      const updates = pendingFileUpdates.current.get(key) ?? [];
      updates.push(update);
      pendingFileUpdates.current.set(key, updates);
    }
    const updated = {
      key,
      text: sameDraft ? previous.text : (readDraftText(key) ?? initialDraft),
      files: update(previousFiles),
      ready: sameDraft && previous.ready,
    };
    storedRef.current = updated;
    setStored(updated);
  }

  return {
    key,
    text: current.text,
    setText,
    files: current.files,
    setFiles,
    ready: current.ready,
  };
}
