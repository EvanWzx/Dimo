import { startTransition, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  Archive,
  Building2,
  ClipboardCheck,
  FolderKanban,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { IDockviewPanelProps } from 'dockview-react';
import type {
  OperationsDeskInboxItem,
  WorkItemArtifactSourceKind,
  WorkItemStatus,
} from 'shared/types';
import { WorkItemCard } from '@/components/kanban/operations-desk/WorkItemCard';
import { DeliverableReviewWindow } from '@/components/offices/DeliverableReviewWindow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { useOperationsDeskInbox } from '@/hooks/useOperationsDesk';
import { OFFICES_WORKSPACE_TAB } from '@/lib/hostSurfaceIds';
import { getErrorMessage } from '@/lib/modals';
import { paths } from '@/lib/paths';
import { cn } from '@/lib/utils';
import { useLayoutStore } from '@/stores/useLayoutStore';
import { useOfficeNavigationStore } from '@/stores/useOfficeNavigationStore';

type InboxStatusTab = 'all' | 'pending_approval' | 'completed';

export function DockviewApprovalInboxPanel(_props: IDockviewPanelProps) {
  const { t } = useTranslation('panels');
  const navigate = useNavigate();
  const {
    projectId: routeProjectId,
    workspaceId: routeWorkspaceId,
    sessionId: routeSessionId,
  } = useParams<{
    projectId?: string;
    workspaceId?: string;
    sessionId?: string;
  }>();
  const setActiveTab = useLayoutStore((state) => state.setActiveTab);
  const requestFocusInOffices = useOfficeNavigationStore(
    (state) => state.requestFocusInOffices
  );

  const [statusFilter, setStatusFilter] = useState<InboxStatusTab>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [reviewItemId, setReviewItemId] = useState<string | null>(null);

  const {
    inbox,
    isLoading,
    isFetching,
    error,
    refetch,
    transitionWorkItem,
    assignBot,
    releaseBot,
    addArtifact,
  } = useOperationsDeskInbox();

  const isMutating =
    transitionWorkItem.isPending ||
    assignBot.isPending ||
    releaseBot.isPending ||
    addArtifact.isPending;

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of inbox?.items ?? []) {
      if (!map.has(entry.work_item.project_id)) {
        map.set(entry.work_item.project_id, entry.project_name);
      }
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [inbox?.items]);

  const effectiveProjectFilter = useMemo(() => {
    if (projectFilter === 'all') return 'all';
    return projectOptions.some((option) => option.id === projectFilter)
      ? projectFilter
      : 'all';
  }, [projectFilter, projectOptions]);

  useEffect(() => {
    if (projectFilter !== effectiveProjectFilter) {
      setProjectFilter(effectiveProjectFilter);
    }
  }, [effectiveProjectFilter, projectFilter]);

  const filteredItems = useMemo(() => {
    const entries = inbox?.items ?? [];
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (statusFilter !== 'all' && entry.work_item.status !== statusFilter) {
        return false;
      }
      if (
        effectiveProjectFilter !== 'all' &&
        entry.work_item.project_id !== effectiveProjectFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.work_item.title.toLowerCase().includes(q) ||
        entry.work_item.summary.toLowerCase().includes(q) ||
        entry.project_name.toLowerCase().includes(q) ||
        (entry.work_title ?? '').toLowerCase().includes(q) ||
        (entry.desk_stage_name ?? '').toLowerCase().includes(q) ||
        entry.work_item.assignments.some((a) =>
          a.member_name.toLowerCase().includes(q)
        )
      );
    });
  }, [effectiveProjectFilter, inbox?.items, searchQuery, statusFilter]);

  const activeReviewEntry = useMemo(
    () =>
      (inbox?.items ?? []).find(
        (entry) => entry.work_item.id === reviewItemId
      ) ?? null,
    [inbox?.items, reviewItemId]
  );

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
      toast.error(getErrorMessage(err, t('operationsDesk.transitionError')));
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
      toast.error(getErrorMessage(err, t('operationsDesk.assignError')));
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
      toast.error(getErrorMessage(err, t('operationsDesk.releaseError')));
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
      toast.error(getErrorMessage(err, t('operationsDesk.artifactError')));
      return false;
    }
  };

  const handleJumpToOffice = (entry: OperationsDeskInboxItem) => {
    requestFocusInOffices({
      projectId: entry.work_item.project_id,
      stageId: entry.work_item.desk_stage_id ?? null,
      stageKey: entry.desk_stage_key ?? null,
      workId: entry.work_id ?? null,
      workItemId: entry.work_item.id,
    });
    startTransition(() => {
      setActiveTab(OFFICES_WORKSPACE_TAB);
      // Drop `/workspaces/:wid` or `/sessions/:sid` from the URL because
      // IDELayout forces `routeTab = 'workspace'` whenever those params are set.
      if (routeWorkspaceId || routeSessionId) {
        navigate(
          paths.projectSessions(routeProjectId ?? entry.work_item.project_id)
        );
      }
    });
  };

  const pendingCount = inbox?.pending_approval_count ?? 0;
  const completedCount = inbox?.completed_count ?? 0;
  const pendingArtifactCount = inbox?.pending_artifact_count ?? 0;
  const totalCount = inbox?.total_count ?? 0;

  return (
    <div
      data-testid="dockview-approval-inbox-panel"
      className="flex h-full min-h-0 w-full bg-background"
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Header + cross-project summary */}
        <header className="shrink-0 space-y-2.5 border-b border-border px-4 py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4 text-primary" />
                <h1 className="text-sm font-semibold text-foreground">
                  {t('approvalInbox.title')}
                </h1>
                {totalCount > 0 ? (
                  <Badge
                    variant="secondary"
                    className="text-[11px] tabular-nums"
                  >
                    {totalCount}
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {t('approvalInbox.subtitle')}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isFetching}
              data-testid="approval-inbox-refresh"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => void refetch()}
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')}
              />
              {t('approvalInbox.refresh')}
            </Button>
          </div>

          {/* KPI strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                {t('approvalInbox.stats.pendingApproval')}
              </div>
              <div
                data-testid="approval-inbox-pending-count"
                className="text-base font-semibold tabular-nums text-warning"
              >
                {pendingCount}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                {t('approvalInbox.stats.completed')}
              </div>
              <div
                data-testid="approval-inbox-completed-count"
                className="text-base font-semibold tabular-nums text-foreground"
              >
                {completedCount}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                {t('approvalInbox.stats.pendingArtifacts')}
              </div>
              <div
                data-testid="approval-inbox-artifact-count"
                className="text-base font-semibold tabular-nums text-foreground"
              >
                {pendingArtifactCount}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
              <div className="text-[11px] text-muted-foreground">
                {t('approvalInbox.stats.projects')}
              </div>
              <div className="text-base font-semibold tabular-nums text-foreground">
                {projectOptions.length}
              </div>
            </div>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/25 p-0.5">
              {(
                [
                  {
                    key: 'all' as const,
                    label: t('approvalInbox.filters.all', {
                      count: totalCount,
                    }),
                  },
                  {
                    key: 'pending_approval' as const,
                    label: t('approvalInbox.filters.pendingApproval', {
                      count: pendingCount,
                    }),
                  },
                  {
                    key: 'completed' as const,
                    label: t('approvalInbox.filters.completed', {
                      count: completedCount,
                    }),
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  data-testid={`approval-inbox-filter-${tab.key}`}
                  onClick={() => setStatusFilter(tab.key)}
                  className={cn(
                    'rounded-md px-2 py-1 text-xs tabular-nums transition-colors',
                    statusFilter === tab.key
                      ? 'bg-background font-medium text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              aria-label={t('approvalInbox.filters.allProjects')}
              data-testid="approval-inbox-project-filter"
              value={effectiveProjectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
              className="raised-control h-7 px-2 text-xs text-foreground"
            >
              <option value="all">
                {t('approvalInbox.filters.allProjects')}
              </option>
              {projectOptions.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>

            <div className="relative min-w-44 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                data-testid="approval-inbox-search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('approvalInbox.filters.searchPlaceholder')}
                className="h-7 pl-8 text-xs"
              />
            </div>
          </div>
        </header>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {error ? (
            <div className="flex h-full items-center justify-center">
              <EmptyState
                icon={<AlertCircle />}
                title={t('approvalInbox.loadError')}
                description={getErrorMessage(
                  error,
                  t('approvalInbox.loadError')
                )}
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void refetch()}
                  >
                    {t('approvalInbox.refresh')}
                  </Button>
                }
              />
            </div>
          ) : isLoading && !inbox ? (
            <div
              data-testid="approval-inbox-loading"
              className="flex h-full items-center justify-center text-xs text-muted-foreground"
            >
              {t('approvalInbox.loading')}
            </div>
          ) : totalCount === 0 ? (
            <div
              data-testid="approval-inbox-empty"
              className="flex h-full items-center justify-center"
            >
              <EmptyState
                icon={<Archive />}
                title={t('approvalInbox.emptyTitle')}
                description={t('approvalInbox.emptyHint')}
              />
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="flex h-full items-center justify-center">
              <EmptyState
                icon={<Search />}
                title={t('approvalInbox.emptyFilteredTitle')}
                description={t('approvalInbox.emptyFilteredHint')}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {filteredItems.map((entry) => (
                <WorkItemCard
                  key={entry.work_item.id}
                  item={entry.work_item}
                  availableBots={
                    inbox?.bots_by_project?.[entry.work_item.project_id] ?? []
                  }
                  isMutating={isMutating}
                  onTransition={handleTransition}
                  onAssignBot={handleAssignBot}
                  onReleaseBot={handleReleaseBot}
                  onAddArtifact={handleAddArtifact}
                  onReviewArtifacts={() => setReviewItemId(entry.work_item.id)}
                  headerContextSlot={
                    <>
                      <Badge
                        variant="outline"
                        data-testid={`inbox-project-badge-${entry.work_item.id}`}
                        className="gap-1 bg-background/80 text-[10px] font-medium"
                      >
                        <FolderKanban className="h-2.5 w-2.5 text-primary" />
                        {entry.project_name}
                      </Badge>
                      {entry.work_title ? (
                        <Badge
                          variant="secondary"
                          className="max-w-44 truncate text-[10px]"
                          title={entry.work_title}
                        >
                          {entry.work_title}
                        </Badge>
                      ) : null}
                      {entry.desk_stage_name ? (
                        <Badge
                          variant="secondary"
                          className="max-w-36 truncate text-[10px]"
                          title={entry.desk_stage_name}
                        >
                          {entry.desk_stage_name}
                        </Badge>
                      ) : null}
                    </>
                  }
                  extraActions={
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`inbox-jump-to-office-${entry.work_item.id}`}
                      className="ml-auto h-6 gap-1 px-2 text-[11px]"
                      onClick={() => handleJumpToOffice(entry)}
                    >
                      <Building2 className="h-3 w-3" />
                      {t('approvalInbox.jumpToOffice')}
                    </Button>
                  }
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Collapsible inline DeliverableReviewWindow drawer reusing I6 provenance & review */}
      {activeReviewEntry ? (
        <aside
          data-testid="approval-inbox-review-drawer"
          className="flex h-full min-h-0 w-[440px] max-w-[48%] shrink-0 flex-col border-l border-border bg-background"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
            <span className="truncate text-xs font-semibold text-foreground">
              {t('approvalInbox.reviewPanelTitle')} ·{' '}
              {activeReviewEntry.work_item.title}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={t('approvalInbox.closeReview')}
              title={t('approvalInbox.closeReview')}
              onClick={() => setReviewItemId(null)}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <DeliverableReviewWindow
            projectId={activeReviewEntry.work_item.project_id}
            projectName={activeReviewEntry.project_name}
            title={activeReviewEntry.work_item.title}
            stageId={activeReviewEntry.work_item.desk_stage_id}
            stageName={activeReviewEntry.desk_stage_name}
            workItemId={activeReviewEntry.work_item.id}
            initialArtifactId={
              activeReviewEntry.work_item.artifacts[0]?.id ?? null
            }
            artifacts={activeReviewEntry.work_item.artifacts}
            onReviewed={() => {
              void refetch();
            }}
          />
        </aside>
      ) : null}
    </div>
  );
}

export default DockviewApprovalInboxPanel;
