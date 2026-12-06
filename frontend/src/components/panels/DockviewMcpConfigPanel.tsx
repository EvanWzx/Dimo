import type { IDockviewPanelProps } from 'dockview-react';

import { McpSettings } from '@/pages/settings/McpSettings';
import {
  setWorkspaceConfigPanelPluginFocus,
  useWorkspaceConfigPanelPluginFocus,
} from '@/lib/workspaceConfigPanels';
import { PANEL_IDS } from '@/stores/useLayoutStore';

export function DockviewMcpConfigPanel(_props: IDockviewPanelProps) {
  const pluginId = useWorkspaceConfigPanelPluginFocus(PANEL_IDS.MCP_CONFIG);

  return (
    <div
      className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
      data-testid="dockview-mcp-config-panel"
    >
      <div
        data-settings-content
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4"
      >
        <McpSettings
          pluginId={pluginId}
          onPluginIdChange={(next) =>
            setWorkspaceConfigPanelPluginFocus(PANEL_IDS.MCP_CONFIG, next)
          }
        />
      </div>
    </div>
  );
}

export default DockviewMcpConfigPanel;
