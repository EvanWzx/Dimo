import type { IDockviewPanelProps } from 'dockview-react';

import { AssetPackagesSettings } from '@/pages/settings/AssetPackagesSettings';

export function DockviewAssetPackagesPanel(_props: IDockviewPanelProps) {
  return (
    <div
      className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
      data-testid="dockview-asset-packages-panel"
    >
      <div
        data-settings-content
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto p-4"
      >
        <AssetPackagesSettings />
      </div>
    </div>
  );
}

export default DockviewAssetPackagesPanel;
