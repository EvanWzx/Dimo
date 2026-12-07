import { lazy, Suspense, useMemo, useRef, type ReactNode } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { useTranslation } from 'react-i18next';
import {
  FloatingMinimizedDock,
  FloatingWindowFrame,
} from '@/components/shared/FloatingWindowFrame';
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

/**
 * Narrow panel adapter bridging a `FloatingDetailPopup` into existing
 * Dockview-compatible panel components without importing Dockview runtime.
 */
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
  const containerApi = {
    getPanel: () => undefined,
    getGroup: () => undefined,
    addGroup: () => undefined,
    onDidActivePanelChange: noopDisposable,
    onDidLayoutChange: noopDisposable,
  };
  return {
    params: popup.params,
    api: api as unknown as IDockviewPanelProps['api'],
    containerApi: containerApi as unknown as IDockviewPanelProps['containerApi'],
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

/**
 * Global floating popup host for Bot Settings, Desk Group Settings, and
 * detail views opened from non-Workspace tabs (`Offices`, `Kanban`) or
 * floating windows. Reuses `FloatingWindowFrame` and `FloatingMinimizedDock`
 * while mounting the exact Dockview panel components.
 */
export function FloatingDetailPopupHost() {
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
  const maxZ = visiblePopups.reduce((acc, p) => Math.max(acc, p.zIndex), 0);

  return (
    <div
      data-testid="floating-detail-popup-host"
      className="pointer-events-none fixed inset-0 z-50"
    >
      {visiblePopups.map((popup) => (
        <FloatingWindowFrame
          key={popup.id}
          ariaLabel={popup.title}
          dataWindowKind={popup.component}
          positioning="fixed"
          margin={16}
          viewportTopInset={44}
          position={popup.position}
          size={popup.size}
          maximized={popup.maximized}
          zIndex={popup.zIndex}
          isTopMost={popup.zIndex === maxZ}
          title={popup.title}
          frameTestId={`floating-detail-popup-${popup.id}`}
          headerTestId={`floating-detail-header-${popup.id}`}
          minimizeTestId={`floating-detail-minimize-${popup.id}`}
          maximizeTestId={`floating-detail-maximize-${popup.id}`}
          closeTestId={`floating-detail-close-${popup.id}`}
          resizeTestIdPrefix="floating-detail-resize"
          resizeTestIdSuffix={popup.id}
          onFocus={() => focusPopup(popup.id)}
          onMove={(pos) => movePopup(popup.id, pos)}
          onResize={(rect) => resizePopup(popup.id, rect)}
          onMinimize={() => minimizePopup(popup.id)}
          onToggleMaximize={() => toggleMaximizePopup(popup.id)}
          onClose={() => closePopup(popup.id)}
        >
          <FloatingPanelActionsBridge active>
            <div className="floating-collab-embed floating-detail-scroll flex min-h-0 flex-1 flex-col overflow-auto">
              <FloatingDetailPopupContent
                popup={popup}
                onClose={closePopup}
                onTitleChange={updatePopupTitle}
              />
            </div>
          </FloatingPanelActionsBridge>
        </FloatingWindowFrame>
      ))}

      <FloatingMinimizedDock
        items={minimizedPopups}
        onRestore={restorePopup}
        onClose={closePopup}
        dockTestId="floating-detail-minimized-bar"
        restoreTestIdPrefix="floating-detail-restore"
        className="fixed bottom-10 left-4 z-50 max-w-[calc(100vw-8rem)] rounded-lg border border-border bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur"
      />
    </div>
  );
}
