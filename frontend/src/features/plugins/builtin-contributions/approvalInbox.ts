import { PANEL_IDS } from '@/stores/useLayoutStore';
import { type BuiltinPanelManifest } from './types';

export const approvalInboxPanelManifest = {
  id: PANEL_IDS.APPROVAL_INBOX,
  kind: 'app.panel',
  titleKey: 'panelRegistry.approvalInbox',
  defaultPosition: 'center',
  component: () => import('@/components/panels/DockviewApprovalInboxPanel'),
} as const satisfies BuiltinPanelManifest;
