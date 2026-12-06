import { toast } from '@/components/ui/toast';
import i18n from '@/i18n';
import {
  desktopShellCall,
  getDesktopWindowLabel,
  isTauriClient,
} from '@/lib/desktopShell';
import { paths } from '@/lib/paths';
import {
  abandonWorkspaceConfigPanelRequest,
  awaitWorkspaceConfigPanelOutcome,
  createWorkspaceConfigPanelRequest,
  deliverWorkspaceConfigPanelRequestLocally,
  hasWorkspaceConfigPanelConsumer,
  publishWorkspaceConfigPanelRequestRemote,
  WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS,
  type WorkspaceConfigPanelContext,
  type WorkspaceConfigPanelOutcome,
} from '@/lib/workspaceConfigPanelChannel';
import {
  pluginIdForSettingsPath,
  workspaceConfigPanelIdForSettingsPath,
  type WorkspaceConfigPanelId,
} from '@/lib/workspaceConfigPanels';

export type {
  WorkspaceConfigPanelOutcome,
  WorkspaceConfigPanelFailureReason,
} from '@/lib/workspaceConfigPanelChannel';

export type WorkspaceConfigPanelHandoffOptions = {
  /**
   * Router navigation for a window that renders the workspace in the same
   * document (web, or a main window without a mounted workspace). Desktop
   * Settings windows reveal the workspace window instead.
   */
  navigate?: (path: string) => void;
  timeoutMs?: number;
};

export const WORKSPACE_CONFIG_PANEL_HANDOFF_TIMEOUT_MS =
  WORKSPACE_CONFIG_PANEL_REQUESTER_TIMEOUT_MS;

/** A separate Settings window, which has no workspace Dockview of its own. */
export function isDesktopSettingsWindow(): boolean {
  return isTauriClient() && getDesktopWindowLabel().startsWith('settings');
}

/**
 * Where a route that hands a config panel off should land when it cannot stay
 * on its own view: the Settings window keeps General; web and main windows
 * land on the workspace the panel opens in.
 */
export function workspaceConfigPanelHandoffFallbackPath(): string {
  return isDesktopSettingsWindow() ? '/settings/general' : paths.projects();
}

const FAILURE_MESSAGE_KEYS = {
  'no-window': 'noWindow',
  'no-project': 'noProject',
  timeout: 'timeout',
  'storage-error': 'storage',
} as const;

function reportFailure(outcome: WorkspaceConfigPanelOutcome): WorkspaceConfigPanelOutcome {
  if (outcome.status === 'failed') {
    const key =
      FAILURE_MESSAGE_KEYS[outcome.reason as keyof typeof FAILURE_MESSAGE_KEYS] ??
      'generic';
    toast.error(
      i18n.t(`settings:workspaceConfigPanel.failed.${key}`, {
        defaultValue:
          'Could not open this panel. Try again from the workspace.',
      })
    );
  }
  return outcome;
}

/**
 * Opens a workspace config panel from any window and resolves only with the
 * consumer's ACK for this request id (or an explicit failure reason).
 *
 *  - Desktop Settings window: the main process resolves the workspace label
 *    (restricted to Settings callers); the request is published to that label's
 *    slot and waits for its ACK.
 *  - Any other window (web tab, main or app window): the request is delivered
 *    in-document to the registered workspace consumer. With no consumer, the
 *    window navigates to the workspace and the request waits for it.
 */
export async function requestWorkspaceConfigPanel(
  request: {
    panelId: WorkspaceConfigPanelId;
    pluginId?: string | null;
    context?: WorkspaceConfigPanelContext;
  },
  options: WorkspaceConfigPanelHandoffOptions = {}
): Promise<WorkspaceConfigPanelOutcome> {
  const timeoutMs = options.timeoutMs ?? WORKSPACE_CONFIG_PANEL_HANDOFF_TIMEOUT_MS;
  const pluginId = request.pluginId?.trim() || null;
  const context = request.context ?? null;

  if (isDesktopSettingsWindow()) {
    let target: string | null = null;
    try {
      target = await desktopShellCall<string | null>('reveal_workspace_window');
    } catch {
      target = null;
    }
    if (!target) return reportFailure({ status: 'failed', reason: 'no-window' });

    const remoteRequest = createWorkspaceConfigPanelRequest({
      panelId: request.panelId,
      pluginId,
      context,
      target,
    });
    const outcome = awaitWorkspaceConfigPanelOutcome(remoteRequest, {
      remote: true,
      timeoutMs,
    });
    if (!publishWorkspaceConfigPanelRequestRemote(remoteRequest)) {
      abandonWorkspaceConfigPanelRequest(remoteRequest.id, 'storage-error');
    }
    return reportFailure(await outcome);
  }

  const target = getDesktopWindowLabel();
  const localRequest = createWorkspaceConfigPanelRequest({
    panelId: request.panelId,
    pluginId,
    context,
    target,
  });
  const outcome = awaitWorkspaceConfigPanelOutcome(localRequest, {
    remote: false,
    timeoutMs,
  });
  deliverWorkspaceConfigPanelRequestLocally(localRequest);
  if (!hasWorkspaceConfigPanelConsumer(target)) {
    if (options.navigate) {
      options.navigate(paths.projects());
    } else {
      abandonWorkspaceConfigPanelRequest(localRequest.id, 'no-window');
    }
  }
  return reportFailure(await outcome);
}

/**
 * Settings paths `/settings/{agents,skills,mcp}` name workspace panels now.
 * Returns false for every other path so callers keep their own routing.
 */
export function openWorkspaceConfigPanelForSettingsPath(
  path: string,
  options: WorkspaceConfigPanelHandoffOptions = {}
): boolean {
  const panelId = workspaceConfigPanelIdForSettingsPath(path);
  if (!panelId) return false;
  void requestWorkspaceConfigPanel(
    { panelId, pluginId: pluginIdForSettingsPath(path) },
    options
  );
  return true;
}
