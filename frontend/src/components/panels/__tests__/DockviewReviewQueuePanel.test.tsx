import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDockviewPanelProps } from 'dockview-react';
import type {
  OperationsDeskInboxItem,
  OperationsDeskInboxResponse,
} from 'shared/types';

import {
  NOOP_PANEL_ACTIONS,
  PanelActionsContext,
} from '@/contexts/PanelActionsContext';
import { useLayoutStore } from '@/stores/useLayoutStore';
import { useOfficeNavigationStore } from '@/stores/useOfficeNavigationStore';
import { useReviewStudioStore } from '@/stores/useReviewStudioStore';
import { DockviewReviewQueuePanel } from '../DockviewReviewQueuePanel';

const mockNavigate = vi.hoisted(() => vi.fn());
const useOperationsDeskInboxMock = vi.hoisted(() => vi.fn());
const openOrFocusPanelMock = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => ({
    projectId: 'proj-route',
    workspaceId: 'ws-route',
  }),
}));

vi.mock('@/hooks/useOperationsDesk', () => ({
  useOperationsDeskInbox: useOperationsDeskInboxMock,
}));

const ENTRY: OperationsDeskInboxItem = {
  project_name: '公司 A',
  work_id: 'work-1',
  work_title: '工作一',
  desk_stage_key: 'analysis',
  desk_stage_name: '分析 Desk',
  open_annotation_count: 1,
  file_count: 2,
  current_review_round: 1,
  work_item: {
    id: 'wi-1',
    project_id: 'proj-1',
    desk_stage_id: 'stage-1',
    title: '审阅单',
    summary: '',
    status: 'pending_approval',
    legacy_session_id: null,
    is_legacy_projected: false,
    approval_note: null,
    created_by: 'bot-1',
    created_at: '2026-12-08T01:00:00Z',
    updated_at: '2026-12-08T02:00:00Z',
    assignments: [],
    artifact_summary: {
      total_count: 2,
      artifact_count: 2,
      collection_count: 0,
      diff_count: 0,
      file_count: 0,
      pending_count: 1,
      approved_count: 0,
    },
    artifacts: [],
  },
};

function inboxResponse(): OperationsDeskInboxResponse {
  return {
    pending_approval_count: 1,
    completed_count: 0,
    pending_artifact_count: 0,
    total_count: 1,
    changes_requested_count: 0,
    items: [ENTRY],
    bots_by_project: {},
  };
}

function renderQueuePanel() {
  return render(
    <PanelActionsContext.Provider
      value={{
        ...NOOP_PANEL_ACTIONS,
        openOrFocusPanel: openOrFocusPanelMock,
      }}
    >
      <DockviewReviewQueuePanel {...({} as IDockviewPanelProps)} />
    </PanelActionsContext.Provider>
  );
}

describe('DockviewReviewQueuePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOperationsDeskInboxMock.mockReturnValue({
      inbox: inboxResponse(),
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    });
    useReviewStudioStore.setState({
      workItemId: null,
      initialArtifactId: null,
      initialFilePath: null,
      pendingOpenRequest: null,
    });
    useOfficeNavigationStore.setState({
      pendingFocus: null,
      pendingWorkspaceInboxNonce: 0,
    });
    useLayoutStore.setState({
      activeTab: 'workspace',
      isEditorAreaVisible: false,
    });
  });

  it('sets the store and reuses the shell openOrFocusPanel Dockview path for the studio tab', async () => {
    renderQueuePanel();

    fireEvent.click(await screen.findByTestId('review-queue-row-wi-1'));

    expect(useReviewStudioStore.getState().workItemId).toBe('wi-1');
    expect(useReviewStudioStore.getState().pendingOpenRequest).toMatchObject({
      workItemId: 'wi-1',
    });
    expect(useLayoutStore.getState().isEditorAreaVisible).toBe(true);
    expect(openOrFocusPanelMock).toHaveBeenCalledTimes(1);
    expect(openOrFocusPanelMock).toHaveBeenCalledWith(
      'review-studio',
      '审阅台',
      {
        workItemId: 'wi-1',
        initialArtifactId: undefined,
        initialFilePath: undefined,
      }
    );
  });

  it('uses the existing Workspace-to-Offices focus jump with the row coordinates', async () => {
    renderQueuePanel();

    fireEvent.contextMenu(await screen.findByTestId('review-queue-row-wi-1'));
    fireEvent.click(screen.getByRole('menuitem', { name: '在办公室查看' }));

    expect(useOfficeNavigationStore.getState().pendingFocus).toMatchObject({
      projectId: 'proj-1',
      stageId: 'stage-1',
      stageKey: 'analysis',
      workId: 'work-1',
      workItemId: 'wi-1',
    });
    expect(useLayoutStore.getState().activeTab).toBe('offices');
    expect(mockNavigate).toHaveBeenCalledWith(
      '/local-projects/proj-route/sessions'
    );
  });
});
