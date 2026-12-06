import type { IDockviewPanelProps } from 'dockview-react';

import { SkillsSettings } from '@/pages/settings/SkillsSettings';
import {
  setWorkspaceConfigPanelPluginFocus,
  useWorkspaceConfigPanelPluginFocus,
} from '@/lib/workspaceConfigPanels';
import { PANEL_IDS } from '@/stores/useLayoutStore';

export function DockviewSkillsConfigPanel(_props: IDockviewPanelProps) {
  const pluginId = useWorkspaceConfigPanelPluginFocus(PANEL_IDS.SKILLS_CONFIG);

  return (
    <div
      className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
      data-testid="dockview-skills-config-panel"
    >
      <div
        data-settings-content
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto p-4"
      >
        <SkillsSettings
          pluginId={pluginId}
          onPluginIdChange={(next) =>
            setWorkspaceConfigPanelPluginFocus(PANEL_IDS.SKILLS_CONFIG, next)
          }
        />
      </div>
    </div>
  );
}

export default DockviewSkillsConfigPanel;
