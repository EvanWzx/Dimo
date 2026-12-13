import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  Building2,
  ChartGantt,
  ClipboardCheck,
  FileCheck2,
  MessageSquare,
  PanelBottomClose,
  PanelTopClose,
  Plus,
  Rows2,
  Settings2,
  Sparkles,
  Users,
} from 'lucide-react';
import type { Project, WorkItemView } from 'shared/types';
import {
  useAppContextMenu,
  type ProductContextMenuItem,
} from '@/components/context-menu';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useProject } from '@/contexts/ProjectContext';
import { useProjects } from '@/hooks/useProjects';
import { useOfficeProjects } from '@/hooks/useOfficeProjects';
import {
  useOfficeMemberNames,
  useOfficeProjectBadges,
  useOfficeProjectSnapshot,
  useOfficeTopology,
} from '@/hooks/useOfficeTopology';
import { operationsDeskApi } from '@/lib/api/operationsDesk';
import { getErrorMessage } from '@/lib/modals';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';
import { useFloatingPopupStore } from '@/stores/useFloatingPopupStore';
import { useOfficeNavigationStore } from '@/stores/useOfficeNavigationStore';
import { ReviewStudioContent } from '@/components/review/ReviewStudioContent';
import { CreateWorkDialog } from './CreateWorkDialog';
import { DeskGroupChatWindow } from './DeskGroupChatWindow';
import { OfficeCanvas } from './OfficeCanvas';
import {
  OfficeFloatingWindowHost,
  type OfficeFloatingWindowItem,
  type OfficeFloatingWindowKind,
} from './OfficeFloatingWindowHost';
import { OfficeGantt } from './OfficeGantt';
import {
  DeleteProjectDialog,
  DuplicateProjectDialog,
} from './OfficeProjectDialogs';
import { OfficeProjectNav } from './OfficeProjectNav';
import {
  OfficeProjectSettingsWindow,
  type OfficeInlineSettingsKind,
} from './OfficeProjectSettingsWindow';
import { OfficeSplitHandle } from './OfficeSplitHandle';
import {
  clampSplitRatio,
  OFFICE_SPLIT_RATIO_DEFAULT,
  type OfficePaneMode,
} from './officeSplit';

const LazyAgentSettings = lazy(() =>
  import('@/pages/settings/AgentSettings').then((m) => ({
    default: m.AgentSettings,
  }))
);
const LazySkillsSettings = lazy(() =>
  import('@/pages/settings/SkillsSettings').then((m) => ({
    default: m.SkillsSettings,
  }))
);
const LazyMcpSettings = lazy(() =>
  import('@/pages/settings/McpSettings').then((m) => ({
    default: m.McpSettings,
  }))
);
const LazyAssetPackagesSettings = lazy(() =>
  import('@/pages/settings/AssetPackagesSettings').then((m) => ({
    default: m.AssetPackagesSettings,
  }))
);

type FloatingWindowSpec =
  | {
      id: string;
      kind: 'desk_chat';
      projectId: string;
      stageKey: string;
      title: string;
      subtitle: string;
      minimized: boolean;
      maximized?: boolean;
      zIndex: number;
      position: { x: number; y: number };
      width?: number;
      height?: number;
    }
  | {
      id: string;
      kind: 'deliverable_review';
      projectId: string;
      edgeId?: string;
      stageId?: string | null;
      stageName?: string | null;
      workItemId?: string | null;
      initialArtifactId?: string | null;
      title: string;
      subtitle: string;
      minimized: boolean;
      maximized?: boolean;
      zIndex: number;
      position: { x: number; y: number };
      width?: number;
      height?: number;
    }
  | {
      id: string;
      kind: 'project_settings';
      projectId: string;
      title: string;
      subtitle: string;
      minimized: boolean;
      maximized?: boolean;
      zIndex: number;
      position: { x: number; y: number };
      width?: number;
      height?: number;
    }
  | {
      id: string;
      kind: 'settings';
      settingsKind: OfficeInlineSettingsKind;
      title: string;
      subtitle?: string;
      minimized: boolean;
      maximized?: boolean;
      zIndex: number;
      position: { x: number; y: number };
      width?: number;
      height?: number;
    };

type FloatingWindowOpenInput = FloatingWindowSpec extends infer T
  ? T extends FloatingWindowSpec
    ? Omit<T, 'minimized' | 'zIndex' | 'position'> & {
        position?: { x: number; y: number };
      }
    : never
  : never;

function reviewItemsAtStage(
  items: readonly WorkItemView[],
  stageId: string | null | undefined
): WorkItemView[] {
  return stageId ? items.filter((item) => item.desk_stage_id === stageId) : [];
}

function singleReviewItemId(items: readonly WorkItemView[]): string | null {
  return items.length === 1 ? items[0].id : null;
}

interface OfficesStageProps {
  workspaceId?: string | null;
  /** Whether the Offices tab is foregrounded (prevents background KeepAlive mounts from overwriting Master surface context). */
  isActive?: boolean;
}

/**
 * Offices split-screen sandbox: left project navigation, read-only topology
 * canvas on top, multi-run Gantt on the bottom, with a draggable split ratio,
 * linked stage/run highlighting, and floating Desk/Deliverable/Settings windows.
 */
export function OfficesStage({
  workspaceId = null,
  isActive = false,
}: OfficesStageProps = {}) {
  const { t } = useTranslation('panels');
  const { openSurfaceMenu } = useAppContextMenu();
  const openMasterWithContext = useFloatingMasterStore(
    (s) => s.openWithContext
  );
  const patchMasterSurfaceContext = useFloatingMasterStore(
    (s) => s.patchSurfaceContext
  );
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
    if (
      pendingSelectProjectId &&
      selectedProjectId === pendingSelectProjectId
    ) {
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
  const [jumpFocusNonce, setJumpFocusNonce] = useState(0);
  const pendingFocus = useOfficeNavigationStore((s) => s.pendingFocus);
  const clearPendingFocus = useOfficeNavigationStore(
    (s) => s.clearPendingFocus
  );
  const requestOpenWorkspaceInbox = useOfficeNavigationStore(
    (s) => s.requestOpenWorkspaceInbox
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<Project | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const projectIds = useMemo(
    () => projects.map((project) => project.id),
    [projects]
  );
  const badges = useOfficeProjectBadges(projectIds);
  const memberNames = useOfficeMemberNames(selectedProjectId);
  const { data: projectSnapshot, refetch: refetchSnapshot } =
    useOfficeProjectSnapshot(selectedProjectId);
  const {
    topology,
    isLoading: topologyLoading,
    error: topologyError,
    refetch,
    createWork,
  } = useOfficeTopology(selectedProjectId);

  const appliedFocusNonceRef = useRef<number | null>(null);

  // Consume Workspace -> Offices one-click context jumps (Iteration I7):
  // switches to target project once per nonce, restores split view, highlights the Desk
  // on canvas, and scrolls the Work row into view in Gantt; fails open if topology errors
  // or if the user manually selects another project before topology settles.
  useEffect(() => {
    if (!pendingFocus) return;
    if (projectsLoading) return;
    const targetExists = projects.some(
      (project) => project.id === pendingFocus.projectId
    );
    if (!targetExists) {
      clearPendingFocus(pendingFocus.nonce);
      return;
    }

    if (appliedFocusNonceRef.current !== pendingFocus.nonce) {
      appliedFocusNonceRef.current = pendingFocus.nonce;
      setPaneMode('split');
      if (selectedProjectId !== pendingFocus.projectId) {
        lastSyncedRouteProjectIdRef.current = routeProjectId ?? null;
        setPendingSelectProjectId(pendingFocus.projectId);
        setSelectedProjectId(pendingFocus.projectId);
        setSelectedStageKey(null);
        setSelectedWorkId(null);
        return;
      }
    }

    // Never override a project the user already switched away to after initial apply.
    if (selectedProjectId !== pendingFocus.projectId) {
      clearPendingFocus(pendingFocus.nonce);
      return;
    }

    if (topologyError) {
      clearPendingFocus(pendingFocus.nonce);
      return;
    }

    if (!topology || topology.project_id !== pendingFocus.projectId) {
      return;
    }

    const resolvedStageKey =
      pendingFocus.stageKey ??
      (pendingFocus.stageId
        ? topology.stages.find((s) => s.id === pendingFocus.stageId)?.stage_key
        : null) ??
      null;
    const resolvedWorkId =
      pendingFocus.workId ??
      (pendingFocus.workItemId
        ? topology.works.find((w) =>
            w.bars.some((bar) => bar.work_item_id === pendingFocus.workItemId)
          )?.id
        : null) ??
      null;

    setSelectedStageKey(resolvedStageKey);
    setSelectedWorkId(resolvedWorkId);
    setJumpFocusNonce((n) => n + 1);
    clearPendingFocus(pendingFocus.nonce);
  }, [
    clearPendingFocus,
    pendingFocus,
    projects,
    projectsLoading,
    routeProjectId,
    selectedProjectId,
    topology,
    topologyError,
  ]);

  const [floatingWindows, setFloatingWindows] = useState<FloatingWindowSpec[]>(
    []
  );
  const nextZIndexRef = useRef(10);

  const openOrFocusWindow = useCallback((spec: FloatingWindowOpenInput) => {
    setFloatingWindows((prev) => {
      const zIndex = (nextZIndexRef.current += 1);
      const existingIndex = prev.findIndex((win) => win.id === spec.id);
      if (existingIndex >= 0) {
        return prev.map((win, idx) =>
          idx === existingIndex
            ? ({
                ...win,
                ...spec,
                ...(win.kind === 'deliverable_review' && win.workItemId
                  ? { workItemId: win.workItemId }
                  : {}),
                minimized: false,
                zIndex,
                position: win.position,
              } as FloatingWindowSpec)
            : win
        );
      }
      const offset = (prev.length % 5) * 28;
      const position = spec.position ?? { x: 48 + offset, y: 48 + offset };
      return [
        ...prev,
        {
          ...spec,
          minimized: false,
          zIndex,
          position,
        } as FloatingWindowSpec,
      ];
    });
  }, []);

  const handleFocusWindow = useCallback((id: string) => {
    setFloatingWindows((prev) => {
      const zIndex = (nextZIndexRef.current += 1);
      return prev.map((win) => (win.id === id ? { ...win, zIndex } : win));
    });
  }, []);

  const handleMinimizeWindow = useCallback((id: string) => {
    setFloatingWindows((prev) =>
      prev.map((win) => (win.id === id ? { ...win, minimized: true } : win))
    );
  }, []);

  const handleRestoreWindow = useCallback((id: string) => {
    setFloatingWindows((prev) => {
      const zIndex = (nextZIndexRef.current += 1);
      return prev.map((win) =>
        win.id === id ? { ...win, minimized: false, zIndex } : win
      );
    });
  }, []);

  const handleCloseWindow = useCallback((id: string) => {
    setFloatingWindows((prev) => prev.filter((win) => win.id !== id));
  }, []);

  const handleMoveWindow = useCallback(
    (id: string, position: { x: number; y: number }) => {
      setFloatingWindows((prev) =>
        prev.map((win) => (win.id === id ? { ...win, position } : win))
      );
    },
    []
  );

  const handleResizeWindow = useCallback(
    (
      id: string,
      rect: { x: number; y: number; width: number; height: number }
    ) => {
      setFloatingWindows((prev) =>
        prev.map((win) =>
          win.id === id
            ? {
                ...win,
                position: { x: rect.x, y: rect.y },
                width: rect.width,
                height: rect.height,
              }
            : win
        )
      );
    },
    []
  );

  const handleToggleMaximizeWindow = useCallback((id: string) => {
    setFloatingWindows((prev) => {
      const zIndex = (nextZIndexRef.current += 1);
      return prev.map((win) =>
        win.id === id
          ? { ...win, maximized: !win.maximized, minimized: false, zIndex }
          : win
      );
    });
  }, []);

  // Persist the materialized real `work_item_id` into the window spec so a
  // legacy virtual id is replaced in place and resolution never falls back
  // to the stale virtual row on the next snapshot refresh.
  const bindDeliverableWorkItem = useCallback(
    (windowId: string, realWorkItemId: string) => {
      setFloatingWindows((prev) =>
        prev.map((win) =>
          win.id === windowId && win.kind === 'deliverable_review'
            ? { ...win, workItemId: realWorkItemId }
            : win
        )
      );
    },
    []
  );

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  // Continuously publish Offices live location context to the global Master
  // widget ONLY while the Offices tab is active (KeepAlive mounts stay hidden).
  useEffect(() => {
    if (!isActive) return;
    const selectedStage = selectedStageKey
      ? (topology?.stages.find((s) => s.stage_key === selectedStageKey) ?? null)
      : null;
    const selectedWork = selectedWorkId
      ? (topology?.works.find((w) => w.id === selectedWorkId) ?? null)
      : null;
    patchMasterSurfaceContext({
      activeTab: 'offices',
      projectId: selectedProjectId,
      projectName: selectedProject?.name ?? null,
      stageKey: selectedStage?.stage_key ?? null,
      stageName: selectedStage?.name ?? null,
      workId: selectedWork?.id ?? null,
      workTitle: selectedWork?.title ?? null,
    });
  }, [
    isActive,
    patchMasterSurfaceContext,
    selectedProject?.name,
    selectedProjectId,
    selectedStageKey,
    selectedWorkId,
    topology?.stages,
    topology?.works,
  ]);

  const handleOpenDeskWindow = useCallback(
    (stageKey: string) => {
      if (!selectedProjectId || !topology) return;
      const stage = topology.stages.find((s) => s.stage_key === stageKey);
      if (!stage) return;
      setSelectedStageKey(stageKey);
      openOrFocusWindow({
        id: `desk:${selectedProjectId}:${stageKey}`,
        kind: 'desk_chat',
        projectId: selectedProjectId,
        stageKey,
        title: stage.name,
        subtitle: t('offices.deskChat.subtitle'),
        width: 560,
        height: 520,
      });
    },
    [openOrFocusWindow, selectedProjectId, t, topology]
  );

  const handleOpenDeskMembersSettings = useCallback(
    async (stageKey: string) => {
      if (!selectedProjectId || !topology) return;
      const stage = topology.stages.find((s) => s.stage_key === stageKey);
      if (!stage) return;
      setSelectedStageKey(stageKey);
      try {
        const groupSpaceId =
          stage.group_space_id ??
          (
            await operationsDeskApi.ensureStageGroupSpace({
              projectId: selectedProjectId,
              stageKey,
              workspaceId,
            })
          ).group_space_id;
        useFloatingPopupStore.getState().openPopup({
          id: `space-collection:${groupSpaceId}`,
          title: `${stage.name} · ${t('offices.deskActions.manageMembersTitle')}`,
          component: 'space-collection',
          params: {
            spaceId: groupSpaceId,
            spaceName: stage.name,
            workspaceId: workspaceId ?? undefined,
            projectId: selectedProjectId,
            variant: 'group',
            initialTab: 'members',
          },
          width: 620,
          height: 600,
        });
      } catch (err) {
        toast.error(getErrorMessage(err, t('offices.deskChat.initFailed')));
      }
    },
    [selectedProjectId, t, topology, workspaceId]
  );

  const handleOpenDeskDeliverables = useCallback(
    (stageKey: string) => {
      if (!selectedProjectId || !topology) return;
      const stage = topology.stages.find((s) => s.stage_key === stageKey);
      if (!stage) return;
      setSelectedStageKey(stageKey);
      openOrFocusWindow({
        id: `deliverable:${selectedProjectId}:stage:${stageKey}`,
        kind: 'deliverable_review',
        projectId: selectedProjectId,
        stageId: stage.id,
        stageName: stage.name,
        workItemId: singleReviewItemId(
          reviewItemsAtStage(projectSnapshot?.items ?? [], stage.id)
        ),
        title: `${stage.name} · ${t('offices.deliverable.subtitle')}`,
        subtitle: t('offices.deliverable.subtitle'),
        width: 960,
        height: 640,
      });
    },
    [openOrFocusWindow, projectSnapshot, selectedProjectId, t, topology]
  );

  const handleDeskContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>, stageKey: string) => {
      if (!selectedProjectId || !topology) return;
      const stage = topology.stages.find((s) => s.stage_key === stageKey);
      if (!stage) return;
      setSelectedStageKey(stageKey);
      const projectName = selectedProject?.name ?? selectedProjectId;
      const items: ProductContextMenuItem[] = [
        {
          id: 'desk-open-chat',
          label: t('offices.deskActions.openChat'),
          icon: MessageSquare,
          onSelect: () => handleOpenDeskWindow(stageKey),
        },
        {
          id: 'desk-manage-members',
          label: t('offices.deskActions.manageMembers'),
          icon: Users,
          onSelect: () => {
            void handleOpenDeskMembersSettings(stageKey);
          },
        },
        {
          id: 'desk-view-deliverables',
          label: t('offices.deskActions.viewDeliverables'),
          icon: FileCheck2,
          onSelect: () => handleOpenDeskDeliverables(stageKey),
        },
        { type: 'separator', id: 'desk-master-sep' },
        {
          id: 'desk-ask-master',
          label: t('offices.deskActions.askMaster'),
          icon: Sparkles,
          onSelect: () => {
            openMasterWithContext({
              kind: 'desk',
              projectId: selectedProjectId,
              projectName,
              stageKey: stage.stage_key,
              stageName: stage.name,
              title: `${projectName} · ${stage.name}`,
              promptPrefill: `请汇报项目「${projectName}」中「${stage.name}」当前的推进进度、成员分工与潜在卡点。`,
            });
          },
        },
      ];
      openSurfaceMenu(event, items);
    },
    [
      handleOpenDeskDeliverables,
      handleOpenDeskMembersSettings,
      handleOpenDeskWindow,
      openMasterWithContext,
      openSurfaceMenu,
      selectedProject?.name,
      selectedProjectId,
      t,
      topology,
    ]
  );

  const handleOpenDeliverableWindow = useCallback(
    (edgeId: string) => {
      if (!selectedProjectId || !topology) return;
      const edge = topology.edges.find((e) => e.id === edgeId);
      const sourceStage = edge
        ? topology.stages.find((s) => s.stage_key === edge.source_stage_key)
        : null;
      const label =
        edge?.deliverable_label?.trim() ||
        sourceStage?.name ||
        t('offices.deliverable.subtitle');
      openOrFocusWindow({
        id: `deliverable:${selectedProjectId}:${edgeId}`,
        kind: 'deliverable_review',
        projectId: selectedProjectId,
        edgeId,
        stageId: sourceStage?.id ?? null,
        stageName: sourceStage?.name ?? null,
        workItemId: singleReviewItemId(
          reviewItemsAtStage(projectSnapshot?.items ?? [], sourceStage?.id)
        ),
        title: label,
        subtitle: t('offices.deliverable.subtitle'),
        width: 960,
        height: 640,
      });
    },
    [openOrFocusWindow, projectSnapshot, selectedProjectId, t, topology]
  );

  const handleOpenProjectSettings = useCallback(
    (project: Project) => {
      openOrFocusWindow({
        id: `project-settings:${project.id}`,
        kind: 'project_settings',
        projectId: project.id,
        title: `${t('offices.projectSettings.title')} · ${project.name}`,
        subtitle: project.root_path || t('offices.projectSettings.noPath'),
        width: 560,
        height: 540,
      });
    },
    [openOrFocusWindow, t]
  );

  const handleOpenInlineSettings = useCallback(
    (settingsKind: OfficeInlineSettingsKind) => {
      openOrFocusWindow({
        id: `settings:${settingsKind}`,
        kind: 'settings',
        settingsKind,
        title: t(`offices.settingsWindows.${settingsKind}`),
        width: 720,
        height: 560,
      });
    },
    [openOrFocusWindow, t]
  );

  const handleSelectProject = useCallback(
    (projectId: string) => {
      if (pendingFocus) {
        clearPendingFocus(pendingFocus.nonce);
      }
      setPendingSelectProjectId(null);
      setSelectedProjectId(projectId);
      setSelectedStageKey(null);
      setSelectedWorkId(null);
    },
    [clearPendingFocus, pendingFocus]
  );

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

  const renderedFloatingWindows = useMemo<OfficeFloatingWindowItem[]>(() => {
    return floatingWindows
      .map((spec): OfficeFloatingWindowItem | null => {
        if (spec.kind === 'desk_chat') {
          const stage =
            topology?.project_id === spec.projectId
              ? topology.stages.find((s) => s.stage_key === spec.stageKey)
              : null;
          if (!stage) return null;
          const proj =
            projects.find((p) => p.id === spec.projectId) ?? selectedProject;
          return {
            id: spec.id,
            kind: spec.kind as OfficeFloatingWindowKind,
            title: spec.title,
            subtitle: spec.subtitle,
            minimized: spec.minimized,
            maximized: spec.maximized,
            zIndex: spec.zIndex,
            position: spec.position,
            width: spec.width,
            height: spec.height,
            content: (
              <DeskGroupChatWindow
                projectId={spec.projectId}
                projectName={proj?.name ?? spec.projectId}
                workspaceId={workspaceId}
                stage={stage}
                memberNames={memberNames}
              />
            ),
          };
        }

        if (spec.kind === 'deliverable_review') {
          const proj =
            projects.find((p) => p.id === spec.projectId) ?? selectedProject;
          const snapshotItems =
            spec.projectId === projectSnapshot?.project_id
              ? (projectSnapshot?.items ?? [])
              : [];
          const candidates = spec.workItemId
            ? []
            : reviewItemsAtStage(snapshotItems, spec.stageId);
          return {
            id: spec.id,
            kind: spec.kind,
            title: spec.title,
            subtitle: spec.subtitle,
            minimized: spec.minimized,
            maximized: spec.maximized,
            zIndex: spec.zIndex,
            position: spec.position,
            width: spec.width,
            height: spec.height,
            content: spec.workItemId ? (
              <ReviewStudioContent
                key={spec.workItemId}
                container="office_window"
                workItemId={spec.workItemId}
                projectId={spec.projectId}
                projectName={proj?.name ?? spec.projectId}
                initialArtifactId={spec.initialArtifactId ?? null}
                onWorkItemMaterialized={(realWorkItemId) =>
                  bindDeliverableWorkItem(spec.id, realWorkItemId)
                }
                onSubmitted={() => {
                  void refetch();
                  void refetchSnapshot();
                }}
              />
            ) : candidates.length > 0 ? (
              <div className="flex flex-1 flex-col items-start gap-2 overflow-auto p-4">
                <p className="text-sm text-muted-foreground">
                  {t('offices.deliverable.selectWorkItem')}
                </p>
                {candidates.map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    variant="outline"
                    onClick={() => bindDeliverableWorkItem(spec.id, item.id)}
                  >
                    {item.title}
                  </Button>
                ))}
              </div>
            ) : (
              <div
                data-testid="deliverable-review-empty"
                className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
              >
                <p className="text-sm font-medium text-foreground">
                  {spec.title}
                </p>
                <p className="max-w-sm text-xs text-muted-foreground">
                  {t('offices.deliverable.emptyHint')}
                </p>
              </div>
            ),
          };
        }

        if (spec.kind === 'project_settings') {
          const proj =
            projects.find((p) => p.id === spec.projectId) ??
            archivedProjects.find((p) => p.id === spec.projectId) ??
            null;
          if (!proj) return null;
          const isCurrent = topology?.project_id === proj.id;
          return {
            id: spec.id,
            kind: spec.kind,
            title: spec.title,
            subtitle: spec.subtitle,
            minimized: spec.minimized,
            maximized: spec.maximized,
            zIndex: spec.zIndex,
            position: spec.position,
            width: spec.width,
            height: spec.height,
            content: (
              <OfficeProjectSettingsWindow
                project={proj}
                flowBlueprintRef={
                  isCurrent ? topology?.flow_blueprint_ref : null
                }
                stageCount={isCurrent ? (topology?.stages.length ?? 0) : 0}
                bots={
                  projectSnapshot?.project_id === proj.id
                    ? projectSnapshot.available_bots
                    : []
                }
                onOpenSettingsWindow={handleOpenInlineSettings}
              />
            ),
          };
        }

        const SettingsComponent =
          spec.settingsKind === 'agent'
            ? LazyAgentSettings
            : spec.settingsKind === 'skills'
              ? LazySkillsSettings
              : spec.settingsKind === 'mcp'
                ? LazyMcpSettings
                : LazyAssetPackagesSettings;

        return {
          id: spec.id,
          kind: spec.kind,
          title: spec.title,
          subtitle: spec.subtitle,
          minimized: spec.minimized,
          maximized: spec.maximized,
          zIndex: spec.zIndex,
          position: spec.position,
          width: spec.width,
          height: spec.height,
          content: (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <Suspense
                fallback={
                  <div className="flex h-32 items-center justify-center text-xs text-muted-foreground">
                    {t('offices.windows.loadingSettings')}
                  </div>
                }
              >
                <SettingsComponent />
              </Suspense>
            </div>
          ),
        };
      })
      .filter((item): item is OfficeFloatingWindowItem => item !== null);
  }, [
    archivedProjects,
    floatingWindows,
    bindDeliverableWorkItem,
    handleOpenInlineSettings,
    memberNames,
    projectSnapshot,
    projects,
    refetch,
    refetchSnapshot,
    selectedProject,
    t,
    topology,
    workspaceId,
  ]);

  if (
    !projectsLoading &&
    projects.length === 0 &&
    archivedProjects.length === 0
  ) {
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
        onOpenProjectSettings={handleOpenProjectSettings}
        onDuplicateProject={handleOpenDuplicate}
        onArchiveProject={handleArchiveProject}
        onRestoreProject={handleRestoreProject}
        onDeleteProject={handleOpenDelete}
      />

      <div className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-foreground">
              {selectedProject?.name ?? t('offices.header.noSelection')}
            </h1>
            {selectedProject ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-muted-foreground hover:text-foreground"
                data-testid="office-header-project-settings"
                aria-label={t('offices.header.projectSettings')}
                title={t('offices.header.projectSettings')}
                onClick={() => handleOpenProjectSettings(selectedProject)}
              >
                <Settings2 className="h-3.5 w-3.5" />
              </Button>
            ) : null}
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
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              data-testid="office-jump-approval-inbox"
              onClick={requestOpenWorkspaceInbox}
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              {t('offices.header.approvalInbox')}
            </Button>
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
                    focusNonce={jumpFocusNonce}
                    onSelectStage={handleSelectStageFromCanvas}
                    onOpenDesk={handleOpenDeskWindow}
                    onDeskContextMenu={handleDeskContextMenu}
                    onOpenDeliverable={handleOpenDeliverableWindow}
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
                    focusNonce={jumpFocusNonce}
                    onSelectBar={handleSelectBar}
                    memberNames={memberNames}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        )}

        <OfficeFloatingWindowHost
          windows={renderedFloatingWindows}
          onFocus={handleFocusWindow}
          onMinimize={handleMinimizeWindow}
          onRestore={handleRestoreWindow}
          onToggleMaximize={handleToggleMaximizeWindow}
          onClose={handleCloseWindow}
          onMove={handleMoveWindow}
          onResize={handleResizeWindow}
        />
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
