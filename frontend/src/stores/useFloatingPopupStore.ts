import { create } from 'zustand';

export interface FloatingDetailPopup {
  id: string;
  title: string;
  component: string;
  params: Record<string, unknown>;
  minimized: boolean;
  maximized: boolean;
  zIndex: number;
  position: { x: number; y: number };
  size: { width: number; height: number };
}

interface OpenPopupInput {
  id: string;
  title: string;
  component: string;
  params?: Record<string, unknown>;
  width?: number;
  height?: number;
}

interface FloatingPopupState {
  popups: FloatingDetailPopup[];
  nextZIndex: number;
  openPopup: (input: OpenPopupInput) => void;
  focusPopup: (id: string) => void;
  minimizePopup: (id: string) => void;
  restorePopup: (id: string) => void;
  toggleMaximizePopup: (id: string) => void;
  closePopup: (id: string) => void;
  movePopup: (id: string, position: { x: number; y: number }) => void;
  resizePopup: (
    id: string,
    rect: { x: number; y: number; width: number; height: number }
  ) => void;
  updatePopupTitle: (id: string, title: string) => void;
}

const DEFAULT_WIDTH = 560;
const DEFAULT_HEIGHT = 580;

function initialPopupRect(
  count: number,
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT
): { position: { x: number; y: number }; size: { width: number; height: number } } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 820;
  const clampedWidth = Math.min(width, Math.max(360, vw - 48));
  const clampedHeight = Math.min(height, Math.max(340, vh - 96));
  const offset = (count % 5) * 28;
  const x = Math.max(
    24,
    Math.min(
      Math.round((vw - clampedWidth) / 2) + offset,
      vw - clampedWidth - 24
    )
  );
  const y = Math.max(
    56,
    Math.min(
      Math.round((vh - clampedHeight) / 2) + offset,
      vh - clampedHeight - 40
    )
  );
  return {
    position: { x, y },
    size: { width: clampedWidth, height: clampedHeight },
  };
}

export const useFloatingPopupStore = create<FloatingPopupState>((set) => ({
  popups: [],
  nextZIndex: 60,
  openPopup: (input) =>
    set((state) => {
      const zIndex = state.nextZIndex + 1;
      const existing = state.popups.find((p) => p.id === input.id);
      if (existing) {
        return {
          nextZIndex: zIndex,
          popups: state.popups.map((p) =>
            p.id === input.id
              ? {
                  ...p,
                  title: input.title || p.title,
                  component: input.component || p.component,
                  params: input.params ?? p.params,
                  minimized: false,
                  zIndex,
                }
              : p
          ),
        };
      }
      const { position, size } = initialPopupRect(
        state.popups.length,
        input.width,
        input.height
      );
      return {
        nextZIndex: zIndex,
        popups: [
          ...state.popups,
          {
            id: input.id,
            title: input.title,
            component: input.component,
            params: input.params ?? {},
            minimized: false,
            maximized: false,
            zIndex,
            position,
            size,
          },
        ],
      };
    }),
  focusPopup: (id) =>
    set((state) => {
      const target = state.popups.find((p) => p.id === id);
      if (!target) return state;
      const maxZ = state.popups.reduce((m, p) => Math.max(m, p.zIndex), 0);
      if (target.zIndex === maxZ && maxZ > 0) return state;
      const zIndex = state.nextZIndex + 1;
      return {
        nextZIndex: zIndex,
        popups: state.popups.map((p) => (p.id === id ? { ...p, zIndex } : p)),
      };
    }),
  minimizePopup: (id) =>
    set((state) => ({
      popups: state.popups.map((p) =>
        p.id === id ? { ...p, minimized: true } : p
      ),
    })),
  restorePopup: (id) =>
    set((state) => {
      const zIndex = state.nextZIndex + 1;
      return {
        nextZIndex: zIndex,
        popups: state.popups.map((p) =>
          p.id === id ? { ...p, minimized: false, zIndex } : p
        ),
      };
    }),
  toggleMaximizePopup: (id) =>
    set((state) => {
      const zIndex = state.nextZIndex + 1;
      return {
        nextZIndex: zIndex,
        popups: state.popups.map((p) =>
          p.id === id ? { ...p, maximized: !p.maximized, zIndex } : p
        ),
      };
    }),
  closePopup: (id) =>
    set((state) => ({
      popups: state.popups.filter((p) => p.id !== id),
    })),
  movePopup: (id, position) =>
    set((state) => ({
      popups: state.popups.map((p) =>
        p.id === id ? { ...p, position } : p
      ),
    })),
  resizePopup: (id, rect) =>
    set((state) => ({
      popups: state.popups.map((p) =>
        p.id === id
          ? {
              ...p,
              position: { x: rect.x, y: rect.y },
              size: { width: rect.width, height: rect.height },
            }
          : p
      ),
    })),
  updatePopupTitle: (id, title) =>
    set((state) => ({
      popups: state.popups.map((p) => (p.id === id ? { ...p, title } : p)),
    })),
}));
