import { create } from 'zustand';

export const useLocalGatewayIssueStore = create<{ unavailable: boolean }>()(() => ({
  unavailable: false,
}));
