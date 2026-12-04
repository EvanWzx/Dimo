import { Suspense, useEffect } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';

import { AgentSettings } from '@/pages/settings/AgentSettings';
import { AgentSettingsLoading } from '@/pages/settings/AgentSettingsLoading';
import { AGENT_CONFIG_FOCUS_EVENT } from '@/lib/workspaceConfigPanels';

export function DockviewAgentConfigPanel(_props: IDockviewPanelProps) {
  useEffect(() => {
    const handleFocus = () => {
      window.dispatchEvent(new Event('focus'));
    };
    window.addEventListener(AGENT_CONFIG_FOCUS_EVENT, handleFocus);
    return () =>
      window.removeEventListener(AGENT_CONFIG_FOCUS_EVENT, handleFocus);
  }, []);

  return (
    <div
      className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
      data-testid="dockview-agent-config-panel"
    >
      <div
        data-settings-content
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto p-4"
      >
        <Suspense fallback={<AgentSettingsLoading />}>
          <AgentSettings />
        </Suspense>
      </div>
    </div>
  );
}

export default DockviewAgentConfigPanel;
