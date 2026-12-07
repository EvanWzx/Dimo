import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, Minus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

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
  onResize?: (
    id: string,
    rect: { x: number; y: number; width: number; height: number }
  ) => void;
}

interface FloatingWindowFrameProps {
  item: OfficeFloatingWindowItem;
  onFocus: (id: string) => void;
  onMinimize: (id: string) => void;
  onToggleMaximize?: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, position: { x: number; y: number }) => void;
  onResize?: (
    id: string,
    rect: { x: number; y: number; width: number; height: number }
  ) => void;
}

const DEFAULT_WINDOW_WIDTH = 540;
const DEFAULT_WINDOW_HEIGHT = 500;
const MIN_WINDOW_WIDTH = 360;
const MIN_WINDOW_HEIGHT = 320;

type ResizeEdge = 'e' | 'w' | 's' | 'se';

function FloatingWindowFrame({
  item,
  onFocus,
  onMinimize,
  onToggleMaximize,
  onClose,
  onMove,
  onResize,
}: FloatingWindowFrameProps) {
  const { t } = useTranslation('panels');
  const [interacting, setInteracting] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    edge: ResizeEdge;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originW: number;
    originH: number;
  } | null>(null);

  const width = item.width ?? DEFAULT_WINDOW_WIDTH;
  const height = item.height ?? DEFAULT_WINDOW_HEIGHT;
  const isMaximized = Boolean(item.maximized);

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || isMaximized) return;
      if ((event.target as HTMLElement)?.closest('button')) return;
      onFocus(item.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setInteracting(true);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: item.position.x,
        originY: item.position.y,
      };
    },
    [isMaximized, item.id, item.position.x, item.position.y, onFocus]
  );

  const handleHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const nextX = Math.max(8, drag.originX + (event.clientX - drag.startX));
      const nextY = Math.max(8, drag.originY + (event.clientY - drag.startY));
      onMove(item.id, { x: nextX, y: nextY });
    },
    [item.id, onMove]
  );

  const handleHeaderPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setInteracting(false);
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    },
    []
  );

  const startResize = useCallback(
    (edge: ResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || isMaximized || !onResize) return;
      event.stopPropagation();
      onFocus(item.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setInteracting(true);
      resizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        originX: item.position.x,
        originY: item.position.y,
        originW: width,
        originH: height,
      };
    },
    [height, isMaximized, item.id, item.position.x, item.position.y, onFocus, onResize, width]
  );

  const handleResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId || !onResize) return;
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      let nextX = state.originX;
      const nextY = state.originY;
      let nextW = state.originW;
      let nextH = state.originH;

      if (state.edge === 'e' || state.edge === 'se') {
        nextW = Math.max(MIN_WINDOW_WIDTH, state.originW + dx);
      }
      if (state.edge === 'w') {
        const proposedW = Math.max(MIN_WINDOW_WIDTH, state.originW - dx);
        const clampedX = Math.max(8, state.originX + (state.originW - proposedW));
        nextW = state.originX + state.originW - clampedX;
        nextX = clampedX;
      }
      if (state.edge === 's' || state.edge === 'se') {
        nextH = Math.max(MIN_WINDOW_HEIGHT, state.originH + dy);
      }
      onResize(item.id, { x: nextX, y: nextY, width: nextW, height: nextH });
    },
    [item.id, onResize]
  );

  const handleResizeUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      resizeRef.current = null;
      setInteracting(false);
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    },
    []
  );

  const frameStyle = isMaximized
    ? {
        left: '12px',
        top: '12px',
        width: 'calc(100% - 24px)',
        height: 'calc(100% - 24px)',
        zIndex: item.zIndex,
      }
    : {
        left: `${item.position.x}px`,
        top: `${item.position.y}px`,
        width: `${width}px`,
        height: `${height}px`,
        zIndex: item.zIndex,
      };

  return (
    <section
      role="dialog"
      aria-label={item.title}
      data-testid={`office-floating-window-${item.id}`}
      data-window-kind={item.kind}
      data-maximized={isMaximized ? 'true' : 'false'}
      onMouseDown={() => onFocus(item.id)}
      style={frameStyle}
      className={cn(
        'pointer-events-auto absolute flex max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl',
        interacting && 'select-none'
      )}
    >
      <div
        data-testid={`office-floating-window-header-${item.id}`}
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onDoubleClick={() => onToggleMaximize?.(item.id)}
        className={cn(
          'flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2',
          !isMaximized && 'cursor-grab active:cursor-grabbing'
        )}
      >
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xs font-semibold text-foreground">
            {item.title}
          </h2>
          {item.subtitle ? (
            <p className="truncate text-2xs text-muted-foreground">
              {item.subtitle}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            data-testid={`office-floating-minimize-${item.id}`}
            aria-label={t('offices.windows.minimize')}
            title={t('offices.windows.minimize')}
            onClick={() => onMinimize(item.id)}
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>
          {onToggleMaximize ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              data-testid={`office-floating-maximize-${item.id}`}
              aria-label={
                isMaximized
                  ? t('offices.windows.restoreSize')
                  : t('offices.windows.maximize')
              }
              title={
                isMaximized
                  ? t('offices.windows.restoreSize')
                  : t('offices.windows.maximize')
              }
              onClick={() => onToggleMaximize(item.id)}
            >
              {isMaximized ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            data-testid={`office-floating-close-${item.id}`}
            aria-label={t('offices.windows.close')}
            title={t('offices.windows.close')}
            onClick={() => onClose(item.id)}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {item.content}
      </div>

      {!isMaximized && onResize ? (
        <>
          <div
            data-testid={`office-floating-resize-e-${item.id}`}
            onPointerDown={startResize('e')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute right-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            data-testid={`office-floating-resize-w-${item.id}`}
            onPointerDown={startResize('w')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute left-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            data-testid={`office-floating-resize-s-${item.id}`}
            onPointerDown={startResize('s')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize"
          />
          <div
            data-testid={`office-floating-resize-se-${item.id}`}
            onPointerDown={startResize('se')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute right-0 bottom-0 h-3.5 w-3.5 cursor-nwse-resize"
            title={t('offices.windows.resize')}
          />
        </>
      ) : null}
    </section>
  );
}

/**
 * Thin floating window manager scoped to `Offices`. Supports multiple draggable,
 * resizable, maximizable windows, focus stacking, minimize-to-bottom-dock,
 * restore, and close while reusing the exact same inner React components as
 * `Workspace` Free Tabs.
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

  return (
    <div
      data-testid="office-floating-host"
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
    >
      {visibleWindows.map((win) => (
        <FloatingWindowFrame
          key={win.id}
          item={win}
          onFocus={onFocus}
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          onClose={onClose}
          onMove={onMove}
          onResize={onResize}
        />
      ))}

      {minimizedWindows.length > 0 ? (
        <div
          data-testid="office-floating-dock"
          aria-label={t('offices.windows.dockAria')}
          className="pointer-events-auto absolute bottom-3 left-3 right-16 z-40 flex flex-wrap items-center gap-1.5"
        >
          {minimizedWindows.map((win) => (
            <div
              key={win.id}
              data-testid={`office-floating-dock-item-${win.id}`}
              className="flex items-center overflow-hidden rounded-full border border-border bg-background/95 shadow-md backdrop-blur"
            >
              <button
                type="button"
                data-testid={`office-floating-restore-${win.id}`}
                onClick={() => onRestore(win.id)}
                className="max-w-52 truncate px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
              >
                {win.title}
              </button>
              <button
                type="button"
                data-testid={`office-floating-dock-close-${win.id}`}
                aria-label={t('offices.windows.close')}
                onClick={() => onClose(win.id)}
                className="flex h-6 w-6 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
