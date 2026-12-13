import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import type { OperationsDeskInboxItem } from 'shared/types';

import { useOperationsDeskInbox } from '@/hooks/useOperationsDesk';
import { cn } from '@/lib/utils';
import { isLegacySessionWorkItemId } from '@/stores/useReviewStudioStore';
import { ReviewContextMenu } from './ReviewContextMenu';
import { ReviewQueueRow } from './ReviewQueueRow';

export interface ReviewQueuePanelProps {
  activeWorkItemId?: string | null;
  onSelectWorkItem: (entry: OperationsDeskInboxItem) => void;
  onJumpToOffice: (entry: OperationsDeskInboxItem) => void;
}

type QueueGroupId = 'pending_approval' | 'changes_requested' | 'completed';

const QUEUE_GROUPS: ReadonlyArray<{
  id: QueueGroupId;
  labelKey: string;
}> = [
  { id: 'pending_approval', labelKey: 'review.queuePendingApproval' },
  { id: 'changes_requested', labelKey: 'review.queueChangesRequested' },
  { id: 'completed', labelKey: 'review.queueReadyToArchive' },
];

type QueueMenuState = {
  entry: OperationsDeskInboxItem;
  position: { x: number; y: number };
};

function isLegacyVirtualEntry(entry: OperationsDeskInboxItem): boolean {
  return (
    entry.work_item.is_legacy_projected ||
    isLegacySessionWorkItemId(entry.work_item.id)
  );
}

function groupEntries(items: readonly OperationsDeskInboxItem[]) {
  return {
    pending_approval: items.filter(
      (entry) => entry.work_item.status === 'pending_approval'
    ),
    changes_requested: items.filter(
      (entry) => entry.work_item.status === 'changes_requested'
    ),
    completed: items.filter(
      (entry) =>
        entry.work_item.status === 'completed' && !isLegacyVirtualEntry(entry)
    ),
  } satisfies Record<QueueGroupId, OperationsDeskInboxItem[]>;
}

function groupIdForEntry(
  entry: OperationsDeskInboxItem
): QueueGroupId | null {
  if (entry.work_item.status === 'pending_approval') return 'pending_approval';
  if (entry.work_item.status === 'changes_requested') {
    return 'changes_requested';
  }
  if (entry.work_item.status === 'completed' && !isLegacyVirtualEntry(entry)) {
    return 'completed';
  }
  return null;
}

/** Left-column review queue backed by the existing operations-desk inbox. */
export function ReviewQueuePanel({
  activeWorkItemId,
  onSelectWorkItem,
  onJumpToOffice,
}: ReviewQueuePanelProps) {
  const { t } = useTranslation('panels');
  const { inbox, isLoading, error } = useOperationsDeskInbox();
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [menuState, setMenuState] = useState<QueueMenuState | null>(null);

  const entriesByGroup = useMemo(
    () => groupEntries(inbox?.items ?? []),
    [inbox?.items]
  );

  useEffect(() => {
    if (!activeWorkItemId) return;
    const activeEntry = (inbox?.items ?? []).find(
      (entry) => entry.work_item.id === activeWorkItemId
    );
    const groupId = activeEntry ? groupIdForEntry(activeEntry) : null;
    if (!groupId) return;
    setCollapsedGroups((current) => {
      if (!current.has(groupId)) return current;
      const next = new Set(current);
      next.delete(groupId);
      return next;
    });
  }, [activeWorkItemId, inbox?.items]);

  const toggleGroup = (groupId: QueueGroupId) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  const openRowMenu = (
    entry: OperationsDeskInboxItem,
    event: MouseEvent
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuState({
      entry,
      position: { x: event.clientX, y: event.clientY },
    });
  };

  const renderBody = () => {
    if (error) {
      return (
        <div
          role="alert"
          data-testid="review-queue-error"
          className="px-2 py-3 text-xs text-destructive"
        >
          {t('review.loadError')}
        </div>
      );
    }
    if (isLoading && !inbox) {
      return (
        <div
          data-testid="review-queue-loading"
          className="px-2 py-3 text-xs text-muted-foreground"
        >
          {t('review.queueLoading')}
        </div>
      );
    }
    return QUEUE_GROUPS.map((group) => {
      const entries = entriesByGroup[group.id];
      const expanded = !collapsedGroups.has(group.id);
      const listId = `review-queue-group-list-${group.id}`;
      return (
        <section key={group.id} className="min-w-0 py-1">
          <button
            type="button"
            data-testid={`review-queue-group-${group.id}`}
            aria-label={t(group.labelKey)}
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => toggleGroup(group.id)}
            className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[13px] font-semibold text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/55"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                'h-3 w-3 shrink-0 text-muted-foreground transition-transform',
                expanded && 'rotate-90'
              )}
            />
            <span className="min-w-0 flex-1 truncate">{t(group.labelKey)}</span>
            <span
              data-testid={`review-queue-group-count-${group.id}`}
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground"
            >
              {entries.length}
            </span>
          </button>
          {expanded ? (
            <div id={listId} className="mt-0.5 space-y-0.5 px-1">
              {entries.map((entry) => (
                <ReviewQueueRow
                  key={entry.work_item.id}
                  entry={entry}
                  active={entry.work_item.id === activeWorkItemId}
                  onSelect={() => onSelectWorkItem(entry)}
                  onContextMenu={(event) => openRowMenu(entry, event)}
                />
              ))}
            </div>
          ) : null}
        </section>
      );
    });
  };

  return (
    <div
      data-testid="review-queue-panel"
      className="h-full min-h-0 w-full overflow-y-auto bg-background py-1"
    >
      {renderBody()}
      {menuState ? (
        <ReviewContextMenu
          surface="queue_row"
          position={menuState.position}
          target={{
            workItemId: menuState.entry.work_item.id,
            projectId: menuState.entry.work_item.project_id,
          }}
          onClose={() => setMenuState(null)}
          onOpenStudio={() => onSelectWorkItem(menuState.entry)}
          onJumpToOffice={() => onJumpToOffice(menuState.entry)}
        />
      ) : null}
    </div>
  );
}
