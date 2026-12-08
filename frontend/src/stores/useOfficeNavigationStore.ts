import { create } from 'zustand';

export interface OfficeFocusTarget {
  projectId: string;
  stageId?: string | null;
  stageKey?: string | null;
  workId?: string | null;
  workItemId?: string | null;
  nonce: number;
}

interface OfficeNavigationState {
  pendingFocus: OfficeFocusTarget | null;
  pendingWorkspaceInboxNonce: number;
  requestFocusInOffices: (target: Omit<OfficeFocusTarget, 'nonce'>) => void;
  clearPendingFocus: (nonce: number) => void;
  requestOpenWorkspaceInbox: () => void;
  clearPendingWorkspaceInbox: (nonce: number) => void;
}

let nextFocusNonce = 1;
let nextInboxNonce = 1;

export const useOfficeNavigationStore = create<OfficeNavigationState>(
  (set) => ({
    pendingFocus: null,
    pendingWorkspaceInboxNonce: 0,
    requestFocusInOffices: (target) =>
      set({
        pendingFocus: {
          ...target,
          nonce: (nextFocusNonce += 1),
        },
      }),
    clearPendingFocus: (nonce) =>
      set((state) =>
        state.pendingFocus?.nonce === nonce ? { pendingFocus: null } : state
      ),
    requestOpenWorkspaceInbox: () =>
      set({
        pendingWorkspaceInboxNonce: (nextInboxNonce += 1),
      }),
    clearPendingWorkspaceInbox: (nonce) =>
      set((state) =>
        state.pendingWorkspaceInboxNonce === nonce
          ? { pendingWorkspaceInboxNonce: 0 }
          : state
      ),
  })
);
