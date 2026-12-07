import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, Minus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type FloatingResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'se';

export interface FloatingWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FloatingWindowBounds {
  minX: number;
  minY: number;
  maxWidth: number;
  maxHeight: number;
}

function resolveBounds(
  positioning: 'fixed' | 'absolute',
  sectionEl: HTMLElement | null,
  viewportTopInset: number,
  margin: number
): FloatingWindowBounds {
  if (positioning === 'absolute') {
    const parent = sectionEl?.parentElement;
    const w = parent?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
    const h = parent?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 820);
    return {
      minX: 8,
      minY: 8,
      maxWidth: Math.max(360, w),
      maxHeight: Math.max(320, h),
    };
  }
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 820;
  return {
    minX: margin,
    minY: viewportTopInset,
    maxWidth: vw - margin,
    maxHeight: vh - margin,
  };
}

export function clampFloatingWindowRect(
  rect: FloatingWindowRect,
  bounds: FloatingWindowBounds,
  minWidth: number,
  minHeight: number
): FloatingWindowRect {
  const width = Math.max(
    minWidth,
    Math.min(rect.width, Math.max(minWidth, bounds.maxWidth - bounds.minX))
  );
  const height = Math.max(
    minHeight,
    Math.min(rect.height, Math.max(minHeight, bounds.maxHeight - bounds.minY))
  );
  const x = Math.min(
    Math.max(bounds.minX, rect.x),
    Math.max(bounds.minX, bounds.maxWidth - width)
  );
  const y = Math.min(
    Math.max(bounds.minY, rect.y),
    Math.max(bounds.minY, bounds.maxHeight - height)
  );
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

interface FloatingWindowFrameProps {
  ariaLabel: string;
  dataWindowKind?: string;
  position: { x: number; y: number };
  size: { width: number; height: number };
  minWidth?: number;
  minHeight?: number;
  positioning?: 'fixed' | 'absolute';
  viewportTopInset?: number;
  margin?: number;
  maximized?: boolean;
  zIndex?: number;
  isTopMost?: boolean;
  title?: string;
  subtitle?: string;
  renderHeader?: (dragHandlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => void;
  }) => ReactNode;
  onFocus?: () => void;
  onMove: (position: { x: number; y: number }) => void;
  onResize?: (rect: FloatingWindowRect) => void;
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
  children: ReactNode;
  className?: string;
  frameTestId?: string;
  headerTestId?: string;
  minimizeTestId?: string;
  maximizeTestId?: string;
  closeTestId?: string;
  resizeTestIdPrefix?: string;
  resizeTestIdSuffix?: string;
  enableTopEdges?: boolean;
}

/**
 * Shared floating window chrome used across Offices floating windows,
 * global detail popups (Bot Settings / Group Settings), and Floating Master.
 * Supports bounded header dragging, 6-edge/corner anchored resizing,
 * pointercancel/lostpointercapture cleanup, viewport-resize clamping, maximize/restore,
 * and minimize/close controls.
 */
export function FloatingWindowFrame({
  ariaLabel,
  dataWindowKind,
  position,
  size,
  minWidth = 360,
  minHeight = 320,
  positioning = 'fixed',
  viewportTopInset = 44,
  margin = 16,
  maximized = false,
  zIndex = 50,
  isTopMost = false,
  title,
  subtitle,
  renderHeader,
  onFocus,
  onMove,
  onResize,
  onMinimize,
  onToggleMaximize,
  onClose,
  children,
  className,
  frameTestId,
  headerTestId,
  minimizeTestId,
  maximizeTestId,
  closeTestId,
  resizeTestIdPrefix = 'floating-window-resize',
  resizeTestIdSuffix = '',
  enableTopEdges = false,
}: FloatingWindowFrameProps) {
  const { t } = useTranslation('panels');
  const sectionRef = useRef<HTMLElement | null>(null);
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
    edge: FloatingResizeEdge;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originW: number;
    originH: number;
  } | null>(null);

  // Re-clamp window rect whenever viewport shrinks so floating windows never disappear off-screen.
  const rectRef = useRef({ position, size, minWidth, minHeight, maximized });
  rectRef.current = { position, size, minWidth, minHeight, maximized };
  useEffect(() => {
    const handleViewportResize = () => {
      const curr = rectRef.current;
      if (curr.maximized) return;
      const bounds = resolveBounds(
        positioning,
        sectionRef.current,
        viewportTopInset,
        margin
      );
      const clamped = clampFloatingWindowRect(
        {
          x: curr.position.x,
          y: curr.position.y,
          width: curr.size.width,
          height: curr.size.height,
        },
        bounds,
        curr.minWidth,
        curr.minHeight
      );
      if (
        clamped.x !== curr.position.x ||
        clamped.y !== curr.position.y ||
        clamped.width !== curr.size.width ||
        clamped.height !== curr.size.height
      ) {
        if (onResize) {
          onResize(clamped);
        } else {
          onMove({ x: clamped.x, y: clamped.y });
        }
      }
    };
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, [margin, onMove, onResize, positioning, viewportTopInset]);

  const handleMouseDown = useCallback(() => {
    if (!isTopMost) {
      onFocus?.();
    }
  }, [isTopMost, onFocus]);

  const endDrag = useCallback((el?: HTMLElement | null, pointerId?: number) => {
    dragRef.current = null;
    setInteracting(false);
    if (el && typeof pointerId === 'number') {
      try {
        if (el.hasPointerCapture?.(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release failures when element already detached.
      }
    }
  }, []);

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || maximized) return;
      if ((event.target as HTMLElement)?.closest('button, input, textarea, [data-no-drag="true"]')) {
        return;
      }
      if (!isTopMost) onFocus?.();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setInteracting(true);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: position.x,
        originY: position.y,
      };
    },
    [isTopMost, maximized, onFocus, position.x, position.y]
  );

  const handleHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const bounds = resolveBounds(
        positioning,
        sectionRef.current,
        viewportTopInset,
        margin
      );
      const nextX = Math.min(
        Math.max(bounds.minX, drag.originX + (event.clientX - drag.startX)),
        Math.max(bounds.minX, bounds.maxWidth - Math.min(size.width, bounds.maxWidth - bounds.minX))
      );
      const nextY = Math.min(
        Math.max(bounds.minY, drag.originY + (event.clientY - drag.startY)),
        Math.max(bounds.minY, bounds.maxHeight - 72)
      );
      onMove({ x: Math.round(nextX), y: Math.round(nextY) });
    },
    [margin, onMove, positioning, size.width, viewportTopInset]
  );

  const handleHeaderPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      endDrag(event.currentTarget, event.pointerId);
    },
    [endDrag]
  );

  const handleHeaderPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      endDrag(event.currentTarget, event.pointerId);
    },
    [endDrag]
  );

  const handleHeaderLostCapture = useCallback(() => {
    if (dragRef.current) {
      endDrag();
    }
  }, [endDrag]);

  const endResize = useCallback((el?: HTMLElement | null, pointerId?: number) => {
    resizeRef.current = null;
    setInteracting(false);
    if (el && typeof pointerId === 'number') {
      try {
        if (el.hasPointerCapture?.(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release failures when element already detached.
      }
    }
  }, []);

  const startResize = useCallback(
    (edge: FloatingResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || maximized || !onResize) return;
      event.stopPropagation();
      if (!isTopMost) onFocus?.();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setInteracting(true);
      resizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        originX: position.x,
        originY: position.y,
        originW: size.width,
        originH: size.height,
      };
    },
    [isTopMost, maximized, onFocus, onResize, position.x, position.y, size.height, size.width]
  );

  const handleResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId || !onResize) return;
      const bounds = resolveBounds(
        positioning,
        sectionRef.current,
        viewportTopInset,
        margin
      );
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;

      let x = state.originX;
      let y = state.originY;
      let width = state.originW;
      let height = state.originH;

      const rightEdge = state.originX + state.originW;
      const bottomEdge = state.originY + state.originH;

      if (state.edge === 'e' || state.edge === 'se') {
        width = Math.min(
          Math.max(minWidth, state.originW + dx),
          Math.max(minWidth, bounds.maxWidth - x)
        );
      }
      if (state.edge === 'w' || state.edge === 'nw') {
        const clampedX = Math.max(bounds.minX, state.originX + dx);
        const clampedWidth = Math.max(minWidth, rightEdge - clampedX);
        x = rightEdge - clampedWidth;
        width = clampedWidth;
      }
      if (state.edge === 's' || state.edge === 'se') {
        height = Math.min(
          Math.max(minHeight, state.originH + dy),
          Math.max(minHeight, bounds.maxHeight - y)
        );
      }
      if (state.edge === 'n' || state.edge === 'nw') {
        const clampedY = Math.max(bounds.minY, state.originY + dy);
        const clampedHeight = Math.max(minHeight, bottomEdge - clampedY);
        y = bottomEdge - clampedHeight;
        height = clampedHeight;
      }

      onResize({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      });
    },
    [margin, minHeight, minWidth, onResize, positioning, viewportTopInset]
  );

  const handleResizeUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      endResize(event.currentTarget, event.pointerId);
    },
    [endResize]
  );

  const handleResizeCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      endResize(event.currentTarget, event.pointerId);
    },
    [endResize]
  );

  const handleResizeLostCapture = useCallback(() => {
    if (resizeRef.current) {
      endResize();
    }
  }, [endResize]);

  const frameStyle = maximized
    ? positioning === 'fixed'
      ? {
          left: `${margin}px`,
          top: '48px',
          width: `calc(100vw - ${margin * 2}px)`,
          height: 'calc(100vh - 80px)',
          zIndex,
        }
      : {
          left: '12px',
          top: '12px',
          width: 'calc(100% - 24px)',
          height: 'calc(100% - 24px)',
          zIndex,
        }
    : {
        left: `${position.x}px`,
        top: `${position.y}px`,
        width: `${size.width}px`,
        height: `${size.height}px`,
        zIndex,
      };

  const resizeId = (edge: FloatingResizeEdge) =>
    resizeTestIdSuffix
      ? `${resizeTestIdPrefix}-${edge}-${resizeTestIdSuffix}`
      : `${resizeTestIdPrefix}-${edge}`;

  return (
    <section
      ref={sectionRef}
      role="dialog"
      aria-label={ariaLabel}
      data-testid={frameTestId}
      data-window-kind={dataWindowKind}
      data-maximized={maximized ? 'true' : 'false'}
      onMouseDown={handleMouseDown}
      style={frameStyle}
      className={cn(
        'pointer-events-auto flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl',
        positioning === 'fixed' ? 'fixed' : 'absolute max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)]',
        interacting && 'select-none',
        className
      )}
    >
      {renderHeader ? (
        renderHeader({
          onPointerDown: handleHeaderPointerDown,
          onPointerMove: handleHeaderPointerMove,
          onPointerUp: handleHeaderPointerUp,
          onPointerCancel: handleHeaderPointerCancel,
          onLostPointerCapture: handleHeaderLostCapture,
        })
      ) : (
        <div
          data-testid={headerTestId}
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerUp}
          onPointerCancel={handleHeaderPointerCancel}
          onLostPointerCapture={handleHeaderLostCapture}
          onDoubleClick={onToggleMaximize}
          className={cn(
            'flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2',
            !maximized && 'cursor-grab active:cursor-grabbing'
          )}
        >
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xs font-semibold text-foreground">
              {title}
            </h2>
            {subtitle ? (
              <p className="truncate text-2xs text-muted-foreground">
                {subtitle}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {onMinimize ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                data-testid={minimizeTestId}
                aria-label={t('offices.windows.minimize')}
                title={t('offices.windows.minimize')}
                onClick={onMinimize}
              >
                <Minus className="h-3.5 w-3.5" />
              </Button>
            ) : null}
            {onToggleMaximize ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                data-testid={maximizeTestId}
                aria-label={
                  maximized
                    ? t('offices.windows.restoreSize')
                    : t('offices.windows.maximize')
                }
                title={
                  maximized
                    ? t('offices.windows.restoreSize')
                    : t('offices.windows.maximize')
                }
                onClick={onToggleMaximize}
              >
                {maximized ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </Button>
            ) : null}
            {onClose ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                data-testid={closeTestId}
                aria-label={t('offices.windows.close')}
                title={t('offices.windows.close')}
                onClick={onClose}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>

      {!maximized && onResize ? (
        <>
          <div
            data-testid={resizeId('e')}
            onPointerDown={startResize('e')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeCancel}
            onLostPointerCapture={handleResizeLostCapture}
            className="absolute right-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            data-testid={resizeId('w')}
            onPointerDown={startResize('w')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeCancel}
            onLostPointerCapture={handleResizeLostCapture}
            className="absolute left-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            data-testid={resizeId('s')}
            onPointerDown={startResize('s')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeCancel}
            onLostPointerCapture={handleResizeLostCapture}
            className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize"
          />
          <div
            data-testid={resizeId('se')}
            onPointerDown={startResize('se')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeCancel}
            onLostPointerCapture={handleResizeLostCapture}
            className="absolute right-0 bottom-0 h-3.5 w-3.5 cursor-nwse-resize"
            title={t('offices.windows.resize')}
          />
          {enableTopEdges ? (
            <>
              <div
                data-testid={resizeId('n')}
                onPointerDown={startResize('n')}
                onPointerMove={handleResizeMove}
                onPointerUp={handleResizeUp}
                onPointerCancel={handleResizeCancel}
                onLostPointerCapture={handleResizeLostCapture}
                className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize"
              />
              <div
                data-testid={resizeId('nw')}
                onPointerDown={startResize('nw')}
                onPointerMove={handleResizeMove}
                onPointerUp={handleResizeUp}
                onPointerCancel={handleResizeCancel}
                onLostPointerCapture={handleResizeLostCapture}
                className="absolute left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize"
                title={t('offices.windows.resize')}
              />
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

interface FloatingMinimizedDockItem {
  id: string;
  title: string;
}

interface FloatingMinimizedDockProps {
  items: readonly FloatingMinimizedDockItem[];
  onRestore: (id: string) => void;
  onClose: (id: string) => void;
  dockTestId: string;
  itemTestIdPrefix?: string;
  restoreTestIdPrefix: string;
  closeTestIdPrefix?: string;
  ariaLabel?: string;
  className?: string;
}

export function FloatingMinimizedDock({
  items,
  onRestore,
  onClose,
  dockTestId,
  itemTestIdPrefix,
  restoreTestIdPrefix,
  closeTestIdPrefix,
  ariaLabel,
  className,
}: FloatingMinimizedDockProps) {
  const { t } = useTranslation('panels');
  if (items.length === 0) return null;

  return (
    <div
      data-testid={dockTestId}
      aria-label={ariaLabel}
      className={cn(
        'pointer-events-auto flex flex-wrap items-center gap-1.5',
        className
      )}
    >
      {items.map((item) => (
        <div
          key={item.id}
          data-testid={
            itemTestIdPrefix ? `${itemTestIdPrefix}-${item.id}` : undefined
          }
          className="flex items-center overflow-hidden rounded-full border border-border bg-background/95 shadow-md backdrop-blur"
        >
          <button
            type="button"
            data-testid={`${restoreTestIdPrefix}-${item.id}`}
            onClick={() => onRestore(item.id)}
            className="max-w-52 truncate px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
            title={t('offices.windows.restore')}
          >
            {item.title}
          </button>
          <button
            type="button"
            data-testid={
              closeTestIdPrefix ? `${closeTestIdPrefix}-${item.id}` : undefined
            }
            aria-label={t('offices.windows.close')}
            onClick={() => onClose(item.id)}
            className="flex h-6 w-6 items-center justify-center text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
