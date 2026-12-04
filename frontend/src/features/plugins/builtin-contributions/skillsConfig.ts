import { PANEL_IDS } from '@/stores/useLayoutStore';
import { type BuiltinPanelManifest } from './types';

export const skillsConfigPanelManifest = {
  id: PANEL_IDS.SKILLS_CONFIG,
  kind: 'app.panel',
  titleKey: 'panelRegistry.skillsConfig',
  defaultPosition: 'center',
  component: () => import('@/components/panels/DockviewSkillsConfigPanel'),
} as const satisfies BuiltinPanelManifest;
