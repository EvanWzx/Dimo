import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Building2,
  ChartGantt,
  PanelBottomClose,
  PanelTopClose,
  Plus,
  Rows2,
} from 'lucide-react';
import type { Project } from 'shared/types';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useProject } from '@/contexts/ProjectContext';
import { useProjects } from '@/hooks/useProjects';
import { useOfficeProjects } from '@/hooks/useOfficeProjects';
import {
  useOfficeMemberNames,
  useOfficeProjectBadges,
  useOfficeTopology,
} from '@/hooks/useOfficeTopology';
import { getErrorMessage } from '@/lib/modals';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { CreateWorkDialog } from './CreateWorkDialog';
import { OfficeCanvas } from './OfficeCanvas';
import { OfficeGantt } from './OfficeGantt';
import {
  DeleteProjectDialog,
  DuplicateProjectDialog,
} from './OfficeProjectDialogs';
import { OfficeProjectNav } from './OfficeProjectNav';
import { OfficeSplitHandle } from './OfficeSplitHandle';
import {
  clampSplitRatio,
  OFFICE_SPLIT_RATIO_DEFAULT,
  type OfficePaneMode,
} from './officeSplit';

/**
 * Offices split-screen sandbox: left project navigation, read-only topology
 * canvas on top, multi-run Gantt on the bottom, with a draggable split ratio
 * and linked stage/run highlighting across the two panes.
 */
export function OfficesStage() {
  const { t } = useTranslation('panels');
  const { projectId: routeProjectId } = useProject();
  const { projects, isLoading: projectsLoading } = useProjects();
  const {
    archivedProjects,
    archiveProject,
    restoreProject,
    duplicateProject,
    deleteProject,
  } = useOfficeProjects();

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    routeProjectId ?? null
  );
  // Holds a newly duplicated/restored project id until `projects` reflects it
  // via stream patch or query refetch, so the fallback effect never snaps back.
  const [pendingSelectProjectId, setPendingSelectProjectId] = useState<
    string | null
  >(null);

  // Track the last routeProjectId we synced into Offices so stream updates to
  // `projects` or clearing `pendingSelectProjectId` never yank the user back
  // to the route's project after they switch, duplicate, or restore another one.
  const lastSyncedRouteProjectIdRef = useRef<string | null>(
    routeProjectId ?? null
  );

  useEffect(() => {
    if (
      !routeProjectId ||
      routeProjectId === lastSyncedRouteProjectIdRef.current
    ) {
      return;
    }
    if (projects.some((project) => project.id === routeProjectId)) {
      lastSyncedRouteProjectIdRef.current = routeProjectId;
      setPendingSelectProjectId(null);
      setSelectedProjectId(routeProjectId);
      setSelectedStageKey(null);
      setSelectedWorkId(null);
    }
  }, [routeProjectId, projects]);
  // Keep selectedProjectId pointing at an active project whenever at least one
  // exists (e.g., on initial load or after archiving/deleting the active project).
  useEffect(() => {
    if (
      pendingSelectProjectId &&
      projects.some((project) => project.id === pendingSelectProjectId)
    ) {
      setSelectedProjectId(pendingSelectProjectId);
      setPendingSelectProjectId(null);
      return;
    }
    if (pendingSelectProjectId && selectedProjectId === pendingSelectProjectId) {
      return;
    }
    if (projectsLoading) {
      return;
    }
    if (projects.length === 0) {
      if (selectedProjectId !== null) setSelectedProjectId(null);
      return;
    }
    if (
      !selectedProjectId ||
      !projects.some((project) => project.id === selectedProjectId)
    ) {
      setSelectedProjectId(projects[0].id);
    }
  }, [selectedProjectId, pendingSelectProjectId, projects, projectsLoading]);

  const [splitRatio, setSplitRatio] = useState(OFFICE_SPLIT_RATIO_DEFAULT);
  const [paneMode, setPaneMode] = useState<OfficePaneMode>('split');
  const [selectedStageKey, setSelectedStageKey] = useState<string | null>(null);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<Project | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const projectIds = useMemo(() => projects.map((project) => project.id), [projects]);
  const badges = useOfficeProjectBadges(projectIds);
  const memberNames = useOfficeMemberNames(selectedProjectId);
  const {
    topology,
    isLoading: topologyLoading,
    error: topologyError,
    refetch,
    createWork,
  } = useOfficeTopology(selectedProjectId);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  const handleSelectProject = useCallback((projectId: string) => {
    setPendingSelectProjectId(null);
    setSelectedProjectId(projectId);
    setSelectedStageKey(null);
    setSelectedWorkId(null);
  }, []);

  const handleSelectStageFromCanvas = useCallback(
    (stageKey: string) => {
      if (selectedStageKey === stageKey) {
        setSelectedStageKey(null);
        setSelectedWorkId(null);
      } else {
        setSelectedStageKey(stageKey);
        setSelectedWorkId(null);
      }
    },
    [selectedStageKey]
  );

  const handleSelectBar = useCallback(
    (stageKey: string, workId: string) => {
      if (selectedStageKey === stageKey && selectedWorkId === workId) {
        setSelectedStageKey(null);
        setSelectedWorkId(null);
      } else {
        setSelectedStageKey(stageKey);
        setSelectedWorkId(workId);
      }
    },
    [selectedStageKey, selectedWorkId]
  );

  const handleRatioChange = useCallback((next: number) => {
    setSplitRatio(clampSplitRatio(next));
  }, []);

  const handleCreateSubmit = useCallback(
    async (payload: { projectId: string; title: string }): Promise<boolean> => {
      const targetProjectId = payload.projectId.trim();
      if (!targetProjectId) return false;
      setCreateError(null);
      try {
        await createWork.mutateAsync({
          projectId: targetProjectId,
          title: payload.title,
        });
        if (targetProjectId !== selectedProjectId) {
          setSelectedProjectId(targetProjectId);
          setSelectedStageKey(null);
          setSelectedWorkId(null);
        }
        setCreateOpen(false);
        return true;
      } catch (err) {
        setCreateError(
          getErrorMessage(err, t('offices.createDialog.errorFallback'))
        );
        return false;
      }
    },
    [createWork, selectedProjectId, t]
  );

  const handleOpenDuplicate = useCallback((project: Project) => {
    setDuplicateError(null);
    setDuplicateTarget(project);
  }, []);

  const handleDuplicateSubmit = useCallback(
    async (name: string): Promise<boolean> => {
      if (!duplicateTarget) return false;
      setDuplicateError(null);
      try {
        const created = await duplicateProject.mutateAsync({
          id: duplicateTarget.id,
          name,
        });
        setDuplicateTarget(null);
        setPendingSelectProjectId(created.id);
        setSelectedProjectId(created.id);
        setSelectedStageKey(null);
        setSelectedWorkId(null);
        return true;
      } catch (err) {
        setDuplicateError(
          getErrorMessage(err, t('offices.duplicateDialog.errorFallback'))
        );
        return false;
      }
    },
    [duplicateProject, duplicateTarget, t]
  );

  const handleArchiveProject = useCallback(
    (project: Project) => {
      void archiveProject
        .mutateAsync(project.id)
        .then(() => {
          if (selectedProjectId === project.id) {
            const next = projects.find((entry) => entry.id !== project.id);
            setSelectedProjectId(next?.id ?? null);
            setSelectedStageKey(null);
            setSelectedWorkId(null);
          }
        })
        .catch((err) => {
          toast.error(
            getErrorMessage(err, t('offices.projectActions.archiveError'))
          );
        });
    },
    [archiveProject, projects, selectedProjectId, t]
  );

  const handleRestoreProject = useCallback(
    (project: Project) => {
      void restoreProject
        .mutateAsync(project.id)
        .then((restored) => {
          setPendingSelectProjectId(restored.id);
          setSelectedProjectId(restored.id);
          setSelectedStageKey(null);
          setSelectedWorkId(null);
        })
        .catch((err) => {
          toast.error(
            getErrorMessage(err, t('offices.projectActions.restoreError'))
          );
        });
    },
    [restoreProject, t]
  );

  const handleOpenDelete = useCallback((project: Project) => {
    setDeleteError(null);
    setDeleteTarget(project);
  }, []);

  const handleDeleteConfirm = useCallback(async (): Promise<boolean> => {
    if (!deleteTarget) return false;
    setDeleteError(null);
    try {
      const removedId = deleteTarget.id;
      await deleteProject.mutateAsync(removedId);
      setDeleteTarget(null);
      if (selectedProjectId === removedId) {
        const next = projects.find((entry) => entry.id !== removedId);
        setSelectedProjectId(next?.id ?? null);
        setSelectedStageKey(null);
        setSelectedWorkId(null);
      }
      return true;
    } catch (err) {
      setDeleteError(
        getErrorMessage(err, t('offices.deleteDialog.errorFallback'))
      );
      return false;
    }
  }, [deleteProject, deleteTarget, projects, selectedProjectId, t]);

  if (!projectsLoading && projects.length === 0 && archivedProjects.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background">
        <EmptyState
          icon={<Building2 />}
          title={t('offices.empty.noProjectsTitle')}
          description={t('offices.empty.noProjectsHint')}
        />
      </div>
    );
  }

  const hasWorks = (topology?.works.length ?? 0) > 0;
  const showCanvas = paneMode !== 'gantt_only';
  const showGantt = paneMode !== 'canvas_only';

  return (
    <div
      data-testid="offices-stage-root"
      className="flex h-full min-h-0 w-full bg-background"
    >
      <OfficeProjectNav
        projects={projects}
        archivedProjects={archivedProjects}
        selectedProjectId={selectedProjectId}
        badges={badges}
        onSelectProject={handleSelectProject}
        onDuplicateProject={handleOpenDuplicate}
        onArchiveProject={handleArchiveProject}
        onRestoreProject={handleRestoreProject}
        onDeleteProject={handleOpenDelete}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-foreground">
              {selectedProject?.name ?? t('offices.header.noSelection')}
            </h1>
          </div>
          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label={t('offices.header.paneControlsAria')}
              className="flex items-center gap-0.5"
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  'h-7 w-7',
                  paneMode === 'gantt_only' && 'bg-accent text-foreground'
                )}
                aria-pressed={paneMode === 'gantt_only'}
                aria-label={t('offices.header.collapseCanvas')}
                title={t('offices.header.collapseCanvas')}
                data-testid="office-collapse-canvas"
                onClick={() => setPaneMode('gantt_only')}
              >
                <PanelTopClose className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  'h-7 w-7',
                  paneMode === 'canvas_only' && 'bg-accent text-foreground'
                )}
                aria-pressed={paneMode === 'canvas_only'}
                aria-label={t('offices.header.collapseGantt')}
                title={t('offices.header.collapseGantt')}
                data-testid="office-collapse-gantt"
                onClick={() => setPaneMode('canvas_only')}
              >
                <PanelBottomClose className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  'h-7 w-7',
                  paneMode === 'split' && 'bg-accent text-foreground'
                )}
                aria-pressed={paneMode === 'split'}
                aria-label={t('offices.header.restoreSplit')}
                title={t('offices.header.restoreSplit')}
                data-testid="office-restore-split"
                onClick={() => setPaneMode('split')}
              >
                <Rows2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              data-testid="office-create-work-btn"
              disabled={projects.length === 0}
              onClick={() => {
                setCreateError(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('offices.createWork')}
            </Button>
          </div>
        </header>

        {projects.length === 0 && archivedProjects.length > 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<Building2 />}
              title={t('offices.empty.allArchivedTitle')}
              description={t('offices.empty.allArchivedHint')}
            />
          </div>
        ) : topologyError ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<AlertCircle />}
              title={t('offices.error.title')}
              description={getErrorMessage(
                topologyError,
                t('offices.error.title')
              )}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="office-topology-retry"
                  onClick={() => void refetch()}
                >
                  {t('offices.error.retry')}
                </Button>
              }
            />
          </div>
        ) : topologyLoading && !topology ? (
          <div
            data-testid="office-topology-loading"
            className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground"
          >
            {t('offices.loading')}
          </div>
        ) : !hasWorks ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <EmptyState
              icon={<ChartGantt />}
              title={t('offices.empty.noWorksTitle')}
              description={t('offices.empty.noWorksHint')}
              action={
                <Button
                  type="button"
                  size="sm"
                  className="gap-1"
                  data-testid="office-empty-create-work"
                  onClick={() => {
                    setCreateError(null);
                    setCreateOpen(true);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('offices.createWork')}
                </Button>
              }
            />
          </div>
        ) : (
          <div
            ref={splitContainerRef}
            data-testid="office-split-container"
            data-pane-mode={paneMode}
            className="flex min-h-0 flex-1 flex-col"
          >
            {showCanvas ? (
              <div
                data-testid="office-canvas-pane"
                className="min-h-0 shrink-0 overflow-hidden"
                style={
                  paneMode === 'split'
                    ? { height: `${splitRatio * 100}%` }
                    : { height: '100%' }
                }
              >
                {topology ? (
                  <OfficeCanvas
                    projectId={topology.project_id}
                    stages={topology.stages}
                    edges={topology.edges}
                    selectedStageKey={selectedStageKey}
                    onSelectStage={handleSelectStageFromCanvas}
                  />
                ) : null}
              </div>
            ) : null}

            {paneMode === 'split' ? (
              <OfficeSplitHandle
                ratio={splitRatio}
                onRatioChange={handleRatioChange}
                containerRef={splitContainerRef}
              />
            ) : null}

            {showGantt ? (
              <div
                data-testid="office-gantt-pane"
                className="min-h-0 flex-1 overflow-hidden"
              >
                {topology ? (
                  <OfficeGantt
                    works={topology.works}
                    stages={topology.stages}
                    selectedStageKey={selectedStageKey}
                    selectedWorkId={selectedWorkId}
                    onSelectBar={handleSelectBar}
                    memberNames={memberNames}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <CreateWorkDialog
        open={createOpen}
        projects={projects}
        defaultProjectId={selectedProjectId}
        isSubmitting={createWork.isPending}
        errorMessage={createError}
        onClose={() => setCreateOpen(false)}
        onSubmit={handleCreateSubmit}
      />

      <DuplicateProjectDialog
        project={duplicateTarget}
        isSubmitting={duplicateProject.isPending}
        errorMessage={duplicateError}
        onClose={() => setDuplicateTarget(null)}
        onSubmit={handleDuplicateSubmit}
      />

      <DeleteProjectDialog
        project={deleteTarget}
        isSubmitting={deleteProject.isPending}
        errorMessage={deleteError}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}

// Re-exported for tests and future I6 floating-window wiring.
export type { OfficePaneMode };
