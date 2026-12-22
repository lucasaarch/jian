import { create } from 'zustand';

export type AgentSettingsPage = 'channels';
export type AgentMaintenance = 'reset' | 'delete';

type AgentOverlay = {
  /** The page open in the agent's settings; closed without one. */
  settings?: AgentSettingsPage;
  openSettings: (page: AgentSettingsPage) => void;
  editingId?: string;
  editorSession: number;
  openEditor: (profileId: string) => void;
  closeEditor: () => void;
  maintenance?: { profileId: string; kind: AgentMaintenance };
  confirmMaintenance: (profileId: string, kind: AgentMaintenance) => void;
  closeMaintenance: () => void;
  closeSettings: () => void;
};

/** What is open over the agent's conversation: its settings. */
export const useAgentOverlay = create<AgentOverlay>()((set) => ({
  editorSession: 0,
  openSettings: (settings) => set({ settings, editingId: undefined, maintenance: undefined }),
  openEditor: (editingId) =>
    set(({ editorSession }) => ({
      editingId,
      editorSession: editorSession + 1,
      settings: undefined,
      maintenance: undefined,
    })),
  closeEditor: () => set({ editingId: undefined }),
  confirmMaintenance: (profileId, kind) =>
    set({ maintenance: { profileId, kind }, editingId: undefined, settings: undefined }),
  closeMaintenance: () => set({ maintenance: undefined }),
  closeSettings: () => set({ settings: undefined }),
}));
