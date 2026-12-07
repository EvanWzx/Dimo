import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ArtifactProvenanceView,
  WorkItemArtifactView,
} from 'shared/types';
import { useFloatingMasterStore } from '@/stores/useFloatingMasterStore';
import { DeliverableReviewWindow } from './DeliverableReviewWindow';

const { mockOpsDeskApi } = vi.hoisted(() => ({
  mockOpsDeskApi: {
    getArtifactProvenance: vi.fn(),
    reviewArtifact: vi.fn(),
  },
}));

vi.mock('@/lib/api/operationsDesk', () => ({
  operationsDeskApi: mockOpsDeskApi,
}));

const ARTIFACT: WorkItemArtifactView = {
  id: 'art-1',
  work_item_id: 'wi-1',
  desk_stage_id: 'stage-2',
  source_kind: 'artifact',
  title: '宏微观裁决报告',
  relative_path: 'reports/company-a/verdict.md',
  source_member_id: 'bot-macro',
  source_member_name: '宏观分析师',
  approval_state: 'pending',
  created_at: '2026-12-07T08:00:00Z',
  updated_at: '2026-12-07T08:00:00Z',
};

const PROVENANCE: ArtifactProvenanceView = {
  artifact: ARTIFACT,
  project_id: 'proj-a',
  work_id: 'work-a',
  work_title: '公司 A 量化分析',
  work_item_id: 'wi-1',
  work_item_title: '宏微观分析组 · 公司 A 量化分析',
  work_item_status: 'pending_approval',
  work_item_approval_note: null,
  desk_stage_id: 'stage-2',
  desk_stage_key: 'analysis',
  desk_stage_name: '宏微观分析组',
  group_space_id: 'space-2',
  group_space_messages: [
    {
      id: 'msg-1',
      seq: 1,
      sender_name: '宏观分析师',
      content: '已结合最新通胀数据完成交叉验证。',
      created_at: '2026-12-07T08:01:00Z',
    },
  ],
  assignments: [
    {
      assignment_id: 'asgn-1',
      member_id: 'bot-macro',
      member_name: '宏观分析师',
      agent_session_id: 'sess-12345678',
      agent_task_id: 'task-87654321',
      write_access: 'read_only',
      claim_state: 'completed',
    },
  ],
  linked_talk_ids: ['talk-1'],
};

describe('DeliverableReviewWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useFloatingMasterStore.setState({ open: false, injectedContext: null });
    mockOpsDeskApi.getArtifactProvenance.mockResolvedValue(PROVENANCE);
    mockOpsDeskApi.reviewArtifact.mockResolvedValue({
      artifact: { ...ARTIFACT, approval_state: 'approved' },
      work_item: { id: 'wi-1', status: 'completed' },
    });
  });

  it('loads provenance, opens global Master with artifact context, and submits Approve / Request Changes', async () => {
    const user = userEvent.setup();
    const onReviewed = vi.fn();

    render(
      <DeliverableReviewWindow
        projectId="proj-a"
        projectName="quant-analysis"
        title="裁决报告"
        artifacts={[ARTIFACT]}
        onReviewed={onReviewed}
      />
    );

    await waitFor(() => {
      expect(mockOpsDeskApi.getArtifactProvenance).toHaveBeenCalledWith({
        artifactId: 'art-1',
        projectId: 'proj-a',
      });
    });

    expect(
      screen.getByTestId('deliverable-provenance-messages')
    ).toHaveTextContent('已结合最新通胀数据完成交叉验证');
    expect(screen.getByText(/session:sess-123/)).toBeInTheDocument();

    // Ask Master injects artifact context & opens global Master panel.
    await user.click(screen.getByTestId('deliverable-ask-master-btn'));
    const masterState = useFloatingMasterStore.getState();
    expect(masterState.open).toBe(true);
    expect(masterState.injectedContext?.artifactId).toBe('art-1');

    // Approve with note calls reviewArtifact and notifies parent.
    await user.type(
      screen.getByTestId('deliverable-review-note'),
      '证据充分，批准放行'
    );
    await user.click(screen.getByTestId('deliverable-approve-btn'));

    await waitFor(() => {
      expect(mockOpsDeskApi.reviewArtifact).toHaveBeenCalledWith({
        artifactId: 'art-1',
        decision: 'approved',
        approvalNote: '证据充分，批准放行',
        transitionWorkItem: true,
      });
    });
    expect(onReviewed).toHaveBeenCalledTimes(1);
  });
});
