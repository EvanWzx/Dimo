import type { DeskStageStatus, WorkItemStatus } from 'shared/types';

export type OfficeStatusTone = 'muted' | 'info' | 'warning' | 'success' | 'danger';

export function workItemStatusTone(status: WorkItemStatus): OfficeStatusTone {
  switch (status) {
    case 'active':
      return 'info';
    case 'pending_approval':
    case 'changes_requested':
      return 'warning';
    case 'completed':
      return 'success';
    case 'queued':
    case 'archived':
      return 'muted';
  }
}

export function deskStageStatusTone(status: DeskStageStatus): OfficeStatusTone {
  switch (status) {
    case 'active':
      return 'info';
    case 'waiting_gate':
      return 'warning';
    case 'completed':
      return 'success';
    case 'blocked':
      return 'danger';
    case 'pending':
      return 'muted';
  }
}

export function workItemStatusLabelKey(status: WorkItemStatus): string {
  return `offices.workItemStatus.${status}`;
}

export function deskStageStatusLabelKey(status: DeskStageStatus): string {
  return `offices.stageStatus.${status}`;
}

/** Contrast-safe status text color driven by the theme token layer. */
export function officeToneTextClass(tone: OfficeStatusTone): string {
  switch (tone) {
    case 'info':
      return 'text-info';
    case 'warning':
      return 'text-warning';
    case 'success':
      return 'text-success';
    case 'danger':
      return 'text-destructive';
    case 'muted':
      return 'text-muted-foreground';
  }
}

/** Soft tinted fill for Gantt bars and status pills. */
export function officeToneFillClass(tone: OfficeStatusTone): string {
  switch (tone) {
    case 'info':
      return 'bg-info/12';
    case 'warning':
      return 'bg-warning/12';
    case 'success':
      return 'bg-success/12';
    case 'danger':
      return 'bg-destructive/12';
    case 'muted':
      return 'bg-muted';
  }
}

/** Solid indicator dot color for compact status cues (always paired with text). */
export function officeToneDotClass(tone: OfficeStatusTone): string {
  switch (tone) {
    case 'info':
      return 'bg-info';
    case 'warning':
      return 'bg-warning';
    case 'success':
      return 'bg-success';
    case 'danger':
      return 'bg-destructive';
    case 'muted':
      return 'bg-muted-foreground';
  }
}
