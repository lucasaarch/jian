import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ChatModelChoice {
  modelKey: string;
  reasoningEffort?: string;
  fast?: boolean;
}

interface DraftModelChoice {
  choice: ChatModelChoice;
  defaultModelKey: string | null;
}

export const useChatModelStore = create<{
  choices: Record<string, ChatModelChoice>;
  draftChoices: Record<string, DraftModelChoice>;
}>()(persist(() => ({ choices: {}, draftChoices: {} }), { name: 'jian-chat-models' }));

/** Keep a manual draft choice while the effective Gateway default is the one it overrides. */
export function draftModelChoice(
  saved: DraftModelChoice | undefined,
  defaultModelKey: string | null,
  fallback?: ChatModelChoice,
) {
  if (saved?.defaultModelKey === defaultModelKey) return saved.choice;
  return defaultModelKey ? { modelKey: defaultModelKey } : fallback;
}

export function saveChatModelChoice(
  key: string,
  choice: ChatModelChoice,
  defaultModelKey?: string | null,
) {
  useChatModelStore.setState(({ choices, draftChoices }) => ({
    choices: { ...choices, [key]: choice },
    draftChoices:
      defaultModelKey === undefined
        ? draftChoices
        : { ...draftChoices, [key]: { choice, defaultModelKey } },
  }));
}
