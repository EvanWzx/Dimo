import { PANEL_IDS } from '@/stores/useLayoutStore';
import { type BuiltinPanelManifest } from './types';

export const mcpConfigPanelManifest = {
  id: PANEL_IDS.MCP_CONFIG,
  kind: 'app.panel',
  titleKey: 'panelRegistry.mcpConfig',
  defaultPosition: 'center',
  component: () => import('@/components/panels/DockviewMcpConfigPanel'),
} as const satisfies BuiltinPanelManifest;
