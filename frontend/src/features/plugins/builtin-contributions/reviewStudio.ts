import { PANEL_IDS } from '@/stores/useLayoutStore';
import { type BuiltinPanelManifest } from './types';

export const reviewQueuePanelManifest = {
  id: PANEL_IDS.REVIEW_QUEUE,
  kind: 'app.panel',
  titleKey: 'panelRegistry.reviewQueue',
  defaultPosition: 'left',
  component: () => import('@/components/panels/DockviewReviewQueuePanel'),
} as const satisfies BuiltinPanelManifest;

export const reviewStudioPanelManifest = {
  id: PANEL_IDS.REVIEW_STUDIO,
  kind: 'app.panel',
  titleKey: 'panelRegistry.reviewStudio',
  defaultPosition: 'center',
  component: () => import('@/components/panels/DockviewReviewStudioPanel'),
} as const satisfies BuiltinPanelManifest;
