import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, X } from 'lucide-react';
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
  onClose: (id: string) => void;
  onMove: (id: string, position: { x: number; y: number }) => void;
}

interface FloatingWindowFrameProps {
  item: OfficeFloatingWindowItem;
  onFocus: (id: string) => void;
  onMinimize: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, position: { x: number; y: number }) => void;
}

const DEFAULT_WINDOW_WIDTH = 520;
const DEFAULT_WINDOW_HEIGHT = 480;

function FloatingWindowFrame({
  item,
  onFocus,
  onMinimize,
  onClose,
  onMove,
}: FloatingWindowFrameProps) {
  const { t } = useTranslation('panels');
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      if ((event.target as HTMLElement)?.closest('button')) return;
      onFocus(item.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setDragging(true);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: item.position.x,
        originY: item.position.y,
      };
    },
    [item.id, item.position.x, item.position.y, onFocus]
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
      setDragging(false);
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    },
    []
  );

  const width = item.width ?? DEFAULT_WINDOW_WIDTH;
  const height = item.height ?? DEFAULT_WINDOW_HEIGHT;

  return (
    <section
      role="dialog"
      aria-label={item.title}
      data-testid={`office-floating-window-${item.id}`}
      data-window-kind={item.kind}
      onMouseDown={() => onFocus(item.id)}
      style={{
        left: `${item.position.x}px`,
        top: `${item.position.y}px`,
        width: `${width}px`,
        height: `${height}px`,
        zIndex: item.zIndex,
      }}
      className={cn(
        'pointer-events-auto absolute flex max-h-[calc(100%-3rem)] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl',
        dragging && 'select-none'
      )}
    >
      <div
        data-testid={`office-floating-window-header-${item.id}`}
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 active:cursor-grabbing"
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
    </section>
  );
}

/**
 * Thin floating window manager scoped to `Offices`. Supports multiple draggable
 * windows, focus stacking, minimize-to-bottom-dock, restore, and close while
 * reusing the exact same inner React components as `Workspace` Free Tabs.
 */
export function OfficeFloatingWindowHost({
  windows,
  onFocus,
  onMinimize,
  onRestore,
  onClose,
  onMove,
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
          onClose={onClose}
          onMove={onMove}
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
