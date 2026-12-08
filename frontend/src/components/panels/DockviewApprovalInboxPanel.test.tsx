import '@/i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDockviewPanelProps } from 'dockview-react';
import type { OperationsDeskInboxResponse } from 'shared/types';
import { DockviewApprovalInboxPanel } from './DockviewApprovalInboxPanel';
import { useLayoutStore } from '@/stores/useLayoutStore';
import { useOfficeNavigationStore } from '@/stores/useOfficeNavigationStore';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => ({
    projectId: 'proj-a',
    workspaceId: 'ws-a',
  }),
}));

const mockInboxApi = vi.hoisted(() => ({
  listInbox: vi.fn(),
  transitionWorkItem: vi.fn(),
  assignBot: vi.fn(),
  releaseBot: vi.fn(),
  addArtifact: vi.fn(),
  getArtifactProvenance: vi.fn(),
  reviewArtifact: vi.fn(),
}));

vi.mock('@/lib/api/operationsDesk', () => ({
  operationsDeskApi: mockInboxApi,
}));

vi.mock('@/lib/backendTransport', () => ({
  backendListen: vi.fn(async () => () => {}),
}));

const SAMPLE_INBOX: OperationsDeskInboxResponse = {
  pending_approval_count: 1,
  completed_count: 1,
  pending_artifact_count: 1,
  total_count: 2,
  bots_by_project: {
    'proj-b': [
      {
        id: 'bot-1',
        name: '研究员 Bot',
        avatar: null,
        role_id: 'researcher',
        department: 'research',
        write_access: 'write_isolated',
      },
    ],
    'proj-a': [],
  },
  items: [
    {
      project_name: 'quant-analysis',
      work_id: 'work-b1',
      work_title: '公司 A 量化分析',
      desk_stage_key: 'research',
      desk_stage_name: '投研分析组',
      work_item: {
        id: 'wi-pending-1',
        project_id: 'proj-b',
        desk_stage_id: 'stage-b1',
        title: '财报深度摘要待审批',
        summary: '已完成同行对比与关键风险提示',
        status: 'pending_approval',
        legacy_session_id: null,
        is_legacy_projected: false,
        approval_note: null,
        created_by: 'bot-1',
        created_at: '2026-12-08T01:00:00Z',
        updated_at: '2026-12-08T02:00:00Z',
        assignments: [
          {
            id: 'assign-1',
            work_item_id: 'wi-pending-1',
            member_id: 'bot-1',
            member_name: '研究员 Bot',
            member_avatar: null,
            department: 'research',
            agent_session_id: null,
            agent_task_id: null,
            workspace_id: null,
            override_skills: [],
            override_mcps: [],
            write_access: 'write_isolated',
            claim_state: 'completed',
            created_at: '2026-12-08T01:00:00Z',
            updated_at: '2026-12-08T01:30:00Z',
          },
        ],
        artifact_summary: {
          total_count: 1,
          artifact_count: 1,
          collection_count: 0,
          diff_count: 0,
          file_count: 0,
          pending_count: 1,
          approved_count: 0,
        },
        artifacts: [
          {
            id: 'art-1',
            work_item_id: 'wi-pending-1',
            desk_stage_id: 'stage-b1',
            source_kind: 'artifact',
            title: '公司 A 财报摘要',
            relative_path: 'reports/company-a.md',
            source_member_id: 'bot-1',
            source_member_name: '研究员 Bot',
            approval_state: 'pending',
            created_at: '2026-12-08T01:45:00Z',
            updated_at: '2026-12-08T01:45:00Z',
          },
        ],
      },
    },
    {
      project_name: 'quant-system',
      work_id: 'work-a1',
      work_title: '量化系统风控上线',
      desk_stage_key: 'qa',
      desk_stage_name: '风控审计组',
      work_item: {
        id: 'wi-completed-2',
        project_id: 'proj-a',
        desk_stage_id: 'stage-a2',
        title: '回测验证报告待归档',
        summary: '已通过全部门禁校验',
        status: 'completed',
        legacy_session_id: null,
        is_legacy_projected: false,
        approval_note: null,
        created_by: 'boss',
        created_at: '2026-12-08T00:00:00Z',
        updated_at: '2026-12-08T01:00:00Z',
        assignments: [],
        artifact_summary: {
          total_count: 0,
          artifact_count: 0,
          collection_count: 0,
          diff_count: 0,
          file_count: 0,
          pending_count: 0,
          approved_count: 0,
        },
        artifacts: [],
      },
    },
  ],
};

function renderInboxPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DockviewApprovalInboxPanel {...({} as IDockviewPanelProps)} />
    </QueryClientProvider>
  );
}

describe('DockviewApprovalInboxPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLayoutStore.setState({ activeTab: 'workspace' });
    useOfficeNavigationStore.setState({
      pendingFocus: null,
      pendingWorkspaceInboxNonce: 0,
    });
    mockInboxApi.listInbox.mockResolvedValue(SAMPLE_INBOX);
    mockInboxApi.transitionWorkItem.mockResolvedValue(
      SAMPLE_INBOX.items[0].work_item
    );
    mockInboxApi.getArtifactProvenance.mockResolvedValue({
      artifact: SAMPLE_INBOX.items[0].work_item.artifacts[0],
      project_id: 'proj-b',
      work_id: 'work-b1',
      work_title: '公司 A 量化分析',
      work_item_id: 'wi-pending-1',
      work_item_title: '财报深度摘要待审批',
      work_item_status: 'pending_approval',
      work_item_approval_note: null,
      desk_stage_id: 'stage-b1',
      desk_stage_key: 'research',
      desk_stage_name: '投研分析组',
      group_space_id: 'space-1',
      group_space_messages: [],
      assignments: [],
      linked_talk_ids: [],
    });
  });

  it('aggregates cross-project approvals and archive items, filters cleanly, and supports direct approve/archive', async () => {
    const user = userEvent.setup();
    renderInboxPanel();

    expect(
      await screen.findByTestId('work-item-card-wi-pending-1')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('work-item-card-wi-completed-2')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('inbox-project-badge-wi-pending-1')
    ).toHaveTextContent('quant-analysis');
    expect(
      screen.getByTestId('inbox-project-badge-wi-completed-2')
    ).toHaveTextContent('quant-system');

    // Filter to completed only
    await user.click(screen.getByTestId('approval-inbox-filter-completed'));
    expect(
      screen.queryByTestId('work-item-card-wi-pending-1')
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId('work-item-card-wi-completed-2')
    ).toBeInTheDocument();

    // Archive completed item directly
    await user.click(
      screen.getByTestId('work-item-action-wi-completed-2-archived')
    );
    await waitFor(() => {
      expect(mockInboxApi.transitionWorkItem).toHaveBeenCalledWith({
        workItemId: 'wi-completed-2',
        targetStatus: 'archived',
        approvalNote: undefined,
      });
    });

    // Switch back to all and filter by project
    await user.click(screen.getByTestId('approval-inbox-filter-all'));
    await user.selectOptions(
      screen.getByTestId('approval-inbox-project-filter'),
      'proj-b'
    );
    expect(
      screen.getByTestId('work-item-card-wi-pending-1')
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId('work-item-card-wi-completed-2')
    ).not.toBeInTheDocument();

    // When the selected project no longer has items after refresh, projectFilter resets to 'all'
    mockInboxApi.listInbox.mockResolvedValueOnce({
      ...SAMPLE_INBOX,
      pending_approval_count: 0,
      pending_artifact_count: 0,
      total_count: 1,
      items: [SAMPLE_INBOX.items[1]],
    });
    await user.click(screen.getByTestId('approval-inbox-refresh'));
    await waitFor(() => {
      expect(screen.getByTestId('approval-inbox-project-filter')).toHaveValue(
        'all'
      );
      expect(
        screen.getByTestId('work-item-card-wi-completed-2')
      ).toBeInTheDocument();
    });
  });

  it('opens DeliverableReviewWindow drawer and jumps to Offices with exact project/Desk/Work context', async () => {
    const user = userEvent.setup();
    renderInboxPanel();

    expect(
      await screen.findByTestId('work-item-card-wi-pending-1')
    ).toBeInTheDocument();

    // Open inline DeliverableReviewWindow drawer reusing I6 provenance & review (single review button)
    expect(
      screen.queryByTestId('inbox-review-btn-wi-pending-1')
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByTestId('work-item-review-artifacts-wi-pending-1')
    );
    expect(
      await screen.findByTestId('approval-inbox-review-drawer')
    ).toBeInTheDocument();
    expect(mockInboxApi.getArtifactProvenance).toHaveBeenCalledWith({
      artifactId: 'art-1',
      projectId: 'proj-b',
    });

    // Click one-click jump to Offices
    await user.click(screen.getByTestId('inbox-jump-to-office-wi-pending-1'));
    expect(useLayoutStore.getState().activeTab).toBe('offices');
    expect(mockNavigate).toHaveBeenCalledWith(
      '/local-projects/proj-a/sessions'
    );
    expect(useOfficeNavigationStore.getState().pendingFocus).toMatchObject({
      projectId: 'proj-b',
      stageId: 'stage-b1',
      stageKey: 'research',
      workId: 'work-b1',
      workItemId: 'wi-pending-1',
    });
  });
});
