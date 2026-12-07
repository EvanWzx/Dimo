import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, Minus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  NOOP_PANEL_ACTIONS,
  PanelActionsContext,
  useOptionalPanelActionsContext,
  type PanelActions,
} from '@/contexts/PanelActionsContext';
import { PANEL_IDS } from '@/stores/useLayoutStore';
import {
  useFloatingPopupStore,
  type FloatingDetailPopup,
} from '@/stores/useFloatingPopupStore';
import { buildPreviewPanelParams } from '@/types/panels';
import { cn } from '@/lib/utils';
import './floatingCollabEmbed.css';

const LazySpaceCollectionPanel = lazy(() =>
  import('@/features/collaboration/CollaborationSpaceCollectionPanel').then(
    (module) => ({
      default: module.CollaborationSpaceCollectionDockviewPanel,
    })
  )
);

const LazyMemberSessionPanel = lazy(() =>
  import('@/features/collaboration/CollaborationPreviewDockview').then(
    (module) => ({
      default: module.CollaborationMemberSessionDockviewPanel,
    })
  )
);

const LazyFilePreviewPanel = lazy(
  () => import('@/components/panels/DockviewPreviewPanel')
);

const MIN_POPUP_WIDTH = 360;
const MIN_POPUP_HEIGHT = 320;
const VIEWPORT_PADDING = 16;

type ResizeEdge = 'e' | 's' | 'w' | 'se';

export interface PanelOpenTransformResult {
  panelId: string;
  title: string;
  params?: Record<string, unknown>;
}

interface FloatingPanelActionsBridgeProps {
  /**
   * When true, `openOrFocusPanel` and `openFilePreview` open inside
   * `FloatingDetailPopupHost` instead of routing into Workspace Dockview tabs.
   * When false (e.g. while the user is on the `Workspace` tab), children
   * inherit the host Workspace `PanelActionsContext` unchanged.
   */
  active: boolean;
  transformPanelOpen?: (
    panelId: string,
    title: string,
    params?: Record<string, unknown>
  ) => PanelOpenTransformResult;
  children: ReactNode;
}

export function FloatingPanelActionsBridge({
  active,
  transformPanelOpen,
  children,
}: FloatingPanelActionsBridgeProps) {
  const parentActions = useOptionalPanelActionsContext();
  const transformRef = useRef(transformPanelOpen);
  transformRef.current = transformPanelOpen;

  const bridgedActions = useMemo<PanelActions>(() => {
    const base = parentActions ?? NOOP_PANEL_ACTIONS;
    return {
      ...base,
      openOrFocusPanel: (panelId, title, params) => {
        const transformed = transformRef.current
          ? transformRef.current(panelId, title, params)
          : { panelId, title, params };
        const nextParams = { ...(transformed.params ?? {}) };
        const rawComponent = nextParams.__component;
        const component =
          typeof rawComponent === 'string' && rawComponent.trim()
            ? rawComponent.trim()
            : 'space-collection';
        delete nextParams.__component;
        useFloatingPopupStore.getState().openPopup({
          id: transformed.panelId,
          title: transformed.title,
          component,
          params: nextParams,
          width: component === PANEL_IDS.PREVIEW ? 680 : 600,
          height: component === PANEL_IDS.PREVIEW ? 560 : 600,
        });
      },
      openFilePreview: (filePath, options) => {
        const previewParams = buildPreviewPanelParams(filePath, options);
        const basename = filePath.split(/[/\\]/).pop() || filePath;
        useFloatingPopupStore.getState().openPopup({
          id: `file-preview:${filePath}`,
          title: basename,
          component: PANEL_IDS.PREVIEW,
          params: previewParams as unknown as Record<string, unknown>,
          width: 680,
          height: 560,
        });
        return 'opened';
      },
      closePanel: (panelId) => {
        useFloatingPopupStore.getState().closePopup(panelId);
        base.closePanel(panelId);
      },
      isPanelOpen: (panelId) =>
        useFloatingPopupStore
          .getState()
          .popups.some((popup) => popup.id === panelId) ||
        base.isPanelOpen(panelId),
    };
  }, [parentActions]);

  if (!active) {
    return <>{children}</>;
  }

  return (
    <PanelActionsContext.Provider value={bridgedActions}>
      {children}
    </PanelActionsContext.Provider>
  );
}

function buildFloatingDockviewProps(
  popup: FloatingDetailPopup,
  onClose: (id: string) => void,
  onTitleChange: (id: string, title: string) => void
): IDockviewPanelProps {
  const noopDisposable = () => ({ dispose: () => {} });
  const api = {
    id: popup.id,
    title: popup.title,
    isActive: true,
    isVisible: !popup.minimized,
    isFocused: true,
    width: popup.size.width,
    height: popup.size.height,
    setTitle: (nextTitle: string) => {
      if (typeof nextTitle === 'string' && nextTitle.trim()) {
        onTitleChange(popup.id, nextTitle.trim());
      }
    },
    close: () => onClose(popup.id),
    setActive: () => useFloatingPopupStore.getState().focusPopup(popup.id),
    updateParameters: (nextParams: Record<string, unknown>) => {
      useFloatingPopupStore.getState().openPopup({
        id: popup.id,
        title: popup.title,
        component: popup.component,
        params: { ...popup.params, ...nextParams },
      });
    },
    onDidActiveChange: noopDisposable,
    onDidVisibilityChange: noopDisposable,
    onDidDimensionsChange: noopDisposable,
    onDidFocusChange: noopDisposable,
    onDidParametersChange: noopDisposable,
    onDidTitleChange: noopDisposable,
  };
  return {
    params: popup.params,
    api: api as unknown as IDockviewPanelProps['api'],
    containerApi: {} as unknown as IDockviewPanelProps['containerApi'],
  };
}

function FloatingDetailPopupContent({
  popup,
  onClose,
  onTitleChange,
}: {
  popup: FloatingDetailPopup;
  onClose: (id: string) => void;
  onTitleChange: (id: string, title: string) => void;
}) {
  const { t } = useTranslation('panels');
  const dockviewProps = useMemo(
    () => buildFloatingDockviewProps(popup, onClose, onTitleChange),
    [popup, onClose, onTitleChange]
  );

  const fallback = (
    <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
      {t('floatingPopup.loading')}
    </div>
  );

  if (popup.component === 'space-collection') {
    return (
      <Suspense fallback={fallback}>
        <LazySpaceCollectionPanel
          {...(dockviewProps as IDockviewPanelProps<never>)}
        />
      </Suspense>
    );
  }
  if (popup.component === 'member-session') {
    return (
      <Suspense fallback={fallback}>
        <LazyMemberSessionPanel
          {...(dockviewProps as IDockviewPanelProps<never>)}
        />
      </Suspense>
    );
  }
  if (
    popup.component === 'file-preview' ||
    popup.component === PANEL_IDS.PREVIEW
  ) {
    return (
      <Suspense fallback={fallback}>
        <LazyFilePreviewPanel
          {...(dockviewProps as IDockviewPanelProps<never>)}
        />
      </Suspense>
    );
  }

  return (
    <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
      {t('floatingPopup.unsupported', { component: popup.component })}
    </div>
  );
}

interface FloatingDetailPopupFrameProps {
  popup: FloatingDetailPopup;
  onFocus: (id: string) => void;
  onMinimize: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, position: { x: number; y: number }) => void;
  onResize: (
    id: string,
    rect: { x: number; y: number; width: number; height: number }
  ) => void;
  onTitleChange: (id: string, title: string) => void;
}

function FloatingDetailPopupFrame({
  popup,
  onFocus,
  onMinimize,
  onToggleMaximize,
  onClose,
  onMove,
  onResize,
  onTitleChange,
}: FloatingDetailPopupFrameProps) {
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

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || popup.maximized) return;
      if ((event.target as HTMLElement)?.closest('button')) return;
      onFocus(popup.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setInteracting(true);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: popup.position.x,
        originY: popup.position.y,
      };
    },
    [popup.id, popup.maximized, popup.position.x, popup.position.y, onFocus]
  );

  const handleHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 820;
      const nextX = Math.min(
        Math.max(VIEWPORT_PADDING, drag.originX + (event.clientX - drag.startX)),
        Math.max(VIEWPORT_PADDING, vw - 120)
      );
      const nextY = Math.min(
        Math.max(40, drag.originY + (event.clientY - drag.startY)),
        Math.max(40, vh - 80)
      );
      onMove(popup.id, { x: nextX, y: nextY });
    },
    [popup.id, onMove]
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
      if (event.button !== 0 || popup.maximized) return;
      event.stopPropagation();
      onFocus(popup.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setInteracting(true);
      resizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        originX: popup.position.x,
        originY: popup.position.y,
        originW: popup.size.width,
        originH: popup.size.height,
      };
    },
    [
      onFocus,
      popup.id,
      popup.maximized,
      popup.position.x,
      popup.position.y,
      popup.size.height,
      popup.size.width,
    ]
  );

  const handleResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = resizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 820;

      let x = state.originX;
      const y = state.originY;
      let width = state.originW;
      let height = state.originH;

      if (state.edge === 'e' || state.edge === 'se') {
        width = Math.min(
          Math.max(MIN_POPUP_WIDTH, state.originW + dx),
          vw - x - VIEWPORT_PADDING
        );
      }
      if (state.edge === 'w') {
        const proposedWidth = Math.max(MIN_POPUP_WIDTH, state.originW - dx);
        const clampedX = Math.max(
          VIEWPORT_PADDING,
          state.originX + (state.originW - proposedWidth)
        );
        width = state.originX + state.originW - clampedX;
        x = clampedX;
      }
      if (state.edge === 's' || state.edge === 'se') {
        height = Math.min(
          Math.max(MIN_POPUP_HEIGHT, state.originH + dy),
          vh - y - VIEWPORT_PADDING
        );
      }
      onResize(popup.id, { x, y, width, height });
    },
    [onResize, popup.id]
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

  const frameStyle = popup.maximized
    ? {
        left: `${VIEWPORT_PADDING}px`,
        top: '48px',
        width: `calc(100vw - ${VIEWPORT_PADDING * 2}px)`,
        height: 'calc(100vh - 80px)',
        zIndex: popup.zIndex,
      }
    : {
        left: `${popup.position.x}px`,
        top: `${popup.position.y}px`,
        width: `${popup.size.width}px`,
        height: `${popup.size.height}px`,
        zIndex: popup.zIndex,
      };

  return (
    <section
      role="dialog"
      aria-label={popup.title}
      data-testid={`floating-detail-popup-${popup.id}`}
      data-popup-component={popup.component}
      data-maximized={popup.maximized ? 'true' : 'false'}
      onMouseDown={() => onFocus(popup.id)}
      style={frameStyle}
      className={cn(
        'pointer-events-auto fixed flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl',
        interacting && 'select-none'
      )}
    >
      <div
        data-testid={`floating-detail-header-${popup.id}`}
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
        onDoubleClick={() => onToggleMaximize(popup.id)}
        className={cn(
          'flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2',
          !popup.maximized && 'cursor-grab active:cursor-grabbing'
        )}
      >
        <h2 className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {popup.title}
        </h2>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            data-testid={`floating-detail-minimize-${popup.id}`}
            aria-label={t('offices.windows.minimize')}
            title={t('offices.windows.minimize')}
            onClick={() => onMinimize(popup.id)}
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            data-testid={`floating-detail-maximize-${popup.id}`}
            aria-label={
              popup.maximized
                ? t('offices.windows.restoreSize')
                : t('offices.windows.maximize')
            }
            title={
              popup.maximized
                ? t('offices.windows.restoreSize')
                : t('offices.windows.maximize')
            }
            onClick={() => onToggleMaximize(popup.id)}
          >
            {popup.maximized ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            data-testid={`floating-detail-close-${popup.id}`}
            aria-label={t('offices.windows.close')}
            title={t('offices.windows.close')}
            onClick={() => onClose(popup.id)}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <FloatingPanelActionsBridge active>
        <div className="floating-collab-embed floating-detail-scroll flex min-h-0 flex-1 flex-col overflow-auto">
          <FloatingDetailPopupContent
            popup={popup}
            onClose={onClose}
            onTitleChange={onTitleChange}
          />
        </div>
      </FloatingPanelActionsBridge>

      {!popup.maximized ? (
        <>
          <div
            data-testid={`floating-detail-resize-e-${popup.id}`}
            onPointerDown={startResize('e')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute right-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            data-testid={`floating-detail-resize-w-${popup.id}`}
            onPointerDown={startResize('w')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute left-0 top-10 bottom-3 w-1.5 cursor-ew-resize"
          />
          <div
            data-testid={`floating-detail-resize-s-${popup.id}`}
            onPointerDown={startResize('s')}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize"
          />
          <div
            data-testid={`floating-detail-resize-se-${popup.id}`}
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
 * Global floating popup host for Bot Settings, Desk Group Settings, and
 * detail views opened from non-Workspace tabs (`Offices`, `Kanban`) or
 * floating windows. Supports drag, edge/corner resize, minimize, maximize,
 * and adaptive scrolling while reusing the exact Dockview panel components.
 */
export function FloatingDetailPopupHost() {
  const { t } = useTranslation('panels');
  const popups = useFloatingPopupStore((s) => s.popups);
  const focusPopup = useFloatingPopupStore((s) => s.focusPopup);
  const minimizePopup = useFloatingPopupStore((s) => s.minimizePopup);
  const restorePopup = useFloatingPopupStore((s) => s.restorePopup);
  const toggleMaximizePopup = useFloatingPopupStore(
    (s) => s.toggleMaximizePopup
  );
  const closePopup = useFloatingPopupStore((s) => s.closePopup);
  const movePopup = useFloatingPopupStore((s) => s.movePopup);
  const resizePopup = useFloatingPopupStore((s) => s.resizePopup);
  const updatePopupTitle = useFloatingPopupStore((s) => s.updatePopupTitle);

  if (popups.length === 0) return null;

  const visiblePopups = popups.filter((popup) => !popup.minimized);
  const minimizedPopups = popups.filter((popup) => popup.minimized);

  return (
    <div
      data-testid="floating-detail-popup-host"
      className="pointer-events-none fixed inset-0 z-50"
    >
      {visiblePopups.map((popup) => (
        <FloatingDetailPopupFrame
          key={popup.id}
          popup={popup}
          onFocus={focusPopup}
          onMinimize={minimizePopup}
          onToggleMaximize={toggleMaximizePopup}
          onClose={closePopup}
          onMove={movePopup}
          onResize={resizePopup}
          onTitleChange={updatePopupTitle}
        />
      ))}

      {minimizedPopups.length > 0 ? (
        <div
          data-testid="floating-detail-minimized-bar"
          className="pointer-events-auto fixed bottom-10 left-4 z-50 flex max-w-[calc(100vw-8rem)] flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur"
        >
          {minimizedPopups.map((popup) => (
            <div
              key={popup.id}
              className="flex items-center gap-1 rounded-md border border-border bg-muted/40 pl-2 pr-1 py-0.5 text-2xs text-foreground"
            >
              <button
                type="button"
                data-testid={`floating-detail-restore-${popup.id}`}
                onClick={() => restorePopup(popup.id)}
                className="max-w-44 truncate text-left font-medium hover:text-primary"
                title={t('offices.windows.restore')}
              >
                {popup.title}
              </button>
              <button
                type="button"
                aria-label={t('offices.windows.close')}
                onClick={() => closePopup(popup.id)}
                className="inline-flex h-4 w-4 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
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
