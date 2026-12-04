import type { IDockviewPanelProps } from 'dockview-react';

import { McpSettings } from '@/pages/settings/McpSettings';

export function DockviewMcpConfigPanel(_props: IDockviewPanelProps) {
  return (
    <div
      className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
      data-testid="dockview-mcp-config-panel"
    >
      <div
        data-settings-content
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4"
      >
        <McpSettings />
      </div>
    </div>
  );
}

export default DockviewMcpConfigPanel;
