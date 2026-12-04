import { PANEL_IDS } from '@/stores/useLayoutStore';

export type WorkspaceConfigPanelId =
  | typeof PANEL_IDS.AGENT_CONFIG
  | typeof PANEL_IDS.SKILLS_CONFIG
  | typeof PANEL_IDS.MCP_CONFIG
  | typeof PANEL_IDS.ASSET_PACKAGES;

export const OPEN_WORKSPACE_CONFIG_PANEL_EVENT =
  'dimo:open-workspace-config-panel' as const;

export const AGENT_CONFIG_FOCUS_EVENT =
  'dimo:workspace-agent-config-focus' as const;

const SETTINGS_PATH_TO_WORKSPACE_CONFIG_PANEL: Record<
  string,
  WorkspaceConfigPanelId
> = {
  '/settings/agents': PANEL_IDS.AGENT_CONFIG,
  '/settings/skills': PANEL_IDS.SKILLS_CONFIG,
  '/settings/mcp': PANEL_IDS.MCP_CONFIG,
};

export function workspaceConfigPanelIdForSettingsPath(
  path?: string
): WorkspaceConfigPanelId | null {
  if (!path) return null;
  const normalized = path.split(/[?#]/)[0]?.replace(/\/+$/, '') ?? '';
  return SETTINGS_PATH_TO_WORKSPACE_CONFIG_PANEL[normalized] ?? null;
}

/**
 * Dispatches a cancelable event asking the active main workspace Dockview
 * shell to open or focus the requested configuration tab. Returns `true`
 * when a mounted workspace handled it (called `event.preventDefault()`).
 */
export function dispatchOpenWorkspaceConfigPanel(
  panelId: WorkspaceConfigPanelId
): boolean {
  if (typeof window === 'undefined') return false;
  const event = new CustomEvent<{ panelId: WorkspaceConfigPanelId }>(
    OPEN_WORKSPACE_CONFIG_PANEL_EVENT,
    {
      detail: { panelId },
      cancelable: true,
    }
  );
  return !window.dispatchEvent(event);
}

export function tryOpenWorkspaceConfigPanelForSettingsPath(
  path?: string
): boolean {
  const panelId = workspaceConfigPanelIdForSettingsPath(path);
  if (!panelId) return false;
  return dispatchOpenWorkspaceConfigPanel(panelId);
}
