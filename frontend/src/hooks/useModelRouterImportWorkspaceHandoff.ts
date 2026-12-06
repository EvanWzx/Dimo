import { useEffect, useRef } from 'react';

import {
  getDesktopShell,
  getDesktopWindowLabel,
  hasDesktopShell,
} from '@/lib/desktopShell';
import { requestWorkspaceConfigPanel } from '@/lib/workspaceConfigPanelHandoff';
import { MODEL_ROUTER_IMPORT_EVENT } from '@/pages/settings/useAgentModelRouterImport';
import { PANEL_IDS } from '@/stores/useLayoutStore';

type PendingImportSignal = {
  id?: number;
};

/**
 * Brings the Agent config panel up in the main window when a model router
 * import arrives (including cold-start deep links queued before mount). The
 * import itself (ticket redemption, host confirmation) is performed by the
 * panel's `useAgentModelRouterImport`, which takes the ticket from the
 * main-process queue; this hook only opens the panel that hosts it.
 * The Settings window never hosts the import, so only `main` subscribes.
 */
export function useModelRouterImportWorkspaceHandoff(
  navigate: (path: string) => void
): void {
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    if (!hasDesktopShell() || getDesktopWindowLabel() !== 'main') return;

    let active = true;
    let unlisten: (() => void) | undefined;
    const handledImportIds = new Set<number>();
    const shell = getDesktopShell();

    const openAgentPanelForImport = (payload?: PendingImportSignal | null) => {
      if (!active) return;
      const importId = typeof payload?.id === 'number' ? payload.id : undefined;
      if (importId !== undefined) {
        if (handledImportIds.has(importId)) return;
        handledImportIds.add(importId);
      }

      void requestWorkspaceConfigPanel(
        { panelId: PANEL_IDS.AGENT_CONFIG },
        { navigate: (path) => navigateRef.current(path) }
      ).then((outcome) => {
        if (outcome.status !== 'failed' || outcome.reason === 'superseded') {
          return;
        }
        // No workspace hosted the Agent panel, so nothing will confirm this
        // import. Drop only this ticket (by id when known) so a newer
        // consecutive deep link is never clobbered.
        const args = importId !== undefined ? { id: importId } : undefined;
        void shell
          .invoke('take_pending_model_router_import', args)
          .catch(() => undefined);
      });
    };

    void shell.events
      .listen<PendingImportSignal>(MODEL_ROUTER_IMPORT_EVENT, (payload) => {
        openAgentPanelForImport(payload);
      })
      .then((fn) => {
        if (!active) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => undefined);

    // Cold-start recovery: if a deep link arrived before this hook mounted,
    // peek without consuming so the mounted Agent panel still redeems it.
    void shell
      .invoke<PendingImportSignal | null>('take_pending_model_router_import', {
        peek: true,
      })
      .then((pending) => {
        if (!active || !pending) return;
        openAgentPanelForImport(pending);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}
