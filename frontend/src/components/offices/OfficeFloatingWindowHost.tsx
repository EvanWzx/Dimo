import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FloatingMinimizedDock,
  FloatingWindowFrame,
  type FloatingWindowRect,
} from '@/components/shared/FloatingWindowFrame';

export type OfficeFloatingWindowKind =
  | 'desk_chat'
  | 'deliverable_review'
  | 'project_settings'
  | 'settings';

export interface OfficeFloatingWindowItem {
  id: string;
  kind: OfficeFloatingWindowKind;
  title: string;
  subtitle?: string;
  minimized: boolean;
  maximized?: boolean;
  zIndex: number;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  content: ReactNode;
}

interface OfficeFloatingWindowHostProps {
  windows: readonly OfficeFloatingWindowItem[];
  onFocus: (id: string) => void;
  onMinimize: (id: string) => void;
  onRestore: (id: string) => void;
  onToggleMaximize?: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, position: { x: number; y: number }) => void;
  onResize?: (id: string, rect: FloatingWindowRect) => void;
}

const DEFAULT_WINDOW_WIDTH = 540;
const DEFAULT_WINDOW_HEIGHT = 500;

/**
 * Thin floating window manager scoped to `Offices`. Reuses `FloatingWindowFrame`
 * and `FloatingMinimizedDock` for drag, resize, maximize, minimize-to-dock,
 * and restore while mounting the exact same React panels as `Workspace`.
 */
export function OfficeFloatingWindowHost({
  windows,
  onFocus,
  onMinimize,
  onRestore,
  onToggleMaximize,
  onClose,
  onMove,
  onResize,
}: OfficeFloatingWindowHostProps) {
  const { t } = useTranslation('panels');
  if (windows.length === 0) return null;

  const visibleWindows = windows.filter((win) => !win.minimized);
  const minimizedWindows = windows.filter((win) => win.minimized);
  const maxZ = visibleWindows.reduce((acc, w) => Math.max(acc, w.zIndex), 0);

  return (
    <div
      data-testid="office-floating-host"
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
    >
      {visibleWindows.map((win) => (
        <FloatingWindowFrame
          key={win.id}
          ariaLabel={win.title}
          dataWindowKind={win.kind}
          positioning="absolute"
          margin={8}
          viewportTopInset={8}
          position={win.position}
          size={{
            width: win.width ?? DEFAULT_WINDOW_WIDTH,
            height: win.height ?? DEFAULT_WINDOW_HEIGHT,
          }}
          maximized={Boolean(win.maximized)}
          zIndex={win.zIndex}
          isTopMost={win.zIndex === maxZ}
          title={win.title}
          subtitle={win.subtitle}
          frameTestId={`office-floating-window-${win.id}`}
          headerTestId={`office-floating-window-header-${win.id}`}
          minimizeTestId={`office-floating-minimize-${win.id}`}
          maximizeTestId={`office-floating-maximize-${win.id}`}
          closeTestId={`office-floating-close-${win.id}`}
          resizeTestIdPrefix="office-floating-resize"
          resizeTestIdSuffix={win.id}
          onFocus={() => onFocus(win.id)}
          onMove={(pos) => onMove(win.id, pos)}
          onResize={onResize ? (rect) => onResize(win.id, rect) : undefined}
          onMinimize={() => onMinimize(win.id)}
          onToggleMaximize={
            onToggleMaximize ? () => onToggleMaximize(win.id) : undefined
          }
          onClose={() => onClose(win.id)}
        >
          {win.content}
        </FloatingWindowFrame>
      ))}

      <FloatingMinimizedDock
        items={minimizedWindows}
        onRestore={onRestore}
        onClose={onClose}
        dockTestId="office-floating-dock"
        itemTestIdPrefix="office-floating-dock-item"
        restoreTestIdPrefix="office-floating-restore"
        closeTestIdPrefix="office-floating-dock-close"
        ariaLabel={t('offices.windows.dockAria')}
        className="absolute bottom-3 left-3 right-16 z-40"
      />
    </div>
  );
}
