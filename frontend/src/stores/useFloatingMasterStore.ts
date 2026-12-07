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

function removeTalkFromWorkspaceMap(
  map: Record<string, string[]>,
  workspaceId: string | null | undefined,
  talkId: string
): Record<string, string[]> {
  if (!workspaceId) return map;
  const current = map[workspaceId];
  if (!current || !current.includes(talkId)) return map;
  const next = current.filter((id) => id !== talkId);
  return {
    ...map,
    [workspaceId]: next,
  };
}

interface FloatingMasterState {
  open: boolean;
  maximized: boolean;
  position: FloatingOrbPosition | null;
  panelPosition: FloatingOrbPosition | null;
  panelSize: FloatingMasterPanelSize;
  injectedContext: FloatingMasterContext | null;
  injectedContextNonce: number;
  activeTalkId: string;
  activeWorkspaceId: string | null;
  unreadTalkIdsByWorkspace: Record<string, string[]>;
  surfaceContext: FloatingMasterSurfaceContext;
  includeLocationContext: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  toggleMaximized: () => void;
  setPosition: (position: FloatingOrbPosition) => void;
  setPanelPosition: (position: FloatingOrbPosition | null) => void;
  setPanelSize: (size: FloatingMasterPanelSize) => void;
  setActiveWorkspaceId: (workspaceId: string | null) => void;
  openWithContext: (context: FloatingMasterContext) => void;
  clearContext: () => void;
  setActiveTalk: (talkId: string) => void;
  markTalkUnread: (workspaceId: string, talkId: string) => void;
  markTalkRead: (workspaceId: string, talkId: string) => void;
  syncWorkspaceUnreadTalks: (workspaceId: string, talkIds: string[]) => void;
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
  panelPosition: null,
  panelSize: readPersistedPanelSize(),
  injectedContext: null,
  injectedContextNonce: 0,
  activeTalkId: DEFAULT_MASTER_TALK_ID,
  activeWorkspaceId: null,
  unreadTalkIdsByWorkspace: {},
  surfaceContext: DEFAULT_SURFACE_CONTEXT,
  includeLocationContext: true,
  setOpen: (open) =>
    set((state) => ({
      open,
      unreadTalkIdsByWorkspace: open
        ? removeTalkFromWorkspaceMap(
            state.unreadTalkIdsByWorkspace,
            state.activeWorkspaceId,
            state.activeTalkId
          )
        : state.unreadTalkIdsByWorkspace,
    })),
  toggle: () =>
    set((state) => {
      const nextOpen = !state.open;
      return {
        open: nextOpen,
        unreadTalkIdsByWorkspace: nextOpen
          ? removeTalkFromWorkspaceMap(
              state.unreadTalkIdsByWorkspace,
              state.activeWorkspaceId,
              state.activeTalkId
            )
          : state.unreadTalkIdsByWorkspace,
      };
    }),
  toggleMaximized: () => set((state) => ({ maximized: !state.maximized })),
  setPosition: (position) => {
    writePersistedPosition(position);
    // Reset explicit panelPosition when orb moves so panel re-anchors beside orb cleanly.
    set({ position, panelPosition: null });
  },
  setPanelPosition: (panelPosition) => set({ panelPosition }),
  setPanelSize: (panelSize) => {
    const next = {
      width: Math.max(360, Math.round(panelSize.width)),
      height: Math.max(360, Math.round(panelSize.height)),
    };
    writePersistedPanelSize(next);
    set({ panelSize: next });
  },
  setActiveWorkspaceId: (workspaceId) =>
    set((state) =>
      state.activeWorkspaceId === workspaceId
        ? state
        : {
            activeWorkspaceId: workspaceId,
            activeTalkId: DEFAULT_MASTER_TALK_ID,
          }
    ),
  openWithContext: (context) =>
    set((state) => ({
      open: true,
      injectedContext: context,
      injectedContextNonce: state.injectedContextNonce + 1,
      unreadTalkIdsByWorkspace: removeTalkFromWorkspaceMap(
        state.unreadTalkIdsByWorkspace,
        state.activeWorkspaceId,
        state.activeTalkId
      ),
    })),
  clearContext: () => set({ injectedContext: null }),
  setActiveTalk: (talkId) =>
    set((state) => {
      const resolved = talkId || DEFAULT_MASTER_TALK_ID;
      return {
        activeTalkId: resolved,
        unreadTalkIdsByWorkspace: removeTalkFromWorkspaceMap(
          state.unreadTalkIdsByWorkspace,
          state.activeWorkspaceId,
          resolved
        ),
      };
    }),
  markTalkUnread: (workspaceId, talkId) =>
    set((state) => {
      if (!workspaceId || !talkId) return state;
      const existing = state.unreadTalkIdsByWorkspace[workspaceId] ?? [];
      if (existing.includes(talkId)) return state;
      return {
        unreadTalkIdsByWorkspace: {
          ...state.unreadTalkIdsByWorkspace,
          [workspaceId]: [...existing, talkId],
        },
      };
    }),
  markTalkRead: (workspaceId, talkId) =>
    set((state) => ({
      unreadTalkIdsByWorkspace: removeTalkFromWorkspaceMap(
        state.unreadTalkIdsByWorkspace,
        workspaceId,
        talkId
      ),
    })),
  syncWorkspaceUnreadTalks: (workspaceId, talkIds) =>
    set((state) => {
      if (!workspaceId) return state;
      const unique = Array.from(new Set(talkIds.filter(Boolean)));
      return {
        unreadTalkIdsByWorkspace: {
          ...state.unreadTalkIdsByWorkspace,
          [workspaceId]: unique,
        },
      };
    }),
  setSurfaceContext: (surfaceContext) => set({ surfaceContext }),
  patchSurfaceContext: (patch) =>
    set((state) => ({
      surfaceContext: { ...state.surfaceContext, ...patch },
    })),
  setIncludeLocationContext: (includeLocationContext) =>
    set({ includeLocationContext }),
}));
