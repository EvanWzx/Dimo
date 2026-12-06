import { useSyncExternalStore } from 'react';

import { PANEL_IDS } from '@/stores/useLayoutStore';

export type WorkspaceConfigPanelId =
  | typeof PANEL_IDS.AGENT_CONFIG
  | typeof PANEL_IDS.SKILLS_CONFIG
  | typeof PANEL_IDS.MCP_CONFIG
  | typeof PANEL_IDS.ASSET_PACKAGES;

/**
 * Dispatched after the Agent panel has been opened or was already open, so a
 * mounted panel re-reads the agent focus it was handed. Requests themselves
 * travel through `workspaceConfigPanelChannel`, not through this event.
 */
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

/** Reads the `plugin` query value from a legacy config Settings path. */
export function pluginIdForSettingsPath(path?: string): string | null {
  if (!path) return null;
  const queryIndex = path.indexOf('?');
  if (queryIndex < 0) return null;
  const query = path.slice(queryIndex + 1).split('#')[0] ?? '';
  return new URLSearchParams(query).get('plugin')?.trim() || null;
}

/* ── Plugin focus (per window JS context) ─────────────────── */

// A mounted MCP or Skills panel shows the plugin it was handed. The value is
// written only by the consumer after its panel exists, so a failed request
// never leaves a focus behind.
const pluginFocusByPanel = new Map<WorkspaceConfigPanelId, string>();
const pluginFocusListeners = new Set<() => void>();

export function getWorkspaceConfigPanelPluginFocus(
  panelId: WorkspaceConfigPanelId
): string | null {
  return pluginFocusByPanel.get(panelId) ?? null;
}

export function setWorkspaceConfigPanelPluginFocus(
  panelId: WorkspaceConfigPanelId,
  pluginId: string | null
): void {
  const next = pluginId?.trim() || null;
  const current = pluginFocusByPanel.get(panelId) ?? null;
  if (current === next) return;
  if (next) {
    pluginFocusByPanel.set(panelId, next);
  } else {
    pluginFocusByPanel.delete(panelId);
  }
  for (const listener of pluginFocusListeners) {
    listener();
  }
}

function subscribePluginFocus(listener: () => void): () => void {
  pluginFocusListeners.add(listener);
  return () => {
    pluginFocusListeners.delete(listener);
  };
}

export function useWorkspaceConfigPanelPluginFocus(
  panelId: WorkspaceConfigPanelId
): string | null {
  return useSyncExternalStore(
    subscribePluginFocus,
    () => pluginFocusByPanel.get(panelId) ?? null,
    () => null
  );
}
