import { create } from 'zustand';

export type AgentMaintenance = 'reset' | 'delete';

type AgentOverlay = {
  editingId?: string;
  editorSession: number;
  openEditor: (profileId: string) => void;
  closeEditor: () => void;
  maintenance?: { profileId: string; kind: AgentMaintenance };
  confirmMaintenance: (profileId: string, kind: AgentMaintenance) => void;
  closeMaintenance: () => void;
};

/** What is open over the agent's conversation: editor or maintenance confirmation. */
export const useAgentOverlay = create<AgentOverlay>()((set) => ({
  editorSession: 0,
  openEditor: (editingId) =>
    set(({ editorSession }) => ({
      editingId,
      editorSession: editorSession + 1,
      maintenance: undefined,
    })),
  closeEditor: () => set({ editingId: undefined }),
  confirmMaintenance: (profileId, kind) =>
    set({ maintenance: { profileId, kind }, editingId: undefined }),
  closeMaintenance: () => set({ maintenance: undefined }),
}));
