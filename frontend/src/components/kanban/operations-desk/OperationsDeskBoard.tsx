import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Columns3,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import type {
  WorkItemArtifactSourceKind,
  WorkItemStatus,
  WorkItemView,
} from 'shared/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { useOperationsDeskSnapshot } from '@/hooks/useOperationsDesk';
import { cn } from '@/lib/utils';
import { CreateWorkItemDialog } from './CreateWorkItemDialog';
import { WorkItemCard } from './WorkItemCard';
import { ARCHIVED_COLUMN_META, OPERATIONS_DESK_COLUMNS } from './workItemMeta';

interface OperationsDeskBoardProps {
  projectId: string | null | undefined;
  projectName?: string | null;
  onSwitchToCanvas?: () => void;
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  return fallback;
}

export function OperationsDeskBoard({
  projectId,
  projectName,
  onSwitchToCanvas,
}: OperationsDeskBoardProps) {
  const { t } = useTranslation('panels');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const {
    snapshot,
    isLoading,
    isFetching,
    error,
    refetch,
    createWorkItem,
    transitionWorkItem,
    assignBot,
    releaseBot,
    addArtifact,
  } = useOperationsDeskSnapshot(projectId, { includeArchived });

  const isMutating =
    createWorkItem.isPending ||
    transitionWorkItem.isPending ||
    assignBot.isPending ||
    releaseBot.isPending ||
    addArtifact.isPending;

  const filteredItems = useMemo(() => {
    const items = snapshot?.items ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.assignments.some((a) => a.member_name.toLowerCase().includes(q))
    );
  }, [searchQuery, snapshot?.items]);

  const itemsByStatus = useMemo(() => {
    const grouped: Record<WorkItemStatus, WorkItemView[]> = {
      queued: [],
      active: [],
      pending_approval: [],
      changes_requested: [],
      completed: [],
      archived: [],
    };
    for (const item of filteredItems) {
      grouped[item.status].push(item);
    }
    return grouped;
  }, [filteredItems]);

  const pendingApprovalItems = itemsByStatus.pending_approval;
  const columns = includeArchived
    ? [...OPERATIONS_DESK_COLUMNS, ARCHIVED_COLUMN_META]
    : OPERATIONS_DESK_COLUMNS;

  const handleCreateSubmit = async (payload: {
    title: string;
    summary: string;
    initialMemberIds: string[];
    autoActivate: boolean;
  }): Promise<boolean> => {
    if (!projectId) return false;
    setCreateError(null);
    try {
      await createWorkItem.mutateAsync({
        projectId,
        title: payload.title,
        summary: payload.summary,
        initialMemberIds: payload.initialMemberIds,
        autoActivate: payload.autoActivate,
      });
      setIsCreateOpen(false);
      return true;
    } catch (err) {
      setCreateError(
        extractErrorMessage(err, t('operationsDesk.createError'))
      );
      return false;
    }
  };

  const handleTransition = async (
    workItemId: string,
    targetStatus: WorkItemStatus,
    approvalNote?: string
  ): Promise<boolean> => {
    try {
      await transitionWorkItem.mutateAsync({
        workItemId,
        targetStatus,
        approvalNote,
      });
      return true;
    } catch (err) {
      toast.error(
        extractErrorMessage(err, t('operationsDesk.transitionError'))
      );
      return false;
    }
  };

  const handleAssignBot = async (
    workItemId: string,
    memberId: string
  ): Promise<boolean> => {
    try {
      await assignBot.mutateAsync({ workItemId, memberId });
      return true;
    } catch (err) {
      toast.error(extractErrorMessage(err, t('operationsDesk.assignError')));
      return false;
    }
  };

  const handleReleaseBot = async (
    workItemId: string,
    memberId: string
  ): Promise<boolean> => {
    try {
      await releaseBot.mutateAsync({ workItemId, memberId });
      return true;
    } catch (err) {
      toast.error(extractErrorMessage(err, t('operationsDesk.releaseError')));
      return false;
    }
  };

  const handleAddArtifact = async (payload: {
    workItemId: string;
    sourceKind: WorkItemArtifactSourceKind;
    title: string;
    relativePath: string;
  }): Promise<boolean> => {
    try {
      await addArtifact.mutateAsync(payload);
      return true;
    } catch (err) {
      toast.error(extractErrorMessage(err, t('operationsDesk.artifactError')));
      return false;
    }
  };

  if (!projectId) {
    return (
      <div
        data-testid="operations-desk-no-project"
        className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-sm text-muted-foreground">
          {t('operationsDesk.noProject')}
        </p>
        {onSwitchToCanvas ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSwitchToCanvas}
            data-testid="ops-desk-switch-canvas"
          >
            {t('operationsDesk.switchToCanvas')}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-testid="operations-desk-board"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      {/* Top command bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Columns3 className="h-4 w-4 text-primary" />
            <h1 className="text-sm font-semibold text-foreground">
              {t('operationsDesk.title')}
            </h1>
            {projectName ? (
              <Badge variant="outline" className="text-[11px]">
                {projectName}
              </Badge>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <Badge variant="secondary" className="text-[11px]">
              {t('operationsDesk.totalCount', {
                count: snapshot?.total_count ?? 0,
              })}
            </Badge>
            {(snapshot?.pending_approval_count ?? 0) > 0 ? (
              <Badge
                data-testid="ops-desk-pending-badge"
                className="bg-amber-500/15 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300 text-[11px]"
              >
                {t('operationsDesk.pendingCount', {
                  count: snapshot?.pending_approval_count ?? 0,
                })}
              </Badge>
            ) : null}
            {(snapshot?.legacy_session_count ?? 0) > 0 ? (
              <Badge variant="outline" className="text-[11px] text-muted-foreground">
                {t('operationsDesk.legacyCount', {
                  count: snapshot?.legacy_session_count ?? 0,
                })}
              </Badge>
            ) : null}
          </div>

          {/* Reserved top bar slot for future DeskStage lane switcher */}
          <div
            data-testid="ops-desk-lane-switcher-slot"
            className="hidden sm:inline-flex items-center rounded-md border border-dashed border-border/80 px-2 py-0.5 text-[11px] text-muted-foreground"
            title={t('operationsDesk.laneViewHint')}
          >
            {t('operationsDesk.laneView')}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-44 sm:w-52">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('operationsDesk.searchPlaceholder')}
              className="h-7 pl-7 text-xs"
            />
          </div>

          <Button
            type="button"
            variant={includeArchived ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 gap-1 px-2.5 text-xs"
            onClick={() => setIncludeArchived((prev) => !prev)}
            data-testid="ops-desk-toggle-archived"
          >
            <Archive className="h-3.5 w-3.5" />
            {includeArchived
              ? t('operationsDesk.hideArchived')
              : t('operationsDesk.showArchived')}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => void refetch()}
            disabled={isFetching}
            title={t('operationsDesk.refreshAria')}
            aria-label={t('operationsDesk.refreshAria')}
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')}
            />
          </Button>

          <Button
            type="button"
            size="sm"
            className="h-7 gap-1 px-2.5 text-xs"
            onClick={() => {
              setCreateError(null);
              setIsCreateOpen(true);
            }}
            data-testid="ops-desk-create-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('operationsDesk.createButton')}
          </Button>

          {onSwitchToCanvas ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={onSwitchToCanvas}
              data-testid="ops-desk-switch-canvas"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              {t('operationsDesk.switchToCanvas')}
            </Button>
          ) : null}
        </div>
      </header>

      {/* Main content area */}
      <div className="min-h-0 flex-1 overflow-auto p-4 space-y-4">
        {error ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              {extractErrorMessage(error, t('operationsDesk.loadError'))}
            </span>
          </div>
        ) : null}

        {/* Pinned high-priority pending_approval strip */}
        {pendingApprovalItems.length > 0 ? (
          <section
            data-testid="ops-desk-pinned-approvals"
            className="rounded-xl border border-amber-500/50 bg-amber-500/8 p-3"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-2 w-2 rounded-full bg-amber-500" />
                <h2 className="text-xs font-semibold text-foreground">
                  {t('operationsDesk.pinnedTitle', {
                    count: pendingApprovalItems.length,
                  })}
                </h2>
              </div>
              <span className="text-[11px] text-muted-foreground">
                {t('operationsDesk.pinnedHint')}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {pendingApprovalItems.map((item) => (
                <div
                  key={`pinned-${item.id}`}
                  className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-background px-2.5 py-1.5 text-xs"
                >
                  <span className="font-medium text-foreground">
                    {item.title}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    (
                    {t('operationsDesk.card.artifactSummary', {
                      total: item.artifact_summary.total_count,
                    })}
                    )
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isMutating}
                    className="h-6 gap-1 px-2 text-[11px]"
                    onClick={() => void handleTransition(item.id, 'completed')}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    {t('operationsDesk.approveShort')}
                  </Button>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* 5 WorkItemStatus columns */}
        {isLoading && !snapshot ? (
          <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
            {t('operationsDesk.loading')}
          </div>
        ) : (
          <div
            className={cn(
              'grid gap-3',
              includeArchived
                ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6'
                : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5'
            )}
          >
            {columns.map((col) => {
              const colItems = itemsByStatus[col.status] ?? [];
              return (
                <section
                  key={col.status}
                  data-testid={`ops-desk-column-${col.status}`}
                  className={cn(
                    'flex min-h-[240px] flex-col rounded-xl border p-2.5',
                    col.highlight
                      ? 'border-amber-500/60 bg-amber-500/5 ring-1 ring-amber-500/20'
                      : 'border-border bg-muted/20'
                  )}
                >
                  <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
                    <div className="min-w-0">
                      <h2 className="truncate text-xs font-semibold text-foreground">
                        {t(col.titleKey)}
                      </h2>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {t(col.subtitleKey)}
                      </p>
                    </div>
                    <Badge
                      variant={col.highlight ? 'default' : 'secondary'}
                      className={cn(
                        'shrink-0 text-[11px]',
                        col.highlight &&
                          'bg-amber-500 text-amber-950 hover:bg-amber-500'
                      )}
                    >
                      {colItems.length}
                    </Badge>
                  </div>

                  <div className="flex flex-1 flex-col gap-2.5">
                    {colItems.length === 0 ? (
                      <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 p-4 text-center text-[11px] text-muted-foreground">
                        {t('operationsDesk.emptyColumn')}
                      </div>
                    ) : (
                      colItems.map((item) => (
                        <WorkItemCard
                          key={item.id}
                          item={item}
                          availableBots={snapshot?.available_bots ?? []}
                          isMutating={isMutating}
                          onTransition={handleTransition}
                          onAssignBot={handleAssignBot}
                          onReleaseBot={handleReleaseBot}
                          onAddArtifact={handleAddArtifact}
                        />
                      ))
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      <CreateWorkItemDialog
        open={isCreateOpen}
        availableBots={snapshot?.available_bots ?? []}
        isSubmitting={createWorkItem.isPending}
        errorMessage={createError}
        onClose={() => setIsCreateOpen(false)}
        onSubmit={handleCreateSubmit}
      />
    </div>
  );
}
