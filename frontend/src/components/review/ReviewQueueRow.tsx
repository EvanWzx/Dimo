import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { OperationsDeskInboxItem } from 'shared/types';

import { cn } from '@/lib/utils';
import { formatRelativeTime } from '@/utils/date';

export interface ReviewQueueRowProps {
  entry: OperationsDeskInboxItem;
  active: boolean;
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

function botNames(entry: OperationsDeskInboxItem): string {
  const names = entry.work_item.assignments.map(
    (assignment) => assignment.member_name
  );
  if (names.length === 0) return '—';
  if (names.length === 1) return names[0];
  return `${names[0]} +${names.length - 1}`;
}

/**
 * Dense queue row. `file_count` is null for legacy virtual rows; in that case
 * the change-count segment is omitted instead of fabricating a zero.
 */
export function ReviewQueueRow({
  entry,
  active,
  onSelect,
  onContextMenu,
}: ReviewQueueRowProps) {
  const { t } = useTranslation('panels');
  const fileCount =
    typeof entry.file_count === 'number' ? entry.file_count : null;
  const countLabel =
    fileCount === null
      ? t('review.queueAnnotationCountOnly', {
          annotations: entry.open_annotation_count,
        })
      : t('review.queueChangeAnnotationCount', {
          files: fileCount,
          annotations: entry.open_annotation_count,
        });

  return (
    <button
      type="button"
      data-testid={`review-queue-row-${entry.work_item.id}`}
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'true' : undefined}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      className={cn(
        'block w-full min-w-0 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55',
        active
          ? 'bg-primary/10 text-foreground ring-1 ring-inset ring-primary/30'
          : 'text-foreground hover:bg-muted/70'
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          className="max-w-24 shrink-0 truncate rounded-sm bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground"
          title={entry.project_name}
        >
          {entry.project_name}
        </span>
        <span
          className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
          title={entry.work_item.title}
        >
          {entry.work_item.title}
        </span>
        <span className="shrink-0 pl-1 text-[10px] tabular-nums text-muted-foreground">
          {formatRelativeTime(entry.work_item.updated_at)}
        </span>
      </span>
      <span className="mt-1 flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
        <span
          className="max-w-[38%] truncate"
          title={entry.desk_stage_name ?? undefined}
        >
          {entry.desk_stage_name ?? '—'}
        </span>
        <span aria-hidden="true">·</span>
        <span className="max-w-[30%] truncate" title={botNames(entry)}>
          {botNames(entry)}
        </span>
        <span className="ml-auto shrink-0 pl-2 tabular-nums text-foreground/80">
          {countLabel}
        </span>
      </span>
    </button>
  );
}
