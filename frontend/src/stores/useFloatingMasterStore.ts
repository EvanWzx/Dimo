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

export interface FloatingMasterPanelSize {
  width: number;
  height: number;
}

export type FloatingMasterSurfaceTab = 'workspace' | 'offices' | 'kanban';

export interface FloatingMasterSurfaceContext {
  activeTab: FloatingMasterSurfaceTab;
  projectId: string | null;
  projectName: string | null;
  stageKey?: string | null;
  stageName?: string | null;
  workId?: string | null;
  workTitle?: string | null;
}

export const DEFAULT_MASTER_TALK_ID = 'default' as const;
export const DEFAULT_MASTER_PANEL_SIZE: FloatingMasterPanelSize = {
  width: 520,
  height: 600,
};

const POSITION_STORAGE_KEY = 'dimo:floating-master-position:v1';
const PANEL_SIZE_STORAGE_KEY = 'dimo:floating-master-panel-size:v1';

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

function readPersistedPanelSize(): FloatingMasterPanelSize {
  if (typeof window === 'undefined') return DEFAULT_MASTER_PANEL_SIZE;
  try {
    const raw = window.localStorage.getItem(PANEL_SIZE_STORAGE_KEY);
    if (!raw) return DEFAULT_MASTER_PANEL_SIZE;
    const parsed = JSON.parse(raw) as Partial<FloatingMasterPanelSize>;
    if (
      typeof parsed?.width === 'number' &&
      Number.isFinite(parsed.width) &&
      parsed.width >= 360 &&
      typeof parsed?.height === 'number' &&
      Number.isFinite(parsed.height) &&
      parsed.height >= 360
    ) {
      return { width: parsed.width, height: parsed.height };
    }
    return DEFAULT_MASTER_PANEL_SIZE;
  } catch {
    return DEFAULT_MASTER_PANEL_SIZE;
  }
}

function writePersistedPanelSize(size: FloatingMasterPanelSize): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PANEL_SIZE_STORAGE_KEY, JSON.stringify(size));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

interface FloatingMasterState {
  open: boolean;
  maximized: boolean;
  position: FloatingOrbPosition | null;
  panelSize: FloatingMasterPanelSize;
  injectedContext: FloatingMasterContext | null;
  activeTalkId: string;
  unreadTalkIds: string[];
  surfaceContext: FloatingMasterSurfaceContext;
  includeLocationContext: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  toggleMaximized: () => void;
  setPosition: (position: FloatingOrbPosition) => void;
  setPanelSize: (size: FloatingMasterPanelSize) => void;
  openWithContext: (context: FloatingMasterContext) => void;
  clearContext: () => void;
  setActiveTalk: (talkId: string) => void;
  markTalkUnread: (talkId: string) => void;
  markTalkRead: (talkId: string) => void;
  clearUnreadTalks: () => void;
  setSurfaceContext: (context: FloatingMasterSurfaceContext) => void;
  patchSurfaceContext: (patch: Partial<FloatingMasterSurfaceContext>) => void;
  setIncludeLocationContext: (include: boolean) => void;
}

const DEFAULT_SURFACE_CONTEXT: FloatingMasterSurfaceContext = {
  activeTab: 'workspace',
  projectId: null,
  projectName: null,
  stageKey: null,
  stageName: null,
  workId: null,
  workTitle: null,
};

export const useFloatingMasterStore = create<FloatingMasterState>((set) => ({
  open: false,
  maximized: false,
  position: readPersistedPosition(),
  panelSize: readPersistedPanelSize(),
  injectedContext: null,
  activeTalkId: DEFAULT_MASTER_TALK_ID,
  unreadTalkIds: [],
  surfaceContext: DEFAULT_SURFACE_CONTEXT,
  includeLocationContext: true,
  setOpen: (open) =>
    set((state) => ({
      open,
      unreadTalkIds: open
        ? state.unreadTalkIds.filter((id) => id !== state.activeTalkId)
        : state.unreadTalkIds,
    })),
  toggle: () =>
    set((state) => {
      const nextOpen = !state.open;
      return {
        open: nextOpen,
        unreadTalkIds: nextOpen
          ? state.unreadTalkIds.filter((id) => id !== state.activeTalkId)
          : state.unreadTalkIds,
      };
    }),
  toggleMaximized: () => set((state) => ({ maximized: !state.maximized })),
  setPosition: (position) => {
    writePersistedPosition(position);
    set({ position });
  },
  setPanelSize: (panelSize) => {
    const next = {
      width: Math.max(360, Math.round(panelSize.width)),
      height: Math.max(360, Math.round(panelSize.height)),
    };
    writePersistedPanelSize(next);
    set({ panelSize: next });
  },
  openWithContext: (context) =>
    set((state) => ({
      open: true,
      injectedContext: context,
      unreadTalkIds: state.unreadTalkIds.filter(
        (id) => id !== state.activeTalkId
      ),
    })),
  clearContext: () => set({ injectedContext: null }),
  setActiveTalk: (talkId) =>
    set((state) => ({
      activeTalkId: talkId || DEFAULT_MASTER_TALK_ID,
      unreadTalkIds: state.unreadTalkIds.filter(
        (id) => id !== (talkId || DEFAULT_MASTER_TALK_ID)
      ),
    })),
  markTalkUnread: (talkId) =>
    set((state) => {
      if (!talkId || state.unreadTalkIds.includes(talkId)) {
        return state;
      }
      return {
        unreadTalkIds: [...state.unreadTalkIds, talkId],
      };
    }),
  markTalkRead: (talkId) =>
    set((state) => {
      if (!state.unreadTalkIds.includes(talkId)) return state;
      return {
        unreadTalkIds: state.unreadTalkIds.filter((id) => id !== talkId),
      };
    }),
  clearUnreadTalks: () => set({ unreadTalkIds: [] }),
  setSurfaceContext: (surfaceContext) => set({ surfaceContext }),
  patchSurfaceContext: (patch) =>
    set((state) => ({
      surfaceContext: { ...state.surfaceContext, ...patch },
    })),
  setIncludeLocationContext: (includeLocationContext) =>
    set({ includeLocationContext }),
}));
