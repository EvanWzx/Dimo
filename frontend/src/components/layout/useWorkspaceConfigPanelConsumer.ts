import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import type { DockviewApi } from 'dockview-react';

import { AGENT_SETTINGS_FOCUS_KEY } from '@/features/agent-management/agentSettingsFocus';
import { paths } from '@/lib/paths';
import {
  registerWorkspaceConfigPanelConsumer,
  type WorkspaceConfigPanelContext,
  type WorkspaceConfigPanelFailureReason,
  type WorkspaceConfigPanelOutcome,
  type WorkspaceConfigPanelRequest,
  type WorkspaceConfigPanelSettle,
} from '@/lib/workspaceConfigPanelChannel';
import {
  AGENT_CONFIG_FOCUS_EVENT,
  getWorkspaceConfigPanelPluginFocus,
  setWorkspaceConfigPanelPluginFocus,
  type WorkspaceConfigPanelId,
} from '@/lib/workspaceConfigPanels';
import { PANEL_IDS } from '@/stores/useLayoutStore';
import { useWindowProjectsStore } from '@/stores/useWindowProjectsStore';

export type WorkspaceConfigPanelConsumerOptions = {
  /** Label of the window this shell runs in; only requests targeted at it are claimed. */
  windowLabel: string;
  hasProject: boolean;
  projectId: string | null;
  /** Effective workspace surface: `workspace`, `kanban`, `offices`, ... */
  activeTab: string;
  /** Dockview API only once it is really ready; null before that. */
  readyDockviewApi: DockviewApi | null;
  openPanel: (panelId: string, title: string) => void;
  showWorkspaceTab: () => void;
  revealEditorArea: () => void;
};

type PendingEntry = {
  request: WorkspaceConfigPanelRequest;
  settle: WorkspaceConfigPanelSettle;
  contextKey: string;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | undefined;
};

type AgentFocusWrite = { previous: string | null; written: string };

function contextKeyOf(request: WorkspaceConfigPanelRequest): string {
  return JSON.stringify({
    panelId: request.panelId,
    pluginId: request.pluginId,
    context: request.context,
  });
}

function writeAgentFocus(context: WorkspaceConfigPanelContext): AgentFocusWrite | 'failed' | null {
  if (!context) return null;
  const written = JSON.stringify({
    agentId: context.agentId,
    focusDiagnostics: context.focusDiagnostics,
  });
  try {
    const previous = localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY);
    localStorage.setItem(AGENT_SETTINGS_FOCUS_KEY, written);
    return { previous, written };
  } catch {
    return 'failed';
  }
}

/** Restores the focus this attempt wrote, but only if nothing newer replaced it. */
function rollbackAgentFocus(write: AgentFocusWrite | null): void {
  if (!write) return;
  try {
    if (localStorage.getItem(AGENT_SETTINGS_FOCUS_KEY) !== write.written) return;
    if (write.previous === null) {
      localStorage.removeItem(AGENT_SETTINGS_FOCUS_KEY);
    } else {
      localStorage.setItem(AGENT_SETTINGS_FOCUS_KEY, write.previous);
    }
  } catch {
    // Storage refused: the focus is advisory, so there is nothing to restore.
  }
}

type ConsumerState = WorkspaceConfigPanelConsumerOptions & {
  navigate: NavigateFunction;
  translate: (key: string, defaultValue: string) => string;
};

function titleFor(state: ConsumerState, panelId: WorkspaceConfigPanelId): string {
  switch (panelId) {
    case PANEL_IDS.AGENT_CONFIG:
      return state.translate('panelRegistry.agentConfig', 'Agent 配置');
    case PANEL_IDS.SKILLS_CONFIG:
      return state.translate('panelRegistry.skillsConfig', 'Skills 技能');
    case PANEL_IDS.MCP_CONFIG:
      return state.translate('panelRegistry.mcpConfig', 'MCP 服务');
    default:
      return state.translate('panelRegistry.assetPackages', '资产包');
  }
}

/**
 * Shell-level consumer for workspace config panel requests. It lives in the IDE
 * shell rather than in a view, so it works in Workspace, Kanban and Offices
 * windows alike. A request is acknowledged only after its panel exists in a
 * ready Dockview. While dockview is not ready it waits, and at the consumer
 * deadline it fails with the reason it was still waiting on.
 */
export function useWorkspaceConfigPanelConsumer(
  options: WorkspaceConfigPanelConsumerOptions
): void {
  const { t } = useTranslation('panels');
  const navigate = useNavigate();
  const stateRef = useRef<ConsumerState>(
    undefined as unknown as ConsumerState
  );
  stateRef.current = {
    ...options,
    navigate,
    translate: (key, defaultValue) => t(key, defaultValue),
  };
  const pendingRef = useRef(new Map<string, PendingEntry>());
  const recoveringProjectRef = useRef(false);

  const finish = useCallback((id: string, outcome: WorkspaceConfigPanelOutcome) => {
    const entry = pendingRef.current.get(id);
    if (!entry) return;
    pendingRef.current.delete(id);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.settle(outcome);
  }, []);

  const failureReason = useCallback((entry: PendingEntry): WorkspaceConfigPanelFailureReason => {
    const state = stateRef.current;
    if (!state.hasProject) return 'no-project';
    if (!state.readyDockviewApi) return 'dockview-not-ready';
    return entry.attempts > 0 ? 'panel-unavailable' : 'timeout';
  }, []);

  const attempt = useCallback(() => {
    const state = stateRef.current;
    if (state.hasProject) recoveringProjectRef.current = false;
    for (const [id, entry] of Array.from(pendingRef.current.entries())) {
      if (!pendingRef.current.has(id)) continue;

      if (!state.hasProject) {
        const recent = useWindowProjectsStore.getState().openProjectIds[0];
        if (!recent) {
          finish(id, { status: 'failed', reason: 'no-project' });
          continue;
        }
        // Re-acquire this window's project; the wait ends once the route has one.
        if (!recoveringProjectRef.current) {
          recoveringProjectRef.current = true;
          state.navigate(paths.projectSessions(recent), { replace: true });
        }
        continue;
      }

      if (state.activeTab !== 'workspace') {
        state.showWorkspaceTab();
        continue;
      }
      const api = state.readyDockviewApi;
      if (!api) continue;

      const { request } = entry;
      entry.attempts += 1;
      const isAgent = request.panelId === PANEL_IDS.AGENT_CONFIG;
      const agentFocus = isAgent ? writeAgentFocus(request.context) : null;
      if (agentFocus === 'failed') {
        finish(id, { status: 'failed', reason: 'storage-error' });
        continue;
      }
      const previousPlugin = getWorkspaceConfigPanelPluginFocus(request.panelId);
      if (!isAgent) {
        setWorkspaceConfigPanelPluginFocus(request.panelId, request.pluginId);
      }
      state.revealEditorArea();
      state.openPanel(request.panelId, titleFor(state, request.panelId));

      if (api.getPanel(request.panelId)) {
        if (isAgent) {
          window.dispatchEvent(new Event(AGENT_CONFIG_FOCUS_EVENT));
        }
        finish(id, { status: 'opened' });
      } else {
        // The shell did not create the panel; undo this attempt's writes so a
        // later attempt starts clean, and keep waiting until the deadline.
        rollbackAgentFocus(agentFocus);
        if (!isAgent) {
          setWorkspaceConfigPanelPluginFocus(request.panelId, previousPlugin);
        }
      }
    }
  }, [finish]);

  useEffect(() => {
    const pendingEntries = pendingRef.current;
    const handler = (
      request: WorkspaceConfigPanelRequest,
      settle: WorkspaceConfigPanelSettle
    ) => {
      if (Date.now() >= request.expiresAt) {
        settle({ status: 'failed', reason: 'timeout' });
        return;
      }
      const contextKey = contextKeyOf(request);
      // A pending request for the same panel with a different context cannot be
      // applied after this one. Report it instead of silently dropping it;
      // identical contexts join and open together.
      for (const [id, pending] of Array.from(pendingRef.current.entries())) {
        if (pending.request.panelId === request.panelId && pending.contextKey !== contextKey) {
          finish(id, { status: 'failed', reason: 'superseded' });
        }
      }
      const entry: PendingEntry = {
        request,
        settle,
        contextKey,
        attempts: 0,
        timer: undefined,
      };
      entry.timer = setTimeout(() => {
        if (!pendingRef.current.has(request.id)) return;
        finish(request.id, { status: 'failed', reason: failureReason(entry) });
      }, Math.max(0, request.expiresAt - Date.now()));
      pendingRef.current.set(request.id, entry);
      attempt();
    };

    const unregister = registerWorkspaceConfigPanelConsumer(options.windowLabel, handler);
    return () => {
      for (const entry of pendingEntries.values()) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
      }
      pendingEntries.clear();
      // The channel answers every request this consumer claimed as unavailable.
      unregister();
    };
  }, [attempt, failureReason, finish, options.windowLabel]);

  useEffect(() => {
    attempt();
  }, [attempt, options.activeTab, options.hasProject, options.projectId, options.readyDockviewApi]);
}
