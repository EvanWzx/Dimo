import type {
  Department,
  WorkItemArtifactSourceKind,
  WorkItemStatus,
} from 'shared/types';

export interface WorkItemColumnMeta {
  status: WorkItemStatus;
  titleKey: string;
  subtitleKey: string;
  highlight?: boolean;
}

export const OPERATIONS_DESK_COLUMNS: readonly WorkItemColumnMeta[] = [
  {
    status: 'queued',
    titleKey: 'operationsDesk.columns.queued.title',
    subtitleKey: 'operationsDesk.columns.queued.subtitle',
  },
  {
    status: 'active',
    titleKey: 'operationsDesk.columns.active.title',
    subtitleKey: 'operationsDesk.columns.active.subtitle',
  },
  {
    status: 'pending_approval',
    titleKey: 'operationsDesk.columns.pending_approval.title',
    subtitleKey: 'operationsDesk.columns.pending_approval.subtitle',
    highlight: true,
  },
  {
    status: 'changes_requested',
    titleKey: 'operationsDesk.columns.changes_requested.title',
    subtitleKey: 'operationsDesk.columns.changes_requested.subtitle',
  },
  {
    status: 'completed',
    titleKey: 'operationsDesk.columns.completed.title',
    subtitleKey: 'operationsDesk.columns.completed.subtitle',
  },
] as const;

export const ARCHIVED_COLUMN_META: WorkItemColumnMeta = {
  status: 'archived',
  titleKey: 'operationsDesk.columns.archived.title',
  subtitleKey: 'operationsDesk.columns.archived.subtitle',
};

export interface WorkItemTransitionAction {
  targetStatus: WorkItemStatus;
  labelKey: string;
  tone: 'primary' | 'secondary' | 'warning' | 'muted';
  requiresOptionalNote?: boolean;
}

export function getAllowedTransitions(
  status: WorkItemStatus
): WorkItemTransitionAction[] {
  switch (status) {
    case 'queued':
      return [
        {
          targetStatus: 'active',
          labelKey: 'operationsDesk.actions.start',
          tone: 'primary',
        },
        {
          targetStatus: 'archived',
          labelKey: 'operationsDesk.actions.archive',
          tone: 'muted',
        },
      ];
    case 'active':
      return [
        {
          targetStatus: 'pending_approval',
          labelKey: 'operationsDesk.actions.submitApproval',
          tone: 'primary',
        },
        {
          targetStatus: 'queued',
          labelKey: 'operationsDesk.actions.returnQueued',
          tone: 'muted',
        },
      ];
    case 'pending_approval':
      return [
        {
          targetStatus: 'completed',
          labelKey: 'operationsDesk.actions.approve',
          tone: 'primary',
        },
        {
          targetStatus: 'changes_requested',
          labelKey: 'operationsDesk.actions.requestChanges',
          tone: 'warning',
          requiresOptionalNote: true,
        },
      ];
    case 'changes_requested':
      return [
        {
          targetStatus: 'active',
          labelKey: 'operationsDesk.actions.resumeActive',
          tone: 'primary',
        },
        {
          targetStatus: 'pending_approval',
          labelKey: 'operationsDesk.actions.resubmit',
          tone: 'secondary',
        },
      ];
    case 'completed':
      return [
        {
          targetStatus: 'changes_requested',
          labelKey: 'operationsDesk.actions.reopenChanges',
          tone: 'warning',
          requiresOptionalNote: true,
        },
        {
          targetStatus: 'archived',
          labelKey: 'operationsDesk.actions.archive',
          tone: 'muted',
        },
      ];
    case 'archived':
      return [
        {
          targetStatus: 'queued',
          labelKey: 'operationsDesk.actions.restoreQueued',
          tone: 'secondary',
        },
      ];
  }
}

export function departmentLabelKey(department: Department): string {
  return `operationsDesk.departments.${department}`;
}

export function artifactKindLabelKey(kind: WorkItemArtifactSourceKind): string {
  return `operationsDesk.artifactKinds.${kind}`;
}
