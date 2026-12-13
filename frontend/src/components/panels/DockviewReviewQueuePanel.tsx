import { startTransition, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import type { IDockviewPanelProps } from 'dockview-react';
import type { OperationsDeskInboxItem } from 'shared/types';

import { ReviewQueuePanel } from '@/components/review/ReviewQueuePanel';
import { usePanelActionsContext } from '@/contexts/PanelActionsContext';
import { OFFICES_WORKSPACE_TAB } from '@/lib/hostSurfaceIds';
import { paths } from '@/lib/paths';
import { useLayoutStore } from '@/stores/useLayoutStore';
import { useOfficeNavigationStore } from '@/stores/useOfficeNavigationStore';
import { useReviewStudioStore } from '@/stores/useReviewStudioStore';

export const REVIEW_STUDIO_PANEL_ID = 'review-studio' as const;

/** Left-dock host wiring the review queue to the singleton studio Free Tab. */
export function DockviewReviewQueuePanel(_props: IDockviewPanelProps) {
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

  const { openOrFocusPanel } = usePanelActionsContext();
  const activeWorkItemId = useReviewStudioStore((state) => state.workItemId);
  const requestOpenStudio = useReviewStudioStore(
    (state) => state.requestOpenStudio
  );
  const setEditorAreaVisible = useLayoutStore(
    (state) => state.setEditorAreaVisible
  );
  const setActiveTab = useLayoutStore((state) => state.setActiveTab);
  const requestFocusInOffices = useOfficeNavigationStore(
    (state) => state.requestFocusInOffices
  );

  const handleSelectWorkItem = useCallback(
    (entry: OperationsDeskInboxItem) => {
      const workItemId = entry.work_item.id;
      requestOpenStudio({ workItemId });
      setEditorAreaVisible(true);
      // Reuse the shell's sibling-panel path: it focuses an existing Dockview
      // panel after merging these params, or adds it inside an editor group.
      openOrFocusPanel(REVIEW_STUDIO_PANEL_ID, t('review.studioTitle'), {
        workItemId,
        initialArtifactId: undefined,
        initialFilePath: undefined,
      });
    },
    [openOrFocusPanel, requestOpenStudio, setEditorAreaVisible, t]
  );

  const handleJumpToOffice = useCallback(
    (entry: OperationsDeskInboxItem) => {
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
    },
    [
      navigate,
      requestFocusInOffices,
      routeProjectId,
      routeSessionId,
      routeWorkspaceId,
      setActiveTab,
    ]
  );

  return (
    <ReviewQueuePanel
      activeWorkItemId={activeWorkItemId}
      onSelectWorkItem={handleSelectWorkItem}
      onJumpToOffice={handleJumpToOffice}
    />
  );
}

export default DockviewReviewQueuePanel;
