import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ChatModelChoice {
  modelKey: string;
  reasoningEffort?: string;
  fast?: boolean;
}

export const useChatModelStore = create<{ choices: Record<string, ChatModelChoice> }>()(
  persist(() => ({ choices: {} }), { name: 'jian-chat-models' }),
);

export function saveChatModelChoice(key: string, choice: ChatModelChoice) {
  useChatModelStore.setState(({ choices }) => ({ choices: { ...choices, [key]: choice } }));
}
