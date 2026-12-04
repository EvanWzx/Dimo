import { PANEL_IDS } from '@/stores/useLayoutStore';
import { type BuiltinPanelManifest } from './types';

export const assetPackagesPanelManifest = {
  id: PANEL_IDS.ASSET_PACKAGES,
  kind: 'app.panel',
  titleKey: 'panelRegistry.assetPackages',
  defaultPosition: 'center',
  component: () => import('@/components/panels/DockviewAssetPackagesPanel'),
} as const satisfies BuiltinPanelManifest;
