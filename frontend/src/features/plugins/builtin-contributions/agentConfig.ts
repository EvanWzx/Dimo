import { PANEL_IDS } from '@/stores/useLayoutStore';
import { type BuiltinPanelManifest } from './types';

export const agentConfigPanelManifest = {
  id: PANEL_IDS.AGENT_CONFIG,
  kind: 'app.panel',
  titleKey: 'panelRegistry.agentConfig',
  defaultPosition: 'center',
  component: () => import('@/components/panels/DockviewAgentConfigPanel'),
} as const satisfies BuiltinPanelManifest;
