import { create } from 'zustand';

export type FloatingMasterContextKind =
  | 'project'
  | 'desk'
  | 'deliverable'
  | 'work_item';

export interface FloatingMasterContext {
  kind: FloatingMasterContextKind;
  projectId?: string;
  projectName?: string;
  stageKey?: string;
  stageName?: string;
  workId?: string;
  workTitle?: string;
  workItemId?: string;
  artifactId?: string;
  artifactPath?: string;
  title: string;
  summary?: string;
  promptPrefill?: string;
}

export interface FloatingOrbPosition {
  x: number;
  y: number;
}

const POSITION_STORAGE_KEY = 'dimo:floating-master-position:v1';

function readPersistedPosition(): FloatingOrbPosition | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(POSITION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FloatingOrbPosition>;
    if (
      typeof parsed?.x === 'number' &&
      Number.isFinite(parsed.x) &&
      typeof parsed?.y === 'number' &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
    return null;
  } catch {
    return null;
  }
}

function writePersistedPosition(position: FloatingOrbPosition | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!position) {
      window.localStorage.removeItem(POSITION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(
        POSITION_STORAGE_KEY,
        JSON.stringify(position)
      );
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

interface FloatingMasterState {
  open: boolean;
  position: FloatingOrbPosition | null;
  injectedContext: FloatingMasterContext | null;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setPosition: (position: FloatingOrbPosition) => void;
  openWithContext: (context: FloatingMasterContext) => void;
  clearContext: () => void;
}

export const useFloatingMasterStore = create<FloatingMasterState>((set) => ({
  open: false,
  position: readPersistedPosition(),
  injectedContext: null,
  setOpen: (open) => set({ open }),
  toggle: () => set((state) => ({ open: !state.open })),
  setPosition: (position) => {
    writePersistedPosition(position);
    set({ position });
  },
  openWithContext: (context) =>
    set({
      open: true,
      injectedContext: context,
    }),
  clearContext: () => set({ injectedContext: null }),
}));
